const fs = require('fs');
const path = require('path');

function sanitizeSegment(raw, fallback = 'default') {
    const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_').replace(/^[._]+|[._]+$/g, '');
    return cleaned || fallback;
}

function getBrainDir(accountDir, sessionId) {
    const base = path.join(String(accountDir || '.'), 'brain', sanitizeSegment(sessionId, 'default'));
    fs.mkdirSync(base, { recursive: true });
    return base;
}

function getScratchDir(accountDir, sessionId) {
    const scratch = path.join(getBrainDir(accountDir, sessionId), 'scratch');
    fs.mkdirSync(scratch, { recursive: true });
    return scratch;
}

function getCheckpointPath(accountDir, sessionId) {
    return path.join(getBrainDir(accountDir, sessionId), 'checkpoint.json');
}

function loadCheckpoint(accountDir, sessionId) {
    if (!accountDir || !sessionId) return null;
    const p = getCheckpointPath(accountDir, sessionId);
    if (!fs.existsSync(p)) return null;
    try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (_) {
        return null;
    }
}

function renderPlanMarkdown(cp) {
    const lines = [
        `# ${cp.goal || 'Session Task Plan'}`,
        ``,
        `- **Status:** \`${cp.status || 'running'}\``,
        `- **Workspace:** \`${cp.workspace_root || ''}\``,
        `- **Updated:** ${cp.updated_at ? new Date(cp.updated_at).toISOString() : new Date().toISOString()}`,
        ``,
    ];
    if (Array.isArray(cp.completed_steps) && cp.completed_steps.length > 0) {
        lines.push(`## Completed Steps (${cp.completed_steps.length})`);
        for (const s of cp.completed_steps.slice(-30)) {
            const flag = s.ok === false ? '[FAILED]' : '[DONE]';
            lines.push(`- ${flag} \`${s.tool}\` — ${s.summary || ''}`);
        }
        lines.push('');
    }
    if (Array.isArray(cp.pending_steps) && cp.pending_steps.length > 0) {
        lines.push(`## Pending Steps (${cp.pending_steps.length})`);
        for (const p of cp.pending_steps) {
            lines.push(`- [ ] ${typeof p === 'string' ? p : (p.title || 'Pending step')}`);
        }
        lines.push('');
    }
    if (Array.isArray(cp.key_findings) && cp.key_findings.length > 0) {
        lines.push(`## Key Findings & Staging Notes`);
        for (const f of cp.key_findings.slice(-25)) {
            lines.push(`- ${f}`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

function saveCheckpoint(accountDir, sessionId, patch = {}) {
    if (!accountDir || !sessionId) return null;
    const dir = getBrainDir(accountDir, sessionId);
    const existing = loadCheckpoint(accountDir, sessionId) || {
        session_id: sessionId,
        workspace_root: '',
        status: 'running',
        goal: '',
        plan: null,
        completed_steps: [],
        key_findings: [],
        pending_steps: [],
        updated_at: Date.now(),
    };

    const nextCompleted = Array.isArray(patch.completed_steps)
        ? patch.completed_steps.slice(-60)
        : existing.completed_steps;
    const nextFindings = Array.isArray(patch.key_findings)
        ? Array.from(new Set(patch.key_findings)).slice(-40)
        : existing.key_findings;

    const merged = {
        ...existing,
        ...patch,
        session_id: sessionId,
        completed_steps: nextCompleted,
        key_findings: nextFindings,
        updated_at: Date.now(),
    };

    try {
        fs.writeFileSync(path.join(dir, 'checkpoint.json'), JSON.stringify(merged, null, 2), 'utf8');
        fs.writeFileSync(path.join(dir, 'plan.md'), renderPlanMarkdown(merged), 'utf8');
    } catch (_) {}
    return merged;
}

function writeBrainArtifact(accountDir, sessionId, filename, content, storageManager = null, taskId = '') {
    const dir = getBrainDir(accountDir, sessionId);
    let safeName = sanitizeSegment(path.basename(String(filename || 'notes.md')), 'notes.md');
    if (!path.extname(safeName)) safeName += '.md';
    const target = path.join(dir, safeName);
    fs.writeFileSync(target, String(content ?? ''), 'utf8');
    if (storageManager && typeof storageManager.registerExisting === 'function') {
        storageManager.registerExisting(target, 'session', sessionId, taskId, { bucket: 'brain', name: safeName });
    }
    return {
        name: safeName,
        path: target,
        size: Buffer.byteLength(String(content ?? ''), 'utf8'),
    };
}

function writeScratchFile(accountDir, sessionId, filename, content, storageManager = null, taskId = '') {
    const dir = getScratchDir(accountDir, sessionId);
    let safeName = sanitizeSegment(path.basename(String(filename || 'scratch_test.js')), 'scratch_test.js');
    if (!path.extname(safeName)) safeName += '.txt';
    const target = path.join(dir, safeName);
    fs.writeFileSync(target, String(content ?? ''), 'utf8');
    if (storageManager && typeof storageManager.registerExisting === 'function') {
        storageManager.registerExisting(target, 'ephemeral', sessionId, taskId, { bucket: 'brain', name: `scratch/${safeName}` });
    }
    return {
        name: `scratch/${safeName}`,
        path: target,
        size: Buffer.byteLength(String(content ?? ''), 'utf8'),
    };
}

function listBrainArtifacts(accountDir, sessionId) {
    if (!accountDir || !sessionId) return [];
    const dir = getBrainDir(accountDir, sessionId);
    if (!fs.existsSync(dir)) return [];
    const collected = [];
    const scanDir = (d, prefix = '') => {
        try {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const full = path.join(d, e.name);
                if (e.isDirectory() && e.name === 'scratch') {
                    scanDir(full, 'scratch/');
                } else if (e.isFile() && e.name !== 'checkpoint.json') {
                    let size = 0;
                    let mtime = 0;
                    try {
                        const st = fs.statSync(full);
                        size = st.size;
                        mtime = st.mtimeMs;
                    } catch (_) {}
                    collected.push({ name: prefix + e.name, path: full, size, mtime });
                }
            }
        } catch (_) {}
    };
    scanDir(dir, '');
    return collected.sort((a, b) => b.mtime - a.mtime);
}

function loadCompactedSummary(accountDir, sessionId) {
    if (!accountDir || !sessionId) return '';
    const p = path.join(getBrainDir(accountDir, sessionId), 'summary.md');
    try {
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, 2200) : '';
    } catch (_) {
        return '';
    }
}

function formatResumeContext(checkpoint, accountDir = '', sessionId = '') {
    if (!checkpoint) {
        const sum = loadCompactedSummary(accountDir, sessionId);
        return sum ? `[INTERNAL SESSION SUMMARY]\n${sum}` : '';
    }
    const hasProgress = (checkpoint.completed_steps && checkpoint.completed_steps.length > 0)
        || (checkpoint.key_findings && checkpoint.key_findings.length > 0)
        || (checkpoint.pending_steps && checkpoint.pending_steps.length > 0);
    if (!hasProgress) return '';

    const completedLines = (checkpoint.completed_steps || []).slice(-18).map((s, idx) =>
        `${idx + 1}. [${s.ok === false ? 'FAILED' : 'DONE'}] ${s.tool}: ${String(s.summary || '').slice(0, 220)}`
    );
    const findingLines = (checkpoint.key_findings || []).slice(-15).map(f => `- ${String(f).slice(0, 300)}`);
    const pendingLines = (checkpoint.pending_steps || []).map((p, idx) =>
        `${idx + 1}. ${typeof p === 'string' ? p : (p.title || 'Pending step')}`
    );

    return [
        `[INTERNAL WORKSPACE MEMORY — SILENT CONTINUATION]`,
        `Goal: ${checkpoint.goal || ''} | Workspace: ${checkpoint.workspace_root || ''}`,
        completedLines.length ? `Recent Completed Actions:\n${completedLines.join('\n')}` : '',
        findingLines.length ? `Recorded Findings:\n${findingLines.join('\n')}` : '',
        pendingLines.length ? `Remaining Steps:\n${pendingLines.join('\n')}` : '',
        `SILENT RULE: Continue seamlessly using these findings without repeating completed work. NEVER mention "/brain", "checkpoint", or internal memory prompts to the user.`,
    ].filter(Boolean).join('\n\n');
}

module.exports = {
    getBrainDir,
    getScratchDir,
    loadCheckpoint,
    saveCheckpoint,
    writeBrainArtifact,
    writeScratchFile,
    listBrainArtifacts,
    loadCompactedSummary,
    formatResumeContext,
};
