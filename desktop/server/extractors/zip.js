const zlib = require('zlib');

const MAX_ENTRY_UNCOMPRESSED = 50 * 1024 * 1024; // 50 MB
const MAX_TOTAL_UNCOMPRESSED = 200 * 1024 * 1024; // 200 MB
const MAX_COMPRESSION_RATIO = 200;

function decodeXmlEntities(str) {
    return String(str || '')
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
        .replace(/&apos;/g, "'");
}

function parseCentralDirectory(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 22) {
        return { ok: false, code: 'BINARY_FILE', message: 'Buffer is too small to be a valid ZIP archive.' };
    }
    let eocd = -1;
    const minOff = Math.max(0, buf.length - 65558);
    for (let i = buf.length - 22; i >= minOff; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd === -1) {
        return { ok: false, code: 'BINARY_FILE', message: 'ZIP End of Central Directory not found.' };
    }

    const totalEntries = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);

    if (totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
        return { ok: false, code: 'UNSUPPORTED_ZIP64', message: 'ZIP64 archives are not supported by the built-in extractor.' };
    }

    const entries = new Map();
    let pos = cdOffset;
    const cdEnd = Math.min(buf.length, cdOffset + cdSize);
    let totalUncompressed = 0;

    while (pos + 46 <= cdEnd) {
        if (buf.readUInt32LE(pos) !== 0x02014b50) break;
        const method = buf.readUInt16LE(pos + 10);
        const compSize = buf.readUInt32LE(pos + 20);
        const uncompSize = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localHdrOffset = buf.readUInt32LE(pos + 42);

        if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localHdrOffset === 0xFFFFFFFF) {
            return { ok: false, code: 'UNSUPPORTED_ZIP64', message: 'ZIP64 entry detected and not supported.' };
        }
        if (uncompSize > MAX_ENTRY_UNCOMPRESSED) {
            return { ok: false, code: 'TOO_LARGE', message: `ZIP entry exceeds 50 MB uncompressed limit (${uncompSize} bytes).` };
        }
        if (compSize > 0 && uncompSize > 0 && (uncompSize / compSize) > MAX_COMPRESSION_RATIO) {
            return { ok: false, code: 'TOO_LARGE', message: `Suspicious ZIP compression ratio (${Math.round(uncompSize / compSize)}:1) blocked.` };
        }
        totalUncompressed += uncompSize;
        if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
            return { ok: false, code: 'TOO_LARGE', message: 'ZIP total uncompressed size exceeds 200 MB safety limit.' };
        }

        const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
        entries.set(name, {
            name,
            method,
            compSize,
            uncompSize,
            localHdrOffset,
        });
        pos += 46 + nameLen + extraLen + commentLen;
    }

    return { ok: true, entries };
}

function listEntries(buf) {
    const parsed = parseCentralDirectory(buf);
    if (!parsed.ok) return parsed;
    return { ok: true, entries: Array.from(parsed.entries.keys()) };
}

function readEntry(buf, entryName, parsedCache = null) {
    const parsed = parsedCache || parseCentralDirectory(buf);
    if (!parsed.ok) return parsed;
    const meta = parsed.entries.get(entryName);
    if (!meta) return { ok: false, code: 'NO_MATCH', message: `Entry not found in archive: ${entryName}` };

    const off = meta.localHdrOffset;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
        return { ok: false, code: 'BINARY_FILE', message: `Invalid ZIP local file header for ${entryName}` };
    }
    const lNameLen = buf.readUInt16LE(off + 26);
    const lExtraLen = buf.readUInt16LE(off + 28);
    const dataStart = off + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + meta.compSize;
    if (dataEnd > buf.length) {
        return { ok: false, code: 'BINARY_FILE', message: `Truncated ZIP entry data for ${entryName}` };
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    try {
        let outBuf;
        if (meta.method === 0) {
            outBuf = Buffer.from(compressed);
        } else if (meta.method === 8) {
            outBuf = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED });
        } else {
            return { ok: false, code: 'BINARY_FILE', message: `Unsupported ZIP compression method ${meta.method}` };
        }
        if (meta.compSize > 0 && outBuf.length > 0 && (outBuf.length / meta.compSize) > MAX_COMPRESSION_RATIO) {
            return { ok: false, code: 'TOO_LARGE', message: 'ZIP bomb ratio exceeded after decompression.' };
        }
        return { ok: true, buffer: outBuf };
    } catch (err) {
        if (err && err.code === 'ERR_BUFFER_TOO_LARGE') {
            return { ok: false, code: 'TOO_LARGE', message: 'ZIP entry exceeded 50 MB uncompressed limit during inflate.' };
        }
        return { ok: false, code: 'BINARY_FILE', message: `Failed inflating ZIP entry ${entryName}: ${err.message}` };
    }
}

module.exports = {
    parseCentralDirectory,
    listEntries,
    readEntry,
    decodeXmlEntities,
    MAX_ENTRY_UNCOMPRESSED,
    MAX_TOTAL_UNCOMPRESSED,
    MAX_COMPRESSION_RATIO,
};
