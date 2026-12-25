const fs = require('fs');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_PAGES = 40;

const WINANSI_HIGH = {
    0x80: '\u20AC', 0x82: '\u201A', 0x83: '\u0192', 0x84: '\u201E', 0x85: '\u2026',
    0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02C6', 0x89: '\u2030', 0x8A: '\u0160',
    0x8B: '\u2039', 0x8C: '\u0152', 0x8E: '\u017D', 0x91: '\u2018', 0x92: '\u2019',
    0x93: '\u201C', 0x94: '\u201D', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
    0x98: '\u02DC', 0x99: '\u2122', 0x9A: '\u0161', 0x9B: '\u203A', 0x9C: '\u0153',
    0x9E: '\u017E', 0x9F: '\u0178',
};

function decodeWinAnsiBytes(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        out += WINANSI_HIGH[b] || String.fromCharCode(b);
    }
    return out;
}

function hexToUtf16(hexStr) {
    const clean = String(hexStr || '').replace(/\s+/g, '');
    if (clean.length % 4 === 0 && clean.length >= 4) {
        let out = '';
        for (let i = 0; i < clean.length; i += 4) {
            out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
        }
        return out;
    }
    let out = '';
    for (let i = 0; i + 1 < clean.length; i += 2) {
        out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
    }
    return out;
}

function parseToUnicodeCMap(cmapText) {
    const map = new Map();
    let codeByteLen = 1;

    const bfCharRx = /beginbfchar([\s\S]*?)endbfchar/g;
    let m;
    while ((m = bfCharRx.exec(cmapText)) !== null) {
        const pairRx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
        let pm;
        while ((pm = pairRx.exec(m[1])) !== null) {
            if (pm[1].length >= 4) codeByteLen = 2;
            const code = parseInt(pm[1], 16);
            map.set(code, hexToUtf16(pm[2]));
        }
    }

    const bfRangeRx = /beginbfrange([\s\S]*?)endbfrange/g;
    while ((m = bfRangeRx.exec(cmapText)) !== null) {
        const lineRx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
        let lm;
        while ((lm = lineRx.exec(m[1])) !== null) {
            if (lm[1].length >= 4) codeByteLen = 2;
            const start = parseInt(lm[1], 16);
            const end = Math.min(start + 4096, parseInt(lm[2], 16));
            if (lm[3]) {
                let dst = parseInt(lm[3], 16);
                for (let c = start; c <= end; c++) {
                    map.set(c, String.fromCodePoint(dst++));
                }
            } else if (lm[4]) {
                const items = lm[4].match(/<([0-9A-Fa-f]+)>/g) || [];
                for (let idx = 0; idx < items.length && start + idx <= end; idx++) {
                    map.set(start + idx, hexToUtf16(items[idx].slice(1, -1)));
                }
            }
        }
    }
    return { map, codeByteLen };
}

function inflatePdfStream(rawBytes, dictStr) {
    if (!/\/FlateDecode\b/.test(dictStr)) {
        if (/\/ASCIIHexDecode\b/.test(dictStr)) {
            const hex = rawBytes.toString('latin1').replace(/[^0-9A-Fa-f]/g, '');
            return Buffer.from(hex, 'hex');
        }
        if (/\/Filter\b/.test(dictStr)) return null; // unsupported filter
        return rawBytes;
    }
    try {
        return zlib.inflateSync(rawBytes, { maxOutputLength: 32 * 1024 * 1024 });
    } catch (_) {
        try {
            return zlib.inflateRawSync(rawBytes, { maxOutputLength: 32 * 1024 * 1024 });
        } catch (__) {
            return null;
        }
    }
}

