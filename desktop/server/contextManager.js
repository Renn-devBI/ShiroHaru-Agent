const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function estimateTokensFromText(text) {
    if (!text) return 0;
    return Math.ceil(String(text).length / 4);
}

function estimateMessageTokens(msg) {
    if (!msg) return 0;
    let chars = 16; // role/framing overhead
    if (typeof msg.content === 'string') {
        chars += msg.content.length;
    } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
            if (!p) continue;
            if (p.type === 'text' && p.text) chars += String(p.text).length;
            else if (p.type === 'image' || p.type === 'image_url') chars += 2000;
            else chars += JSON.stringify(p).length;
        }
    }
    if (Array.isArray(msg.tool_calls)) {
        chars += JSON.stringify(msg.tool_calls).length;
    }
    if (msg.name) chars += String(msg.name).length;
    return Math.ceil(chars / 4);
}

function estimateTokens(messages = []) {
    let total = 0;
    for (const m of (Array.isArray(messages) ? messages : [])) {
        total += estimateMessageTokens(m);
    }
    return total;
}

function buildCompactFileSummary(content, maxLines = 12, maxChars = 700) {
    const raw = String(content || '');
    const lines = raw.split(/\r?\n/);
    const nonEmpty = lines.filter(l => l.trim().length > 0);
    const preview = nonEmpty.slice(0, maxLines).join('\n').slice(0, maxChars);
    return {
        lineCount: lines.length,
        summary: preview || '(empty file)',
    };
}

