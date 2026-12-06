const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { createStore } = require('../server/store');
const { resolveRoute, callLLMAgentTurn, parsePromptToolCalls, LLMError } = require('../server/llmProviders');
const { createAuthManager } = require('../server/authManager');
const { createEntitlementStore } = require('../server/entitlementStore');
const { createGatewayClient } = require('../server/gatewayClient');
const { createGatewayDiscovery, extractFirestoreGatewayUrl } = require('../server/gatewayDiscovery');
const { compareSemver, parseReleasePayload, createAutoUpdater } = require('../server/autoUpdater');
const { createAgentBackend } = require('../server/agentBackend');

function mkUrl(proto, host) {
    return [proto + ':', '', host].join('/');
}

function createMockSafeStorage() {
    const xor = (buf) => Buffer.from(buf.map(b => b ^ 0x5A));
    return {
        isEncryptionAvailable: () => true,
        encryptString: (plain) => xor(Buffer.from(String(plain), 'utf8')),
        decryptString: (buf) => xor(Buffer.from(buf)).toString('utf8'),
    };
}

function makeModels({ sh = 'locked', gh = 'locked', gf = 'locked', sb = 'locked' } = {}) {
    return {
        models: [
            { id: 'shiroharu', label: 'ShiroHaru', provider: 'shiroharu', tier: 'shiroharu', byok_allowed: false, access: sh },
            { id: 'gemini-high', label: 'Gemini High', provider: 'gemini', tier: 'gemini_high', byok_allowed: true, access: gh },
            { id: 'gemini-flash', label: 'Gemini Flash', provider: 'gemini', tier: 'gemini_standard', byok_allowed: true, access: gf },
            { id: 'sandbase', label: 'Sandbase AI', provider: 'sandbase', tier: 'sandbase', byok_allowed: true, access: sb },
        ],
    };
}