function parsePdfObjects(buf) {
    const latin = buf.toString('latin1');
    const objects = new Map();
    const objRx = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = objRx.exec(latin)) !== null) {
        const objNum = parseInt(m[1], 10);
        const bodyStart = m.index + m[0].length;
        const endIdx = latin.indexOf('endobj', bodyStart);
        if (endIdx === -1) break;
        const rawBody = latin.slice(bodyStart, endIdx);
        const streamPos = rawBody.indexOf('stream');
        if (streamPos !== -1) {
            const dictStr = rawBody.slice(0, streamPos);
            let dataStart = bodyStart + streamPos + 6;
            if (buf[dataStart] === 0x0D && buf[dataStart + 1] === 0x0A) dataStart += 2;
            else if (buf[dataStart] === 0x0A || buf[dataStart] === 0x0D) dataStart += 1;
            const endStreamRel = rawBody.lastIndexOf('endstream');
            let dataEnd = endStreamRel !== -1 ? bodyStart + endStreamRel : endIdx;
            while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0A || buf[dataEnd - 1] === 0x0D)) {
                dataEnd--;
            }
            const streamBuf = buf.subarray(dataStart, Math.max(dataStart, dataEnd));
            objects.set(objNum, { dict: dictStr, stream: streamBuf });
        } else {
            objects.set(objNum, { dict: rawBody, stream: null });
        }
        objRx.lastIndex = endIdx + 6;
    }

    // Expand PDF 1.5+ compressed ObjStm objects
    for (const [, obj] of Array.from(objects.entries())) {
        if (!obj.stream || !/\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
        const nM = obj.dict.match(/\/N\s+(\d+)/);
        const firstM = obj.dict.match(/\/First\s+(\d+)/);
        if (!nM || !firstM) continue;
        const count = parseInt(nM[1], 10);
        const first = parseInt(firstM[1], 10);
        const inflated = inflatePdfStream(obj.stream, obj.dict);
        if (!inflated) continue;
        const text = inflated.toString('latin1');
        const header = text.slice(0, first).trim().split(/\s+/);
        const pairs = [];
        for (let i = 0; i + 1 < header.length && pairs.length < count; i += 2) {
            pairs.push({ num: parseInt(header[i], 10), off: parseInt(header[i + 1], 10) });
        }
        for (let i = 0; i < pairs.length; i++) {
            const start = first + pairs[i].off;
            const end = i + 1 < pairs.length ? first + pairs[i + 1].off : text.length;
            if (!objects.has(pairs[i].num)) {
                objects.set(pairs[i].num, { dict: text.slice(start, end), stream: null });
            }
        }
    }

    return { latin, objects };
}

function collectPageObjNums(objects, latin) {
    const pages = [];
    const visited = new Set();

    const walk = (num) => {
        if (!num || visited.has(num)) return;
        visited.add(num);
        const obj = objects.get(num);
        if (!obj) return;
        const d = obj.dict;
        if (/\/Type\s*\/Pages\b/.test(d)) {
            const kidsM = d.match(/\/Kids\s*\[([\s\S]*?)\]/);
            if (kidsM) {
                const refRx = /(\d+)\s+\d+\s+R/g;
                let rm;
                while ((rm = refRx.exec(kidsM[1])) !== null) {
                    walk(parseInt(rm[1], 10));
                }
            }
        } else if (/\/Type\s*\/Page\b/.test(d)) {
            pages.push(num);
        }
    };

    const rootM = latin.match(/\/Root\s+(\d+)\s+\d+\s+R/);
    if (rootM) {
        const catalog = objects.get(parseInt(rootM[1], 10));
        const pagesRef = catalog?.dict?.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
        if (pagesRef) walk(parseInt(pagesRef[1], 10));
    }

    if (pages.length === 0) {
        for (const [num, obj] of objects.entries()) {
            if (/\/Type\s*\/Page\b(?!s)/.test(obj.dict)) {
                pages.push(num);
            }
        }
    }
    return pages;
}

function buildPageFonts(pageDict, objects) {
    const fonts = new Map();
    let resDict = pageDict;
    const resRef = pageDict.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
    if (resRef) {
        const resObj = objects.get(parseInt(resRef[1], 10));
        if (resObj) resDict = resObj.dict;
    }
    let fontDictStr = resDict;
    const fontRef = resDict.match(/\/Font\s+(\d+)\s+\d+\s+R/);
    if (fontRef) {
        const fontObj = objects.get(parseInt(fontRef[1], 10));
        if (fontObj) fontDictStr = fontObj.dict;
    } else {
        const inlineFont = resDict.match(/\/Font\s*<<([\s\S]*?)>>/);
        if (inlineFont) fontDictStr = inlineFont[1];
    }

    const fRx = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g;
    let fm;
    while ((fm = fRx.exec(fontDictStr)) !== null) {
        const fontName = fm[1];
        const fObj = objects.get(parseInt(fm[2], 10));
        if (!fObj) continue;
        const isIdentityH = /\/Identity-H\b/.test(fObj.dict);
        let cmap = null;
        const tuRef = fObj.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
        if (tuRef) {
            const tuObj = objects.get(parseInt(tuRef[1], 10));
            if (tuObj && tuObj.stream) {
                const inf = inflatePdfStream(tuObj.stream, tuObj.dict);
                if (inf) cmap = parseToUnicodeCMap(inf.toString('latin1'));
            }
        }
        fonts.set(fontName, { cmap, isIdentityH });
    }
    return fonts;
}

