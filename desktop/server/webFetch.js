const dns = require('dns');
const net = require('net');
const { extractPdfFromBuffer } = require('./extractors/pdf');

const MAX_WEB_FETCH_BYTES = 2 * 1024 * 1024; // 2 MB body cap
const MAX_REDIRECTS = 5;

function wrapUntrustedWebContent(text, sourceUrl = '') {
    const safeSrc = String(sourceUrl || 'web').replace(/"/g, '&quot;').slice(0, 300);
    return `<untrusted_web_content source="${safeSrc}">\n${String(text || '')}\n</untrusted_web_content>`;
}

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
            const cp = parseInt(hex, 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#(\d+);/g, (_m, dec) => {
            const cp = parseInt(dec, 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripTags(html) {
    return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '));
}

function parseIpv4ToUint32(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return null;
    let out = 0;
    for (const p of parts) {
        if (!/^\d+$/.test(p)) return null;
        const n = Number(p);
        if (n < 0 || n > 255) return null;
        out = ((out << 8) | n) >>> 0;
    }
    return out;
}

function isBlockedIpv4(ip) {
    const n = parseIpv4ToUint32(ip);
    if (n === null) return true;
    const a = (n >>> 24) & 0xFF;
    const b = (n >>> 16) & 0xFF;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;
    if (a >= 224) return true;
    return false;
}

function isBlockedIpAddress(rawIp) {
    const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
    const ver = net.isIP(ip);
    if (ver === 4) return isBlockedIpv4(ip);
    if (ver === 6) {
        if (ip === '::1' || ip === '::') return true;
        const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        if (mapped) return isBlockedIpv4(mapped[1]);
        const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
        if (mappedHex) {
            const hi = parseInt(mappedHex[1], 16);
            const lo = parseInt(mappedHex[2], 16);
            const v4 = `${(hi >> 8) & 0xFF}.${hi & 0xFF}.${(lo >> 8) & 0xFF}.${lo & 0xFF}`;
            return isBlockedIpv4(v4);
        }
        if (/^(?:fc|fd|fe[89ab]|ff)/i.test(ip)) return true;
        return false;
    }
    return true;
}

function isSuspiciousHostname(hostname) {
    const h = String(hostname || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h === 'metadata.google.internal' || h === 'metadata') return true;
    if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
    if (/^0[0-7]+\./.test(h) || /\.0x[0-9a-f]+/i.test(h)) return true;
    return false;
}

async function validatePublicUrlForSsrf(rawUrl, { dnsLookup = null } = {}) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch (_) {
        return { ok: false, code: 'SSRF_BLOCKED', message: `Invalid URL: ${rawUrl}`, hint: 'Provide a valid http:// or https:// URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, code: 'SSRF_BLOCKED', message: `Protocol "${parsed.protocol}" is blocked.`, hint: 'Only http:// and https:// URLs are allowed.' };
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (isSuspiciousHostname(host)) {
        return { ok: false, code: 'SSRF_BLOCKED', message: `Host "${host}" is blocked by SSRF guard.`, hint: 'Use browser_open for local/localhost development servers instead.' };
    }

    if (net.isIP(host)) {
        if (isBlockedIpAddress(host)) {
            return { ok: false, code: 'SSRF_BLOCKED', message: `Private/reserved IP "${host}" is blocked by SSRF guard.`, hint: 'Only public internet URLs are allowed in web_fetch_clean.' };
        }
        return { ok: true, url: parsed, resolvedIps: [host] };
    }

    const lookupFn = dnsLookup || ((h) => dns.promises.lookup(h, { all: true }));
    let records;
    try {
        records = await lookupFn(host);
    } catch (err) {
        return { ok: false, code: 'SSRF_BLOCKED', message: `DNS resolution failed for "${host}": ${err.message}`, hint: 'Verify the hostname and internet connectivity.' };
    }
    const list = Array.isArray(records) ? records : (records ? [records] : []);
    if (list.length === 0) {
        return { ok: false, code: 'SSRF_BLOCKED', message: `No DNS records for "${host}".`, hint: 'Verify the URL hostname.' };
    }
    const ips = list.map(r => (typeof r === 'string' ? r : r.address)).filter(Boolean);
    for (const ip of ips) {
        if (isBlockedIpAddress(ip)) {
            return {
                ok: false,
                code: 'SSRF_BLOCKED',
                message: `Host "${host}" resolved to blocked private/local IP (${ip}).`,
                hint: 'Use browser_open for local services; web_fetch_clean only accesses public web pages.',
            };
        }
    }
    return { ok: true, url: parsed, resolvedIps: ips };
}

function resolveHref(href, baseUrl) {
    try {
        return new URL(href, baseUrl).toString();
    } catch (_) {
        return href;
    }
}

function htmlToCleanMarkdown(html, baseUrl = '', { includeLinks = true } = {}) {
    let src = String(html || '');
    const titleM = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleM ? decodeHtmlEntities(titleM[1]) : '';
    const scriptCount = (src.match(/<script\b/gi) || []).length;

    src = src
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+(?:hidden|aria-hidden\s*=\s*["']true["']|display\s*:\s*none)[^>]*>[\s\S]*?<\/[a-z0-9]+>/gi, '');

    const mainM = src.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i);
    if (mainM && stripTags(mainM[2]).length >= 160) {
        src = mainM[2];
    }

    src = src.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_full, tblInner) => {
        const rows = [];
        const trRx = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
        let rm;
        while ((rm = trRx.exec(tblInner)) !== null) {
            const cells = [];
            const cellRx = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
            let cm;
            while ((cm = cellRx.exec(rm[1])) !== null) {
                cells.push(stripTags(cm[1]).replace(/\|/g, '\\|').slice(0, 120));
            }
            if (cells.length > 0) rows.push(cells);
        }
        if (rows.length === 0) return '';
        const cols = Math.max(...rows.map(r => r.length));
        const norm = rows.map(r => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]);
        return '\n\n' + [
            '| ' + norm[0].join(' | ') + ' |',
            '| ' + Array(cols).fill('---').join(' | ') + ' |',
            ...norm.slice(1).map(r => '| ' + r.join(' | ') + ' |'),
        ].join('\n') + '\n\n';
    });

    src = src.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
        const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''));
        return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
    });
    src = src.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => `\`${stripTags(inner)}\``);

    src = src.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
        const txt = stripTags(inner);
        return txt ? `\n\n${'#'.repeat(Number(lvl))} ${txt}\n\n` : '';
    });

    if (includeLinks) {
        src = src.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
            const txt = stripTags(inner);
            if (!txt) return '';
            if (/^(?:javascript:|mailto:|#)/i.test(href.trim())) return txt;
            const abs = resolveHref(href.trim(), baseUrl);
            return `[${txt}](${abs})`;
        });
    }

    src = src
        .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => `\n- ${stripTags(inner)}`)
        .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|section|blockquote|ul|ol)>/gi, '\n\n')
        .replace(/<[^>]+>/g, ' ');

    const lines = src
        .split(/\r?\n/)
        .map(l => decodeHtmlEntities(l))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    const md = title && !lines.startsWith(`# ${title}`) ? `# ${title}\n\n${lines}` : lines;
    return { title, markdown: md.trim(), scriptCount };
}

