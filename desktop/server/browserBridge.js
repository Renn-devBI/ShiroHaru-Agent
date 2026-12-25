const crypto = require('crypto');
const { webFetchClean, validatePublicUrlForSsrf, isBlockedIpAddress, htmlToCleanMarkdown, wrapUntrustedWebContent } = require('./webFetch');

const pendingCommands = new Map();

function createBrowserBridge() {
    function dispatchCommand(action, args = {}, emitFn, signal = null) {
        const cmdId = 'bcmd_' + crypto.randomBytes(6).toString('hex');
        const payload = { cmd_id: cmdId, action: String(action || ''), args: args || {} };

        const promise = new Promise((resolve) => {
            let settled = false;
            const finish = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                pendingCommands.delete(cmdId);
                if (signal && onAbort) {
                    try { signal.removeEventListener('abort', onAbort); } catch (_) {}
                }
                resolve(val);
            };

            const onAbort = () => {
                finish({
                    ok: false,
                    cancelled: true,
                    output: `Browser command "${action}" was cancelled by user.`,
                });
            };

            const timer = setTimeout(() => {
                finish({
                    ok: false,
                    output: `Browser command "${action}" timed out (28s). Ensure Browser view is ready.`,
                });
            }, 28000);

            if (signal) {
                if (signal.aborted) {
                    return onAbort();
                }
                signal.addEventListener('abort', onAbort, { once: true });
            }

            pendingCommands.set(cmdId, { resolve: finish, timer });
            try {
                if (typeof emitFn === 'function') {
                    emitFn(payload);
                } else {
                    finish({ ok: false, output: 'Browser bridge emitter unavailable.' });
                }
            } catch (err) {
                finish({ ok: false, output: `Browser dispatch failed: ${err.message}` });
            }
        });

        return { cmdId, promise };
    }

    function cancelCommand(cmdId) {
        const entry = pendingCommands.get(cmdId);
        if (!entry) return false;
        entry.resolve({
            ok: false,
            cancelled: true,
            output: 'Browser command was cancelled by user.',
        });
        return true;
    }

    function resolveResult(cmdId, result) {
        const entry = pendingCommands.get(cmdId);
        if (!entry) return false;
        const ok = result && result.ok !== false;
        const urlLine = result?.url ? `URL: ${result.url}\n` : '';
        const titleLine = result?.title ? `Title: ${result.title}\n` : '';
        const vpLine = result?.viewport?.width && result?.viewport?.height
            ? `Viewport: ${result.viewport.width}x${result.viewport.height}\n`
            : '';
        const captchaBanner = result?.captcha_detected
            ? `[VERIFICATION_PAGE_DETECTED] Halaman menampilkan tantangan verifikasi/anti-bot (${result.captcha_reason || 'CAPTCHA'}). JANGAN mencoba bypass atau mengulang halaman ini — beri tahu pengguna atau navigasikan ke URL langsung alternatif.\n`
            : '';
        const body = String(result?.output || result?.text || (ok ? 'Done.' : 'Browser action failed.')).slice(0, 14000);
        const imageBase64 = typeof result?.screenshot_base64 === 'string' && result.screenshot_base64.length > 64
            ? result.screenshot_base64
            : '';
        const imageMime = result?.screenshot_mime || 'image/jpeg';
        entry.resolve({
            ok,
            url: result?.url || '',
            title: result?.title || '',
            viewport: result?.viewport || null,
            captchaDetected: Boolean(result?.captcha_detected),
            captchaReason: String(result?.captcha_reason || ''),
            elementsCount: Number(result?.elements_count || 0),
            imageData: imageBase64 ? { mimeType: imageMime, data: imageBase64 } : null,
            output: `${captchaBanner}${titleLine}${urlLine}${vpLine}${wrapUntrustedWebContent(body, result?.url || 'browser')}`.trim(),
        });
        return true;
    }

    return { dispatchCommand, cancelCommand, resolveResult };
}

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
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

function normalizeDdgUrl(rawHref) {
    let href = decodeHtmlEntities(rawHref || '');
    if (href.startsWith('//')) href = 'https:' + href;
    try {
        const u = new URL(href, 'https://duckduckgo.com');
        const uddg = u.searchParams.get('uddg');
        if (uddg) return uddg;
        return u.toString();
    } catch (_) {
        return href;
    }
}

async function fetchTextWithTimeout(url, timeoutMs = 9500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const resp = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
                'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
                'Accept': 'application/rss+xml, application/xml, text/xml, text/html, application/json;q=0.9, */*;q=0.8',
            },
            signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) return { ok: false, status: resp.status, text: '' };
        return { ok: true, status: resp.status, text: await resp.text() };
    } catch (err) {
        clearTimeout(timer);
        return { ok: false, status: 0, text: '', error: err.message };
    }
}

