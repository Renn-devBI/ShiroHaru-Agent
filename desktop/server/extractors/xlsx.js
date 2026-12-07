const fs = require('fs');
const { parseCentralDirectory, readEntry, decodeXmlEntities } = require('./zip');

const BUILTIN_DATE_NUMFMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function colLettersToIndex(letters) {
    let idx = 0;
    const s = String(letters || '').toUpperCase();
    for (let i = 0; i < s.length; i++) {
        idx = idx * 26 + (s.charCodeAt(i) - 64);
    }
    return idx - 1; // 0-based
}

function parseCellRef(ref) {
    const m = String(ref || '').match(/^([A-Z]+)(\d+)$/i);
    if (!m) return null;
    return { col: colLettersToIndex(m[1]), row: parseInt(m[2], 10) - 1 };
}

function parseRangeFilter(rangeStr) {
    const s = String(rangeStr || '').trim();
    if (!s) return null;
    const m = s.match(/^([A-Z]+\d+):([A-Z]+\d+)$/i);
    if (!m) return null;
    const a = parseCellRef(m[1]);
    const b = parseCellRef(m[2]);
    if (!a || !b) return null;
    return {
        minRow: Math.min(a.row, b.row),
        maxRow: Math.max(a.row, b.row),
        minCol: Math.min(a.col, b.col),
        maxCol: Math.max(a.col, b.col),
    };
}

function excelSerialToIso(serial) {
    const n = Number(serial);
    if (!Number.isFinite(n) || n < 1 || n > 2958465) return String(serial);
    // Excel epoch: 1899-12-30 (accounting for 1900 leap-year bug)
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(n * 86400000);
    const d = new Date(utcMs);
    if (Number.isNaN(d.getTime())) return String(serial);
    const hasTime = Math.abs(n - Math.floor(n)) > 1e-6;
    return hasTime ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : d.toISOString().slice(0, 10);
}

function parseSharedStrings(xml) {
    const list = [];
    const siRx = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let m;
    while ((m = siRx.exec(xml || '')) !== null) {
        const inner = m[1];
        const parts = [];
        const tRx = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
        let tm;
        while ((tm = tRx.exec(inner)) !== null) {
            parts.push(decodeXmlEntities(tm[1]));
        }
        list.push(parts.join(''));
    }
    return list;
}

function parseDateStyleIndices(stylesXml) {
    const dateStyleIdx = new Set();
    if (!stylesXml) return dateStyleIdx;

    const customDateFmtIds = new Set();
    const numFmtRx = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"[^>]*\/?>/gi;
    let m;
    while ((m = numFmtRx.exec(stylesXml)) !== null) {
        const id = parseInt(m[1], 10);
        const fmt = m[2].replace(/"[^"]*"/g, '').toLowerCase();
        if (/[ymd]/.test(fmt) && !/#|0\.00/.test(fmt)) {
            customDateFmtIds.add(id);
        }
    }

    const cellXfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i);
    if (cellXfsMatch) {
        const xfRx = /<xf\b([^>]*)\/?>/gi;
        let idx = 0;
        while ((m = xfRx.exec(cellXfsMatch[1])) !== null) {
            const attrs = m[1];
            const idMatch = attrs.match(/numFmtId="(\d+)"/i);
            if (idMatch) {
                const numFmtId = parseInt(idMatch[1], 10);
                if (BUILTIN_DATE_NUMFMTS.has(numFmtId) || customDateFmtIds.has(numFmtId)) {
                    dateStyleIdx.add(idx);
                }
            }
            idx++;
        }
    }
    return dateStyleIdx;
}

function parseWorkbookSheets(workbookXml, relsXml) {
    const relMap = new Map();
    const relRx = /<Relationship\b([^>]+)\/?>/gi;
    let m;
    while ((m = relRx.exec(relsXml || '')) !== null) {
        const attrs = m[1];
        const idM = attrs.match(/\bId="([^"]+)"/i);
        const tgtM = attrs.match(/\bTarget="([^"]+)"/i);
        if (idM && tgtM) {
            let target = tgtM[1].replace(/^\/+/, '');
            if (!target.startsWith('xl/')) target = 'xl/' + target.replace(/^\.\.\//, '');
            relMap.set(idM[1], target);
        }
    }

    const sheets = [];
    const shRx = /<sheet\b([^>]+)\/?>/gi;
    while ((m = shRx.exec(workbookXml || '')) !== null) {
        const attrs = m[1];
        const nameM = attrs.match(/\bname="([^"]+)"/i);
        const ridM = attrs.match(/\br:id="([^"]+)"/i) || attrs.match(/\bid="([^"]+)"/i);
        const name = nameM ? decodeXmlEntities(nameM[1]) : `Sheet${sheets.length + 1}`;
        const target = (ridM && relMap.get(ridM[1])) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
        sheets.push({ name, target });
    }
    return sheets;
}