async function readResponseWithCap(resp, maxBytes = MAX_WEB_FETCH_BYTES) {
    if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks = [];
        let total = 0;
        let truncated = false;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const buf = Buffer.from(value);
            if (total + buf.length > maxBytes) {
                chunks.push(buf.subarray(0, Math.max(0, maxBytes - total)));
                total = maxBytes;
                truncated = true;
                try { await reader.cancel(); } catch (_) {}
                break;
            }
            chunks.push(buf);
            total += buf.length;
        }
        return { buffer: Buffer.concat(chunks), truncated };
    }
    const ab = await resp.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) {
        return { buffer: buf.subarray(0, maxBytes), truncated: true };
    }
    return { buffer: buf, truncated: false };
}

async function webFetchClean(params = {}, { fetchImpl = null, dnsLookup = null } = {}) {
    const rawUrl = String(params.url || '').trim();
    const offset = Math.max(0, parseInt(params.offset || 0, 10) || 0);
    const maxChars = Math.max(500, Math.min(20000, parseInt(params.max_chars || 8000, 10) || 8000));
    const includeLinks = params.include_links !== false;
    const doFetch = fetchImpl || global.fetch;

    let currentUrl = rawUrl;
    let resp = null;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);

    try {
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const check = await validatePublicUrlForSsrf(currentUrl, { dnsLookup });
            if (!check.ok) return check;

            resp = await doFetch(check.url.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,text/plain,application/json,application/pdf;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
                },
                signal: ctrl.signal,
            });

            if (resp.status >= 300 && resp.status < 400) {
                const loc = resp.headers?.get?.('location');
                if (!loc) break;
                if (hop >= MAX_REDIRECTS) {
                    return { ok: false, code: 'TOO_LARGE', message: 'Too many HTTP redirects (>5).', hint: 'Open the URL in browser_open instead.' };
                }
                currentUrl = new URL(loc, check.url).toString();
                continue;
            }
            break;
        }

        if (!resp || !resp.ok) {
            return {
                ok: false,
                code: 'NO_MATCH',
                message: `HTTP fetch failed with status ${resp ? resp.status : 'unknown'} for ${currentUrl}`,
                hint: 'Try web_search or browser_open if the page requires authentication or JS rendering.',
            };
        }

        const ct = String(resp.headers?.get?.('content-type') || '').toLowerCase();
        const { buffer, truncated: bodyTruncated } = await readResponseWithCap(resp, MAX_WEB_FETCH_BYTES);

        let fullText = '';
        if (ct.includes('application/pdf') || buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
            const pdfRes = extractPdfFromBuffer(buffer);
            if (!pdfRes.ok) return pdfRes;
            fullText = pdfRes.text;
        } else if (ct.includes('application/json')) {
            try {
                fullText = JSON.stringify(JSON.parse(buffer.toString('utf8')), null, 2);
            } catch (_) {
                fullText = buffer.toString('utf8');
            }
        } else if (ct.includes('text/plain') || ct.includes('text/markdown') || ct.includes('text/csv')) {
            fullText = buffer.toString('utf8');
        } else if (ct.includes('text/html') || ct.includes('application/xhtml') || !ct) {
            const html = buffer.toString('utf8');
            const conv = htmlToCleanMarkdown(html, currentUrl, { includeLinks });
            if (conv.markdown.length < 200 && conv.scriptCount >= 3) {
                return {
                    ok: false,
                    code: 'JS_RENDERED',
                    message: `Page appears client-side JS rendered (${conv.markdown.length} chars extracted, ${conv.scriptCount} scripts).`,
                    hint: 'Use browser_open or browser_snapshot to render and inspect this page.',
                };
            }
            fullText = conv.markdown;
        } else {
            return {
                ok: true,
                url: currentUrl,
                contentType: ct,
                bytes: buffer.length,
                output: `[Binary/non-text content: content-type=${ct}, size=${buffer.length} bytes at ${currentUrl}. Use download_file if you need to save it.]`,
            };
        }

        const totalChars = fullText.length;
        const end = Math.min(totalChars, offset + maxChars);
        const pageSlice = fullText.slice(offset, end);
        const nextNote = end < totalChars ? `, next offset=${end}` : '';
        const truncNote = bodyTruncated ? ' (body capped at 2MB)' : '';
        const footer = `[chars ${offset}-${end} of ${totalChars}${nextNote}${truncNote}]`;

        return {
            ok: true,
            url: currentUrl,
            totalChars,
            offset,
            end,
            output: `${wrapUntrustedWebContent(pageSlice, currentUrl)}\n${footer}`,
        };
    } catch (err) {
        if (err && err.name === 'AbortError') {
            return { ok: false, code: 'TIMEOUT', message: `web_fetch_clean timed out after 15s for ${currentUrl}`, hint: 'Retry or use browser_open.' };
        }
        return { ok: false, code: 'NO_MATCH', message: `web_fetch_clean error: ${err.message}`, hint: 'Check URL or use web_search.' };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    webFetchClean,
    validatePublicUrlForSsrf,
    isBlockedIpAddress,
    htmlToCleanMarkdown,
    wrapUntrustedWebContent,
};
