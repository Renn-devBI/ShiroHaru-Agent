const fs = require('fs');
const path = require('path');
const os = require('os');
const { estimateTokensFromText } = require('./tokenEstimate');

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB rotation cap

function formatDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function createTelemetry({ userDataDir = '', enabled = true } = {}) {
    const baseDir = path.resolve(userDataDir || path.join(os.homedir(), '.shiroharu'));
    const telemetryDir = path.join(baseDir, 'telemetry');

    // Per-session in-memory counters for task summary aggregation
    const sessionStats = new Map();

    function getSessionBucket(sessionId) {
        const sid = String(sessionId || 'default');
        if (!sessionStats.has(sid)) {
            sessionStats.set(sid, {
                sessionId: sid,
                startedAt: Date.now(),
                total_tokens: 0,
                prompt_tokens: 0,
                schema_tokens: 0,
                completion_tokens: 0,
                tool_calls: 0,
                rereads: 0,
                cache_hits: 0,
                edit_attempts: 0,
                edit_retries: 0,
                schema_fallbacks: 0,
                seenReads: new Map(), // path|range -> count since last edit
                failedEdits: new Set(), // paths that failed edit before succeeding
            });
        }
        return sessionStats.get(sid);
    }

    function getActiveLogPath() {
        const key = formatDateKey();
        const primary = path.join(telemetryDir, `${key}.jsonl`);
        try {
            if (fs.existsSync(primary)) {
                const st = fs.statSync(primary);
                if (st.size >= MAX_FILE_BYTES) {
                    const rotated = path.join(telemetryDir, `${key}.${Date.now()}.jsonl`);
                    fs.renameSync(primary, rotated);
                }
            }
        } catch (_) {}
        return primary;
    }

    function appendRecord(record) {
        if (!enabled) return;
        try {
            fs.mkdirSync(telemetryDir, { recursive: true });
            const filePath = getActiveLogPath();
            const line = JSON.stringify({
                ts: new Date().toISOString(),
                ...record,
            }) + '\n';
            fs.appendFileSync(filePath, line, 'utf8');
        } catch (_) {}
    }

    function logLlmRequest({
        sessionId = 'default',
        turn = 1,
        promptTokensEst = 0,
        toolSchemaTokensEst = 0,
        historyTokensEst = 0,
        completionTokensEst = 0,
        providerPromptTokens = null,
        providerCompletionTokens = null,
        activeProfiles = [],
    } = {}) {
        const b = getSessionBucket(sessionId);
        const pTok = Math.max(0, Number(promptTokensEst) || 0);
        const sTok = Math.max(0, Number(toolSchemaTokensEst) || 0);
        const hTok = Math.max(0, Number(historyTokensEst) || 0);
        const cTok = Math.max(0, Number(completionTokensEst) || 0);
        b.prompt_tokens += pTok;
        b.schema_tokens += sTok;
        b.completion_tokens += cTok;
        b.total_tokens += pTok + sTok + cTok;

        appendRecord({
            event: 'llm_request',
            sessionId: String(sessionId || 'default'),
            turn: Number(turn) || 1,
            promptTokensEst: pTok,
            toolSchemaTokensEst: sTok,
            historyTokensEst: hTok,
            completionTokensEst: cTok,
            providerPromptTokens: Number.isFinite(Number(providerPromptTokens)) ? Number(providerPromptTokens) : undefined,
            providerCompletionTokens: Number.isFinite(Number(providerCompletionTokens)) ? Number(providerCompletionTokens) : undefined,
            activeProfiles: Array.isArray(activeProfiles) ? activeProfiles : undefined,
        });
    }

    function logToolCall({
        sessionId = 'default',
        tool = '',
        argsBytes = 0,
        resultChars = 0,
        resultTokensEst = null,
        durationMs = 0,
        ok = true,
        errorCode = null,
        cacheHit = false,
        schemaFallback = false,
        readKey = '',
        editedPath = '',
    } = {}) {
        const b = getSessionBucket(sessionId);
        b.tool_calls++;
        if (cacheHit) b.cache_hits++;
        if (schemaFallback) b.schema_fallbacks++;

        if (tool === 'read_file' && readKey) {
            const prev = b.seenReads.get(readKey) || 0;
            if (prev >= 1) b.rereads++;
            b.seenReads.set(readKey, prev + 1);
        }
        if ((tool === 'edit_file' || tool === 'write_file') && editedPath) {
            const normEdit = String(editedPath).toLowerCase();
            for (const k of Array.from(b.seenReads.keys())) {
                if (k.toLowerCase().startsWith(normEdit + '|')) {
                    b.seenReads.delete(k);
                }
            }
        }
        if (tool === 'edit_file') {
            b.edit_attempts++;
            const normEdit = String(editedPath || '').toLowerCase();
            if (!ok) {
                b.failedEdits.add(normEdit);
                b.edit_retries++;
            } else if (b.failedEdits.has(normEdit)) {
                b.failedEdits.delete(normEdit);
            }
        }

        const rChars = Math.max(0, Number(resultChars) || 0);
        const rTok = resultTokensEst !== null && resultTokensEst !== undefined
            ? Math.max(0, Number(resultTokensEst) || 0)
            : Math.ceil(rChars / 4);

        appendRecord({
            event: 'tool_call',
            sessionId: String(sessionId || 'default'),
            tool: String(tool || ''),
            argsBytes: Math.max(0, Number(argsBytes) || 0),
            resultChars: rChars,
            resultTokensEst: rTok,
            durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
            ok: Boolean(ok),
            errorCode: errorCode ? String(errorCode) : null,
            cacheHit: Boolean(cacheHit),
            schemaFallback: Boolean(schemaFallback),
        });
    }

    function logSchemaFallback(sessionId, toolName, profileName) {
        const b = getSessionBucket(sessionId);
        b.schema_fallbacks++;
        appendRecord({
            event: 'schema_fallback',
            sessionId: String(sessionId || 'default'),
            tool: String(toolName || ''),
            profile: String(profileName || ''),
        });
    }

    function finalizeSession(sessionId, { reset = false } = {}) {
        const sid = String(sessionId || 'default');
        const b = sessionStats.get(sid);
        if (!b) return null;
        const summary = {
            event: 'task_summary',
            sessionId: sid,
            durationMs: Math.max(0, Date.now() - b.startedAt),
            total_tokens: b.total_tokens,
            prompt_tokens: b.prompt_tokens,
            schema_tokens: b.schema_tokens,
            completion_tokens: b.completion_tokens,
            tool_calls: b.tool_calls,
            rereads: b.rereads,
            cache_hits: b.cache_hits,
            edit_attempts: b.edit_attempts,
            edit_retries: b.edit_retries,
            schema_fallbacks: b.schema_fallbacks,
        };
        appendRecord(summary);
        if (reset) sessionStats.delete(sid);
        return summary;
    }

    function getTelemetryDir() {
        return telemetryDir;
    }

    return {
        logLlmRequest,
        logToolCall,
        logSchemaFallback,
        finalizeSession,
        getTelemetryDir,
        estimateTokensFromText,
    };
}

