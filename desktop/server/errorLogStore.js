const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ENTRIES = 200;

function sanitizeErrorText(val) {
    let s = String(val || '');
    s = s.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]');
    s = s.replace(/\b(?:AIza[0-9A-Za-z\-_]{20,}|sk-[A-Za-z0-9\-_]{16,}|shiro-sk-[A-Za-z0-9\-_]{8,})\b/g, '[REDACTED]');
    if (s.length > 2000) s = s.slice(0, 2000) + '...';
    return s;
}

function createErrorLogStore({ dataDir }) {
    const filePath = path.join(dataDir, 'ai_error_logs.json');
    let cache = null;

    function load() {
        if (Array.isArray(cache)) return cache;
        try {
            if (fs.existsSync(filePath)) {
                const raw = fs.readFileSync(filePath, 'utf8');
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    cache = parsed.slice(-MAX_ENTRIES);
                    return cache;
                }
            }
        } catch (_) {}
        cache = [];
        return cache;
    }

    function save(items) {
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, JSON.stringify(items.slice(-MAX_ENTRIES), null, 2), 'utf8');
        } catch (_) {}
    }

    function record(entry = {}) {
        const items = load();
        const row = {
            id: `err_${crypto.randomBytes(4).toString('hex')}`,
            timestamp: entry.timestamp || new Date().toISOString(),
            model: String(entry.model || 'unknown').slice(0, 120),
            variant: String(entry.variant || '').slice(0, 120),
            tier: String(entry.tier || '').slice(0, 60),
            route: String(entry.route || '').slice(0, 60),
            code: String(entry.code || 'ERROR').slice(0, 80),
            status: Number.isFinite(Number(entry.status)) ? Number(entry.status) : null,
            message: sanitizeErrorText(entry.message || 'Unknown error'),
            step: entry.step !== undefined && entry.step !== null ? String(entry.step).slice(0, 40) : '',
            tool: String(entry.tool || '').slice(0, 80),
            duration_ms: Number.isFinite(Number(entry.duration_ms)) ? Math.round(Number(entry.duration_ms)) : null,
            session_id: String(entry.session_id || '').slice(0, 120),
        };
        items.push(row);
        if (items.length > MAX_ENTRIES) {
            items.splice(0, items.length - MAX_ENTRIES);
        }
        cache = items;
        save(items);
        return row;
    }

    function list({ model = '', limit = 100 } = {}) {
        const items = load();
        const modelFilter = String(model || '').trim().toLowerCase();
        const filtered = modelFilter
            ? items.filter(x => String(x.model || '').toLowerCase().includes(modelFilter))
            : items;
        const max = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 100));
        return filtered.slice(-max).reverse();
    }

    function clear() {
        cache = [];
        save([]);
        return { ok: true, count: 0 };
    }

    function formatExportText({ model = '' } = {}) {
        const rows = list({ model, limit: MAX_ENTRIES });
        if (rows.length === 0) {
            return 'ShiroHaru AI Error Log\n(Kosong — belum ada error tercatat)\n';
        }
        const header = [
            '========================================',
            'ShiroHaru AI Error Log Export',
            `Exported: ${new Date().toISOString()}`,
            `Total Entries: ${rows.length}`,
            '========================================',
            '',
        ];
        const lines = rows.map(r => {
            const meta = [
                r.timestamp,
                `model=${r.model}${r.variant ? ` (${r.variant})` : ''}`,
                r.tier ? `tier=${r.tier}` : '',
                r.route ? `route=${r.route}` : '',
                `code=${r.code}`,
                r.status !== null ? `http=${r.status}` : '',
                r.tool ? `tool=${r.tool}` : '',
                r.step ? `step=${r.step}` : '',
                r.duration_ms !== null ? `duration=${r.duration_ms}ms` : '',
            ].filter(Boolean).join(' | ');
            return `[${meta}]\n  ${r.message}\n`;
        });
        return header.concat(lines).join('\n');
    }

    return {
        filePath,
        record,
        list,
        clear,
        formatExportText,
    };
}

module.exports = {
    createErrorLogStore,
    sanitizeErrorText,
};