function escapeMdCell(val) {
    return String(val ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim().slice(0, 120);
}

function parseWorksheetXml(sheetXml, sharedStrings, dateStyleIndices, { rangeFilter = null, maxRows = 100, maxCols = 30 } = {}) {
    const rowMap = new Map(); // rowIdx -> Map(colIdx -> value)
    let maxRowIdx = -1;
    let maxColIdx = -1;

    const rowRx = /<row\b([^>]*)>([\s\S]*?)<\/row>/gi;
    let rm;
    let autoRow = 0;
    while ((rm = rowRx.exec(sheetXml || '')) !== null) {
        const rAttr = rm[1].match(/\br="(\d+)"/i);
        const rowIdx = rAttr ? (parseInt(rAttr[1], 10) - 1) : autoRow;
        autoRow = rowIdx + 1;

        const cellRx = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/gi;
        let cm;
        let autoCol = 0;
        while ((cm = cellRx.exec(rm[2])) !== null) {
            const attrs = cm[1];
            const inner = cm[2] || '';
            const refM = attrs.match(/\br="([A-Z]+\d+)"/i);
            const parsedRef = refM ? parseCellRef(refM[1]) : null;
            const colIdx = parsedRef ? parsedRef.col : autoCol;
            autoCol = colIdx + 1;

            const tM = attrs.match(/\bt="([^"]+)"/i);
            const sM = attrs.match(/\bs="(\d+)"/i);
            const cellType = tM ? tM[1] : '';
            const styleIdx = sM ? parseInt(sM[1], 10) : -1;

            let val = '';
            if (cellType === 'inlineStr') {
                const tParts = [];
                const tRx = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
                let tm;
                while ((tm = tRx.exec(inner)) !== null) tParts.push(decodeXmlEntities(tm[1]));
                val = tParts.join('');
            } else {
                const vM = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i);
                const rawV = vM ? decodeXmlEntities(vM[1]) : '';
                if (cellType === 's') {
                    const si = parseInt(rawV, 10);
                    val = Number.isFinite(si) && sharedStrings[si] !== undefined ? sharedStrings[si] : rawV;
                } else if (cellType === 'b') {
                    val = rawV === '1' ? 'TRUE' : 'FALSE';
                } else if (cellType === 'str' || cellType === 'e') {
                    val = rawV;
                } else if (rawV !== '' && styleIdx >= 0 && dateStyleIndices.has(styleIdx)) {
                    val = excelSerialToIso(rawV);
                } else {
                    val = rawV;
                }
            }

            if (val !== '') {
                if (!rowMap.has(rowIdx)) rowMap.set(rowIdx, new Map());
                rowMap.get(rowIdx).set(colIdx, val);
                if (rowIdx > maxRowIdx) maxRowIdx = rowIdx;
                if (colIdx > maxColIdx) maxColIdx = colIdx;
            }
        }
    }

    const totalRows = maxRowIdx + 1;
    const totalCols = maxColIdx + 1;
    if (totalRows <= 0 || totalCols <= 0) {
        return { totalRows: 0, totalCols: 0, markdown: '(empty sheet)' };
    }

    const rStart = rangeFilter ? Math.max(0, rangeFilter.minRow) : 0;
    const rEnd = rangeFilter ? Math.min(maxRowIdx, rangeFilter.maxRow) : Math.min(maxRowIdx, rStart + maxRows - 1);
    const cStart = rangeFilter ? Math.max(0, rangeFilter.minCol) : 0;
    const cEnd = rangeFilter ? Math.min(maxColIdx, rangeFilter.maxCol) : Math.min(maxColIdx, cStart + maxCols - 1);

    const effectiveREnd = Math.min(rEnd, rStart + maxRows - 1);
    const effectiveCEnd = Math.min(cEnd, cStart + maxCols - 1);

    const colIndices = [];
    for (let c = cStart; c <= effectiveCEnd; c++) colIndices.push(c);

    const renderedRows = [];
    for (let r = rStart; r <= effectiveREnd; r++) {
        const cols = rowMap.get(r);
        renderedRows.push(colIndices.map(c => escapeMdCell(cols ? (cols.get(c) ?? '') : '')));
    }

    const mdLines = [];
    if (renderedRows.length > 0) {
        mdLines.push('| ' + renderedRows[0].join(' | ') + ' |');
        mdLines.push('| ' + colIndices.map(() => '---').join(' | ') + ' |');
        for (let i = 1; i < renderedRows.length; i++) {
            mdLines.push('| ' + renderedRows[i].join(' | ') + ' |');
        }
    }
    const extraRows = totalRows - (effectiveREnd + 1);
    const extraCols = totalCols - (effectiveCEnd + 1);
    if (extraRows > 0 || extraCols > 0) {
        const parts = [];
        if (extraRows > 0) parts.push(`+${extraRows} more rows`);
        if (extraCols > 0) parts.push(`+${extraCols} more cols`);
        mdLines.push(`[${parts.join(', ')}; pass sheet/range e.g. "A1:F50" to inspect more]`);
    }

    return { totalRows, totalCols, markdown: mdLines.join('\n') };
}