function computeFileHash(bufOrStr) {
    return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function createContextManager({ accountDir, sessionId }) {
    const safeSid = String(sessionId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_');
    const brainDir = accountDir ? path.join(accountDir, 'brain', safeSid) : '';
    const contextFile = brainDir ? path.join(brainDir, 'session_context.json') : '';
    const summaryMdFile = brainDir ? path.join(brainDir, 'summary.md') : '';

    let state = {
        schema_version: 1,
        session_id: safeSid,
        rollingSummary: '',
        timeline: [], // ordered sequence of user/assistant/tool/error turns
        fileCache: {}, // normalizedAbsPath -> { path, relPath, hash, mtimeMs, size, lineCount, summary, contentSnippet, rangesRead, readAt }
        completedSteps: [],
        updated_at: null,
    };

    function load() {
        if (!contextFile || !fs.existsSync(contextFile)) return state;
        try {
            const parsed = JSON.parse(fs.readFileSync(contextFile, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                state = {
                    ...state,
                    ...parsed,
                    timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
                    fileCache: parsed.fileCache && typeof parsed.fileCache === 'object' ? parsed.fileCache : {},
                    completedSteps: Array.isArray(parsed.completedSteps) ? parsed.completedSteps : [],
                };
            }
        } catch (_) {}
        return state;
    }

    function save() {
        if (!contextFile) return;
        try {
            fs.mkdirSync(brainDir, { recursive: true });
            state.updated_at = new Date().toISOString();
            const tmp = `${contextFile}.${crypto.randomBytes(3).toString('hex')}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
            fs.renameSync(tmp, contextFile);
            if (state.rollingSummary && summaryMdFile) {
                fs.writeFileSync(summaryMdFile, `# Session Context Summary\n\n${state.rollingSummary}\n`, 'utf8');
            }
        } catch (_) {}
    }

    load();

    function normalizeKey(absPath) {
        const p = path.resolve(String(absPath || ''));
        return process.platform === 'win32' ? p.toLowerCase() : p;
    }

    function coversRange(ranges = [], start, end) {
        if (!Array.isArray(ranges) || ranges.length === 0) return false;
        const s = Number(start) || 1;
        const e = Number(end) || Number.MAX_SAFE_INTEGER;
        return ranges.some(r => (Number(r.start) || 1) <= s && (Number(r.end) || Number.MAX_SAFE_INTEGER) >= e);
    }

    /**
     * Checks whether a file read can reuse the cached content/summary without re-reading disk.
     * Re-reads ONLY if file changed on disk (mtimeMs/size/sha256) or requested range wasn't covered or forceReread=true.
     */
    function lookupFile(absPath, startLine = 1, endLine = null, { forceReread = false } = {}) {
        const key = normalizeKey(absPath);
        const cached = state.fileCache[key];
        let stat;
        try {
            stat = fs.statSync(absPath);
        } catch (_) {
            if (cached) {
                delete state.fileCache[key];
                save();
            }
            return { hit: false, exists: false };
        }

        if (!forceReread && cached && cached.size === stat.size && Math.abs((cached.mtimeMs || 0) - stat.mtimeMs) < 1) {
            if (coversRange(cached.rangesRead, startLine, endLine || cached.lineCount)) {
                return { hit: true, exists: true, entry: cached };
            }
        }

        // Fallback hash check if mtime changed (e.g. touch) but content identical
        let buf;
        try {
            buf = fs.readFileSync(absPath);
        } catch (_) {
            return { hit: false, exists: false };
        }
        const hash = computeFileHash(buf);
        if (!forceReread && cached && cached.hash === hash && coversRange(cached.rangesRead, startLine, endLine || cached.lineCount)) {
            cached.mtimeMs = stat.mtimeMs;
            cached.size = stat.size;
            save();
            return { hit: true, exists: true, entry: cached };
        }

        return {
            hit: false,
            exists: true,
            hash,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            rawBuffer: buf,
        };
    }

    function recordFileRead(absPath, { relPath = '', hash = '', mtimeMs = 0, size = 0, content = '', startLine = 1, endLine = null } = {}) {
        const key = normalizeKey(absPath);
        const { lineCount, summary } = buildCompactFileSummary(content);
        const effEnd = endLine ? Math.min(lineCount, Number(endLine)) : lineCount;
        const prev = state.fileCache[key];
        const prevSameHash = prev && prev.hash === hash;
        const ranges = prevSameHash && Array.isArray(prev.rangesRead) ? [...prev.rangesRead] : [];
        ranges.push({ start: Number(startLine) || 1, end: effEnd || lineCount });

        state.fileCache[key] = {
            path: path.resolve(absPath),
            relPath: relPath || path.basename(absPath),
            hash: hash || computeFileHash(content),
            mtimeMs,
            size,
            lineCount,
            summary,
            contentSnippet: String(content || '').slice(0, 12000),
            rangesRead: ranges.slice(-12),
            readAt: Date.now(),
        };
        save();
        return state.fileCache[key];
    }

    function invalidateFile(absPath) {
        if (!absPath) return;
        const key = normalizeKey(absPath);
        if (state.fileCache[key]) {
            delete state.fileCache[key];
            save();
        }
    }

    function appendTimelineEvent(entry) {
        if (!entry || typeof entry !== 'object') return;
        const seq = (state.timeline[state.timeline.length - 1]?.seq || 0) + 1;
        state.timeline.push({
            seq,
            type: entry.type || 'event',
            timestamp: Date.now(),
            summary: String(entry.summary || '').slice(0, 600),
            toolName: entry.toolName || undefined,
            path: entry.path || undefined,
        });
        if (state.timeline.length > 160) {
            const overflow = state.timeline.splice(0, state.timeline.length - 120);
            const lines = overflow.map(o => `[#${o.seq} ${o.type}${o.toolName ? `:${o.toolName}` : ''}] ${o.summary}`).join('\n');
            state.rollingSummary = [state.rollingSummary, lines].filter(Boolean).join('\n').slice(-6000);
        }
        save();
    }

    function recordCompletedStep(stepText) {
        const clean = String(stepText || '').trim();
        if (!clean) return;
        state.completedSteps.push(clean.slice(0, 260));
        if (state.completedSteps.length > 80) {
            state.completedSteps = state.completedSteps.slice(-80);
        }
        save();
    }

    function buildContextPreamble() {
        const chunks = [];
        if (state.rollingSummary) {
            chunks.push(`[RINGKASAN KONTEKS SESI SEBELUMNYA]\n${state.rollingSummary.slice(-2800)}`);
        }
        const cachedFiles = Object.values(state.fileCache || {});
        if (cachedFiles.length > 0) {
            const topFiles = cachedFiles
                .sort((a, b) => (b.readAt || 0) - (a.readAt || 0))
                .slice(0, 15)
                .map(f => `- ${f.relPath || f.path} (${f.lineCount} lines, sha256:${String(f.hash || '').slice(0, 10)}) — ${String(f.summary || '').replace(/\s+/g, ' ').slice(0, 180)}`);
            chunks.push(
                `[FILE CACHE SESI — GUNAKAN ULANG TANPA MEMBACA ULANG KECUALI FILE BERUBAH]\n${topFiles.join('\n')}`
            );
        }
        if (state.completedSteps.length > 0) {
            chunks.push(`[LANGKAH TERAKHIR YANG SUDAH SELESAI]\n${state.completedSteps.slice(-10).map(s => `- ${s}`).join('\n')}`);
        }
        return chunks.join('\n\n');
    }

    /**
     * Universal context compaction across ALL models & tiers.
     * Always keeps system prompt, latest user turns, open plan/task state, file facts, and intact tool pairs.
     */
    function compactAgentMessages(messages = [], { tierTokens = 500000, maxOutputTokens = 8192, modelContextLimit = 500000 } = {}) {
        const arr = Array.isArray(messages) ? messages.map(m => ({ ...m })) : [];
        if (arr.length === 0) return { messages: arr, compacted: false, estimatedTokens: 0 };

        const effectiveWindow = Math.max(24000, Math.min(Number(tierTokens) || 500000, Number(modelContextLimit) || 500000));
        const budget = Math.max(14000, effectiveWindow - (Number(maxOutputTokens) || 8192) - 2048);
        const triggerThreshold = Math.floor(budget * 0.78);

        let est = estimateTokens(arr);
        if (est <= triggerThreshold) {
            return { messages: arr, compacted: false, estimatedTokens: est };
        }

        let compacted = false;
        const protectTailCount = 6;
        const cutoffIdx = Math.max(1, arr.length - protectTailCount);

        // Pass 1: Compact bulky older tool outputs while preserving tool_call/tool_result pairing
        for (let i = 1; i < cutoffIdx && est > triggerThreshold; i++) {
            const m = arr[i];
            if (m && m.role === 'tool' && typeof m.content === 'string' && m.content.length > 900) {
                const head = m.content.slice(0, 320);
                const tail = m.content.slice(-180);
                m.content = `${head}\n...[ringkas: output tool ${m.name || 'tool'} dipadatkan dari ${m.content.length} karakter]...\n${tail}`;
                compacted = true;
                est = estimateTokens(arr);
            }
        }

        // Pass 2: Fold oldest conversation turns into rollingSummary while keeping intact tool groups
        const sysMsg = arr[0]?.role === 'system' ? arr[0] : null;
        let body = sysMsg ? arr.slice(1) : arr.slice(0);
        const summaryLines = [];

        while (estimateTokens(sysMsg ? [sysMsg, ...body] : body) > triggerThreshold && body.length > protectTailCount) {
            const head = body[0];
            // Never split assistant(tool_calls) from its following role:'tool' responses
            if (head.role === 'assistant' && Array.isArray(head.tool_calls) && head.tool_calls.length > 0) {
                let endGroup = 1;
                while (endGroup < body.length && body[endGroup]?.role === 'tool') {
                    endGroup++;
                }
                if (body.length - endGroup < protectTailCount) break;
                const grp = body.splice(0, endGroup);
                const toolNames = (head.tool_calls || []).map(tc => tc?.function?.name || tc?.name).filter(Boolean).join(', ');
                summaryLines.push(`- [Agent Tools: ${toolNames || 'tools'}] ${String(grp[grp.length - 1]?.content || '').slice(0, 220).replace(/\s+/g, ' ')}`);
            } else {
                const removed = body.shift();
                const txt = typeof removed.content === 'string'
                    ? removed.content
                    : JSON.stringify(removed.content || '');
                if (txt.trim()) {
                    summaryLines.push(`- [${removed.role}] ${txt.slice(0, 260).replace(/\s+/g, ' ')}`);
                }
            }
            compacted = true;
        }

        if (summaryLines.length > 0) {
            const appended = summaryLines.join('\n');
            state.rollingSummary = [state.rollingSummary, appended].filter(Boolean).join('\n').slice(-4500);
            save();
            const digestMsg = {
                role: 'system',
                content: `[RINGKASAN PERCAKAPAN SEBELUMNYA]\n${state.rollingSummary.slice(-2600)}`,
            };
            const finalMsgs = sysMsg ? [sysMsg, digestMsg, ...body] : [digestMsg, ...body];
            return { messages: finalMsgs, compacted: true, estimatedTokens: estimateTokens(finalMsgs) };
        }

        const finalMsgs = sysMsg ? [sysMsg, ...body] : body;
        return { messages: finalMsgs, compacted, estimatedTokens: estimateTokens(finalMsgs) };
    }

    function getSnapshot() {
        return {
            session_id: safeSid,
            rollingSummary: state.rollingSummary,
            timelineCount: state.timeline.length,
            cachedFiles: Object.values(state.fileCache || {}).map(f => ({
                path: f.path,
                relPath: f.relPath,
                lineCount: f.lineCount,
                hash: String(f.hash || '').slice(0, 12),
                readAt: f.readAt,
            })),
            completedSteps: [...state.completedSteps],
            updated_at: state.updated_at,
        };
    }

    return {
        load,
        save,
        lookupFile,
        recordFileRead,
        invalidateFile,
        appendTimelineEvent,
        recordCompletedStep,
        buildContextPreamble,
        compactAgentMessages,
        getSnapshot,
    };
}

module.exports = {
    createContextManager,
    estimateTokens,
    estimateTokensFromText,
    computeFileHash,
};
