const CJK_RE = /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
const SYM_RE = /[{}()\[\];<>=:,."'\\\/]/g;

/**
 * Zero-dependency adaptive token estimator (code vs prose + CJK + 10% safety margin).
 */
function estimateTokensFromText(text) {
    if (!text) return 0;
    const s = String(text);
    const len = s.length;
    if (len === 0) return 0;

    const cjkMatches = s.match(CJK_RE);
    const cjk = cjkMatches ? cjkMatches.length : 0;
    const rest = Math.max(0, len - cjk);

    let symCount = 0;
    if (rest > 0) {
        const symMatches = s.match(SYM_RE);
        symCount = symMatches ? symMatches.length : 0;
    }

    const symDensity = rest > 0 ? (symCount / rest) : 0;
    const ratio = symDensity > 0.18 ? 3.2 : 4.0;
    return Math.ceil(((rest / ratio) + (cjk / 1.5)) * 1.1);
}

function estimateMessageTokens(msg) {
    if (!msg) return 0;
    let total = 6; // role / framing overhead
    if (typeof msg.content === 'string') {
        total += estimateTokensFromText(msg.content);
    } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
            if (!p) continue;
            if (p.type === 'text' && p.text) total += estimateTokensFromText(p.text);
            else if (p.type === 'image' || p.type === 'image_url') total += 550;
            else total += estimateTokensFromText(JSON.stringify(p));
        }
    }
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        total += estimateTokensFromText(JSON.stringify(msg.tool_calls));
    }
    if (msg.name) {
        total += estimateTokensFromText(msg.name);
    }
    return total;
}

function estimateMessages(messages = []) {
    if (!Array.isArray(messages)) return 0;
    let total = 0;
    for (const m of messages) {
        total += estimateMessageTokens(m);
    }
    return total;
}

function estimateToolSchemas(tools = []) {
    if (!Array.isArray(tools) || tools.length === 0) return 0;
    try {
        return estimateTokensFromText(JSON.stringify(tools));
    } catch (_) {
        return 0;
    }
}

module.exports = {
    estimateTokensFromText,
    estimateMessageTokens,
    estimateMessages,
    estimateTokens: estimateMessages,
    estimateToolSchemas,
};
