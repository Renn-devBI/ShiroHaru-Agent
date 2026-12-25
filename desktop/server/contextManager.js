const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
    estimateTokensFromText,
    estimateMessageTokens,
    estimateMessages,
} = require('./tokenEstimate');

const estimateTokens = estimateMessages;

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

function makeRangeKey(startLine = 1, endLine = null) {
    const s = Math.max(1, Number(startLine) || 1);
    const e = endLine ? Math.max(s, Number(endLine)) : null;
    return e ? `${s}-${e}` : `${s}-full`;
}

function normalizePathKey(absPath) {
    const p = path.resolve(String(absPath || ''));
    if (process.platform === 'win32') {
        return p.replace(/^([A-Z]):/, (_m, d) => `${d.toLowerCase()}:`).toLowerCase();
    }
    return p;
}

function createContextManager({ accountDir, sessionId }) {
    const safeSid = String(sessionId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_');
    const brainDir = accountDir ? path.join(accountDir, 'brain', safeSid) : '';
    const contextFile = brainDir ? path.join(brainDir, 'session_context.json') : '';
    const summaryMdFile = brainDir ? path.join(brainDir, 'summary.md') : '';

    // Track live toolResultIds currently present in outgoing llmMessages
    const liveToolResultIds = new Set();

    let state = {
        schema_version: 2,
        session_id: safeSid,
        rollingSummary: '',
        structuredSummary: {
            goal: '',
            filesTouched: [],
            decisions: [],
            openErrors: [],
            nextStep: '',
        },
        timeline: [],
        fileCache: {}, // pathKey -> { path, relPath, hash, mtimeMs, size, lineCount, summary, contentSnippet, rangesRead, rangeEntries, stale, readAt, turnId, toolResultId }
        completedSteps: [],
        activeToolProfiles: ['core'],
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
                    structuredSummary: {
                        goal: '',
                        filesTouched: [],
                        decisions: [],
                        openErrors: [],
                        nextStep: '',
                        ...(parsed.structuredSummary && typeof parsed.structuredSummary === 'object' ? parsed.structuredSummary : {}),
                    },
                    timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
                    fileCache: parsed.fileCache && typeof parsed.fileCache === 'object' ? parsed.fileCache : {},
                    completedSteps: Array.isArray(parsed.completedSteps) ? parsed.completedSteps : [],
                    activeToolProfiles: Array.isArray(parsed.activeToolProfiles) && parsed.activeToolProfiles.length
                        ? parsed.activeToolProfiles
                        : ['core'],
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

    function getActiveToolProfiles() {
        return Array.from(new Set(['core', ...(state.activeToolProfiles || [])]));
    }

    function activateToolProfile(profileName) {
        const clean = String(profileName || '').trim();
        if (!clean) return false;
        const set = new Set(state.activeToolProfiles || ['core']);
        if (set.has(clean)) return false;
        set.add(clean);
        state.activeToolProfiles = Array.from(set);
        save();
        return true;
    }

    function registerLiveToolResult(toolResultId) {
        if (toolResultId) liveToolResultIds.add(String(toolResultId));
    }

    function syncLiveToolResults(messages = []) {
        liveToolResultIds.clear();
        for (const m of (Array.isArray(messages) ? messages : [])) {
            if (!m) continue;
            if (m.tool_call_id) liveToolResultIds.add(String(m.tool_call_id));
            if (m._toolResultId) liveToolResultIds.add(String(m._toolResultId));
        }
    }

    function isToolResultLive(toolResultId) {
        if (!toolResultId) return false;
        return liveToolResultIds.has(String(toolResultId));
    }

    function findCoveringRange(ranges = [], start, end) {
        if (!Array.isArray(ranges) || ranges.length === 0) return null;
        const s = Number(start) || 1;
        const e = Number(end) || Number.MAX_SAFE_INTEGER;
        for (let i = ranges.length - 1; i >= 0; i--) {
            const r = ranges[i];
            const rs = Number(r.start) || 1;
            const re = Number(r.end) || Number.MAX_SAFE_INTEGER;
            if (rs <= s && re >= e) {
                return r;
            }
        }
        return null;
    }

    /**
     * Checks whether a file read can reuse cached knowledge without re-sending content.
     * Statuses:
     * - MISS: no valid cache or file changed (sha256 differs) or range uncovered
     * - HIT_LIVE: unchanged AND original toolResultId is still live in outgoing llmMessages (return pointer stub!)
     * - HIT_COMPACTED: unchanged, original read was compacted out or from previous run (return snippet/content)
     * - TOUCHED: mtime changed but sha256 identical (treated as hit; also reports live vs compacted)
     */
    function lookupFile(absPath, startLine = 1, endLine = null, { forceReread = false } = {}) {
        const key = normalizePathKey(absPath);
        const cached = state.fileCache[key];
        let stat;
        try {
            stat = fs.statSync(absPath);
        } catch (_) {
            if (cached) {
                delete state.fileCache[key];
                save();
            }
            return { hit: false, status: 'MISS', exists: false };
        }

        if (forceReread || !cached || cached.stale) {
            let buf = null;
            try { buf = fs.readFileSync(absPath); } catch (_) {
                return { hit: false, status: 'MISS', exists: false };
            }
            return {
                hit: false,
                status: 'MISS',
                exists: true,
                hash: computeFileHash(buf),
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                rawBuffer: buf,
            };
        }

        const effEnd = endLine || cached.lineCount || Number.MAX_SAFE_INTEGER;
        const covering = findCoveringRange(cached.rangesRead, startLine, effEnd);

        // Fast path: size & mtimeMs identical -> skip hashing
        if (covering && cached.size === stat.size && Math.abs((cached.mtimeMs || 0) - stat.mtimeMs) < 1) {
            const refToolId = covering.toolResultId || cached.toolResultId || '';
            const live = isToolResultLive(refToolId);
            return {
                hit: true,
                status: live ? 'HIT_LIVE' : 'HIT_COMPACTED',
                live,
                exists: true,
                entry: cached,
                matchedRange: covering,
                turnId: covering.turnId || cached.turnId || null,
                toolResultId: refToolId || null,
            };
        }

        // Slow path: stat changed or range uncovered -> read & verify sha256
        let buf;
        try {
            buf = fs.readFileSync(absPath);
        } catch (_) {
            return { hit: false, status: 'MISS', exists: false };
        }
        const hash = computeFileHash(buf);
        if (covering && cached.hash === hash) {
            cached.mtimeMs = stat.mtimeMs;
            cached.size = stat.size;
            save();
            const refToolId = covering.toolResultId || cached.toolResultId || '';
            const live = isToolResultLive(refToolId);
            return {
                hit: true,
                status: live ? 'TOUCHED' : 'HIT_COMPACTED',
                touched: true,
                live,
                exists: true,
                entry: cached,
                matchedRange: covering,
                turnId: covering.turnId || cached.turnId || null,
                toolResultId: refToolId || null,
            };
        }

        return {
            hit: false,
            status: 'MISS',
            exists: true,
            hash,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            rawBuffer: buf,
        };
    }

    function recordFileRead(absPath, {
        relPath = '',
        hash = '',
        mtimeMs = 0,
        size = 0,
        content = '',
        startLine = 1,
        endLine = null,
        turnId = null,
        toolResultId = '',
        lineCountOverride = null,
    } = {}) {
        const key = normalizePathKey(absPath);
        const contentStr = Buffer.isBuffer(content) ? content.toString('utf8') : String(content || '');
        const { lineCount: calcLines, summary } = buildCompactFileSummary(contentStr);
        const lineCount = Number(lineCountOverride) || calcLines;
        const effStart = Math.max(1, Number(startLine) || 1);
        const effEnd = endLine ? Math.min(lineCount, Number(endLine)) : lineCount;
        const finalHash = hash || computeFileHash(content);

        const prev = state.fileCache[key];
        const prevSameHash = prev && !prev.stale && prev.hash === finalHash;
        const ranges = prevSameHash && Array.isArray(prev.rangesRead) ? [...prev.rangesRead] : [];
        ranges.push({
            start: effStart,
            end: effEnd || lineCount,
            rangeKey: makeRangeKey(effStart, endLine ? effEnd : null),
            turnId: turnId || null,
            toolResultId: toolResultId || '',
            readAt: Date.now(),
        });

        if (toolResultId) registerLiveToolResult(toolResultId);

        state.fileCache[key] = {
            path: path.resolve(absPath),
            relPath: relPath || path.basename(absPath),
            hash: finalHash,
            mtimeMs,
            size,
            lineCount,
            summary,
            contentSnippet: contentStr.slice(0, 12000),
            rangesRead: ranges.slice(-16),
            stale: false,
            turnId: turnId || prev?.turnId || null,
            toolResultId: toolResultId || prev?.toolResultId || '',
            readAt: Date.now(),
        };
        save();
        return state.fileCache[key];
    }

    function invalidateFile(absPath, { newSha256 = '', newMtimeMs = 0, newSize = 0 } = {}) {
        if (!absPath) return;
        const key = normalizePathKey(absPath);
        const entry = state.fileCache[key];
        if (!entry) return;
        if (newSha256) {
            entry.hash = newSha256;
            entry.mtimeMs = newMtimeMs || Date.now();
            entry.size = newSize || entry.size;
            entry.rangesRead = [];
            entry.stale = true;
            entry.toolResultId = '';
        } else {
            delete state.fileCache[key];
        }
        save();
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
        if (entry.path && !state.structuredSummary.filesTouched.includes(entry.path)) {
            state.structuredSummary.filesTouched = [...state.structuredSummary.filesTouched, entry.path].slice(-25);
        }
        if (state.timeline.length > 160) {
            const overflow = state.timeline.splice(0, state.timeline.length - 120);
            const lines = overflow.map(o => `[#${o.seq} ${o.type}${o.toolName ? `:${o.toolName}` : ''}] ${o.summary}`).join('\n');
            state.rollingSummary = [state.rollingSummary, lines].filter(Boolean).join('\n').slice(-4800);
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
            chunks.push(`[RINGKASAN KONTEKS SESI SEBELUMNYA]\n${state.rollingSummary.slice(-2400)}`);
        }
        const cachedFiles = Object.values(state.fileCache || {}).filter(f => !f.stale);
        if (cachedFiles.length > 0) {
            const topFiles = cachedFiles
                .sort((a, b) => (b.readAt || 0) - (a.readAt || 0))
                .slice(0, 12)
                .map(f => `- ${f.relPath || f.path} (${f.lineCount} lines, sha:${String(f.hash || '').slice(0, 8)}) — ${String(f.summary || '').replace(/\s+/g, ' ').slice(0, 140)}`);
            chunks.push(
                `[FILE CACHE SESI — JANGAN BACA ULANG KECUALI FILE BERUBAH]\n${topFiles.join('\n')}`
            );
        }
        if (state.completedSteps.length > 0) {
            chunks.push(`[LANGKAH TERAKHIR YANG SUDAH SELESAI]\n${state.completedSteps.slice(-8).map(s => `- ${s}`).join('\n')}`);
        }
        return chunks.join('\n\n');
    }

    function classifyToolMessage(msg) {
        const name = String(msg?.name || '').toLowerCase();
        const content = typeof msg?.content === 'string' ? msg.content : '';
        const isError = /\b(?:error|failed|exception|traceback|fatal|not ok|NO_MATCH|AMBIGUOUS_MATCH)\b/i.test(content)
            || content.startsWith('{"ok":false');
        if (isError) return { cls: 'error', weight: 0.4, minAge: 6 };
        if (['list_dir', 'search_files', 'grep_search'].includes(name)) return { cls: 'search', weight: 3.0, minAge: 2 };
        if (name === 'read_file' || name === 'get_file_outline') return { cls: 'read', weight: 2.0, minAge: 2 };
        if (['edit_file', 'write_file', 'run_targeted_test'].includes(name)) return { cls: 'edit', weight: 0.6, minAge: 8 };
        return { cls: 'other', weight: 1.4, minAge: 3 };
    }

    function collapseSearchOutput(msg) {
        const content = String(msg.content || '');
        const matchSummary = content.match(/\[(\d+\s+matches,\s+\d+\s+files[^\]]*)\]/i);
        if (matchSummary) return `[${msg.name || 'search'} -> ${matchSummary[1]}]`;
        const entriesM = content.match(/Contents of ([^\n(]+)\s*\((\d+\s+entries)\)/i);
        if (entriesM) return `[list_dir ${entriesM[1].trim()} -> ${entriesM[2]}]`;
        const lineCount = content.split('\n').length;
        return `[${msg.name || 'search'} -> ${lineCount} lines collapsed]`;
    }

    function collapseReadOutput(msg) {
        const content = String(msg.content || '');
        const hdr = content.match(/^File:\s*([^\n]+)/m) || content.match(/\[lines\s+[^\]]+\]/i);
        return `[read_file compacted: ${hdr ? hdr[0].slice(0, 120) : `${content.length} chars`} — call read_file if exact lines needed again]`;
    }

    function renderStructuredSummary(ss) {
        const lines = [];
        if (ss.goal) lines.push(`Goal: ${ss.goal}`);
        if (ss.filesTouched.length) lines.push(`Files: ${ss.filesTouched.slice(-15).join(', ')}`);
        if (ss.decisions.length) lines.push(`Decisions:\n${ss.decisions.slice(-8).map(d => `- ${d}`).join('\n')}`);
        if (ss.openErrors.length) lines.push(`Open Errors:\n${ss.openErrors.slice(-5).map(e => `- ${e}`).join('\n')}`);
        if (ss.nextStep) lines.push(`Next: ${ss.nextStep}`);
        // Cap at ~1200 tokens (~4400 chars)
        return lines.join('\n').slice(0, 4400);
    }

    /**
     * Importance-aware universal context compaction across all models & tiers.
     * - Protects system prompt, plan/user messages, and last 4 turns.
     * - Never splits assistant(tool_calls) from following role:'tool' responses.
     * - Updates liveToolResultIds so pointer cache knows which reads remain live.
     */
    function compactAgentMessages(messages = [], {
        tierTokens = 500000,
        maxOutputTokens = 8192,
        modelContextLimit = 500000,
        smartCompaction = true,
    } = {}) {
        const arr = Array.isArray(messages) ? messages.map(m => ({ ...m })) : [];
        if (arr.length === 0) {
            syncLiveToolResults([]);
            return { messages: arr, compacted: false, estimatedTokens: 0 };
        }

        const effectiveWindow = Math.max(12000, Math.min(Number(tierTokens) || 500000, Number(modelContextLimit) || 500000));
        const budget = Math.max(8000, effectiveWindow - (Number(maxOutputTokens) || 8192) - 1024);
        const triggerThreshold = Math.floor(budget * 0.78);
        const targetBudget = Math.floor(budget * 0.68); // 15% margin under trigger

        let est = estimateTokens(arr);
        if (est <= triggerThreshold) {
            syncLiveToolResults(arr);
            return { messages: arr, compacted: false, estimatedTokens: est };
        }

        let compacted = false;
        const protectTailCount = 4;
        const cutoffIdx = Math.max(1, arr.length - protectTailCount);

        // Pass 1 (importance-aware): rank older tool outputs by (age * size * classWeight)
        if (smartCompaction) {
            const candidates = [];
            for (let i = 1; i < cutoffIdx; i++) {
                const m = arr[i];
                if (!m || m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < 240) continue;
                const age = arr.length - i;
                const info = classifyToolMessage(m);
                if (age < info.minAge) continue;
                const score = age * m.content.length * info.weight;
                candidates.push({ idx: i, info, score });
            }
            candidates.sort((a, b) => b.score - a.score);

            for (const c of candidates) {
                if (est <= targetBudget) break;
                const m = arr[c.idx];
                if (c.info.cls === 'search') {
                    m.content = collapseSearchOutput(m);
                    if (m.tool_call_id) liveToolResultIds.delete(String(m.tool_call_id));
                    compacted = true;
                } else if (c.info.cls === 'read') {
                    m.content = collapseReadOutput(m);
                    if (m.tool_call_id) liveToolResultIds.delete(String(m.tool_call_id));
                    m._compacted = true;
                    compacted = true;
                } else if (c.info.cls === 'other' && m.content.length > 800) {
                    m.content = `${m.content.slice(0, 280)}\n...[compacted ${m.name || 'tool'} from ${m.content.length} chars]...\n${m.content.slice(-140)}`;
                    compacted = true;
                } else if (c.info.cls === 'edit' && m.content.length > 1600) {
                    m.content = `${m.content.slice(0, 700)}\n...[edit diff trimmed]...\n${m.content.slice(-300)}`;
                    compacted = true;
                }
                est = estimateTokens(arr);
            }
        } else {
            for (let i = 1; i < cutoffIdx && est > targetBudget; i++) {
                const m = arr[i];
                if (m && m.role === 'tool' && typeof m.content === 'string' && m.content.length > 900) {
                    m.content = `${m.content.slice(0, 320)}\n...[compacted ${m.name || 'tool'}]...\n${m.content.slice(-180)}`;
                    compacted = true;
                    est = estimateTokens(arr);
                }
            }
        }

        // Pass 2: Fold oldest conversation turns into structured rollingSummary keeping atomic tool groups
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
                const lastOut = String(grp[grp.length - 1]?.content || '').slice(0, 200).replace(/\s+/g, ' ');
                summaryLines.push(`- [Tools: ${toolNames || 'tools'}] ${lastOut}`);
                state.structuredSummary.decisions = [...state.structuredSummary.decisions, `${toolNames}: ${lastOut.slice(0, 120)}`].slice(-12);
                if (/\b(?:error|failed|NO_MATCH|AMBIGUOUS_MATCH)\b/i.test(lastOut)) {
                    state.structuredSummary.openErrors = [...state.structuredSummary.openErrors, lastOut.slice(0, 140)].slice(-6);
                }
            } else {
                const removed = body.shift();
                const txt = typeof removed.content === 'string'
                    ? removed.content
                    : JSON.stringify(removed.content || '');
                if (txt.trim()) {
                    summaryLines.push(`- [${removed.role}] ${txt.slice(0, 240).replace(/\s+/g, ' ')}`);
                    if (removed.role === 'user' && !state.structuredSummary.goal) {
                        state.structuredSummary.goal = txt.slice(0, 180).replace(/\s+/g, ' ');
                    }
                }
            }
            compacted = true;
        }

        let finalMsgs;
        if (summaryLines.length > 0) {
            const appended = summaryLines.join('\n');
            state.rollingSummary = [state.rollingSummary, appended].filter(Boolean).join('\n').slice(-4400);
            const structuredBlock = renderStructuredSummary(state.structuredSummary);
            save();
            const digestMsg = {
                role: 'system',
                content: `[SESSION SUMMARY]\n${structuredBlock}\n\n[HISTORY DIGEST]\n${state.rollingSummary.slice(-2000)}`,
            };
            finalMsgs = sysMsg ? [sysMsg, digestMsg, ...body] : [digestMsg, ...body];
        } else {
            finalMsgs = sysMsg ? [sysMsg, ...body] : body;
        }

        // Sync live tool results (excluding compacted read stubs)
        liveToolResultIds.clear();
        for (const m of finalMsgs) {
            if (!m || m._compacted) continue;
            if (m.tool_call_id) liveToolResultIds.add(String(m.tool_call_id));
            if (m._toolResultId) liveToolResultIds.add(String(m._toolResultId));
        }

        return { messages: finalMsgs, compacted, estimatedTokens: estimateTokens(finalMsgs) };
    }

    function getSnapshot() {
        return {
            session_id: safeSid,
            rollingSummary: state.rollingSummary,
            structuredSummary: state.structuredSummary,
            timelineCount: state.timeline.length,
            activeToolProfiles: getActiveToolProfiles(),
            cachedFiles: Object.values(state.fileCache || {}).map(f => ({
                path: f.path,
                relPath: f.relPath,
                lineCount: f.lineCount,
                hash: String(f.hash || '').slice(0, 12),
                stale: Boolean(f.stale),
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
        registerLiveToolResult,
        syncLiveToolResults,
        isToolResultLive,
        getActiveToolProfiles,
        activateToolProfile,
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
    estimateMessageTokens,
    computeFileHash,
    makeRangeKey,
    normalizePathKey,
};
