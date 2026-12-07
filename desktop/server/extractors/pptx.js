const fs = require('fs');
const { parseCentralDirectory, readEntry, decodeXmlEntities } = require('./zip');

function extractParagraphsFromXml(xml) {
    const paras = [];
    const pRx = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
    let pm;
    while ((pm = pRx.exec(xml || '')) !== null) {
        const parts = [];
        const tRx = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi;
        let tm;
        while ((tm = tRx.exec(pm[1])) !== null) {
            parts.push(decodeXmlEntities(tm[1]));
        }
        const line = parts.join('').trim();
        if (line) paras.push(line);
    }
    return paras;
}

function extractTablesFromSlide(xml) {
    const tables = [];
    const tblRx = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/gi;
    let tm;
    while ((tm = tblRx.exec(xml || '')) !== null) {
        const rows = [];
        const trRx = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi;
        let rm;
        while ((rm = trRx.exec(tm[1])) !== null) {
            const cells = [];
            const tcRx = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi;
            let cm;
            while ((cm = tcRx.exec(rm[1])) !== null) {
                const txt = extractParagraphsFromXml(cm[1]).join(' ').replace(/\|/g, '\\|');
                cells.push(txt);
            }
            if (cells.length > 0) rows.push(cells);
        }
        if (rows.length > 0) {
            const cols = Math.max(...rows.map(r => r.length));
            const norm = rows.map(r => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]);
            const md = [
                '| ' + norm[0].join(' | ') + ' |',
                '| ' + Array(cols).fill('---').join(' | ') + ' |',
                ...norm.slice(1).map(r => '| ' + r.join(' | ') + ' |'),
            ].join('\n');
            tables.push(md);
        }
    }
    return tables;
}

function extractPptxFromBuffer(buf) {
    const cd = parseCentralDirectory(buf);
    if (!cd.ok) return cd;

    const slideEntries = [];
    for (const name of cd.entries.keys()) {
        const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
        if (m) slideEntries.push({ num: parseInt(m[1], 10), name });
    }
    slideEntries.sort((a, b) => a.num - b.num);

    if (slideEntries.length === 0) {
        return { ok: false, code: 'BINARY_FILE', message: 'No slides found in PPTX archive.' };
    }

    const out = [];
    for (const sl of slideEntries) {
        const res = readEntry(buf, sl.name, cd);
        if (!res.ok) continue;
        const xml = res.buffer.toString('utf8');

        // Extract tables separately and strip them from body to avoid duplicate text
        const tables = extractTablesFromSlide(xml);
        const xmlNoTables = xml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/gi, '');
        const paras = extractParagraphsFromXml(xmlNoTables);

        const slideBlocks = [`[Slide ${sl.num}]`];
        if (paras.length > 0) slideBlocks.push(paras.join('\n'));
        if (tables.length > 0) slideBlocks.push(tables.join('\n\n'));

        // Speaker notes
        const notesName = `ppt/notesSlides/notesSlide${sl.num}.xml`;
        if (cd.entries.has(notesName)) {
            const nRes = readEntry(buf, notesName, cd);
            if (nRes.ok) {
                const noteParas = extractParagraphsFromXml(nRes.buffer.toString('utf8'))
                    .filter(p => p !== String(sl.num));
                if (noteParas.length > 0) {
                    slideBlocks.push(`[Notes] ${noteParas.join(' ')}`);
                }
            }
        }
        out.push(slideBlocks.join('\n'));
    }

    return { ok: true, slideCount: slideEntries.length, text: out.join('\n\n') };
}

function extractPptx(filePath) {
    try {
        const buf = fs.readFileSync(filePath);
        return extractPptxFromBuffer(buf);
    } catch (err) {
        return { ok: false, code: 'BINARY_FILE', message: `Error reading PPTX: ${err.message}` };
    }
}

module.exports = {
    extractPptx,
    extractPptxFromBuffer,
};
