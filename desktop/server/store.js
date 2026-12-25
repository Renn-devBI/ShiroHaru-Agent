const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { validateGgufFile, getMaskedLocalModelName } = require('./localLlamaManager');

const DEFAULT_MODEL_DISPLAY = 'ShiroHaru-Lyra-Agent';
const STANDALONE_PROJECT_ID = '__standalone__';
const DEV_EMAILS = new Set(['rendywidjaya9@gmail.com']);
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_LIMIT = 40;
const WEEKLY_LIMIT = 250;

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
    return dirPath;
}

function readJsonSafe(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const raw = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(raw);
    } catch (_) {
        return fallback;
    }
}

function writeJsonSafe(filePath, data) {
    ensureDir(path.dirname(filePath));
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function maskSecret(val) {
    if (!val || typeof val !== 'string') return '';
    if (val.length <= 8) return '*'.repeat(val.length);
    return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

function createStore({ userDataDir, safeStorage }) {
    const baseDir = ensureDir(userDataDir || path.join(os.homedir(), '.shiroharu'));
    const accountsDir = ensureDir(path.join(baseDir, 'accounts'));
    const authFile = path.join(baseDir, 'auth_session.json');
    const installerPermFile = path.join(baseDir, 'installer_permissions.json');
    const keyFile = path.join(baseDir, 'local_api_key.txt');

    function encryptSecret(plain, { requireStrong = false } = {}) {
        if (!plain) return '';
        try {
            if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
                const buf = safeStorage.encryptString(plain);
                return 'dpapi:' + buf.toString('base64');
            }
        } catch (_) {}
        if (requireStrong) {
            throw new Error('Enkripsi perangkat (Windows DPAPI / safeStorage) tidak tersedia untuk menyimpan Personal Key.');
        }
        return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
    }

    function decryptSecret(stored) {
        if (!stored || typeof stored !== 'string') return '';
        if (stored.startsWith('dpapi:')) {
            try {
                if (safeStorage && typeof safeStorage.decryptString === 'function') {
                    return safeStorage.decryptString(Buffer.from(stored.slice(6), 'base64'));
                }
            } catch (_) {
                return '';
            }
        }
        if (stored.startsWith('b64:')) {
            try {
                return Buffer.from(stored.slice(4), 'base64').toString('utf8');
            } catch (_) {
                return '';
            }
        }
        return stored;
    }

    function getAuthSession() {
        const sess = readJsonSafe(authFile, { authenticated: false, account: null, session_enc: '' });
        let account = (sess && sess.account) || null;
        if (!account && sess && sess.session_enc) {
            try {
                const dec = decryptSecret(sess.session_enc);
                if (dec) account = JSON.parse(dec);
            } catch (_) {}
        }
        const emailLower = String(account?.email || '').trim().toLowerCase();
        return {
            authenticated: Boolean(account && account.id),
            account,
            is_developer: DEV_EMAILS.has(emailLower),
        };
    }

    function setActiveAccount(account) {
        const cleanAcc = account ? { ...account, signed_in_at: Date.now() } : null;
        const session_enc = cleanAcc ? encryptSecret(JSON.stringify(cleanAcc)) : '';
        writeJsonSafe(authFile, { authenticated: Boolean(cleanAcc), account: cleanAcc, session_enc });
        return getAuthSession();
    }

    function clearActiveAccount() {
        writeJsonSafe(authFile, { authenticated: false, account: null });
        return getAuthSession();
    }

    function getAccountDir() {
        const sess = getAuthSession();
        const id = sess.account && sess.account.id ? String(sess.account.id).replace(/[^a-zA-Z0-9_-]/g, '_') : 'default';
        return ensureDir(path.join(accountsDir, id));
    }

    // --- Usage Quota (5-Hour Rolling + 7-Day Weekly + Developer Unlimited) ---
    function loadRawQuota() {
        const file = path.join(getAccountDir(), 'usage_quota.json');
        const now = Date.now();
        const cur = readJsonSafe(file, {
            five_hour_used: 0,
            five_hour_reset_at: now + FIVE_HOURS_MS,
            weekly_used: 0,
            weekly_reset_at: now + SEVEN_DAYS_MS,
        });
        let changed = false;
        if (!cur.five_hour_reset_at || now >= cur.five_hour_reset_at) {
            cur.five_hour_used = 0;
            cur.five_hour_reset_at = now + FIVE_HOURS_MS;
            changed = true;
        }
        if (!cur.weekly_reset_at || now >= cur.weekly_reset_at) {
            cur.weekly_used = 0;
            cur.weekly_reset_at = now + SEVEN_DAYS_MS;
            changed = true;
        }
        if (changed) writeJsonSafe(file, cur);
        return { file, cur };
    }

    function isEntitlementUnlimited(entitlementState = null) {
        const plan = String(entitlementState?.user?.plan || '').toLowerCase();
        const role = String(entitlementState?.user?.role || '').toLowerCase();
        if (plan === 'paid' || plan === 'owner' || role === 'owner') return true;
        return Array.isArray(entitlementState?.models) && entitlementState.models.some(m => m && m.access === 'server');
    }

    function formatQuotaView(cur, entitlementState = null) {
        const auth = getAuthSession();
        const emailLower = String(auth.account?.email || '').trim().toLowerCase();
        const isDev = DEV_EMAILS.has(emailLower); const isPaid = isEntitlementUnlimited(entitlementState);
        const now = Date.now();
        if (isDev || isPaid) {
            return {
                is_developer: isDev,
                unlimited: true,
                account_email: auth.account?.email || entitlementState?.user?.email || '',
                plan_label: isDev ? 'Developer · Unlimited' : 'Paid · Unlimited',
                five_hour: {
                    used: cur.five_hour_used || 0,
                    limit: null,
                    remaining: null,
                    percent_left: 100,
                    reset_at: null,
                    resets_in_ms: 0,
                },
                weekly: {
                    used: cur.weekly_used || 0,
                    limit: null,
                    remaining: null,
                    percent_left: 100,
                    reset_at: null,
                    resets_in_ms: 0,
                },
            };
        }
        const fhUsed = cur.five_hour_used || 0;
        const wkUsed = cur.weekly_used || 0;
        const fhRem = Math.max(0, FIVE_HOUR_LIMIT - fhUsed);
        const wkRem = Math.max(0, WEEKLY_LIMIT - wkUsed);
        return {
            is_developer: false,
            unlimited: false,
            account_email: auth.account?.email || '',
            plan_label: auth.authenticated ? 'ShiroHaru Standard' : 'Guest Plan',
            five_hour: {
                used: fhUsed,
                limit: FIVE_HOUR_LIMIT,
                remaining: fhRem,
                percent_left: Math.round((fhRem / FIVE_HOUR_LIMIT) * 100),
                reset_at: cur.five_hour_reset_at,
                resets_in_ms: Math.max(0, (cur.five_hour_reset_at || now) - now),
            },
            weekly: {
                used: wkUsed,
                limit: WEEKLY_LIMIT,
                remaining: wkRem,
                percent_left: Math.round((wkRem / WEEKLY_LIMIT) * 100),
                reset_at: cur.weekly_reset_at,
                resets_in_ms: Math.max(0, (cur.weekly_reset_at || now) - now),
            },
        };
    }

    function getUsageQuota(entitlementState = null) {
        const { cur } = loadRawQuota();
        return formatQuotaView(cur, entitlementState);
    }

    function consumeUsageQuota(entitlementState = null) {
        const { file, cur } = loadRawQuota();
        const auth = getAuthSession();
        const emailLower = String(auth.account?.email || '').trim().toLowerCase();
        if (DEV_EMAILS.has(emailLower) || isEntitlementUnlimited(entitlementState)) {
            cur.five_hour_used = (cur.five_hour_used || 0) + 1;
            cur.weekly_used = (cur.weekly_used || 0) + 1;
            writeJsonSafe(file, cur);
            return { allowed: true, quota: formatQuotaView(cur, entitlementState) };
        }
        if ((cur.five_hour_used || 0) >= FIVE_HOUR_LIMIT) {
            return {
                allowed: false,
                reason: 'Kuota 5 jam Anda telah habis. Reset otomatis pada ' + new Date(cur.five_hour_reset_at).toLocaleString(),
                quota: formatQuotaView(cur, entitlementState),
            };
        }
        if ((cur.weekly_used || 0) >= WEEKLY_LIMIT) {
            return {
                allowed: false,
                reason: 'Kuota mingguan (7 hari) Anda telah habis. Reset otomatis pada ' + new Date(cur.weekly_reset_at).toLocaleString(),
                quota: formatQuotaView(cur, entitlementState),
            };
        }
        cur.five_hour_used = (cur.five_hour_used || 0) + 1;
        cur.weekly_used = (cur.weekly_used || 0) + 1;
        writeJsonSafe(file, cur);
        return { allowed: true, quota: formatQuotaView(cur) };
    }

    // --- Model Selection, Tiers, Route Prefs, Personal Keys (Free only), Local GGUF & Connectors (Schema v3) ---
    const PROVIDERS_SCHEMA_VERSION = 3;
    const VALID_MODEL_IDS = new Set(['shiroharu-lyra2', 'shiroharu', 'gemini-high', 'gemini-flash', 'sandbase', 'local-gguf']);
    const VALID_ROUTE_PREFS = new Set(['auto', 'server', 'personal_key']);
    const VALID_TIERS = new Set(['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator']);
    const strongSecretRequired = Boolean(process.versions?.electron && (!safeStorage || !safeStorage.isEncryptionAvailable?.()));

    function normalizeRoutePref(prefObj) {
        const pObj = prefObj && typeof prefObj === 'object' ? prefObj : {};
        const pick = (val, allowPersonal) => {
            let v = String(val || 'auto').trim().toLowerCase();
            if (v === 'byok') v = 'personal_key';
            if (!VALID_ROUTE_PREFS.has(v)) return 'auto';
            if (!allowPersonal && v === 'personal_key') return 'server';
            return v;
        };
        return {
            gemini: pick(pObj.gemini, true),
            sandbase: pick(pObj.sandbase, true),
            shiroharu: 'server',
        };
    }

    function normalizeTierId(raw) {
        const norm = String(raw || 'high').trim().toLowerCase().replace(/[\s-]+/g, '_');
        return VALID_TIERS.has(norm) ? norm : 'high';
    }

    function normalizeModelVariants(rawObj) {
        const out = {};
        if (rawObj && typeof rawObj === 'object') {
            for (const [k, v] of Object.entries(rawObj)) {
                if (typeof k === 'string' && typeof v === 'string' && v.trim()) {
                    out[k.trim()] = v.trim();
                }
            }
        }
        return out;
    }

    function migrateProvidersPayload(rawObj) {
        const src = rawObj && typeof rawObj === 'object' ? rawObj : {};
        let changed = Number(src.schema_version) !== PROVIDERS_SCHEMA_VERSION;
        if ('shiroharu_key' in src) changed = true;
        if ('active_provider' in src) changed = true;
        if ('byok' in src) changed = true;
        if (
            src.google_studio?.api_key
            || src.sandbase?.api_key
            || src.byok?.google_studio?.api_key
            || src.byok?.sandbase?.api_key
            || src.personal_keys?.google_studio?.api_key
            || src.personal_keys?.sandbase?.api_key
        ) {
            changed = true;
        }

        const rawGs = src.personal_keys?.google_studio || src.byok?.google_studio || src.google_studio || {};
        const rawSb = src.personal_keys?.sandbase || src.byok?.sandbase || src.sandbase || {};
        const gsPlain = decryptSecret(rawGs.api_key_enc || '') || String(rawGs.api_key || '').trim();
        const sbPlain = decryptSecret(rawSb.api_key_enc || '') || String(rawSb.api_key || '').trim();

        let activeModelId = null;
        let forceModelPicker = Boolean(src.force_model_picker);
        let geminiMcpEnabled = Boolean(src.connectors?.gemini_mcp?.enabled);

        if (typeof src.active_model_id === 'string' && VALID_MODEL_IDS.has(src.active_model_id)) {
            activeModelId = src.active_model_id;
        } else if (src.active_model_id === null) {
            activeModelId = null;
        } else if (typeof src.active_provider === 'string') {
            const leg = src.active_provider.trim().toLowerCase();
            if (leg === 'gemini_mcp') {
                activeModelId = null;
                forceModelPicker = true;
                geminiMcpEnabled = true;
            } else if (leg === 'google_studio') {
                activeModelId = 'gemini-flash';
            } else if (leg === 'sandbase') {
                activeModelId = 'sandbase';
            } else {
                activeModelId = null;
            }
        }

        const canEncryptStrongly = Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
        const safeEncryptPersonal = (val) => {
            if (!val) return '';
            if (canEncryptStrongly) return encryptSecret(val, { requireStrong: true });
            return process.versions?.electron ? '' : encryptSecret(val, { requireStrong: false });
        };

        const serialized = {
            schema_version: PROVIDERS_SCHEMA_VERSION,
            active_model_id: activeModelId,
            active_tier: normalizeTierId(src.active_tier),
            model_variants: normalizeModelVariants(src.model_variants),
            force_model_picker: forceModelPicker,
            route_pref: normalizeRoutePref(src.route_pref),
            personal_keys: {
                google_studio: {
                    api_key_enc: safeEncryptPersonal(gsPlain),
                    model: String(rawGs.model || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash',
                    custom_model_id: String(rawGs.custom_model_id || rawGs.custom_model || '').trim(),
                },
                sandbase: {
                    api_key_enc: safeEncryptPersonal(sbPlain),
                    base_url: String(rawSb.base_url || 'https://api.sandbase.ai/v1').trim().replace(/\/+$/, ''),
                    model: String(rawSb.model || 'deepseek/deepseek-v4.1-flash:free').trim(),
                },
            },
            connectors: {
                gemini_mcp: {
                    enabled: geminiMcpEnabled,
                },
            },
        };

        return { serialized, changed, gsPlain, sbPlain };
    }

    function readAndMigrateProvidersFile(filePath) {
        if (!fs.existsSync(filePath)) return null;
        const raw = readJsonSafe(filePath, {});
        const mig = migrateProvidersPayload(raw);
        if (mig.changed) {
            writeJsonSafe(filePath, mig.serialized);
        }
        return mig;
    }

    function getProvidersRaw() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'providers.json');
        let accMig = readAndMigrateProvidersFile(file);

        // One-time legacy migration from providers_vault.json ONLY if no per-account providers.json exists, then remove shared vault
        const legacyVaultFile = path.join(baseDir, 'providers_vault.json');
        if (!accMig && fs.existsSync(legacyVaultFile)) {
            const legacyMig = readAndMigrateProvidersFile(legacyVaultFile);
            if (legacyMig) {
                writeJsonSafe(file, legacyMig.serialized);
                accMig = legacyMig;
                try { fs.unlinkSync(legacyVaultFile); } catch (_) {}
            }
        }

        const primary = accMig?.serialized || migrateProvidersPayload({}).serialized;
        const gsKey = accMig?.gsPlain || '';
        const sbKey = accMig?.sbPlain || '';

        return {
            schema_version: PROVIDERS_SCHEMA_VERSION,
            active_model_id: primary.active_model_id ?? null,
            active_tier: normalizeTierId(primary.active_tier),
            model_variants: normalizeModelVariants(primary.model_variants),
            force_model_picker: Boolean(primary.force_model_picker),
            route_pref: normalizeRoutePref(primary.route_pref),
            personal_keys: {
                google_studio: {
                    api_key: gsKey,
                    model: primary.personal_keys.google_studio.model || 'gemini-2.5-flash',
                    custom_model_id: primary.personal_keys.google_studio.custom_model_id || '',
                },
                sandbase: {
                    api_key: sbKey,
                    base_url: primary.personal_keys.sandbase.base_url || 'https://api.sandbase.ai/v1',
                    model: primary.personal_keys.sandbase.model || 'deepseek/deepseek-v4.1-flash:free',
                },
            },
            connectors: {
                gemini_mcp: {
                    enabled: Boolean(primary.connectors?.gemini_mcp?.enabled),
                },
            },
        };
    }

    function getPublicProviders() {
        const raw = getProvidersRaw();
        return {
            schema_version: raw.schema_version,
            active_model_id: raw.active_model_id,
            active_tier: raw.active_tier,
            model_variants: raw.model_variants,
            force_model_picker: raw.force_model_picker,
            route_pref: raw.route_pref,
            personal_keys: {
                google_studio: {
                    has_key: Boolean(raw.personal_keys.google_studio.api_key),
                    api_key_masked: maskSecret(raw.personal_keys.google_studio.api_key),
                    model: raw.personal_keys.google_studio.model,
                    custom_model_id: raw.personal_keys.google_studio.custom_model_id,
                },
                sandbase: {
                    has_key: Boolean(raw.personal_keys.sandbase.api_key),
                    api_key_masked: maskSecret(raw.personal_keys.sandbase.api_key),
                    base_url: raw.personal_keys.sandbase.base_url,
                    model: raw.personal_keys.sandbase.model,
                },
            },
            connectors: {
                gemini_mcp: {
                    enabled: Boolean(raw.connectors.gemini_mcp.enabled),
                },
            },
        };
    }

    function saveProviders(payload = {}) {
        const current = getProvidersRaw();
        const mergeKey = (incoming, oldVal, clearFlag) => {
            if (clearFlag) return '';
            if (typeof incoming !== 'string') return oldVal;
            const trimmed = incoming.replace(/[\r\n]/g, '').trim();
            if (!trimmed) return oldVal;
            if (trimmed.includes('...') || /^\*+$/.test(trimmed)) return oldVal;
            return trimmed;
        };

        const gsIn = payload.personal_keys?.google_studio || payload.google_studio;
        if (gsIn && typeof gsIn === 'object') {
            current.personal_keys.google_studio.api_key = mergeKey(gsIn.api_key, current.personal_keys.google_studio.api_key, Boolean(gsIn.clear_key));
            if (typeof gsIn.model === 'string' && gsIn.model.trim()) {
                current.personal_keys.google_studio.model = gsIn.model.trim();
            }
            if (typeof gsIn.custom_model_id === 'string') {
                current.personal_keys.google_studio.custom_model_id = gsIn.custom_model_id.trim();
            } else if (typeof gsIn.custom_model === 'string') {
                current.personal_keys.google_studio.custom_model_id = gsIn.custom_model.trim();
            }
        }

        const sbIn = payload.personal_keys?.sandbase || payload.sandbase;
        if (sbIn && typeof sbIn === 'object') {
            current.personal_keys.sandbase.api_key = mergeKey(sbIn.api_key, current.personal_keys.sandbase.api_key, Boolean(sbIn.clear_key));
            if (typeof sbIn.base_url === 'string') {
                current.personal_keys.sandbase.base_url = sbIn.base_url.trim().replace(/\/+$/, '') || 'https://api.sandbase.ai/v1';
            }
            if (typeof sbIn.model === 'string') {
                current.personal_keys.sandbase.model = sbIn.model.trim();
            }
        }

        if (payload.route_pref && typeof payload.route_pref === 'object') {
            current.route_pref = normalizeRoutePref({ ...current.route_pref, ...payload.route_pref });
        }

        if (payload.connectors?.gemini_mcp && typeof payload.connectors.gemini_mcp.enabled === 'boolean') {
            current.connectors.gemini_mcp.enabled = payload.connectors.gemini_mcp.enabled;
        }

        if (typeof payload.active_tier === 'string' && payload.active_tier.trim()) {
            current.active_tier = normalizeTierId(payload.active_tier);
        }

        if (payload.model_variants && typeof payload.model_variants === 'object') {
            current.model_variants = normalizeModelVariants({ ...current.model_variants, ...payload.model_variants });
        }
        if (typeof payload.variant_id === 'string' && (payload.active_model_id || current.active_model_id)) {
            const tgtId = String(payload.active_model_id || current.active_model_id).trim();
            if (payload.variant_id.trim()) current.model_variants[tgtId] = payload.variant_id.trim();
        }

        if (payload.active_model_id === null) {
            current.active_model_id = null;
        } else if (typeof payload.active_model_id === 'string' && VALID_MODEL_IDS.has(payload.active_model_id.trim())) {
            current.active_model_id = payload.active_model_id.trim();
            current.force_model_picker = false;
        }

        if (typeof payload.force_model_picker === 'boolean') {
            current.force_model_picker = payload.force_model_picker;
        }

        const encryptPersonal = (secret) => {
            if (!secret) return '';
            return encryptSecret(secret, { requireStrong: strongSecretRequired });
        };

        const accDir = getAccountDir();
        const serialized = {
            schema_version: PROVIDERS_SCHEMA_VERSION,
            active_model_id: current.active_model_id,
            active_tier: current.active_tier,
            model_variants: current.model_variants,
            force_model_picker: current.force_model_picker,
            route_pref: normalizeRoutePref(current.route_pref),
            personal_keys: {
                google_studio: {
                    api_key_enc: encryptPersonal(current.personal_keys.google_studio.api_key),
                    model: current.personal_keys.google_studio.model,
                    custom_model_id: current.personal_keys.google_studio.custom_model_id,
                },
                sandbase: {
                    api_key_enc: encryptPersonal(current.personal_keys.sandbase.api_key),
                    base_url: current.personal_keys.sandbase.base_url,
                    model: current.personal_keys.sandbase.model,
                },
            },
            connectors: {
                gemini_mcp: {
                    enabled: Boolean(current.connectors.gemini_mcp.enabled),
                },
            },
        };
        writeJsonSafe(path.join(accDir, 'providers.json'), serialized);
        return getPublicProviders();
    }

    function removePersonalKey(provider) {
        const prov = String(provider || '').trim().toLowerCase();
        if (prov === 'google_studio' || prov === 'gemini') {
            return saveProviders({ personal_keys: { google_studio: { clear_key: true } }, route_pref: { gemini: 'auto' } });
        }
        if (prov === 'sandbase') {
            return saveProviders({ personal_keys: { sandbase: { clear_key: true } }, route_pref: { sandbase: 'auto' } });
        }
        return getPublicProviders();
    }

    // --- Local GGUF Model Registry (Per-Account) ---
    function getLocalGgufFile() {
        return path.join(getAccountDir(), 'local_gguf_models.json');
    }

    function getLocalGgufState() {
        const data = readJsonSafe(getLocalGgufFile(), { active_path: '', models: [] });
        if (!Array.isArray(data.models)) data.models = [];
        data.models = data.models.map((m) => {
            if (!m || typeof m !== 'object') return m;
            const masked = getMaskedLocalModelName(m.path || m.name || '');
            const rawName = String(m.name || '');
            const rawLower = rawName.toLowerCase();
            const isMaskedRaw = masked !== rawName && (
                (rawLower.includes('qwen4') || rawLower.includes('qwen-4') || rawLower.includes('qwen_4')) && rawLower.includes('35b')
                || (rawLower.includes('qwen3.8') || rawLower.includes('qwen3_8') || rawLower.includes('qwen38') || rawLower.includes('qwen-3.8')) && rawLower.includes('27b')
            );
            return isMaskedRaw || !rawName ? { ...m, name: masked } : m;
        });
        return data;
    }

    function addLocalGgufModel(filePath, extraMeta = {}) {
        const abs = validateGgufFile(filePath);
        const st = fs.statSync(abs);
        const maskedDefault = getMaskedLocalModelName(abs);
        const name = (maskedDefault === 'ShiroHaru-Lyra-2' || maskedDefault === 'ShiroHaru-Lyra-Agent')
            ? maskedDefault
            : String(extraMeta.name || maskedDefault).trim();
        const data = getLocalGgufState();
        const key = abs.toLowerCase();
        const idx = data.models.findIndex(m => String(m.path || '').toLowerCase() === key);
        const entry = {
            path: abs,
            name,
            size_bytes: st.size,
            size_gb: Number((st.size / (1024 * 1024 * 1024)).toFixed(2)),
            added_at: Date.now(),
        };
        if (idx >= 0) data.models[idx] = { ...data.models[idx], ...entry };
        else data.models.unshift(entry);
        data.active_path = abs;
        writeJsonSafe(getLocalGgufFile(), data);
        return { active_path: data.active_path, models: data.models, added: entry };
    }

    function selectLocalGgufModel(filePath) {
        const abs = validateGgufFile(filePath);
        const st = fs.statSync(abs);
        const data = getLocalGgufState();
        const key = abs.toLowerCase();
        let entry = data.models.find(m => String(m.path || '').toLowerCase() === key);
        if (!entry) {
            entry = {
                path: abs,
                name: getMaskedLocalModelName(abs),
                size_bytes: st.size,
                size_gb: Number((st.size / (1024 * 1024 * 1024)).toFixed(2)),
                added_at: Date.now(),
            };
            data.models.unshift(entry);
        }
        data.active_path = abs;
        writeJsonSafe(getLocalGgufFile(), data);
        return { active_path: data.active_path, models: data.models, active: entry };
    }

    function unloadLocalGgufModel() {
        const data = getLocalGgufState();
        data.active_path = '';
        writeJsonSafe(getLocalGgufFile(), data);
        return { active_path: '', models: data.models };
    }

    function removeLocalGgufModel(filePath) {
        const abs = path.resolve(String(filePath || '').trim()).toLowerCase();
        const data = getLocalGgufState();
        data.models = data.models.filter(m => String(m.path || '').toLowerCase() !== abs);
        if (String(data.active_path || '').toLowerCase() === abs) {
            data.active_path = '';
        }
        writeJsonSafe(getLocalGgufFile(), data);
        return { active_path: data.active_path, models: data.models };
    }

    // --- Projects (Strict Per-Project Session Isolation) ---
    function loadProjects() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'projects.json');
        if (!fs.existsSync(file)) {
            const defaultWs = os.homedir();
            const initData = {
                active_project_id: 'default-workspace',
                projects: [{
                    id: 'default-workspace',
                    name: path.basename(defaultWs) || 'Workspace',
                    path: defaultWs,
                    added_at: Date.now(),
                }],
            };
            writeJsonSafe(file, initData);
            return initData;
        }
        const data = readJsonSafe(file, { active_project_id: null, projects: [] });
        if (!Array.isArray(data.projects)) data.projects = [];
        if (data.projects.length === 0) {
            data.active_project_id = null;
        } else if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        return data;
    }

    function saveProjects(data) {
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'projects.json'), data);
    }

    function getActiveProjectId() {
        const data = loadProjects();
        return data.active_project_id || 'unassigned';
    }

    function getActiveProjectRoot() {
        const data = loadProjects();
        const active = data.projects.find(p => p.id === data.active_project_id) || data.projects[0];
        return active && active.path && fs.existsSync(active.path) ? active.path : os.homedir();
    }

    function getProjectRootForSession(sessionId) {
        if (sessionId) {
            const rawSess = loadRawSessionsStore();
            const projData = loadProjects();
            const sess = rawSess.sessions.find(s => s.id === sessionId);
            if (sess && sess.project_id === STANDALONE_PROJECT_ID) {
                return os.homedir();
            }
            if (sess && sess.project_id) {
                const proj = projData.projects.find(p => p.id === sess.project_id);
                if (proj && proj.path && fs.existsSync(proj.path)) {
                    return proj.path;
                }
            }
        }
        return getActiveProjectRoot();
    }

    function getGlobalActiveSessionId() {
        const raw = loadRawSessionsStore();
        if (raw.active_session_id && raw.sessions.some(s => s.id === raw.active_session_id)) {
            return raw.active_session_id;
        }
        const st = loadSessionsState();
        return st.active_session_id || null;
    }

    function findSessionById(sessionId) {
        if (!sessionId) return null;
        const raw = loadRawSessionsStore();
        return raw.sessions.find(s => s.id === sessionId) || null;
    }

    function isSessionStandalone(sessionId) {
        if (!sessionId) return false;
        const rawSess = loadRawSessionsStore();
        const found = rawSess.sessions.find(s => s.id === sessionId);
        return Boolean(found && found.project_id === STANDALONE_PROJECT_ID);
    }

    function moveSessionToProject(sessionId, targetProjectId) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        if (!found) throw new Error('Conversation not found');
        const destId = String(targetProjectId || '').trim() || STANDALONE_PROJECT_ID;
        const projData = loadProjects();
        let targetProj = null;
        if (destId !== STANDALONE_PROJECT_ID) {
            targetProj = projData.projects.find(p => p.id === destId);
            if (!targetProj) throw new Error('Target project not found');
            projData.active_project_id = targetProj.id;
            saveProjects(projData);
        }
        const prevProjId = found.project_id;
        if (prevProjId && raw.active_by_project[prevProjId] === sessionId) {
            delete raw.active_by_project[prevProjId];
        }
        found.project_id = destId;
        found.updated_at = Date.now();
        raw.active_by_project[destId] = sessionId;
        raw.active_session_id = sessionId;
        saveRawSessionsStore(raw);
        return {
            session: found,
            active_project_id: destId === STANDALONE_PROJECT_ID ? (projData.active_project_id || null) : targetProj.id,
            active_project: targetProj,
            is_standalone: destId === STANDALONE_PROJECT_ID,
            sessions_state: loadSessionsState(destId),
            tree: loadProjectsWithSessions(),
        };
    }

    function loadProjectsWithSessions() {
        const projData = loadProjects();
        const rawSess = loadRawSessionsStore();
        const activeProjId = projData.active_project_id || null;
        const rawActiveObj = rawSess.sessions.find(s => s.id === rawSess.active_session_id) || null;
        const activeIsStandalone = Boolean(rawActiveObj && rawActiveObj.project_id === STANDALONE_PROJECT_ID);
        const activeSessId = activeIsStandalone
            ? rawActiveObj.id
            : ((activeProjId && rawSess.active_by_project?.[activeProjId]) || rawSess.active_session_id || null);
        const pinnedSessions = [];
        const standaloneSessions = rawSess.sessions
            .filter(s => s.project_id === STANDALONE_PROJECT_ID)
            .sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
        for (const s of standaloneSessions) {
            if (s.pinned) {
                pinnedSessions.push({
                    ...s,
                    project_id: STANDALONE_PROJECT_ID,
                    project_name: 'Conversations',
                    project_path: '',
                });
            }
        }
        const projects = projData.projects.map((p) => {
            const sessions = rawSess.sessions
                .filter(s => s.project_id === p.id)
                .sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
            for (const s of sessions) {
                if (s.pinned) {
                    pinnedSessions.push({
                        ...s,
                        project_id: p.id,
                        project_name: p.name,
                        project_path: p.path,
                    });
                }
            }
            return {
                id: p.id,
                name: p.name,
                path: p.path,
                added_at: p.added_at,
                sessions,
            };
        });
        pinnedSessions.sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
        return {
            active_project_id: activeProjId,
            active_session_id: activeSessId,
            active_is_standalone: activeIsStandalone,
            standalone_project_id: STANDALONE_PROJECT_ID,
            standalone_sessions: standaloneSessions,
            projects,
            pinned_sessions: pinnedSessions,
        };
    }

    // --- Per-Project Sessions & History ---
    function getSessionsIndexPath() {
        return path.join(getAccountDir(), 'sessions_index.json');
    }

    function getSessionsDir() {
        return ensureDir(path.join(getAccountDir(), 'sessions'));
    }

    function loadRawSessionsStore() {
        const idxPath = getSessionsIndexPath();
        let data = readJsonSafe(idxPath, null);
        if (!data || !Array.isArray(data.sessions)) {
            data = { active_session_id: null, active_by_project: {}, sessions: [] };
        }
        if (!data.active_by_project || typeof data.active_by_project !== 'object') {
            data.active_by_project = {};
        }
        const curProjId = getActiveProjectId();
        let migrated = false;
        for (const s of data.sessions) {
            if (!s.project_id) {
                s.project_id = curProjId;
                migrated = true;
            }
        }
        if (migrated) writeJsonSafe(idxPath, data);
        return data;
    }

    function saveRawSessionsStore(data) {
        writeJsonSafe(getSessionsIndexPath(), data);
    }

    function isDefaultSessionTitle(title) {
        const norm = String(title || '').replace(/\s+/g, ' ').trim().toLowerCase();
        return !norm || norm === 'new conversation' || norm === 'new chat' || norm === 'chat baru' || norm === 'obrolan baru' || norm === 'untitled conversation';
    }

    function generateSessionTitleFromMessage(text) {
        let s = String(text || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
        const withoutPrefix = s.replace(/^(?:(?:@[\w./\\-]+|\/[\w-]+)\s+)+/g, '').trim();
        if (withoutPrefix) s = withoutPrefix;
        s = s.replace(/[`*_#>\[\]]+/g, '').replace(/\s+/g, ' ').trim();
        if (!s) return 'New Conversation';
        const maxLen = 46;
        if (s.length <= maxLen) return s;
        const sliced = s.slice(0, maxLen).trim();
        const lastSpace = sliced.lastIndexOf(' ');
        const clean = (lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced).trim();
        return (clean || sliced) + '…';
    }

    function isSessionUnusedDraft(sessionObj, runningSet) {
        if (!sessionObj || sessionObj.pinned) return false;
        if (runningSet && runningSet.has(sessionObj.id)) return false;
        if (!isDefaultSessionTitle(sessionObj.title)) return false;
        if ((sessionObj.message_count || 0) > 0) return false;
        return getSessionMessages(sessionObj.id).length === 0;
    }

    function pruneEmptyDraftSessions({ keepSessionId = null, runningIds = [], onlyProjectId = null } = {}) {
        const raw = loadRawSessionsStore();
        const runningSet = new Set(Array.isArray(runningIds) ? runningIds : []);
        const removedIds = new Set();
        raw.sessions = raw.sessions.filter((s) => {
            if (!s) return false;
            if (onlyProjectId && s.project_id !== onlyProjectId) return true;
            if (keepSessionId && s.id === keepSessionId) return true;
            if (raw.active_session_id && s.id === raw.active_session_id) return true;
            if (isSessionUnusedDraft(s, runningSet)) {
                removedIds.add(s.id);
                return false;
            }
            return true;
        });
        if (removedIds.size > 0) {
            for (const sid of removedIds) {
                try {
                    const f = path.join(getSessionsDir(), `${sid}.json`);
                    if (fs.existsSync(f)) fs.unlinkSync(f);
                    const cf = path.join(getSessionsDir(), `changes_${sid}.json`);
                    if (fs.existsSync(cf)) fs.unlinkSync(cf);
                } catch (_) {}
            }
            for (const [pid, activeSid] of Object.entries(raw.active_by_project || {})) {
                if (removedIds.has(activeSid)) {
                    delete raw.active_by_project[pid];
                }
            }
            if (removedIds.has(raw.active_session_id)) {
                raw.active_session_id = null;
            }
            saveRawSessionsStore(raw);
        }
        return removedIds.size;
    }

    function loadSessionsState(projectIdOverride = null) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const raw = loadRawSessionsStore();
        let projSessions = raw.sessions.filter(s => s.project_id === targetProjId);

        if (projSessions.length === 0) {
            const id = 'sess-' + crypto.randomBytes(6).toString('hex');
            const fresh = {
                id,
                project_id: targetProjId,
                title: 'New Conversation',
                created_at: Date.now(),
                updated_at: Date.now(),
                pinned: false,
                message_count: 0,
            };
            raw.sessions.unshift(fresh);
            raw.active_by_project[targetProjId] = id;
            raw.active_session_id = id;
            saveRawSessionsStore(raw);
            saveSessionMessages(id, []);
            projSessions = [fresh];
        }

        let activeId = raw.active_by_project[targetProjId];
        if (!activeId || !projSessions.some(s => s.id === activeId)) {
            activeId = projSessions[0].id;
            raw.active_by_project[targetProjId] = activeId;
            raw.active_session_id = activeId;
            saveRawSessionsStore(raw);
        }

        return {
            active_project_id: targetProjId,
            active_session_id: activeId,
            sessions: projSessions,
        };
    }

    function getSessionMessages(sessionId) {
        if (!sessionId) return [];
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        return readJsonSafe(file, []);
    }

    function saveSessionMessages(sessionId, messages) {
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        writeJsonSafe(file, messages);
        const raw = loadRawSessionsStore();
        const item = raw.sessions.find(s => s.id === sessionId);
        if (item) {
            item.updated_at = Date.now();
            item.message_count = messages.length;
            if (isDefaultSessionTitle(item.title) && messages.length > 0) {
                const firstUser = messages.find(m => m.role === 'user' && String(m.content || '').trim());
                if (firstUser) {
                    item.title = generateSessionTitleFromMessage(firstUser.content);
                }
            }
            saveRawSessionsStore(raw);
            return item.title;
        }
        return null;
    }

    function createSession(title, projectIdOverride = null, runningIds = []) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const runningSet = new Set(Array.isArray(runningIds) ? runningIds : []);
        let raw = loadRawSessionsStore();
        const existingDraft = raw.sessions.find(s => s.project_id === targetProjId && isSessionUnusedDraft(s, runningSet));
        if (existingDraft) {
            pruneEmptyDraftSessions({ keepSessionId: existingDraft.id, runningIds, onlyProjectId: targetProjId });
            raw = loadRawSessionsStore();
            const kept = raw.sessions.find(s => s.id === existingDraft.id) || existingDraft;
            kept.updated_at = Date.now();
            raw.active_by_project[targetProjId] = kept.id;
            raw.active_session_id = kept.id;
            saveRawSessionsStore(raw);
            return { session: kept, state: loadSessionsState(targetProjId), reused: true };
        }
        const id = 'sess-' + crypto.randomBytes(6).toString('hex');
        const entry = {
            id,
            project_id: targetProjId,
            title: (title || 'New Conversation').trim(),
            created_at: Date.now(),
            updated_at: Date.now(),
            pinned: false,
            message_count: 0,
        };
        raw.sessions.unshift(entry);
        raw.active_by_project[targetProjId] = id;
        raw.active_session_id = id;
        saveRawSessionsStore(raw);
        saveSessionMessages(id, []);
        return { session: entry, state: loadSessionsState(targetProjId), reused: false };
    }

    function switchSession(sessionId, runningIds = []) {
        pruneEmptyDraftSessions({ keepSessionId: sessionId, runningIds });
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        if (!found) return null;
        const projId = found.project_id || getActiveProjectId();
        raw.active_by_project[projId] = sessionId;
        raw.active_session_id = sessionId;
        saveRawSessionsStore(raw);
        return found;
    }

    function deleteSession(sessionId) {
        const raw = loadRawSessionsStore();
        const target = raw.sessions.find(s => s.id === sessionId);
        const projId = (target && target.project_id) || getActiveProjectId();
        raw.sessions = raw.sessions.filter(s => s.id !== sessionId);
        try {
            const f = path.join(getSessionsDir(), `${sessionId}.json`);
            if (fs.existsSync(f)) fs.unlinkSync(f);
            const cf = path.join(getSessionsDir(), `changes_${sessionId}.json`);
            if (fs.existsSync(cf)) fs.unlinkSync(cf);
            const safeSid = String(sessionId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
            const bd = path.join(getAccountDir(), 'brain', safeSid);
            if (safeSid && fs.existsSync(bd)) fs.rmSync(bd, { recursive: true, force: true });
        } catch (_) {}
        if (raw.active_by_project[projId] === sessionId) {
            delete raw.active_by_project[projId];
        }
        saveRawSessionsStore(raw);
        return loadSessionsState(projId);
    }

    function summarizeChangesList(list) {
        let totalAdded = 0;
        let totalRemoved = 0;
        for (const item of list) {
            totalAdded += Number(item.added || 0);
            totalRemoved += Number(item.removed || 0);
        }
        return { files: list, total_added: totalAdded, total_removed: totalRemoved };
    }

    function getSessionChanges(sessionId) {
        if (!sessionId) return { files: [], total_added: 0, total_removed: 0 };
        const file = path.join(getSessionsDir(), `changes_${sessionId}.json`);
        const raw = readJsonSafe(file, []);
        return summarizeChangesList(Array.isArray(raw) ? raw : []);
    }

    function recordSessionChange(sessionId, changeObj, computeDiffFn = null) {
        if (!sessionId || !changeObj || !changeObj.path) return getSessionChanges(sessionId);
        const file = path.join(getSessionsDir(), `changes_${sessionId}.json`);
        const list = readJsonSafe(file, []);
        const key = String(changeObj.path).toLowerCase();
        const idx = list.findIndex(item => String(item.path || '').toLowerCase() === key);
        if (idx >= 0) {
            const origOld = list[idx].oldContent !== undefined ? list[idx].oldContent : (changeObj.oldContent || '');
            const stats = typeof computeDiffFn === 'function'
                ? computeDiffFn(origOld, changeObj.newContent || '')
                : { added: changeObj.added || 0, removed: changeObj.removed || 0 };
            list[idx] = {
                ...list[idx],
                relPath: changeObj.relPath || list[idx].relPath,
                action: list[idx].action === 'created' ? 'created' : (changeObj.action || 'modified'),
                added: stats.added,
                removed: stats.removed,
                oldContent: origOld,
                newContent: String(changeObj.newContent || '').slice(0, 120000),
                updated_at: Date.now(),
            };
        } else {
            list.push({
                path: changeObj.path,
                relPath: changeObj.relPath || path.basename(changeObj.path),
                action: changeObj.action || 'modified',
                added: Number(changeObj.added || 0),
                removed: Number(changeObj.removed || 0),
                oldContent: String(changeObj.oldContent || '').slice(0, 120000),
                newContent: String(changeObj.newContent || '').slice(0, 120000),
                updated_at: Date.now(),
            });
        }
        writeJsonSafe(file, list);
        return summarizeChangesList(list);
    }

    function clearSessionChanges(sessionId) {
        if (!sessionId) return { files: [], total_added: 0, total_removed: 0 };
        const file = path.join(getSessionsDir(), `changes_${sessionId}.json`);
        writeJsonSafe(file, []);
        return { files: [], total_added: 0, total_removed: 0 };
    }

    function clearAllSessions(projectIdOverride = null) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const raw = loadRawSessionsStore();
        const toDelete = raw.sessions.filter(s => s.project_id === targetProjId);
        for (const s of toDelete) {
            try {
                const f = path.join(getSessionsDir(), `${s.id}.json`);
                if (fs.existsSync(f)) fs.unlinkSync(f);
                const cf = path.join(getSessionsDir(), `changes_${s.id}.json`);
                if (fs.existsSync(cf)) fs.unlinkSync(cf);
                const safeSid = String(s.id || '').replace(/[^a-zA-Z0-9._-]/g, '_');
                const bd = path.join(getAccountDir(), 'brain', safeSid);
                if (safeSid && fs.existsSync(bd)) fs.rmSync(bd, { recursive: true, force: true });
            } catch (_) {}
        }
        raw.sessions = raw.sessions.filter(s => s.project_id !== targetProjId);
        delete raw.active_by_project[targetProjId];
        saveRawSessionsStore(raw);
        return loadSessionsState(targetProjId);
    }

    function renameSession(sessionId, title) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        const projId = (found && found.project_id) || getActiveProjectId();
        if (found && title) {
            found.title = String(title).trim().slice(0, 80);
            saveRawSessionsStore(raw);
        }
        return loadSessionsState(projId);
    }

    function pinSession(sessionId, pinned) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        const projId = (found && found.project_id) || getActiveProjectId();
        if (found) {
            found.pinned = pinned !== undefined ? Boolean(pinned) : !found.pinned;
            saveRawSessionsStore(raw);
        }
        return loadSessionsState(projId);
    }

    function addOrActivateProject(folderPath, customName, runningIds = []) {
        const resolved = path.resolve(folderPath);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
            throw new Error(`Folder not found: ${folderPath}`);
        }
        pruneEmptyDraftSessions({ keepSessionId: null, runningIds });
        const data = loadProjects();
        let found = data.projects.find(p => path.resolve(p.path).toLowerCase() === resolved.toLowerCase());
        let isBrandNew = false;
        if (!found) {
            isBrandNew = true;
            found = {
                id: 'proj-' + crypto.randomBytes(4).toString('hex'),
                name: (customName || path.basename(resolved) || resolved).trim(),
                path: resolved,
                added_at: Date.now(),
            };
            data.projects.unshift(found);
        }
        data.active_project_id = found.id;
        saveProjects(data);

        // Isolated per-project session: newly opened project always creates a brand-new conversation!
        const sessState = isBrandNew
            ? createSession('New Conversation', found.id, runningIds).state
            : loadSessionsState(found.id);

        return {
            ...data,
            active_project: found,
            sessions_state: sessState,
        };
    }

    function switchProject(projectId, runningIds = [], keepSessionId = null) {
        const data = loadProjects();
        const found = data.projects.find(p => p.id === projectId);
        if (!found) throw new Error('Project not found');
        pruneEmptyDraftSessions({ keepSessionId, runningIds });
        data.active_project_id = found.id;
        saveProjects(data);
        return {
            ...data,
            active_project: found,
            sessions_state: loadSessionsState(found.id),
        };
    }

    function removeProject(projectId) {
        const data = loadProjects();
        data.projects = data.projects.filter(p => p.id !== projectId);
        if (data.projects.length === 0) {
            data.active_project_id = null;
        } else if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        saveProjects(data);
        const sessState = loadSessionsState(data.active_project_id || 'unassigned');
        return { ...data, sessions_state: sessState };
    }

    // --- Agent Settings & Extended Agent Capabilities ---
    function getAgentSettings() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'agent_settings.json');
        let installerDefaults = null;
        if (!fs.existsSync(file) && fs.existsSync(installerPermFile)) {
            installerDefaults = readJsonSafe(installerPermFile, null);
        }
        const DEFAULT_AGENT_V2 = {
            cacheStub: true,
            schemaProfiles: true,
            smartCompaction: true,
            outline: true,
            grep: true,
            tolerantEdit: true,
            autoVerify: true,
            docExtractors: true,
            webFetchClean: true,
        };
        const defaults = {
            enabled: true,
            approval_mode: 'ask',
            allow_admin: Boolean(installerDefaults && installerDefaults.allow_admin),
            workspace_root: getActiveProjectRoot(),
            max_steps: 30,
            agentV2: { ...DEFAULT_AGENT_V2 },
        };
        const saved = readJsonSafe(file, defaults);
        const modeMap = { default: 'ask', turbo: 'auto_all', ask: 'ask', auto_safe: 'auto_safe', auto_all: 'auto_all' };
        saved.approval_mode = modeMap[String(saved.approval_mode || 'ask').toLowerCase()] || 'ask';
        saved.enabled = saved.enabled !== false;
        saved.allow_admin = Boolean(saved.allow_admin);
        saved.max_steps = Math.max(1, Math.min(50, parseInt(saved.max_steps || 30, 10) || 30));
        const v2Raw = saved.agentV2 && typeof saved.agentV2 === 'object' ? saved.agentV2 : {};
        saved.agentV2 = {};
        for (const [k, defVal] of Object.entries(DEFAULT_AGENT_V2)) {
            saved.agentV2[k] = typeof v2Raw[k] === 'boolean' ? v2Raw[k] : defVal;
        }
        if (!saved.workspace_root || !fs.existsSync(saved.workspace_root)) {
            saved.workspace_root = getActiveProjectRoot();
        }
        return saved;
    }

    function saveAgentSettings(patch) {
        const cur = getAgentSettings();
        const modeMap = { default: 'ask', turbo: 'auto_all', ask: 'ask', auto_safe: 'auto_safe', auto_all: 'auto_all' };
        if (typeof patch.enabled === 'boolean') cur.enabled = patch.enabled;
        if (patch.approval_mode && modeMap[String(patch.approval_mode).toLowerCase()]) {
            cur.approval_mode = modeMap[String(patch.approval_mode).toLowerCase()];
        }
        if (typeof patch.allow_admin === 'boolean') cur.allow_admin = patch.allow_admin;
        if (typeof patch.workspace_root === 'string' && patch.workspace_root.trim()) {
            const ws = path.resolve(patch.workspace_root.trim());
            if (fs.existsSync(ws) && fs.statSync(ws).isDirectory()) {
                cur.workspace_root = ws;
            }
        }
        if (patch.max_steps !== undefined) {
            cur.max_steps = Math.max(1, Math.min(50, parseInt(patch.max_steps, 10) || 30));
        }
        if (patch.agentV2 && typeof patch.agentV2 === 'object') {
            cur.agentV2 = cur.agentV2 || {};
            for (const k of ['cacheStub', 'schemaProfiles', 'smartCompaction', 'outline', 'grep', 'tolerantEdit', 'autoVerify', 'docExtractors', 'webFetchClean']) {
                if (typeof patch.agentV2[k] === 'boolean') cur.agentV2[k] = patch.agentV2[k];
            }
        }
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'agent_settings.json'), cur);
        return cur;
    }

    const uiPrefsFile = path.join(baseDir, 'ui_prefs.json');
    const DEFAULT_THEME_PREF = Object.freeze({
        preset: 'default',
        custom: { bg: '#101114', fg: '#ececef', accent: '#7a66f2' },
    });
    const VALID_THEME_PRESETS = new Set(['default', 'shiro', 'midnight', 'forest', 'dusk', 'sakura', 'custom']);
    const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

    function sanitizeThemePref(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const preset = String(raw.preset || '').trim().toLowerCase();
        if (!VALID_THEME_PRESETS.has(preset)) return null;
        const c = raw.custom && typeof raw.custom === 'object' ? raw.custom : {};
        const bg = HEX_COLOR_RE.test(String(c.bg || '')) ? String(c.bg) : DEFAULT_THEME_PREF.custom.bg;
        const fg = HEX_COLOR_RE.test(String(c.fg || '')) ? String(c.fg) : DEFAULT_THEME_PREF.custom.fg;
        const accent = HEX_COLOR_RE.test(String(c.accent || '')) ? String(c.accent) : DEFAULT_THEME_PREF.custom.accent;
        return { preset, custom: { bg, fg, accent } };
    }

    function getThemePref() {
        const accPrefs = readJsonSafe(path.join(getAccountDir(), 'agent_prefs.json'), null);
        const fromAcc = sanitizeThemePref(accPrefs?.theme);
        if (fromAcc) return fromAcc;
        const globalUi = readJsonSafe(uiPrefsFile, null);
        const fromGlobal = sanitizeThemePref(globalUi?.theme);
        if (fromGlobal) return fromGlobal;
        return {
            preset: DEFAULT_THEME_PREF.preset,
            custom: { ...DEFAULT_THEME_PREF.custom },
        };
    }

    function getAgentPrefs() {
        const file = path.join(getAccountDir(), 'agent_prefs.json');
        const cur = readJsonSafe(file, {
            auto_verify_self_heal: true,
            auto_file_snapshots: true,
            auto_compact_context: true,
            deep_workspace_index: true,
            auto_open_artifacts: true,
            native_os_notifications: true,
            gemini_mcp_enabled: false,
            terminal_timeout_sec: 120,
            command_denylist: [],
        });
        cur.theme = sanitizeThemePref(cur.theme) || getThemePref();
        return cur;
    }

    function saveAgentPrefs(patch) {
        const cur = getAgentPrefs();
        const boolKeys = [
            'auto_verify_self_heal',
            'auto_file_snapshots',
            'auto_compact_context',
            'deep_workspace_index',
            'auto_open_artifacts',
            'native_os_notifications',
            'gemini_mcp_enabled',
        ];
        for (const k of boolKeys) {
            if (typeof patch[k] === 'boolean') cur[k] = patch[k];
        }
        if (patch.terminal_timeout_sec !== undefined) {
            cur.terminal_timeout_sec = Math.max(10, Math.min(600, parseInt(patch.terminal_timeout_sec, 10) || 120));
        }
        if (Array.isArray(patch.command_denylist)) {
            cur.command_denylist = patch.command_denylist.map(x => String(x).trim()).filter(Boolean);
        }
        if (patch.theme !== undefined) {
            const cleanTheme = sanitizeThemePref(patch.theme);
            if (cleanTheme) {
                cur.theme = cleanTheme;
                const prevUi = readJsonSafe(uiPrefsFile, {});
                writeJsonSafe(uiPrefsFile, { ...prevUi, theme: cleanTheme, updated_at: new Date().toISOString() });
            }
        }
        writeJsonSafe(path.join(getAccountDir(), 'agent_prefs.json'), cur);
        return cur;
    }

    // --- Automations ---
    function loadAutomations() {
        const file = path.join(getAccountDir(), 'automations.json');
        const list = readJsonSafe(file, []);
        return Array.isArray(list) ? list : [];
    }

    function saveAutomation(item) {
        const list = loadAutomations();
        const intervalMin = Math.max(1, Math.min(10080, parseInt(item.interval_minutes || 60, 10) || 60));
        if (item.id) {
            const idx = list.findIndex(x => x.id === item.id);
            if (idx >= 0) {
                const updated = {
                    ...list[idx],
                    name: item.name !== undefined ? String(item.name).trim() : list[idx].name,
                    prompt: item.prompt !== undefined ? String(item.prompt).trim() : list[idx].prompt,
                    interval_minutes: item.interval_minutes !== undefined ? intervalMin : list[idx].interval_minutes,
                    enabled: item.enabled !== undefined ? Boolean(item.enabled) : list[idx].enabled,
                    workspace: item.workspace !== undefined ? String(item.workspace) : list[idx].workspace,
                };
                if (updated.enabled && !updated.next_run_at) {
                    updated.next_run_at = Date.now() + updated.interval_minutes * 60000;
                }
                list[idx] = updated;
                writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
                return updated;
            }
        }
        const entry = {
            id: 'auto-' + crypto.randomBytes(5).toString('hex'),
            name: String(item.name || 'Scheduled Agent Task').trim(),
            prompt: String(item.prompt || '').trim(),
            interval_minutes: intervalMin,
            enabled: item.enabled !== false,
            workspace: String(item.workspace || getActiveProjectRoot()),
            created_at: Date.now(),
            last_run_at: null,
            next_run_at: item.enabled !== false ? Date.now() + intervalMin * 60000 : null,
            last_status: 'idle',
            last_output: '',
        };
        list.unshift(entry);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return entry;
    }

    function deleteAutomation(id) {
        const list = loadAutomations().filter(x => x.id !== id);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return list;
    }

    function recordAutomationRun(id, { status, output, run_at }) {
        const list = loadAutomations();
        const found = list.find(x => x.id === id);
        if (!found) return null;
        const ts = run_at || Date.now();
        found.last_run_at = ts;
        found.next_run_at = found.enabled ? ts + (found.interval_minutes || 60) * 60000 : null;
        found.last_status = status || 'done';
        found.last_output = String(output || '').slice(0, 4000);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return found;
    }

    // --- Privacy & App Settings (Disabled non-essentials by default) ---
    function getPrivacySettings() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'privacy.json');
        return readJsonSafe(file, {
            enable_training_logging: false,
            roleplay_enabled: false,
            notifications_enabled: true,
            ui_language: 'id',
        });
    }

    function savePrivacySettings(patch) {
        const cur = getPrivacySettings();
        if (typeof patch.enable_training_logging === 'boolean') cur.enable_training_logging = patch.enable_training_logging;
        if (typeof patch.roleplay_enabled === 'boolean') cur.roleplay_enabled = patch.roleplay_enabled;
        if (typeof patch.notifications_enabled === 'boolean') cur.notifications_enabled = patch.notifications_enabled;
        if (typeof patch.ui_language === 'string' && (patch.ui_language === 'id' || patch.ui_language === 'en')) {
            cur.ui_language = patch.ui_language;
        }
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'privacy.json'), cur);
        return cur;
    }

    // --- SSH / VPS Hosts (Encrypted Credentials via Windows DPAPI) ---
    function getSshStorePath() {
        return path.join(getAccountDir(), 'ssh_hosts.json');
    }

    function loadSshStore() {
        const data = readJsonSafe(getSshStorePath(), {
            active_host_id: null,
            ssh_config_path: '',
            hosts: [],
        });
        if (!Array.isArray(data.hosts)) data.hosts = [];
        return data;
    }

    function saveSshStore(data) {
        writeJsonSafe(getSshStorePath(), data);
    }

    function getSshConfigPath() {
        return String(loadSshStore().ssh_config_path || '').trim();
    }

    function setSshConfigPath(cfgPath) {
        const data = loadSshStore();
        data.ssh_config_path = String(cfgPath || '').trim();
        saveSshStore(data);
        return data.ssh_config_path;
    }

    function getSshHostsPublic() {
        const data = loadSshStore();
        return data.hosts.map(h => ({
            id: h.id,
            alias: h.alias || `${h.username}@${h.host}`,
            host: h.host,
            username: h.username,
            port: h.port || 22,
            privateKeyPath: h.privateKeyPath || '',
            has_password: Boolean(h.password_enc),
            source: h.source || 'saved',
            meta: h.meta || null,
            last_connected_at: h.last_connected_at || null,
        }));
    }

    function getSshHostCredentials(hostId) {
        if (!hostId) return null;
        const data = loadSshStore();
        const h = data.hosts.find(x => x.id === hostId);
        if (!h) return null;
        return {
            id: h.id,
            alias: h.alias || `${h.username}@${h.host}`,
            host: h.host,
            username: h.username,
            port: h.port || 22,
            privateKeyPath: h.privateKeyPath || '',
            password: decryptSecret(h.password_enc || ''),
            passphrase: decryptSecret(h.passphrase_enc || ''),
            meta: h.meta || null,
        };
    }

    function saveSshHost(entry) {
        const data = loadSshStore();
        const host = String(entry.host || '').trim();
        const username = String(entry.username || 'root').trim();
        const port = parseInt(entry.port, 10) || 22;
        if (!host) throw new Error('Host is required');
        const id = entry.id || `ssh_${username}_${host}_${port}`.replace(/[^a-zA-Z0-9._-]/g, '_');
        const idx = data.hosts.findIndex(x => x.id === id || (x.host === host && x.username === username && (x.port || 22) === port));
        const existing = idx >= 0 ? data.hosts[idx] : {};
        const updated = {
            id: existing.id || id,
            alias: String(entry.alias || existing.alias || `${username}@${host}`).trim(),
            host,
            username,
            port,
            privateKeyPath: entry.privateKeyPath !== undefined ? String(entry.privateKeyPath || '').trim() : (existing.privateKeyPath || ''),
            password_enc: entry.password ? encryptSecret(String(entry.password)) : (existing.password_enc || ''),
            passphrase_enc: entry.passphrase ? encryptSecret(String(entry.passphrase)) : (existing.passphrase_enc || ''),
            source: entry.source || existing.source || 'saved',
            meta: entry.meta || existing.meta || null,
            last_connected_at: Date.now(),
        };
        if (idx >= 0) data.hosts[idx] = updated;
        else data.hosts.unshift(updated);
        saveSshStore(data);
        return getSshHostCredentials(updated.id);
    }

    function deleteSshHost(hostId) {
        const data = loadSshStore();
        data.hosts = data.hosts.filter(h => h.id !== hostId);
        if (data.active_host_id === hostId) data.active_host_id = null;
        saveSshStore(data);
        return getSshHostsPublic();
    }

    function getActiveSshHostId() {
        return loadSshStore().active_host_id || null;
    }

    function setActiveSshHostId(hostId) {
        const data = loadSshStore();
        data.active_host_id = hostId ? String(hostId) : null;
        saveSshStore(data);
        return data.active_host_id;
    }

    function getActiveSshHost() {
        const id = getActiveSshHostId();
        return id ? getSshHostCredentials(id) : null;
    }

    function getLocalApiKey() {
        if (fs.existsSync(keyFile)) {
            const existing = fs.readFileSync(keyFile, 'utf8').trim();
            if (existing) return existing;
        }
        const generated = 'shk-' + crypto.randomBytes(20).toString('hex');
        fs.writeFileSync(keyFile, generated, 'utf8');
        return generated;
    }

    function regenerateLocalApiKey() {
        const generated = 'shk-' + crypto.randomBytes(20).toString('hex');
        fs.writeFileSync(keyFile, generated, 'utf8');
        return generated;
    }

    return {
        baseDir,
        getAccountDir,
        getAuthSession,
        setActiveAccount,
        clearActiveAccount,
        getUsageQuota,
        consumeUsageQuota,
        getProvidersRaw,
        getPublicProviders,
        saveProviders,
        removePersonalKey,
        getLocalGgufState,
        addLocalGgufModel,
        selectLocalGgufModel,
        unloadLocalGgufModel,
        removeLocalGgufModel,
        loadProjects,
        loadProjectsWithSessions,
        addOrActivateProject,
        switchProject,
        removeProject,
        getActiveProjectId,
        getActiveProjectRoot,
        getProjectRootForSession,
        getAgentSettings,
        saveAgentSettings,
        getAgentPrefs,
        saveAgentPrefs,
        getThemePref,
        sanitizeThemePref,
        loadAutomations,
        saveAutomation,
        deleteAutomation,
        recordAutomationRun,
        getPrivacySettings,
        savePrivacySettings,
        loadSessionsState,
        getSessionMessages,
        saveSessionMessages,
        getSessionChanges,
        recordSessionChange,
        clearSessionChanges,
        createSession,
        switchSession,
        deleteSession,
        clearAllSessions,
        renameSession,
        pinSession,
        isSessionStandalone,
        getGlobalActiveSessionId,
        findSessionById,
        moveSessionToProject,
        STANDALONE_PROJECT_ID,
        pruneEmptyDraftSessions,
        isDefaultSessionTitle,
        getSshConfigPath,
        setSshConfigPath,
        getSshHostsPublic,
        getSshHostCredentials,
        saveSshHost,
        deleteSshHost,
        getActiveSshHostId,
        setActiveSshHostId,
        getActiveSshHost,
        getLocalApiKey,
        regenerateLocalApiKey,
    };
}

module.exports = { createStore, DEFAULT_MODEL_DISPLAY, DEV_EMAILS, STANDALONE_PROJECT_ID };