function decodePdfLiteralString(raw) {
    const bytes = [];
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === '\\' && i + 1 < raw.length) {
            const nxt = raw[++i];
            if (nxt === 'n') bytes.push(10);
            else if (nxt === 'r') bytes.push(13);
            else if (nxt === 't') bytes.push(9);
            else if (nxt === 'b') bytes.push(8);
            else if (nxt === 'f') bytes.push(12);
            else if (nxt === '(' || nxt === ')' || nxt === '\\') bytes.push(nxt.charCodeAt(0));
            else if (/[0-7]/.test(nxt)) {
                let oct = nxt;
                if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
                if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
                bytes.push(parseInt(oct, 8) & 0xFF);
            } else if (nxt === '\r' || nxt === '\n') {
                if (nxt === '\r' && raw[i + 1] === '\n') i++;
            } else {
                bytes.push(nxt.charCodeAt(0));
            }
        } else {
            bytes.push(raw.charCodeAt(i) & 0xFF);
        }
    }
    return Buffer.from(bytes);
}

function decodePdfBytesWithFont(byteBuf, fontInfo) {
    if (fontInfo && fontInfo.cmap && fontInfo.cmap.map.size > 0) {
        const step = fontInfo.isIdentityH ? 2 : fontInfo.cmap.codeByteLen;
        let out = '';
        if (step === 2) {
            for (let i = 0; i + 1 < byteBuf.length; i += 2) {
                const code = (byteBuf[i] << 8) | byteBuf[i + 1];
                out += fontInfo.cmap.map.get(code) ?? String.fromCharCode(code);
            }
            return out;
        }
        for (let i = 0; i < byteBuf.length; i++) {
            const code = byteBuf[i];
            out += fontInfo.cmap.map.get(code) ?? decodeWinAnsiBytes([code]);
        }
        return out;
    }
    return decodeWinAnsiBytes(byteBuf);
}

