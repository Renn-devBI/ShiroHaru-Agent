const fs = require('fs');
const { parseCentralDirectory, readEntry, decodeXmlEntities } = require('./zip');

function extractDocxFromBuffer(buf) {
    const cd = parseCentralDirectory(buf);
    if (!cd.ok) return cd;
    const docEntry = readEntry(buf, 'word/document.xml', cd);
    if (!docEntry.ok) return docEntry;

    const xml = docEntry.buffer.toString('utf8');
    const text = decodeXmlEntities(
        xml
            .replace(/<\/w:p>/g, '\n')
            .replace(/<\/w:tr>/g, '\n')
            .replace(/<\/w:tc>/g, '\t')
            .replace(/<w:br[^>]*\/>/g, '\n')
            .replace(/<w:tab[^>]*\/>/g, '\t')
            .replace(/<[^>]+>/g, '')
    )
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return { ok: true, text };
}

function extractDocx(filePath) {
    try {
        const buf = fs.readFileSync(filePath);
        return extractDocxFromBuffer(buf);
    } catch (err) {
        return { ok: false, code: 'BINARY_FILE', message: `Error reading DOCX: ${err.message}` };
    }
}

module.exports = {
    extractDocx,
    extractDocxFromBuffer,
};
