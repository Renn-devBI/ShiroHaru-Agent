const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const ROOT = path.resolve(__dirname, '..', '..');
const LIGHT_SVG = path.join(ROOT, 'files', 'shiroharu-agent-icon-light.svg');
const DARK_SVG = path.join(ROOT, 'files', 'shiroharu-agent-icon-dark.svg');
const OUT_DIR = __dirname;

function renderSvgPng(svgPath, size) {
    const svgData = fs.readFileSync(svgPath, 'utf8');
    const resvg = new Resvg(svgData, {
        fitTo: { mode: 'width', value: size },
        background: 'rgba(0,0,0,0)',
    });
    return resvg.render().asPng();
}

function createIcoFromPngBuffers(frames) {
    const count = frames.length;
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2); // ICON
    header.writeUInt16LE(count, 4);

    const dirEntries = [];
    let offset = 6 + count * 16;

    for (const { size, png } of frames) {
        const entry = Buffer.alloc(16);
        entry.writeUInt8(size >= 256 ? 0 : size, 0);
        entry.writeUInt8(size >= 256 ? 0 : size, 1);
        entry.writeUInt8(0, 2);
        entry.writeUInt8(0, 3);
        entry.writeUInt16LE(1, 4);
        entry.writeUInt16LE(32, 6);
        entry.writeUInt32LE(png.length, 8);
        entry.writeUInt32LE(offset, 12);
        dirEntries.push(entry);
        offset += png.length;
    }

    return Buffer.concat([header, ...dirEntries, ...frames.map(f => f.png)]);
}

function main() {
    if (!fs.existsSync(LIGHT_SVG)) throw new Error('Missing ' + LIGHT_SVG);
    if (!fs.existsSync(DARK_SVG)) throw new Error('Missing ' + DARK_SVG);

    // Light icon is the default desktop / Windows icon per design spec
    const sizes = [256, 128, 64, 48, 32, 16];
    const frames = sizes.map(size => ({
        size,
        png: renderSvgPng(LIGHT_SVG, size),
    }));

    const icoBuf = createIcoFromPngBuffers(frames);
    fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), icoBuf);
    fs.writeFileSync(path.join(OUT_DIR, 'icon-light.png'), frames[0].png);

    const darkPng = renderSvgPng(DARK_SVG, 256);
    fs.writeFileSync(path.join(OUT_DIR, 'icon-dark.png'), darkPng);

    console.log('Generated official icons:', {
        ico: icoBuf.length,
        lightPng: frames[0].png.length,
        darkPng: darkPng.length,
    });
}

main();