function extractTextFromContentStream(streamText, fonts) {
    const parts = [];
    const btRx = /\bBT\b([\s\S]*?)\bET\b/g;
    let bm;
    while ((bm = btRx.exec(streamText)) !== null) {
        const blk = bm[1];
        let curFont = null;
        let fontSize = 12;
        let lastY = null;
        const blockOut = [];

        // Scan tokens inside BT..ET
        let i = 0;
        const tokens = [];
        while (i < blk.length) {
            const ch = blk[i];
            if (/\s/.test(ch)) { i++; continue; }
            if (ch === '%') {
                while (i < blk.length && blk[i] !== '\n') i++;
                continue;
            }
            if (ch === '(') {
                let depth = 1;
                let s = '';
                i++;
                while (i < blk.length && depth > 0) {
                    if (blk[i] === '\\' && i + 1 < blk.length) {
                        s += blk[i] + blk[i + 1];
                        i += 2;
                        continue;
                    }
                    if (blk[i] === '(') depth++;
                    else if (blk[i] === ')') {
                        depth--;
                        if (depth === 0) { i++; break; }
                    }
                    s += blk[i++];
                }
                tokens.push({ type: 'str', bytes: decodePdfLiteralString(s) });
                continue;
            }
            if (ch === '<' && blk[i + 1] !== '<') {
                const end = blk.indexOf('>', i + 1);
                if (end === -1) break;
                const hex = blk.slice(i + 1, end).replace(/\s+/g, '');
                const padded = hex.length % 2 === 1 ? hex + '0' : hex;
                tokens.push({ type: 'str', bytes: Buffer.from(padded, 'hex') });
                i = end + 1;
                continue;
            }
            if (ch === '[') {
                tokens.push({ type: 'arr_open' });
                i++;
                continue;
            }
            if (ch === ']') {
                tokens.push({ type: 'arr_close' });
                i++;
                continue;
            }
            let j = i;
            while (j < blk.length && !/[\s()<>[\]\/%]/.test(blk[j])) j++;
            if (j === i && ch === '/') {
                j = i + 1;
                while (j < blk.length && !/[\s()<>[\]\/%]/.test(blk[j])) j++;
                tokens.push({ type: 'name', value: blk.slice(i + 1, j) });
            } else {
                const raw = blk.slice(i, Math.max(i + 1, j));
                const num = Number(raw);
                tokens.push(Number.isFinite(num) && /^[-+]?\d*\.?\d+$/.test(raw)
                    ? { type: 'num', value: num }
                    : { type: 'op', value: raw });
            }
            i = Math.max(i + 1, j);
        }

        const operands = [];
        for (let t = 0; t < tokens.length; t++) {
            const tok = tokens[t];
            if (tok.type === 'arr_open') {
                const items = [];
                t++;
                while (t < tokens.length && tokens[t].type !== 'arr_close') {
                    items.push(tokens[t]);
                    t++;
                }
                operands.push({ type: 'arr', items });
                continue;
            }
            if (tok.type !== 'op') {
                operands.push(tok);
                continue;
            }

            const op = tok.value;
            if (op === 'Tf' && operands.length >= 2) {
                const sz = operands[operands.length - 1];
                const nm = operands[operands.length - 2];
                if (nm.type === 'name') curFont = fonts.get(nm.value) || null;
                if (sz.type === 'num' && sz.value > 0) fontSize = sz.value;
            } else if ((op === 'Td' || op === 'TD') && operands.length >= 2) {
                const dy = operands[operands.length - 1]?.value || 0;
                if (Math.abs(dy) > fontSize * 0.4) blockOut.push('\n');
            } else if (op === 'Tm' && operands.length >= 6) {
                const y = operands[operands.length - 1]?.value;
                if (lastY !== null && Number.isFinite(y) && Math.abs(y - lastY) > fontSize * 0.4) {
                    blockOut.push('\n');
                }
                if (Number.isFinite(y)) lastY = y;
            } else if (op === 'T*') {
                blockOut.push('\n');
            } else if ((op === 'Tj' || op === "'" || op === '"') && operands.length >= 1) {
                if (op === "'" || op === '"') blockOut.push('\n');
                const strTok = operands[operands.length - 1];
                if (strTok && strTok.type === 'str') {
                    blockOut.push(decodePdfBytesWithFont(strTok.bytes, curFont));
                }
            } else if (op === 'TJ' && operands.length >= 1) {
                const arrTok = operands[operands.length - 1];
                if (arrTok && arrTok.type === 'arr') {
                    for (const item of arrTok.items) {
                        if (item.type === 'str') {
                            blockOut.push(decodePdfBytesWithFont(item.bytes, curFont));
                        } else if (item.type === 'num' && item.value < -200) {
                            blockOut.push(' ');
                        }
                    }
                }
            }
            operands.length = 0;
        }
        const joined = blockOut.join('').trim();
        if (joined) parts.push(joined);
    }
    return parts.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function parsePageRangeSpec(spec, totalPages) {
    const s = String(spec || '').trim();
    if (!s) {
        const cap = Math.min(totalPages, DEFAULT_MAX_PAGES);
        return Array.from({ length: cap }, (_, i) => i + 1);
    }
    const pages = new Set();
    for (const part of s.split(',')) {
        const t = part.trim();
        const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
        if (m) {
            const a = Math.max(1, parseInt(m[1], 10));
            const b = Math.min(totalPages, parseInt(m[2], 10));
            for (let p = a; p <= b && pages.size < 80; p++) pages.add(p);
        } else if (/^\d+$/.test(t)) {
            const p = parseInt(t, 10);
            if (p >= 1 && p <= totalPages) pages.add(p);
        }
    }
    return Array.from(pages).sort((a, b) => a - b);
}

function isGarbledText(text, pageCount) {
    const clean = String(text || '').trim();
    if (!clean) return true;
    const replacementCount = (clean.match(/\uFFFD/g) || []).length;
    if (clean.length > 0 && (replacementCount / clean.length) > 0.30) return true;
    if (pageCount > 0 && (clean.length / pageCount) < 10) return true;
    return false;
}

function tryPdftotextFallback(filePath, pageNums) {
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
        const args = ['-layout'];
        if (pageNums && pageNums.length > 0) {
            args.push('-f', String(pageNums[0]), '-l', String(pageNums[pageNums.length - 1]));
        }
        args.push(filePath, '-');
        const out = execFileSync('pdftotext', args, {
            windowsHide: true,
            timeout: 15000,
            maxBuffer: 16 * 1024 * 1024,
            encoding: 'utf8',
        });
        const clean = String(out || '').trim();
        return clean || null;
    } catch (_) {
        return null;
    }
}

