const path = require('path');
const { extractDocx, extractDocxFromBuffer } = require('./docx');
const { extractXlsx, extractXlsxFromBuffer } = require('./xlsx');
const { extractPptx, extractPptxFromBuffer } = require('./pptx');
const { extractPdf, extractPdfFromBuffer } = require('./pdf');
const { extractCsvPreview, extractJsonPreview } = require('./tabular');
const { listEntries, readEntry, parseCentralDirectory, decodeXmlEntities } = require('./zip');

const DOCUMENT_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.pdf']);
const TABULAR_EXTS = new Set(['.csv', '.tsv', '.json', '.jsonl']);

function isDocumentExt(ext) {
    return DOCUMENT_EXTS.has(String(ext || '').toLowerCase());
}

function isTabularExt(ext) {
    return TABULAR_EXTS.has(String(ext || '').toLowerCase());
}

function extractDocument(filePath, opts = {}) {
    const ext = path.extname(String(filePath || '')).toLowerCase();
    if (ext === '.docx') return extractDocx(filePath);
    if (ext === '.xlsx') return extractXlsx(filePath, opts);
    if (ext === '.pptx') return extractPptx(filePath);
    if (ext === '.pdf') return extractPdf(filePath, opts);
    if (ext === '.csv' || ext === '.tsv') return extractCsvPreview(filePath, ext);
    if (ext === '.json' || ext === '.jsonl') return extractJsonPreview(filePath, ext);
    return {
        ok: false,
        code: 'BINARY_FILE',
        message: `Unsupported document extension: ${ext || '(none)'}`,
        hint: 'Supported document extractors: .pdf, .docx, .xlsx, .pptx, .csv, .tsv, .json, .jsonl.',
    };
}

module.exports = {
    extractDocument,
    isDocumentExt,
    isTabularExt,
    extractDocx,
    extractDocxFromBuffer,
    extractXlsx,
    extractXlsxFromBuffer,
    extractPptx,
    extractPptxFromBuffer,
    extractPdf,
    extractPdfFromBuffer,
    extractCsvPreview,
    extractJsonPreview,
    listEntries,
    readEntry,
    parseCentralDirectory,
    decodeXmlEntities,
};
