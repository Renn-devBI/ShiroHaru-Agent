const path = require('path');
const os = require('os');
const fs = require('fs');
const { summarizeTelemetryDir } = require('../server/telemetry');

function resolveDefaultTelemetryDir() {
    const explicit = process.argv[2] || process.env.SHIROHARU_TELEMETRY_DIR;
    if (explicit) return path.resolve(explicit);
    const candidates = [
        path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ShiroHaru', 'telemetry'),
        path.join(os.homedir(), '.shiroharu', 'telemetry'),
    ];
    for (const c of candidates) {
        if (fs.existsSync(c)) return c;
    }
    return candidates[0];
}

const dir = resolveDefaultTelemetryDir();
const summary = summarizeTelemetryDir(dir);
console.log(JSON.stringify({ telemetryDir: dir, ...summary }, null, 2));
