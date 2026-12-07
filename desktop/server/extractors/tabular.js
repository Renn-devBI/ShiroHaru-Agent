const fs = require('fs');

const MAX_FULL_READ_BYTES = 50 * 1024 * 1024;
const SAMPLE_READ_BYTES = 2 * 1024 * 1024;

function parseCsvLine(line, delim) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                cur += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === delim) {
            cells.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    cells.push(cur.trim());
    return cells;
}

function sniffDelimiter(firstLine, ext) {
    if (ext === '.tsv') return '\t';
    const counts = [
        { d: ',', n: (firstLine.match(/,/g) || []).length },
        { d: ';', n: (firstLine.match(/;/g) || []).length },
        { d: '\t', n: (firstLine.match(/\t/g) || []).length },
    ].sort((a, b) => b.n - a.n);
    return counts[0].n > 0 ? counts[0].d : ',';
}

function extractCsvPreview(filePath, ext = '.csv') {
    const st = fs.statSync(filePath);
    let raw = '';
    let sampled = false;
    if (st.size > MAX_FULL_READ_BYTES) {
        const fd = fs.openSync(filePath, 'r');
        try {
            const buf = Buffer.allocUnsafe(SAMPLE_READ_BYTES);
            const n = fs.readSync(fd, buf, 0, SAMPLE_READ_BYTES, 0);
            raw = buf.subarray(0, n).toString('utf8');
            sampled = true;
        } finally {
            fs.closeSync(fd);
        }
    } else {
        raw = fs.readFileSync(filePath, 'utf8');
    }

    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (lines.length === 0) return { ok: true, isPreview: false, text: '(empty tabular file)' };

    // Small CSV (<= 500 rows): let regular read_file return verbatim lines
    if (!sampled && lines.length <= 500) {
        return { ok: true, isPreview: false, text: raw };
    }

    const delim = sniffDelimiter(lines[0], ext);
    const headers = parseCsvLine(lines[0], delim);
    const dataRows = lines.slice(1);
    const totalRows = dataRows.length;

    const colStats = headers.map((h) => ({
        name: h || '(unnamed)',
        nulls: 0,
        numCount: 0,
        nonNull: 0,
        min: Infinity,
        max: -Infinity,
        freq: new Map(),
    }));

    const statCap = Math.min(dataRows.length, 20000);
    for (let i = 0; i < statCap; i++) {
        const vals = parseCsvLine(dataRows[i], delim);
        for (let c = 0; c < colStats.length; c++) {
            const s = colStats[c];
            const v = vals[c] ?? '';
            if (!v || v.toLowerCase() === 'null' || v.toLowerCase() === 'na') {
                s.nulls++;
                continue;
            }
            s.nonNull++;
            const num = Number(v);
            if (Number.isFinite(num) && v !== '') {
                s.numCount++;
                if (num < s.min) s.min = num;
                if (num > s.max) s.max = num;
            }
            if (s.freq.size < 200) {
                s.freq.set(v, (s.freq.get(v) || 0) + 1);
            }
        }
    }

    const colSummaryLines = colStats.map((s) => {
        const isNum = s.nonNull > 0 && (s.numCount / s.nonNull) >= 0.9;
        if (isNum) {
            return `- ${s.name}: number (nulls=${s.nulls}, min=${s.min}, max=${s.max})`;
        }
        const top3 = Array.from(s.freq.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([k, cnt]) => `${k}(${cnt})`)
            .join(', ');
        return `- ${s.name}: string (nulls=${s.nulls}, top=${top3 || 'n/a'})`;
    });

    const mdRow = (arr) => '| ' + arr.slice(0, 20).map(v => String(v ?? '').replace(/\|/g, '\\|').slice(0, 60)).join(' | ') + ' |';
    const first10 = dataRows.slice(0, 10).map(l => mdRow(parseCsvLine(l, delim)));
    const last5 = dataRows.slice(-5).map(l => mdRow(parseCsvLine(l, delim)));

    const out = [
        `Tabular Preview (${sampled ? `sampled first ${totalRows} rows of ${st.size} bytes` : `${totalRows} data rows`}, ${headers.length} columns, delimiter=${JSON.stringify(delim)})`,
        '',
        '### Columns & Stats',
        ...colSummaryLines,
        '',
        '### First 10 Rows',
        mdRow(headers),
        '| ' + headers.slice(0, 20).map(() => '---').join(' | ') + ' |',
        ...first10,
        '',
        '### Last 5 Rows',
        ...last5,
    ].join('\n');

    return { ok: true, isPreview: true, totalRows, columns: headers.length, text: out };
}

function summarizeJsonShape(val, depth = 0) {
    if (val === null) return 'null';
    if (Array.isArray(val)) {
        if (val.length === 0) return 'array[0]';
        return `array[${val.length}] of ${depth < 2 ? summarizeJsonShape(val[0], depth + 1) : typeof val[0]}`;
    }
    if (typeof val === 'object') {
        const keys = Object.keys(val);
        if (depth >= 2) return `object{${keys.length} keys}`;
        const sample = keys.slice(0, 12).map(k => `${k}: ${summarizeJsonShape(val[k], depth + 1)}`).join(', ');
        return `{ ${sample}${keys.length > 12 ? `, ...(+${keys.length - 12})` : ''} }`;
    }
    return typeof val;
}

function extractJsonPreview(filePath, ext = '.json') {
    const st = fs.statSync(filePath);
    if (ext === '.jsonl') {
        if (st.size <= 32768) {
            return { ok: true, isPreview: false, text: fs.readFileSync(filePath, 'utf8') };
        }
        const fd = fs.openSync(filePath, 'r');
        let raw = '';
        try {
            const buf = Buffer.allocUnsafe(Math.min(st.size, 262144));
            const n = fs.readSync(fd, buf, 0, buf.length, 0);
            raw = buf.subarray(0, n).toString('utf8');
        } finally {
            fs.closeSync(fd);
        }
        const lines = raw.split(/\r?\n/).filter(l => l.trim());
        let firstShape = 'unknown';
        try { firstShape = summarizeJsonShape(JSON.parse(lines[0])); } catch (_) {}
        return {
            ok: true,
            isPreview: true,
            text: `JSONL Preview (${st.size} bytes, ${lines.length}+ lines)\nRecord shape: ${firstShape}\n\nFirst 5 records:\n${lines.slice(0, 5).join('\n').slice(0, 4000)}`,
        };
    }

    if (st.size <= 32768) {
        return { ok: true, isPreview: false, text: fs.readFileSync(filePath, 'utf8') };
    }
    if (st.size > MAX_FULL_READ_BYTES) {
        return {
            ok: true,
            isPreview: true,
            text: `Large JSON file (${st.size} bytes > 50 MB). Use read_file with explicit start_line/end_line or grep_search.`,
        };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    try {
        const parsed = JSON.parse(raw);
        const shape = summarizeJsonShape(parsed, 0);
        const sample = JSON.stringify(parsed, null, 2).slice(0, 4000);
        return {
            ok: true,
            isPreview: true,
            text: `JSON Shape Summary (${st.size} bytes):\n${shape}\n\nTruncated Sample:\n${sample}`,
        };
    } catch (_) {
        return { ok: true, isPreview: false, text: raw };
    }
}

module.exports = {
    extractCsvPreview,
    extractJsonPreview,
};
