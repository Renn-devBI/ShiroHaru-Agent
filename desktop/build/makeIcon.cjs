// Generates a clean minimalist 256x256 RGBA .ico icon for ShiroHaru.exe using pure Node zlib
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createPng256() {
    const size = 256;
    const raw = Buffer.alloc(size * (1 + size * 4));
    const cx = size / 2;
    const cy = size / 2;

    for (let y = 0; y < size; y++) {
        const rowStart = y * (1 + size * 4);
        raw[rowStart] = 0; // filter type 0
        for (let x = 0; x < size; x++) {
            const px = rowStart + 1 + x * 4;
            // Rounded square SDF
            const rx = Math.abs(x - cx) - 96;
            const ry = Math.abs(y - cy) - 96;
            const dOut = Math.hypot(Math.max(rx, 0), Math.max(ry, 0)) + Math.min(Math.max(rx, ry), 0) - 24;
            if (dOut > 0) {
                raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
                continue;
            }
            const alpha = dOut > -1.5 ? Math.round((-dOut / 1.5) * 255) : 255;

            // Minimalist dark slate background (#13161d) with crisp border
            let r = 19, g = 22, b = 29;
            if (dOut > -5) {
                r = 64; g = 72; b = 96;
            }

            // Geometric stylized 'S' monogram in center (#e2e8f0 + accent #818cf8)
            const nx = (x - cx) / 56;
            const ny = (y - cy) / 68;
            const inTopBar = ny >= -0.82 && ny <= -0.52 && nx >= -0.62 && nx <= 0.62;
            const inMidBar = ny >= -0.15 && ny <= 0.15 && nx >= -0.62 && nx <= 0.62;
            const inBotBar = ny >= 0.52 && ny <= 0.82 && nx >= -0.62 && nx <= 0.62;
            const inLeftStem = ny >= -0.82 && ny <= 0.15 && nx >= -0.62 && nx <= -0.32;
            const inRightStem = ny >= -0.15 && ny <= 0.82 && nx >= 0.32 && nx <= 0.62;

            if (inTopBar || inMidBar || inBotBar || inLeftStem || inRightStem) {
                r = 236; g = 238; b = 244;
                if (inTopBar || inLeftStem) {
                    r = 165; g = 180; b = 252; // subtle indigo-silver accent
                }
            }

            raw[px] = r;
            raw[px + 1] = g;
            raw[px + 2] = b;
            raw[px + 3] = alpha;
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;  // bit depth
    ihdr[9] = 6;  // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

const pngData = createPng256();
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // ICO type
icoHeader.writeUInt16LE(1, 4); // 1 image

const dirEntry = Buffer.alloc(16);
dirEntry[0] = 0; // 256px
dirEntry[1] = 0; // 256px
dirEntry[2] = 0;
dirEntry[3] = 0;
dirEntry.writeUInt16LE(1, 4);
dirEntry.writeUInt16LE(32, 6);
dirEntry.writeUInt32LE(pngData.length, 8);
dirEntry.writeUInt32LE(22, 12);

const icoOut = Buffer.concat([icoHeader, dirEntry, pngData]);
const outPath = path.join(__dirname, 'icon.ico');
fs.writeFileSync(outPath, icoOut);
console.log('Generated icon.ico:', outPath, icoOut.length, 'bytes');