function extractXlsxFromBuffer(buf, { sheet = '', range = '', maxRows = 100, maxCols = 30 } = {}) {
    const cd = parseCentralDirectory(buf);
    if (!cd.ok) return cd;

    const wbRes = readEntry(buf, 'xl/workbook.xml', cd);
    if (!wbRes.ok) return { ok: false, code: 'BINARY_FILE', message: 'Invalid XLSX: missing xl/workbook.xml' };

    const relsRes = readEntry(buf, 'xl/_rels/workbook.xml.rels', cd);
    const ssRes = readEntry(buf, 'xl/sharedStrings.xml', cd);
    const stRes = readEntry(buf, 'xl/styles.xml', cd);

    const sharedStrings = ssRes.ok ? parseSharedStrings(ssRes.buffer.toString('utf8')) : [];
    const dateStyles = stRes.ok ? parseDateStyleIndices(stRes.buffer.toString('utf8')) : new Set();
    const sheets = parseWorkbookSheets(
        wbRes.buffer.toString('utf8'),
        relsRes.ok ? relsRes.buffer.toString('utf8') : ''
    );

    if (sheets.length === 0) {
        return { ok: false, code: 'BINARY_FILE', message: 'No worksheets found in XLSX.' };
    }

    const wantedSheet = String(sheet || '').trim().toLowerCase();
    const selected = wantedSheet
        ? sheets.filter(s => s.name.toLowerCase() === wantedSheet)
        : sheets;

    if (wantedSheet && selected.length === 0) {
        return {
            ok: false,
            code: 'NO_MATCH',
            message: `Sheet "${sheet}" not found. Available sheets: ${sheets.map(s => s.name).join(', ')}`,
            hint: `Call read_file with sheet set to one of: ${sheets.map(s => s.name).join(', ')}`,
        };
    }

    const rangeFilter = parseRangeFilter(range);
    const sections = [];
    for (const sh of selected) {
        const entry = readEntry(buf, sh.target, cd);
        if (!entry.ok) continue;
        const parsed = parseWorksheetXml(entry.buffer.toString('utf8'), sharedStrings, dateStyles, {
            rangeFilter,
            maxRows,
            maxCols,
        });
        sections.push(`## Sheet: ${sh.name} (rows=${parsed.totalRows}, cols=${parsed.totalCols})\n${parsed.markdown}`);
    }

    return {
        ok: true,
        sheets: sheets.map(s => s.name),
        text: sections.join('\n\n'),
    };
}

function extractXlsx(filePath, opts = {}) {
    try {
        const buf = fs.readFileSync(filePath);
        return extractXlsxFromBuffer(buf, opts);
    } catch (err) {
        return { ok: false, code: 'BINARY_FILE', message: `Error reading XLSX: ${err.message}` };
    }
}

module.exports = {
    extractXlsx,
    extractXlsxFromBuffer,
    colLettersToIndex,
    excelSerialToIso,
};