function summarizeTelemetryDir(telemetryDir) {
    const stats = {
        files: 0,
        records: 0,
        llm_requests: 0,
        total_prompt_tokens: 0,
        total_schema_tokens: 0,
        total_completion_tokens: 0,
        tool_calls: 0,
        tool_errors: 0,
        cache_hits: 0,
        schema_fallbacks: 0,
        task_summaries: 0,
        total_rereads: 0,
        total_edit_retries: 0,
        by_tool: {},
    };
    if (!telemetryDir || !fs.existsSync(telemetryDir)) return stats;

    const files = fs.readdirSync(telemetryDir).filter(f => f.endsWith('.jsonl')).sort();
    stats.files = files.length;

    for (const f of files) {
        let raw = '';
        try { raw = fs.readFileSync(path.join(telemetryDir, f), 'utf8'); } catch (_) { continue; }
        for (const line of raw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            let rec;
            try { rec = JSON.parse(line); } catch (_) { continue; }
            stats.records++;
            if (rec.event === 'llm_request') {
                stats.llm_requests++;
                stats.total_prompt_tokens += Number(rec.promptTokensEst || 0);
                stats.total_schema_tokens += Number(rec.toolSchemaTokensEst || 0);
                stats.total_completion_tokens += Number(rec.completionTokensEst || 0);
            } else if (rec.event === 'tool_call') {
                stats.tool_calls++;
                if (!rec.ok) stats.tool_errors++;
                if (rec.cacheHit) stats.cache_hits++;
                if (rec.schemaFallback) stats.schema_fallbacks++;
                const t = rec.tool || 'unknown';
                if (!stats.by_tool[t]) {
                    stats.by_tool[t] = { calls: 0, errors: 0, result_tokens: 0, avg_ms: 0, total_ms: 0 };
                }
                const bt = stats.by_tool[t];
                bt.calls++;
                if (!rec.ok) bt.errors++;
                bt.result_tokens += Number(rec.resultTokensEst || 0);
                bt.total_ms += Number(rec.durationMs || 0);
                bt.avg_ms = Math.round(bt.total_ms / bt.calls);
            } else if (rec.event === 'schema_fallback') {
                stats.schema_fallbacks++;
            } else if (rec.event === 'task_summary') {
                stats.task_summaries++;
                stats.total_rereads += Number(rec.rereads || 0);
                stats.total_edit_retries += Number(rec.edit_retries || 0);
            }
        }
    }
    return stats;
}

module.exports = {
    createTelemetry,
    summarizeTelemetryDir,
    MAX_FILE_BYTES,
};