function extractPdfFromBuffer(buf, { pages = '', filePath = '' } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 8 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        return { ok: false, code: 'BINARY_FILE', message: 'Not a valid PDF file.' };
    }
    if (buf.length > MAX_PDF_BYTES) {
        return { ok: false, code: 'TOO_LARGE', message: `PDF exceeds 50 MB limit (${buf.length} bytes).`, hint: 'Split the PDF or inspect a smaller document.' };
    }

    const { latin, objects } = parsePdfObjects(buf);
    if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(latin) || /\/Encrypt\s*<</.test(latin)) {
        return {
            ok: false,
            code: 'PDF_ENCRYPTED',
            message: 'PDF is encrypted/password-protected and cannot be extracted.',
            hint: 'Provide an unencrypted copy of the PDF.',
        };
    }

    const pageObjNums = collectPageObjNums(objects, latin);
    const totalPages = pageObjNums.length;
    if (totalPages === 0) {
        const fb = tryPdftotextFallback(filePath, null);
        if (fb) return { ok: true, totalPages: 1, engine: 'pdftotext', text: `[PDF Pages: 1]\n[Page 1]\n${fb}` };
        return { ok: false, code: 'PDF_NO_TEXT', message: 'No extractable PDF pages or text found.', hint: 'PDF may be scanned/image-only; OCR is required.' };
    }

    const selectedPages = parsePageRangeSpec(pages, totalPages);
    const pageTexts = [];
    let combinedChars = 0;

    for (const pNum of selectedPages) {
        const objNum = pageObjNums[pNum - 1];
        const pageObj = objects.get(objNum);
        if (!pageObj) continue;

        const fonts = buildPageFonts(pageObj.dict, objects);
        const contentRefs = [];
        const singleRef = pageObj.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
        if (singleRef) {
            contentRefs.push(parseInt(singleRef[1], 10));
        } else {
            const arrM = pageObj.dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
            if (arrM) {
                const rRx = /(\d+)\s+\d+\s+R/g;
                let rm;
                while ((rm = rRx.exec(arrM[1])) !== null) contentRefs.push(parseInt(rm[1], 10));
            }
        }

        const chunks = [];
        for (const ref of contentRefs) {
            const cObj = objects.get(ref);
            if (!cObj || !cObj.stream) continue;
            const inflated = inflatePdfStream(cObj.stream, cObj.dict);
            if (!inflated) continue;
            const extracted = extractTextFromContentStream(inflated.toString('latin1'), fonts);
            if (extracted) chunks.push(extracted);
        }
        const pageTxt = chunks.join('\n').trim();
        combinedChars += pageTxt.length;
        pageTexts.push({ page: pNum, text: pageTxt });
    }

    const joinedBody = pageTexts.map(p => p.text).join('\n').trim();
    if (isGarbledText(joinedBody, selectedPages.length)) {
        const fb = tryPdftotextFallback(filePath, selectedPages);
        if (fb) {
            const pagesSplit = fb.split('\f').map(s => s.trim()).filter(Boolean);
            const formatted = pagesSplit.map((txt, idx) => `[Page ${selectedPages[idx] || (idx + 1)}]\n${txt}`).join('\n\n');
            return {
                ok: true,
                totalPages,
                engine: 'pdftotext',
                text: `PDF (${totalPages} pages total, showing ${selectedPages.length})\n\n${formatted}`,
            };
        }
        if (combinedChars === 0) {
            return {
                ok: false,
                code: 'PDF_NO_TEXT',
                message: `PDF has ${totalPages} page(s) but contains no extractable text (likely scanned/image-only).`,
                hint: 'Scanned PDF requires OCR or viewing pages visually.',
            };
        }
    }

    const rendered = pageTexts.map(p => `[Page ${p.page}]\n${p.text || '(no text on page)'}`).join('\n\n');
    const footer = selectedPages.length < totalPages
        ? `\n\n[Showing ${selectedPages.length} of ${totalPages} pages; pass pages: "${selectedPages[selectedPages.length - 1] + 1}-${Math.min(totalPages, selectedPages[selectedPages.length - 1] + 20)}" to read more]`
        : `\n\n[Total pages: ${totalPages}]`;

    return {
        ok: true,
        totalPages,
        engine: 'native',
        text: `PDF (${totalPages} pages)\n\n${rendered}${footer}`,
    };
}

function extractPdf(filePath, opts = {}) {
    try {
        const st = fs.statSync(filePath);
        if (st.size > MAX_PDF_BYTES) {
            return { ok: false, code: 'TOO_LARGE', message: `PDF exceeds 50 MB limit (${st.size} bytes).`, hint: 'Inspect a smaller PDF.' };
        }
        const buf = fs.readFileSync(filePath);
        return extractPdfFromBuffer(buf, { ...opts, filePath });
    } catch (err) {
        return { ok: false, code: 'BINARY_FILE', message: `Error reading PDF: ${err.message}` };
    }
}

module.exports = {
    extractPdf,
    extractPdfFromBuffer,
    parseToUnicodeCMap,
};
