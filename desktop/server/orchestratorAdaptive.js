const ORCHESTRATOR_LEVELS = Object.freeze([
    Object.freeze({ level: 0, gatewayTier: 'low', contextTokens: 32768, maxOutputTokens: 4096 }),
    Object.freeze({ level: 1, gatewayTier: 'medium', contextTokens: 65536, maxOutputTokens: 8192 }),
    Object.freeze({ level: 2, gatewayTier: 'high', contextTokens: 190000, maxOutputTokens: 16384 }),
    Object.freeze({ level: 3, gatewayTier: 'extra_high', contextTokens: 500000, maxOutputTokens: 24576 }),
    Object.freeze({ level: 4, gatewayTier: 'ultra_high', contextTokens: 1000000, maxOutputTokens: 32768 }),
]);

const _CODE_OR_PATH_RE = /```|~~~|[a-zA-Z]:\\|\/(?:src|static|templates|server|app|components|tests?)\/|\.(?:py|js|ts|tsx|jsx|html|css|json|md|yml|yaml|sql|sh)\b/i;
const _MULTI_STEP_RE = /\b(?:audit|redesign|refactor|migrate|architecture|multi-file|full-agent|benchmark|entire|all files|seluruh|semua file|arsitektur|lanjutkan|lanjutin|teruskan|continue|resume|phase|fase|tahap|step|langkah|debug|error|traceback|fix|perbaiki|implement|build|test)\b/i;
const _ESCALATION_SIGNAL_RE = /\bNEED_MORE_CONTEXT\b|expand_context\s*\(/i;

function computeMessageChars(messages = []) {
    if (!Array.isArray(messages)) return 0;
    let total = 0;
    for (const m of messages) {
        const c = m?.content;
        if (typeof c === 'string') total += c.length;
        else if (Array.isArray(c)) total += JSON.stringify(c).length;
    }
    return total;
}

function getLastUserText(messages = []) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m?.role === 'user') {
            if (typeof m.content === 'string') return m.content.trim();
            if (Array.isArray(m.content)) {
                return m.content.map(p => (typeof p === 'string' ? p : (p?.text || ''))).join(' ').trim();
            }
        }
    }
    return '';
}

function buildBudget(levelIdx, complexityScore, reason) {
    const clamped = Math.max(0, Math.min(ORCHESTRATOR_LEVELS.length - 1, Number(levelIdx) || 0));
    const entry = ORCHESTRATOR_LEVELS[clamped];
    return {
        level: entry.level,
        gatewayTier: entry.gatewayTier,
        contextTokens: entry.contextTokens,
        maxOutputTokens: entry.maxOutputTokens,
        complexityScore: Math.max(1, Math.min(10, Number(complexityScore) || 1)),
        reason: String(reason || ''),
    };
}

function assessOrchestratorBudget({
    messages = [],
    tools = [],
    workspaceActive = false,
    currentLevel = null,
} = {}) {
    const totalChars = computeMessageChars(messages);
    const msgCount = Array.isArray(messages) ? messages.length : 0;
    const hasTools = Array.isArray(tools) && tools.length > 0;
    const lastTxt = getLastUserText(messages);
    const hasCodeOrPath = _CODE_OR_PATH_RE.test(lastTxt) || _CODE_OR_PATH_RE.test(
        (Array.isArray(messages) ? messages : []).slice(-4).map(m => (typeof m?.content === 'string' ? m.content : '')).join('\n')
    );
    const hasMultiStepCue = _MULTI_STEP_RE.test(lastTxt);
    const isContinuation = msgCount >= 3 && hasMultiStepCue;

    let score = 1;
    const reasons = [];

    if (totalChars >= 250000) {
        score += 6;
        reasons.push('very_large_context');
    } else if (totalChars >= 80000) {
        score += 4;
        reasons.push('large_context');
    } else if (totalChars >= 12000) {
        score += 2;
        reasons.push('medium_context');
    } else if (lastTxt.length >= 400) {
        score += 1;
        reasons.push('detailed_prompt');
    }

    if (hasCodeOrPath) {
        score += 2;
        reasons.push('code_or_paths');
    }
    if (hasMultiStepCue) {
        score += 2;
        reasons.push('multi_step_task');
    }
    if (workspaceActive && hasTools) {
        score += 2;
        reasons.push('workspace_agent');
    } else if (hasTools && msgCount > 4) {
        score += 1;
        reasons.push('tool_history');
    }
    if (isContinuation) {
        score += 2;
        reasons.push('continuation');
    }

    score = Math.max(1, Math.min(10, score));

    let levelIdx = 0;
    if (totalChars > 450000 || score >= 10) {
        levelIdx = 4;
    } else if (totalChars > 180000 || score >= 8) {
        levelIdx = 3;
    } else if (score >= 6 || (workspaceActive && hasTools && hasCodeOrPath)) {
        levelIdx = 2;
    } else if (score >= 3) {
        levelIdx = 1;
    } else {
        levelIdx = 0;
    }

    if (currentLevel !== null && currentLevel !== undefined && Number.isFinite(Number(currentLevel))) {
        levelIdx = Math.max(levelIdx, Number(currentLevel));
    }

    return buildBudget(levelIdx, score, reasons.join(', ') || 'light_task');
}

function shouldEscalateOrchestrator({
    finishReason = '',
    text = '',
    promptTokensEst = 0,
    currentBudget,
    escalationsCount = 0,
    maxEscalations = 3,
} = {}) {
    const cur = currentBudget && Number.isFinite(Number(currentBudget.level))
        ? currentBudget
        : buildBudget(0, 1, 'default');
    const maxLevel = ORCHESTRATOR_LEVELS.length - 1;
    if (Number(escalationsCount) >= Number(maxEscalations) || cur.level >= maxLevel) {
        return { escalate: false, nextBudget: cur, reason: '' };
    }

    const fin = String(finishReason || '').trim().toLowerCase();
    const rawTxt = String(text || '');
    let reason = '';
    if (fin === 'length') {
        reason = 'output_truncated';
    } else if (_ESCALATION_SIGNAL_RE.test(rawTxt)) {
        reason = 'explicit_need_more_context';
    } else if (Number(promptTokensEst) >= Math.floor(Number(cur.contextTokens || 32768) * 0.72)) {
        reason = 'context_pressure';
    }

    if (!reason) {
        return { escalate: false, nextBudget: cur, reason: '' };
    }

    const nextLevel = Math.min(maxLevel, cur.level + 1);
    const nextBudget = buildBudget(nextLevel, Math.min(10, (cur.complexityScore || 1) + 1), reason);
    return { escalate: true, nextBudget, reason };
}

module.exports = {
    ORCHESTRATOR_LEVELS,
    assessOrchestratorBudget,
    shouldEscalateOrchestrator,
};
