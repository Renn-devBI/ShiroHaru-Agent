class LLMError extends Error {
    constructor({ code, status = 500, message, action = 'none', model = null, retryAfter = null, requestId = '', banReason = '' }) {
        super(message || code || 'LLM request failed');
        this.name = 'LLMError';
        this.code = String(code || 'LLM_ERROR');
        this.status = Number(status) || 500;
        this.action = String(action || 'none');
        this.model = model || null;
        this.retryAfter = retryAfter ?? null;
        this.requestId = String(requestId || '');
        this.banReason = String(banReason || '');
    }

    toJSON() {
        const out = {
            code: this.code,
            status: this.status,
            message: this.message,
            action: this.action,
            model: this.model,
            retry_after: this.retryAfter,
            request_id: this.requestId,
        };
        if (this.banReason) out.ban_reason = this.banReason;
        return out;
    }

    static fromGatewayEnvelope(envelope, httpStatus = 500) {
        const err = envelope?.error || envelope || {};
        const code = err.code || (httpStatus === 401 ? 'SESSION_INVALID' : 'UPSTREAM_ERROR');
        const isBanned = code === 'ACCOUNT_BANNED';
        return new LLMError({
            code,
            status: httpStatus,
            message: err.message || `Gateway error (HTTP ${httpStatus})`,
            action: isBanned ? 'banned' : (err.action || (httpStatus === 401 ? 'relogin' : (httpStatus >= 500 ? 'retry' : 'none'))),
            model: err.model || null,
            retryAfter: err.retry_after ?? null,
            requestId: err.request_id || '',
            banReason: err.ban_reason || (isBanned ? (err.message || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.') : ''),
        });
    }
}

module.exports = { LLMError };