function extractXmlTag(block, tagName) {
    const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = block.match(re);
    return m ? stripTags(m[1]) : '';
}

function extractRssItems(xmlText, sourceLabel, limit = 8) {
    const items = [];
    const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(xmlText || '')) && items.length < limit) {
        const blk = m[1];
        const title = extractXmlTag(blk, 'title');
        const link = extractXmlTag(blk, 'link');
        const desc = extractXmlTag(blk, 'description');
        const pubDate = extractXmlTag(blk, 'pubDate');
        if (title || link) {
            items.push({ title, url: link, snippet: desc, pubDate, source: sourceLabel });
        }
    }
    return items;
}

async function runLightweightWebSearch(query) {
    const q = String(query || '').trim();
    if (!q) return { ok: false, resultsCount: 0, output: 'Search query is empty.' };

    const collected = [];
    const seenUrls = new Set();
    const pushUnique = (list) => {
        for (const it of list) {
            const key = String(it.url || it.title || '').toLowerCase();
            if (!key || seenUrls.has(key)) continue;
            seenUrls.add(key);
            collected.push(it);
        }
    };

    // 1. Primary: Bing Live RSS (Reliable structured XML with fresh web results)
    const bingRes = await fetchTextWithTimeout(`https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}`, 9000);
    if (bingRes.ok && bingRes.text.includes('<item')) {
        pushUnique(extractRssItems(bingRes.text, 'Bing', 8));
    }

    // 2. Secondary: Google News RSS (Always run for recent/news queries or if Bing < 3)
    const wantsFreshNews = /\b(hari ini|sekarang|terbaru|today|latest|news|berita|presiden|menteri|cuaca|harga|jadwal|season|summer|winter|spring|fall|2025|2026|2027)\b/i.test(q);
    if (collected.length < 3 || wantsFreshNews) {
        const gNewsRes = await fetchTextWithTimeout(
            `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=id&gl=ID&ceid=ID:id`,
            8500
        );
        if (gNewsRes.ok && gNewsRes.text.includes('<item')) {
            pushUnique(extractRssItems(gNewsRes.text, 'Google News', 5));
        }
    }

    // 3. Tertiary: Wikipedia (ID & EN OpenSearch)
    if (collected.length < 4) {
        for (const lang of ['id', 'en']) {
            const wikiRes = await fetchTextWithTimeout(
                `https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=4&namespace=0&format=json`,
                6500
            );
            if (wikiRes.ok && wikiRes.text) {
                try {
                    const arr = JSON.parse(wikiRes.text);
                    if (Array.isArray(arr) && Array.isArray(arr[1])) {
                        const wikiItems = arr[1].map((title, i) => ({
                            title,
                            url: arr[3]?.[i] || '',
                            snippet: arr[2]?.[i] || '',
                            pubDate: '',
                            source: `Wikipedia (${lang.toUpperCase()})`,
                        }));
                        pushUnique(wikiItems);
                    }
                } catch (_) {}
            }
        }
    }

    // 4. Quaternary: DuckDuckGo Lite HTML fallback
    if (collected.length === 0) {
        const ddgRes = await fetchTextWithTimeout(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, 8500);
        if (ddgRes.ok && ddgRes.text) {
            const linkRe = /<a[^>]+class=['"][^'"]*result-link[^'"]*['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
            let m;
            const ddgItems = [];
            while ((m = linkRe.exec(ddgRes.text)) && ddgItems.length < 6) {
                ddgItems.push({ title: stripTags(m[2]), url: normalizeDdgUrl(m[1]), snippet: '', pubDate: '', source: 'DDG Lite' });
            }
            pushUnique(ddgItems);
        }
    }

    if (collected.length > 0) {
        const formatted = collected.slice(0, 10).map((it, idx) => {
            const meta = [it.source, it.pubDate].filter(Boolean).join(' · ');
            const sn = it.snippet ? `\n   ${it.snippet}` : '';
            return `${idx + 1}. **${it.title}**${meta ? ` _(${meta})_` : ''}\n   ${it.url}${sn}`;
        });
        return {
            ok: true,
            resultsCount: collected.length,
            output: wrapUntrustedWebContent(`Live Web Search Results for "${q}" (${new Date().toISOString()}):\n\n` + formatted.join('\n\n'), `web_search:${q}`),
        };
    }

    return {
        ok: false,
        resultsCount: 0,
        output: `All HTTP search feeds returned empty for "${q}". Use browser search fallback.`,
    };
}

module.exports = {
    createBrowserBridge,
    runLightweightWebSearch,
    webFetchClean,
    validatePublicUrlForSsrf,
    isBlockedIpAddress,
    htmlToCleanMarkdown,
    wrapUntrustedWebContent,
};