async function runDesktopTests() {
    let passed = 0;
    async function test(name, fn) {
        await fn();
        passed++;
        console.log(`  [PASS] ${name}`);
    }

    await test('resolveRoute truth table across auto/server/byok & ShiroHaru never uses BYOK (I3, I4)', async () => {
        const byokAll = {
            gemini: { api_key: 'user-gem-key', model: 'gemini-2.5-flash' },
            sandbase: { api_key: 'user-sb-key', base_url: mkUrl('https', 'sb.local'), model: 'sb-1' },
        };
        const byokNone = {
            gemini: { api_key: '', model: '' },
            sandbase: { api_key: '', base_url: '', model: '' },
        };

        assert.throws(
            () => resolveRoute('non-existent', { route_pref: {} }, makeModels(), byokAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_UNKNOWN'
        );

        assert.throws(
            () => resolveRoute('shiroharu', { route_pref: { shiroharu: 'byok' } }, makeModels({ sh: 'locked' }), byokAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED' && e.action === 'subscribe'
        );
        assert.strictEqual(
            resolveRoute('shiroharu', { route_pref: { shiroharu: 'auto' } }, makeModels({ sh: 'server' }), byokNone).route,
            'server'
        );

        assert.strictEqual(
            resolveRoute('gemini-flash', { route_pref: { gemini: 'auto' } }, makeModels({ gf: 'server' }), byokAll).route,
            'server'
        );
        assert.strictEqual(
            resolveRoute('gemini-flash', { route_pref: { gemini: 'auto' } }, makeModels({ gf: 'locked' }), byokAll).route,
            'byok'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'auto' } }, makeModels({ gf: 'locked' }), byokNone),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED' && e.action === 'byok'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'server' } }, makeModels({ gf: 'locked' }), byokAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'byok' } }, makeModels({ gf: 'server' }), byokNone),
            (e) => e instanceof LLMError && e.code === 'BYOK_KEY_MISSING' && e.action === 'byok'
        );
        assert.strictEqual(
            resolveRoute('gemini-high', { route_pref: { gemini: 'byok' } }, makeModels({ gh: 'server' }), byokAll).route,
            'byok'
        );
    });

    await test('No silent cross-route fallback: server failure NEVER retries BYOK (I3)', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-i3-'));
        try {
            const store = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            store.saveProviders({
                active_model_id: 'gemini-flash',
                route_pref: { gemini: 'auto' },
                byok: { google_studio: { api_key: 'fake-user-byok-key', model: 'gemini-2.5-flash' } },
            });

            let byokFetchCalled = false;
            const fakeEntStore = { getState: () => makeModels({ gf: 'server' }) };
            const failingGatewayClient = {
                async *streamChat() {
                    throw new LLMError({ code: 'UPSTREAM_ERROR', status: 502, message: 'Server failed', action: 'retry', model: 'gemini-flash' });
                },
            };

            let caught = null;
            try {
                await callLLMAgentTurn({
                    store,
                    entitlementStore: fakeEntStore,
                    gatewayClient: failingGatewayClient,
                    messages: [{ role: 'user', content: 'hello' }],
                    fetchImpl: async () => {
                        byokFetchCalled = true;
                        throw new Error('BYOK should never be called!');
                    },
                });
            } catch (err) {
                caught = err;
            }

            assert.ok(caught instanceof LLMError);
            assert.strictEqual(caught.code, 'UPSTREAM_ERROR');
            assert.strictEqual(byokFetchCalled, false, 'BYOK must NEVER be invoked when SERVER route fails');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Store migration (Section 8.4): deletes shiroharu_key, encrypts plaintext BYOK, migrates gemini_mcp, idempotent', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-mig-'));
        try {
            const safeStorage = createMockSafeStorage();
            const vaultPath = path.join(tmpDir, 'providers_vault.json');
            fs.writeFileSync(vaultPath, JSON.stringify({
                active_provider: 'gemini_mcp',
                shiroharu_key: { api_key: 'LEGACY_SHIROHARU_SECRET', endpoint_url: mkUrl('https', 'old.local'), model: 'old' },
                google_studio: { api_key: 'PLAIN_BYOK_GEMINI_SECRET', model: 'gemini-2.5-pro' },
                sandbase: { api_key: 'PLAIN_BYOK_SANDBASE_SECRET', base_url: mkUrl('https', 'sb.local'), model: 'sb-model' },
            }, null, 2));

            const store = createStore({ userDataDir: tmpDir, safeStorage });
            const pub = store.getPublicProviders();
            assert.strictEqual(pub.schema_version, 2);
            assert.strictEqual(pub.active_model_id, null, 'gemini_mcp active_provider must reset active_model_id to null');
            assert.strictEqual(pub.force_model_picker, true);
            assert.strictEqual(pub.connectors.gemini_mcp.enabled, true);
            assert.strictEqual('shiroharu_key' in pub, false);
            assert.strictEqual(pub.byok.google_studio.has_key, true);
            assert.strictEqual(pub.byok.sandbase.has_key, true);

            const diskText = fs.readFileSync(vaultPath, 'utf8');
            assert.ok(!diskText.includes('shiroharu_key'), 'shiroharu_key must be deleted on disk');
            assert.ok(!diskText.includes('LEGACY_SHIROHARU_SECRET'), 'legacy shiroharu secret must be wiped');
            assert.ok(!diskText.includes('PLAIN_BYOK_GEMINI_SECRET'), 'plaintext BYOK key must be encrypted on disk');
            assert.ok(!diskText.includes('PLAIN_BYOK_SANDBASE_SECRET'), 'plaintext Sandbase key must be encrypted on disk');
            assert.ok(diskText.includes('dpapi:'), 'BYOK keys must be DPAPI-encrypted');

            const raw = store.getProvidersRaw();
            assert.strictEqual(raw.byok.google_studio.api_key, 'PLAIN_BYOK_GEMINI_SECRET');
            assert.strictEqual(raw.byok.sandbase.api_key, 'PLAIN_BYOK_SANDBASE_SECRET');
            const pub2 = store.getPublicProviders();
            assert.deepStrictEqual(pub2, pub);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('gatewayClient TOKEN_EXPIRED refreshes once and retries only before first byte', async () => {
        let tokenVersion = 1;
        let refreshCalls = 0;
        const mockAuth = {
            getGatewayUrl: () => mkUrl('http', '127.0.0.1:9999'),
            getAccessToken: async ({ forceRefresh } = {}) => {
                if (forceRefresh) {
                    refreshCalls++;
                    tokenVersion++;
                }
                return `tok_v${tokenVersion}`;
            },
        };
        let fetchAttempts = 0;
        const mockFetch = async () => {
            fetchAttempts++;
            if (fetchAttempts === 1) {
                return new Response(JSON.stringify({ error: { code: 'TOKEN_EXPIRED', message: 'Expired', action: 'retry' } }), {
                    status: 401,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            const stream = new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"recovered"}\n\nevent: done\ndata: {"finish_reason":"stop"}\n\n'));
                    controller.close();
                },
            });
            return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        };

        const client = createGatewayClient({ authManager: mockAuth, fetchImpl: mockFetch });
        const events = [];
        for await (const ev of client.streamChat({ model: 'shiroharu', messages: [{ role: 'user', content: 'hi' }] })) {
            events.push(ev);
        }
        assert.strictEqual(refreshCalls, 1);
        assert.strictEqual(fetchAttempts, 2);
        assert.strictEqual(events[0].data.text, 'recovered');
    });

    await test('Full E2E: Desktop AuthManager + EntitlementStore + GatewayClient + Real Gateway + Discord grant/revoke/kick', async () => {
        const gwRoot = 'C:/Users/shiro/Downloads/ShiroBotDcv4/ShiroHaru';
        const { loadConfig } = require(path.join(gwRoot, 'src/config'));
        const { createDataLayer } = require(path.join(gwRoot, 'src/firestore'));
        const { createGatewayApp } = require(path.join(gwRoot, 'src/app'));
        const { createShiroDiscordHandler } = require(path.join(gwRoot, 'src/discordCommands'));

        const gwCfg = loadConfig({
            rootDir: gwRoot,
            skipDotenv: true,
            env: {
                SHIROHARU_TEST_MEMORY_DB: '1',
                JWT_SECRET: 'e2e-jwt-secret-must-be-at-least-32-characters-long-9999',
                OWNER_EMAILS: 'owner@shiroharu.test',
                OWNER_DISCORD_IDS: '777888',
                MIN_APP_VERSION: '1.7.0',
            },
        });
        const dataLayer = createDataLayer(gwCfg);
        const mockAdapters = {
            async *streamModel({ modelEntry }) {
                yield { event: 'delta', data: { text: `E2E_OK_${modelEntry.id}` } };
                yield { event: 'done', data: { finish_reason: 'stop' } };
            },
        };
        const gw = createGatewayApp({ config: gwCfg, dataLayer, adapters: mockAdapters, logger: { info() {}, error() {} }, heartbeatMs: 60000 });
        const discord = createShiroDiscordHandler({ config: gwCfg, dataLayer, streamRegistry: gw.streamRegistry });
        const srv = http.createServer(gw.app);
        await new Promise(r => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;
        const gwUrl = mkUrl('http', `127.0.0.1:${port}`);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-e2e-'));
        try {
            const store = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            const authManager = createAuthManager({ userDataDir: tmpDir, safeStorage: createMockSafeStorage(), store, appVersion: '1.7.0', gatewayUrl: gwUrl });
            const entitlementStore = createEntitlementStore({ authManager });
            const gatewayClient = createGatewayClient({ authManager, entitlementStore });

            const start = await authManager.startLogin({ customGatewayUrl: gwUrl });
            const startRes = await fetch(start.auth_url);
            assert.strictEqual(startRes.status, 200);

            const compRes = await fetch(`${gwUrl}/auth/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ id_token: 'test-id:u_e2e:buyer@example.com:true:Buyer', state: start.state }),
            });
            const compData = await compRes.json();
            assert.strictEqual(compRes.status, 200);

            const loginData = await authManager.handleCallbackUrl(compData.redirect_url);
            assert.strictEqual(loginData.user.plan, 'free');

            assert.ok(fs.existsSync(path.join(tmpDir, 'auth_tokens.vault')));
            const vaultRaw = fs.readFileSync(path.join(tmpDir, 'auth_tokens.vault'), 'utf8');
            assert.ok(!vaultRaw.includes(loginData.refresh_token), 'Refresh token must be DPAPI encrypted on disk');

            store.saveProviders({ active_model_id: 'shiroharu' });
            await assert.rejects(
                () => callLLMAgentTurn({ store, entitlementStore, gatewayClient, messages: [{ role: 'user', content: 'hi' }] }),
                (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED'
            );

            await discord.executeCommand({
                authorId: '777888',
                isDm: true,
                content: '!shiro grant buyer@example.com shiroharu 30',
                skipConfirm: true,
            });
            const synced = await entitlementStore.sync({ reason: 'manual' });
            assert.strictEqual(synced.user.plan, 'paid');
            assert.strictEqual(synced.models.find(m => m.id === 'shiroharu').access, 'server');

            const turn = await callLLMAgentTurn({ store, entitlementStore, gatewayClient, messages: [{ role: 'user', content: 'hi' }] });
            assert.strictEqual(turn.text, 'E2E_OK_shiroharu');
            assert.strictEqual(turn.route, 'server');

            await discord.executeCommand({
                authorId: '777888',
                isDm: true,
                content: '!shiro revoke buyer@example.com shiroharu',
                skipConfirm: true,
            });
            await assert.rejects(
                () => callLLMAgentTurn({ store, entitlementStore, gatewayClient, messages: [{ role: 'user', content: 'hi again' }] }),
                (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED'
            );

            await discord.executeCommand({
                authorId: '777888',
                isDm: true,
                content: '!shiro kick buyer@example.com',
            });
            const afterKick = await entitlementStore.sync({ reason: 'after_kick' });
            assert.strictEqual(afterKick.user, null, 'Kicked session must reset entitlement state to signed out');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            await gw.gracefulShutdown(srv, 1000);
        }
    });

    await test('Dynamic Discovery: automatically switches when VPS port rotates without downtime', async () => {
        let portVersion = 1;
        const mockDiscFetch = async () => {
            const body = portVersion === 1
                ? { success: true, status: 'online', vps: { host: 'vps.local', port: 9101, http_url: mkUrl('http', 'vps.local:9101') } }
                : { success: true, status: 'online', vps: { host: 'vps.local', port: 9202, http_url: mkUrl('http', 'vps.local:9202') } };
            return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
        const disc = createGatewayDiscovery({ discoveryUrl: mkUrl('https', 'disc.local/api/server'), fetchImpl: mockDiscFetch, minRefreshGapMs: 0 });
        const u1 = await disc.resolveUrl({ forceRefresh: true });
        assert.strictEqual(u1, mkUrl('http', 'vps.local:9101'));

        portVersion = 2;
        const u2 = await disc.resolveUrl({ forceRefresh: true });
        assert.strictEqual(u2, mkUrl('http', 'vps.local:9202'));
    });

    await test('Instant Ban locks ALL models (including BYOK) with ACCOUNT_BANNED & ToS ban_reason', async () => {
        const byokAll = {
            gemini: { api_key: 'user-gem-key', model: 'gemini-2.5-flash' },
            sandbase: { api_key: 'user-sb-key', base_url: mkUrl('https', 'sb.local'), model: 'sb-1' },
        };
        const bannedState = {
            banned: true,
            ban_reason: 'Melanggar Terms of Service ShiroHaru',
            models: makeModels({ sh: 'locked', gh: 'locked', gf: 'locked', sb: 'locked' }).models,
        };
        for (const mId of ['shiroharu', 'gemini-high', 'gemini-flash', 'sandbase']) {
            assert.throws(
                () => resolveRoute(mId, { route_pref: { gemini: 'byok', sandbase: 'byok' } }, bannedState, byokAll),
                (e) => e instanceof LLMError && e.code === 'ACCOUNT_BANNED' && e.action === 'banned' && e.banReason.includes('Terms of Service')
            );
        }
    });

    await test('parsePromptToolCalls parses <tool_call>, fenced JSON tool_calls, and bare JSON tool_calls', async () => {
        const allowed = new Set(['run_command', 'read_file']);
        const r1 = parsePromptToolCalls('Oke\n```json\n{"tool_calls":[{"id":"c1","type":"function","function":{"name":"run_command","arguments":"{\\"command\\":\\"dir\\"}"}}]}\n```', allowed);
        assert.strictEqual(r1.calls.length, 1);
        assert.strictEqual(r1.calls[0].name, 'run_command');
        assert.strictEqual(r1.calls[0].args.command, 'dir');
        assert.strictEqual(r1.text, 'Oke');

        const r2 = parsePromptToolCalls('{"tool_calls":[{"name":"read_file","arguments":{"path":"app.py"}}]}', allowed);
        assert.strictEqual(r2.calls.length, 1);
        assert.strictEqual(r2.calls[0].name, 'read_file');
        assert.strictEqual(r2.text, '');
    });

    await test('resolveRoute throws MODEL_DISABLED when server disables ShiroHaru & paid quota is unlimited', async () => {
        const disabledModels = makeModels({ sh: 'disabled', gf: 'server' });
        assert.throws(
            () => resolveRoute('shiroharu', { route_pref: { shiroharu: 'server' } }, disabledModels, {}),
            (e) => e instanceof LLMError && e.code === 'MODEL_DISABLED' && e.status === 503
        );
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-quota-'));
        try {
            const st = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            const paidEnt = { user: { plan: 'paid', role: 'user' }, models: [{ id: 'shiroharu', access: 'server' }] };
            const q = st.consumeUsageQuota(paidEnt);
            assert.strictEqual(q.allowed, true);
            assert.strictEqual(q.quota.unlimited, true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('E2E Firebase login + Discord link + !gifacces unlocks all 4 models & !shiroharu on/off', async () => {
        const gwRoot = 'C:/Users/shiro/Downloads/ShiroBotDcv4/ShiroHaru';
        const { loadConfig } = require(path.join(gwRoot, 'src/config'));
        const { createDataLayer } = require(path.join(gwRoot, 'src/firestore'));
        const { createGatewayApp } = require(path.join(gwRoot, 'src/app'));
        const { createRuntimeConfigStore } = require(path.join(gwRoot, 'src/runtimeConfig'));
        const { createShiroDiscordHandler } = require(path.join(gwRoot, 'src/discordCommands'));
        const gwConfig = loadConfig({
            rootDir: gwRoot,
            skipDotenv: true,
            env: {
                SHIROHARU_TEST_MEMORY_DB: '1',
                JWT_SECRET: 'e2e-discord-secret-must-be-at-least-32-chars-0123456789',
                OWNER_EMAILS: 'rendywidjaya9@gmail.com',
                OWNER_DISCORD_IDS: '999001',
                SHIROHARU_MASTER_KEY: 'master-sh',
                SHIROHARU_UPSTREAM_URL: 'mock-sh',
            },
        });
        const dl = createDataLayer(gwConfig);
        const rtCfg = createRuntimeConfigStore({ config: gwConfig, dataLayer: dl });
        const mockAdapters = {
            async *streamModel({ modelEntry }) {
                yield { event: 'delta', data: { text: `E2E_ALL_${modelEntry.id}` } };
                yield { event: 'done', data: { finish_reason: 'stop' } };
            },
        };
        const gw = createGatewayApp({ config: gwConfig, dataLayer: dl, runtimeConfig: rtCfg, adapters: mockAdapters, logger: { info() {}, error() {} }, heartbeatMs: 60000 });
        const discord = createShiroDiscordHandler({ config: gwConfig, dataLayer: dl, streamRegistry: gw.streamRegistry, runtimeConfig: rtCfg });
        const srv = http.createServer(gw.app);
        await new Promise(r => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;
        const gwBase = mkUrl('http', `127.0.0.1:${port}`);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-dc-e2e-'));
        try {
            const store = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            const authManager = createAuthManager({ userDataDir: tmpDir, safeStorage: createMockSafeStorage(), store, gatewayUrl: gwBase, appVersion: '1.7.0' });
            const entitlementStore = createEntitlementStore({ authManager });
            const gatewayClient = createGatewayClient({ authManager, entitlementStore });

            await authManager.handleLocalLogin({
                id_token: 'test-id:u_dc_e2e:friend@example.com:true:FriendUser',
                email: 'friend@example.com',
                name: 'FriendUser',
            });
            const lc = await authManager.requestDiscordLinkCode();
            assert.ok(lc.code.startsWith('SH-'));

            const dcUserId = '555666777888999000';
            await discord.executeCommand({
                authorId: dcUserId,
                isDm: true,
                content: `!linkshiro ${lc.code}`,
                message: { author: { id: dcUserId, username: 'friend_dc', globalName: 'Friend' }, reply: async () => {} },
            });

            await discord.executeCommand({
                authorId: '999001',
                isDm: true,
                content: `!gifacces <@${dcUserId}> 30d`,
            });

            const synced = await entitlementStore.sync({ reason: 'after_gifacces' });
            assert.strictEqual(synced.user.plan, 'paid');
            for (const id of ['shiroharu', 'gemini-high', 'gemini-flash', 'sandbase']) {
                assert.strictEqual(synced.models.find(m => m.id === id).access, 'server', `Model ${id} unlocked`);
            }

            store.saveProviders({ active_model_id: 'shiroharu' });
            const t1 = await callLLMAgentTurn({ store, entitlementStore, gatewayClient, messages: [{ role: 'user', content: 'hi' }] });
            assert.strictEqual(t1.text, 'E2E_ALL_shiroharu');

            await discord.executeCommand({ authorId: '999001', isDm: true, content: '!shiroharu off' });
            await entitlementStore.sync({ reason: 'after_off' });
            await assert.rejects(
                () => callLLMAgentTurn({ store, entitlementStore, gatewayClient, messages: [{ role: 'user', content: 'hi' }] }),
                (e) => e instanceof LLMError && e.code === 'MODEL_DISABLED'
            );
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            await gw.gracefulShutdown(srv, 1000);
        }
    });

    await test('Firestore Gateway Discovery parses REST document & resolves auto-tunnel URL automatically', async () => {
        const mockDoc = {
            fields: {
                gateway_url: { stringValue: 'https://auto-tunnel-gw.trycloudflare.com/' },
                status: { stringValue: 'online' },
                updated_at: { stringValue: '2026-12-06T08:50:00Z' },
            },
        };
        assert.strictEqual(extractFirestoreGatewayUrl(mockDoc), 'https://auto-tunnel-gw.trycloudflare.com');
        const disc = createGatewayDiscovery({
            fetchImpl: async () => new Response(JSON.stringify(mockDoc), { status: 200, headers: { 'Content-Type': 'application/json' } }),
            minRefreshGapMs: 0,
        });
        const resolved = await disc.resolveUrl({ forceRefresh: true });
        assert.strictEqual(resolved, 'https://auto-tunnel-gw.trycloudflare.com');
    });

    await test('EntitlementStore: offline flag ONLY reflects user internet disconnect & restores cached Owner/Paid state', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-ent-cache-'));
        try {
            let userHasInternet = true;
            const fakeStore = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            const fakeAuth = createAuthManager({
                userDataDir: tmpDir,
                safeStorage: createMockSafeStorage(),
                store: fakeStore,
                gatewayUrl: mkUrl('http', '127.0.0.1:1'), // unreachable gateway
                appVersion: '1.7.0',
            });
            // Persist real-looking token so isAuthenticated() is true
            await fakeAuth.handleLocalLogin({
                id_token: 'test-id:u_cache:owner@example.com:true:Owner',
                email: 'owner@example.com',
                name: 'Owner',
            });

            const es1 = createEntitlementStore({
                authManager: fakeAuth,
                userDataDir: tmpDir,
                internetCheckImpl: async () => userHasInternet,
            });
            // Case 1: Gateway unreachable, user HAS internet -> offline & network_offline MUST stay false
            const sOnline = await es1.sync({ reason: 'test_gw_unreachable' });
            assert.strictEqual(sOnline.network_offline, false);
            assert.strictEqual(sOnline.offline, false);

            // Case 2: User's own internet disconnects -> network_offline & offline become true
            userHasInternet = false;
            const sOffline = await es1.sync({ reason: 'test_no_internet' });
            assert.strictEqual(sOffline.network_offline, true);
            assert.strictEqual(sOffline.offline, true);

            // Case 3: Apply server payload & verify restored on restart
            es1.applyServerPayload({
                user: { uid: 'u_cache', email: 'rendywidjaya9@gmail.com', role: 'owner', plan: 'owner' },
                entitlements: {},
                models: makeModels({ sh: 'server', gh: 'server', gf: 'server', sb: 'server' }).models,
            });
            const esRestarted = createEntitlementStore({
                authManager: fakeAuth,
                userDataDir: tmpDir,
                internetCheckImpl: async () => true,
            });
            const restored = esRestarted.getState();
            assert.strictEqual(restored.user.role, 'owner');
            assert.strictEqual(restored.user.plan, 'owner');
            assert.strictEqual(restored.models.find(m => m.id === 'shiroharu').access, 'server');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('UI Zero-Leak & no "Server offline" / "Gateway offline" strings in Desktop templates/script', async () => {
        const idxHtml = fs.readFileSync(path.resolve(__dirname, '..', '..', 'templates', 'index.html'), 'utf8');
        const scriptJs = fs.readFileSync(path.resolve(__dirname, '..', '..', 'static', 'script.js'), 'utf8');
        assert.ok(!/Server (?:sedang )?offline|Gateway offline/i.test(idxHtml), 'index.html must not say Server/Gateway offline');
        assert.ok(!/Gateway offline|Server (?:sedang )?offline/i.test(scriptJs), 'script.js must not say Server/Gateway offline');
        assert.ok(idxHtml.includes('id="dt-update-pill"'), 'index.html must include top-left update pill');
    });

    await test('AutoUpdater: semver comparison, release parsing, download & SHA-256 verification', async () => {
        assert.strictEqual(compareSemver('1.7.1', '1.7.0'), 1);
        assert.strictEqual(compareSemver('v2.0.0', '1.9.9'), 1);
        assert.strictEqual(compareSemver('1.7.0', 'v1.7.0'), 0);
        assert.strictEqual(compareSemver('1.6.9', '1.7.0'), -1);

        const samplePayload = {
            tag_name: 'v1.7.2',
            name: 'ShiroHaru v1.7.2',
            html_url: 'https://github.com/Renn-devBI/ShiroHaru-Agent/releases/tag/v1.7.2',
            body: 'Bug fixes & update',
            assets: [
                {
                    name: 'ShiroHaru-Setup-1.7.2.exe',
                    browser_download_url: 'https://example.local/dl/ShiroHaru-Setup-1.7.2.exe',
                    size: 12,
                    digest: 'sha256:' + 'a'.repeat(64),
                },
            ],
        };
        const parsed = parseReleasePayload(samplePayload);
        assert.ok(parsed);
        assert.strictEqual(parsed.version, '1.7.2');
        assert.strictEqual(parsed.assetName, 'ShiroHaru-Setup-1.7.2.exe');
        assert.strictEqual(parsed.expectedSha256, 'a'.repeat(64));

        const crypto = require('crypto');
        const payloadBytes = Buffer.from('MZ-SHIROHARU-MOCK-INSTALLER-DATA', 'utf8');
        const validSha = crypto.createHash('sha256').update(payloadBytes).digest('hex');

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-upd-test-'));
        let serveTampered = false;
        const mockSrv = http.createServer((req, res) => {
            if (req.url === '/releases/latest') {
                const port = mockSrv.address().port;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    tag_name: 'v1.7.2',
                    name: 'ShiroHaru v1.7.2',
                    html_url: `http://127.0.0.1:${port}/rel`,
                    assets: [{
                        name: 'ShiroHaru-Setup-1.7.2.exe',
                        browser_download_url: `http://127.0.0.1:${port}/dl/ShiroHaru-Setup-1.7.2.exe`,
                        size: payloadBytes.length,
                        digest: `sha256:${validSha}`,
                    }],
                }));
                return;
            }
            if (req.url.startsWith('/dl/')) {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payloadBytes.length });
                res.end(serveTampered ? Buffer.from('CORRUPT-DATA-WITH-DIFFERENT-HASH', 'utf8').subarray(0, payloadBytes.length) : payloadBytes);
                return;
            }
            res.writeHead(404);
            res.end();
        });

        await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
        const port = mockSrv.address().port;
        try {
            // Valid download reaches ready
            const updater = createAutoUpdater({
                currentVersion: '1.7.1',
                userDataDir: tmpDir,
                latestReleaseUrl: `http://127.0.0.1:${port}/releases/latest`,
            });
            const seen = [];
            updater.on('status', s => seen.push(s.status));
            const res = await updater.checkForUpdates({ manual: true, autoDownload: true });
            assert.strictEqual(res.status, 'ready');
            assert.strictEqual(res.latestVersion, '1.7.2');
            assert.ok(fs.existsSync(res.installerPath));
            assert.ok(seen.includes('checking') && seen.includes('downloading') && seen.includes('ready'));

            // Corrupt payload must be rejected by SHA-256 verification
            serveTampered = true;
            const tmpDirBad = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-upd-bad-'));
            try {
                const badUpdater = createAutoUpdater({
                    currentVersion: '1.7.1',
                    userDataDir: tmpDirBad,
                    latestReleaseUrl: `http://127.0.0.1:${port}/releases/latest`,
                });
                const badRes = await badUpdater.checkForUpdates({ manual: true, autoDownload: true });
                assert.strictEqual(badRes.status, 'error');
                assert.match(badRes.error, /checksum|ukuran/i);
            } finally {
                fs.rmSync(tmpDirBad, { recursive: true, force: true });
            }
        } finally {
            await new Promise(resolve => mockSrv.close(resolve));
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('AgentBackend localApiToken rejects unauthorized loopback probes with 403', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-tok-guard-'));
        const secretToken = 'test-secret-boot-token-12345';
        const backend = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            localApiToken: secretToken,
        });
        const { server, port } = await backend.start(0);
        try {
            const rNoTok = await fetch(`http://127.0.0.1:${port}/api/health`);
            assert.strictEqual(rNoTok.status, 403);

            const rBadTok = await fetch(`http://127.0.0.1:${port}/api/health`, {
                headers: { 'X-Shiro-Local-Token': 'wrong-token' },
            });
            assert.strictEqual(rBadTok.status, 403);

            const rGoodTok = await fetch(`http://127.0.0.1:${port}/api/health`, {
                headers: { 'X-Shiro-Local-Token': secretToken },
            });
            assert.strictEqual(rGoodTok.status, 200);
            const j = await rGoodTok.json();
            assert.strictEqual(j.status, 'ok');
        } finally {
            await new Promise(resolve => server.close(resolve));
            backend.entitlementStore.stopPolling();
            backend.gatewayDiscovery.stopPolling();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    console.log(`\nALL ${passed} DESKTOP & E2E TESTS PASSED.`);
}

runDesktopTests().catch(err => {
    console.error('DESKTOP TEST FAILED:', err);
    process.exit(1);
});
