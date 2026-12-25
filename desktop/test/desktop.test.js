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
const { createContextManager } = require('../server/contextManager');
const { executeLocalToolAsync } = require('../server/pcTools');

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

function makeModels({ sh = 'locked', gh = 'locked', gf = 'locked', sb = 'locked', plan = 'free', role = 'user' } = {}) {
    return {
        user: { plan, role },
        models: [
            { id: 'shiroharu', label: 'ShiroHaru-Lyra', provider: 'shiroharu', tier: 'shiroharu', personal_key_allowed: false, access: sh },
            { id: 'gemini-high', label: 'Gemini High', provider: 'gemini', tier: 'gemini_high', personal_key_allowed: true, access: gh },
            { id: 'gemini-flash', label: 'Gemini Flash', provider: 'gemini', tier: 'gemini_standard', personal_key_allowed: true, access: gf },
            { id: 'sandbase', label: 'Sandbase AI', provider: 'sandbase', tier: 'sandbase', personal_key_allowed: true, access: sb },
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

    await test('resolveRoute truth table: Paid/Owner always server, Free Personal Key allowed, ShiroHaru server-only (I3, I4)', async () => {
        const keysAll = {
            gemini: { api_key: 'user-gem-key', model: 'gemini-2.5-flash' },
            sandbase: { api_key: 'user-sb-key', base_url: mkUrl('https', 'sb.local'), model: 'sb-1' },
        };
        const keysNone = {
            gemini: { api_key: '', model: '' },
            sandbase: { api_key: '', base_url: '', model: '' },
        };

        assert.throws(
            () => resolveRoute('non-existent', { route_pref: {} }, makeModels(), keysAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_UNKNOWN'
        );

        assert.throws(
            () => resolveRoute('shiroharu', { route_pref: { shiroharu: 'personal_key' } }, makeModels({ sh: 'locked' }), keysAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED' && e.action === 'subscribe'
        );
        assert.strictEqual(
            resolveRoute('shiroharu', { route_pref: { shiroharu: 'auto' } }, makeModels({ sh: 'server' }), keysNone).route,
            'server'
        );

        // Paid plan ALWAYS routes through Gateway server even if route_pref says personal_key
        assert.strictEqual(
            resolveRoute('gemini-flash', { route_pref: { gemini: 'personal_key' } }, makeModels({ gf: 'server', plan: 'paid' }), keysAll).route,
            'server'
        );
        assert.strictEqual(
            resolveRoute('gemini-high', { route_pref: { gemini: 'auto' } }, makeModels({ gh: 'server', plan: 'owner', role: 'owner' }), keysAll).route,
            'server'
        );

        // Free user uses Personal Key when server model is locked
        assert.strictEqual(
            resolveRoute('gemini-flash', { route_pref: { gemini: 'auto' } }, makeModels({ gf: 'locked', plan: 'free' }), keysAll).route,
            'personal_key'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'auto' } }, makeModels({ gf: 'locked', plan: 'free' }), keysNone),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED' && e.action === 'personal_key'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'server' } }, makeModels({ gf: 'locked', plan: 'free' }), keysAll),
            (e) => e instanceof LLMError && e.code === 'MODEL_LOCKED'
        );
        assert.throws(
            () => resolveRoute('gemini-flash', { route_pref: { gemini: 'personal_key' } }, makeModels({ gf: 'server', plan: 'free' }), keysNone),
            (e) => e instanceof LLMError && e.code === 'PERSONAL_KEY_MISSING' && e.action === 'personal_key'
        );
        assert.strictEqual(
            resolveRoute('gemini-high', { route_pref: { gemini: 'personal_key' } }, makeModels({ gh: 'server', plan: 'free' }), keysAll).route,
            'personal_key'
        );
    });

    await test('No silent cross-route fallback: server failure NEVER retries Personal Key (I3)', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-i3-'));
        try {
            const store = createStore({ userDataDir: tmpDir, safeStorage: createMockSafeStorage() });
            store.saveProviders({
                active_model_id: 'gemini-flash',
                route_pref: { gemini: 'auto' },
                personal_keys: { google_studio: { api_key: 'fake-user-personal-key', model: 'gemini-2.5-flash' } },
            });

            let pkFetchCalled = false;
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
                        pkFetchCalled = true;
                        throw new Error('Personal Key should never be called!');
                    },
                });
            } catch (err) {
                caught = err;
            }

            assert.ok(caught instanceof LLMError);
            assert.strictEqual(caught.code, 'UPSTREAM_ERROR');
            assert.strictEqual(pkFetchCalled, false, 'Personal Key must NEVER be invoked when SERVER route fails');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Store migration v3: deletes legacy vault, encrypts personal_keys per account, isolates accounts', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-mig-'));
        try {
            const safeStorage = createMockSafeStorage();
            const vaultPath = path.join(tmpDir, 'providers_vault.json');
            fs.writeFileSync(vaultPath, JSON.stringify({
                active_provider: 'gemini_mcp',
                shiroharu_key: { api_key: 'LEGACY_SHIROHARU_SECRET', endpoint_url: mkUrl('https', 'old.local'), model: 'old' },
                google_studio: { api_key: 'PLAIN_PERSONAL_GEMINI_SECRET', model: 'gemini-2.5-pro' },
                sandbase: { api_key: 'PLAIN_PERSONAL_SANDBASE_SECRET', base_url: mkUrl('https', 'sb.local'), model: 'sb-model' },
            }, null, 2));

            const store = createStore({ userDataDir: tmpDir, safeStorage });
            const pub = store.getPublicProviders();
            assert.strictEqual(pub.schema_version, 3);
            assert.strictEqual(pub.active_model_id, null, 'gemini_mcp active_provider must reset active_model_id to null');
            assert.strictEqual(pub.force_model_picker, true);
            assert.strictEqual(pub.connectors.gemini_mcp.enabled, true);
            assert.strictEqual('shiroharu_key' in pub, false);
            assert.strictEqual(pub.personal_keys.google_studio.has_key, true);
            assert.strictEqual(pub.personal_keys.sandbase.has_key, true);
            assert.strictEqual(fs.existsSync(vaultPath), false, 'legacy shared providers_vault.json must be removed');

            const accFile = path.join(store.getAccountDir(), 'providers.json');
            const diskText = fs.readFileSync(accFile, 'utf8');
            assert.ok(!diskText.includes('shiroharu_key'), 'shiroharu_key must be deleted on disk');
            assert.ok(!diskText.includes('LEGACY_SHIROHARU_SECRET'), 'legacy shiroharu secret must be wiped');
            assert.ok(!diskText.includes('PLAIN_PERSONAL_GEMINI_SECRET'), 'plaintext key must be encrypted on disk');
            assert.ok(!diskText.includes('PLAIN_PERSONAL_SANDBASE_SECRET'), 'plaintext Sandbase key must be encrypted on disk');
            assert.ok(diskText.includes('dpapi:'), 'Personal keys must be DPAPI-encrypted');

            const raw = store.getProvidersRaw();
            assert.strictEqual(raw.personal_keys.google_studio.api_key, 'PLAIN_PERSONAL_GEMINI_SECRET');
            assert.strictEqual(raw.personal_keys.sandbase.api_key, 'PLAIN_PERSONAL_SANDBASE_SECRET');
            assert.deepStrictEqual(store.getPublicProviders(), pub);

            // Switching account isolates Personal Keys completely
            store.setActiveAccount({ id: 'other-google-uid', email: 'other@example.com' });
            const otherPub = store.getPublicProviders();
            assert.strictEqual(otherPub.personal_keys.google_studio.has_key, false);
            assert.strictEqual(otherPub.personal_keys.sandbase.has_key, false);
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

    await test('Instant Ban locks ALL models (including Personal Key) with ACCOUNT_BANNED & ToS ban_reason', async () => {
        const keysAll = {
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
                () => resolveRoute(mId, { route_pref: { gemini: 'personal_key', sandbase: 'personal_key' } }, bannedState, keysAll),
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

    await test('ContextManager (Phase D): file cache hit/invalidation, timeline ordering & universal compaction across tiers', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-ctx-'));
        try {
            const sampleFile = path.join(tmpDir, 'notes.txt');
            fs.writeFileSync(sampleFile, 'alpha line 1\nbeta line 2\ngamma line 3\n', 'utf8');
            const cm = createContextManager({ accountDir: tmpDir, sessionId: 'sess-ctx-1' });

            const miss = cm.lookupFile(sampleFile, 1, null);
            assert.strictEqual(miss.hit, false);
            assert.strictEqual(miss.exists, true);

            const buf = fs.readFileSync(sampleFile);
            const stat = fs.statSync(sampleFile);
            cm.recordFileRead(sampleFile, {
                relPath: 'notes.txt',
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                content: buf,
                startLine: 1,
                endLine: null,
            });
            cm.appendTimelineEvent({ type: 'user', summary: 'Read notes.txt' });
            cm.recordCompletedStep('Inspected notes.txt');

            const hit = cm.lookupFile(sampleFile, 1, null);
            assert.strictEqual(hit.hit, true);
            assert.ok(hit.entry.contentSnippet.includes('alpha line 1'));

            // Modify file -> cache invalidates automatically by hash/mtime
            fs.writeFileSync(sampleFile, 'alpha line 1\nMODIFIED line 2\ngamma line 3\n', 'utf8');
            const invalidated = cm.lookupFile(sampleFile, 1, null);
            assert.strictEqual(invalidated.hit, false);

            // Re-load from disk confirms persistence
            const cmReloaded = createContextManager({ accountDir: tmpDir, sessionId: 'sess-ctx-1' });
            assert.ok(cmReloaded.buildContextPreamble().includes('notes.txt'));

            // Universal compaction preserves system prompt & latest user turn across low/ultra_high tiers
            const hugeMsgs = [
                { role: 'system', content: 'System Instructions' },
                ...Array.from({ length: 40 }, (_, i) => ({
                    role: i % 2 === 0 ? 'user' : 'assistant',
                    content: `Turn ${i}: ` + 'x'.repeat(2500),
                })),
                { role: 'user', content: 'LATEST_COMMAND_MUST_STAY' },
            ];
            const compactedLow = cm.compactAgentMessages(hugeMsgs, { tierTokens: 16000, maxOutputTokens: 2048 });
            assert.strictEqual(compactedLow.compacted, true);
            assert.strictEqual(compactedLow.messages[0].role, 'system');
            assert.strictEqual(compactedLow.messages[compactedLow.messages.length - 1].content, 'LATEST_COMMAND_MUST_STAY');
            assert.ok(compactedLow.messages.length < hugeMsgs.length);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Long multi-step Sandbase task completes without disconnect + follow-up command reuses file cache', async () => {
        const gwRoot = 'C:/Users/shiro/Downloads/ShiroBotDcv4/ShiroHaru';
        const { loadConfig } = require(path.join(gwRoot, 'src/config'));
        const { createDataLayer } = require(path.join(gwRoot, 'src/firestore'));
        const { createGatewayApp } = require(path.join(gwRoot, 'src/app'));

        const gwCfg = loadConfig({
            rootDir: gwRoot,
            skipDotenv: true,
            env: {
                SHIROHARU_TEST_MEMORY_DB: '1',
                JWT_SECRET: 'sandbase-long-task-jwt-secret-must-be-32-chars-min',
                OWNER_EMAILS: 'owner@shiroharu.test',
                OWNER_DISCORD_IDS: '777999',
                MIN_APP_VERSION: '1.7.0',
            },
        });
        const dataLayer = createDataLayer(gwCfg);

        let sbCalls = 0;
        let injectedTransient502 = false;
        const mockAdapters = {
            async *streamModel({ reqBody }) {
                sbCalls++;
                const msgs = reqBody.messages || [];
                const lastUser = [...msgs].reverse().find(m => m.role === 'user');
                const lastTool = [...msgs].reverse().find(m => m.role === 'tool');
                const lastUserTxt = typeof lastUser?.content === 'string' ? lastUser.content : '';

                // Inject transient 502 once on turn 2 to verify automatic retry & recovery
                if (sbCalls === 2 && !injectedTransient502) {
                    injectedTransient502 = true;
                    const err = new Error('Transient gateway 502');
                    err.code = 'UPSTREAM_ERROR';
                    err.status = 502;
                    err.action = 'retry';
                    throw err;
                }

                // Follow-up command test: expects CACHED FILE UNCHANGED in tool result
                if (lastUserTxt.includes('FOLLOWUP_CHECK_CACHE') && (!lastTool || !String(lastTool.content).includes('CACHED FILE UNCHANGED'))) {
                    yield {
                        event: 'tool_call',
                        data: { id: `tc_cache_${sbCalls}`, name: 'read_file', arguments: JSON.stringify({ path: 'target_cache.txt' }) },
                    };
                    yield { event: 'done', data: { finish_reason: 'tool_calls' } };
                    return;
                }
                if (lastUserTxt.includes('FOLLOWUP_CHECK_CACHE') && lastTool && String(lastTool.content).includes('CACHED FILE UNCHANGED')) {
                    yield { event: 'delta', data: { text: 'CACHE_REUSED_CONFIRMED' } };
                    yield { event: 'done', data: { finish_reason: 'stop' } };
                    return;
                }

                // Multi-step sequence: 4 tool steps (list_dir -> read_file -> list_dir step3 -> done)
                const toolMsgCount = msgs.filter(m => m.role === 'tool').length;
                if (toolMsgCount === 0) {
                    yield { event: 'thought', data: { text: 'Inspecting workspace... ' } };
                    yield { event: 'tool_call', data: { id: 'tc_s1', name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } };
                    yield { event: 'done', data: { finish_reason: 'tool_calls' } };
                    return;
                }
                if (toolMsgCount === 1) {
                    yield { event: 'tool_call', data: { id: 'tc_s2', name: 'read_file', arguments: JSON.stringify({ path: 'target_cache.txt' }) } };
                    yield { event: 'done', data: { finish_reason: 'tool_calls' } };
                    return;
                }
                if (toolMsgCount === 2) {
                    yield { event: 'tool_call', data: { id: 'tc_s3', name: 'file_search', arguments: JSON.stringify({ pattern: 'CACHE_LINE' }) } };
                    yield { event: 'done', data: { finish_reason: 'tool_calls' } };
                    return;
                }
                yield { event: 'delta', data: { text: 'SANDBASE_MULTI_STEP_DONE' } };
                yield { event: 'done', data: { finish_reason: 'stop' } };
            },
        };

        const gw = createGatewayApp({ config: gwCfg, dataLayer, adapters: mockAdapters, logger: { info() {}, error() {} }, heartbeatMs: 150 });
        const gwSrv = http.createServer(gw.app);
        await new Promise(r => gwSrv.listen(0, '127.0.0.1', r));
        const gwPort = gwSrv.address().port;
        const gwUrl = mkUrl('http', `127.0.0.1:${gwPort}`);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-sb-long-'));
        const wsDir = path.join(tmpDir, 'ws');
        fs.mkdirSync(wsDir, { recursive: true });
        fs.writeFileSync(path.join(wsDir, 'target_cache.txt'), 'CACHE_LINE_ONE\nCACHE_LINE_TWO\n', 'utf8');

        let mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
        const mockLocalLlamaManager = {
            getStatus: () => ({ ...mockLlamaState }),
            loadModel: async (fp) => {
                const abs = path.resolve(fp);
                mockLlamaState = {
                    status: 'ready',
                    activePath: abs,
                    activeName: path.basename(abs, '.gguf'),
                    port: 19999,
                    baseUrl: 'http://127.0.0.1:19999',
                    ctxSize: 8192,
                    error: '',
                };
                return { ...mockLlamaState };
            },
            unloadModel: async () => {
                mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
                return { ...mockLlamaState };
            },
            shutdown: () => {},
        };

        const backend = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            safeStorage: createMockSafeStorage(),
            gatewayUrl: gwUrl,
            appVersion: '1.7.5',
            localLlamaManager: mockLocalLlamaManager,
        });
        const { server: beSrv, port: bePort } = await backend.start(0);
        try {
            // Login as owner -> all models unlocked server-side
            const start = await backend.authManager.startLogin({ customGatewayUrl: gwUrl });
            await fetch(start.auth_url);
            const compRes = await fetch(`${gwUrl}/auth/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ id_token: 'test-id:u_owner_sb:owner@shiroharu.test:true:Owner', state: start.state }),
            });
            const compData = await compRes.json();
            await backend.authManager.handleCallbackUrl(compData.redirect_url);

            backend.store.addOrActivateProject(wsDir, 'test-ws');
            backend.store.saveProviders({ active_model_id: 'sandbase', active_tier: 'high' });

            // 1. Multi-step Sandbase task finishes despite transient 502 + multi-step calls
            const res1 = await fetch(`http://127.0.0.1:${bePort}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: 'sess-sb-1', message: 'Baca target_cache.txt dan cek file', model_id: 'sandbase', tier: 'high' }),
            });
            assert.strictEqual(res1.status, 200);
            const sse1 = await res1.text();
            assert.ok(injectedTransient502, 'Test should have triggered transient 502 retry recovery');
            assert.ok(sse1.includes('SANDBASE_MULTI_STEP_DONE'), 'Multi-step Sandbase task must complete cleanly');

            // 2. Follow-up command in same session reuses cached file without re-reading disk
            const res2 = await fetch(`http://127.0.0.1:${bePort}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: 'sess-sb-1', message: 'FOLLOWUP_CHECK_CACHE target_cache.txt', model_id: 'sandbase', tier: 'high' }),
            });
            assert.strictEqual(res2.status, 200);
            const sse2 = await res2.text();
            assert.ok(sse2.includes('"cached":true'), 'Follow-up read_file must emit cached:true step');
            assert.ok(sse2.includes('CACHE_REUSED_CONFIRMED'), 'Follow-up turn must confirm cached file reuse');

            // 3. Owner cannot configure Personal Key (403 PERSONAL_KEY_FREE_ONLY)
            const pkOwnerRes = await fetch(`http://127.0.0.1:${bePort}/api/providers/personal-key`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ provider: 'google_studio', api_key: 'AIzaTestOwnerBlocked' }),
            });
            assert.strictEqual(pkOwnerRes.status, 403);
            assert.strictEqual((await pkOwnerRes.json()).code, 'PERSONAL_KEY_FREE_ONLY');

            // 4. Local .gguf add / switch / unload / remove endpoints & dynamic "(model) - Local" list
            const modelsBefore = await (await fetch(`http://127.0.0.1:${bePort}/api/models`)).json();
            assert.ok(!modelsBefore.models.some(m => m.id === 'local-gguf'), 'Before loading local GGUF, list must stay default without - Local');

            const fakeGguf1 = path.join(tmpDir, 'Qwen3-4B-Q4_K_M.gguf');
            const fakeGguf2 = path.join(tmpDir, 'Lumimaid-v0.2-8B-Q5_K_M-imat.gguf');
            fs.writeFileSync(fakeGguf1, 'GGUF_MOCK_HEADER');
            fs.writeFileSync(fakeGguf2, 'GGUF_MOCK_HEADER');

            const ggAdd1 = await fetch(`http://127.0.0.1:${bePort}/api/models/local/add`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: fakeGguf1 }),
            });
            assert.strictEqual(ggAdd1.status, 200);
            const ggAddJson1 = await ggAdd1.json();
            assert.strictEqual(ggAddJson1.active_path, path.resolve(fakeGguf1));
            assert.strictEqual(ggAddJson1.active_model_id, 'local-gguf');
            assert.strictEqual(ggAddJson1.display_label, 'Qwen3-4B-Q4_K_M - Local');

            const modelsCat1 = await (await fetch(`http://127.0.0.1:${bePort}/api/models`)).json();
            assert.ok(Array.isArray(modelsCat1.tiers) && modelsCat1.tiers.length === 5);
            assert.strictEqual(modelsCat1.local_gguf.active_path, path.resolve(fakeGguf1));
            const localItem1 = modelsCat1.models.find(m => m.id === 'local-gguf');
            assert.ok(localItem1 && localItem1.label === 'Qwen3-4B-Q4_K_M - Local');

            // Load second local model and verify label updates dynamically and variants expose both
            const ggAdd2 = await fetch(`http://127.0.0.1:${bePort}/api/models/local/add`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: fakeGguf2 }),
            });
            assert.strictEqual(ggAdd2.status, 200);
            const modelsCat2 = await (await fetch(`http://127.0.0.1:${bePort}/api/models`)).json();
            const localItem2 = modelsCat2.models.find(m => m.id === 'local-gguf');
            assert.ok(localItem2 && localItem2.label === 'Lumimaid-v0.2-8B-Q5_K_M-imat - Local');
            assert.strictEqual(localItem2.variants.length, 2);

            // Switch back via /api/models/switch variant
            const swBack = await fetch(`http://127.0.0.1:${bePort}/api/models/switch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active_model_id: 'local-gguf', model_variants: { 'local-gguf': path.resolve(fakeGguf1) } }),
            });
            assert.strictEqual(swBack.status, 200);
            const modelsCat3 = await (await fetch(`http://127.0.0.1:${bePort}/api/models`)).json();
            assert.strictEqual(modelsCat3.models.find(m => m.id === 'local-gguf')?.label, 'Qwen3-4B-Q4_K_M - Local');

            // Unload returns model list to clean normal default without deleting history
            const ggUnload = await fetch(`http://127.0.0.1:${bePort}/api/models/local/unload`, { method: 'POST' });
            assert.strictEqual(ggUnload.status, 200);
            const modelsAfterUnload = await (await fetch(`http://127.0.0.1:${bePort}/api/models`)).json();
            assert.ok(!modelsAfterUnload.models.some(m => m.id === 'local-gguf'), 'After unload, - Local entry must disappear');
            assert.notStrictEqual(modelsAfterUnload.active_model_id, 'local-gguf');

            // Remove both
            const ggDel1 = await fetch(`http://127.0.0.1:${bePort}/api/models/local`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: fakeGguf1 }),
            });
            assert.strictEqual(ggDel1.status, 200);
            const ggDel2 = await fetch(`http://127.0.0.1:${bePort}/api/models/local`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: fakeGguf2 }),
            });
            assert.strictEqual(ggDel2.status, 200);
            assert.strictEqual((await ggDel2.json()).active_path, '');
        } finally {
            await new Promise(r => beSrv.close(r));
            backend.entitlementStore.stopPolling();
            backend.gatewayDiscovery.stopPolling();
            await gw.gracefulShutdown(gwSrv, 1000);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('UI & Zero-Leak assertions: no BYOK, no model-pill, no status badges, hover flyout, wave ResizeObserver', async () => {
        const html = fs.readFileSync(path.resolve(__dirname, '..', '..', 'templates', 'index.html'), 'utf8');
        const scriptJs = fs.readFileSync(path.resolve(__dirname, '..', '..', 'static', 'script.js'), 'utf8');
        const changelog = fs.readFileSync(path.resolve(__dirname, '..', '..', 'CHANGELOG.md'), 'utf8');
        assert.ok(!/\bbyok\b/i.test(html), 'templates/index.html must contain zero BYOK references');
        assert.ok(!html.includes('model-pill'), 'templates/index.html must not contain navbar .model-pill');
        assert.ok(!html.includes('current-model-badge'), 'templates/index.html must not contain #current-model-badge');
        assert.ok(html.includes('Use your own Google AI Studio or Sandbase key (Free plan).'), 'Exact Personal Key subtitle must appear');
        // Model picker uses hover flyouts (>), NOT <select> dropdowns
        const menuMatch = html.match(/id="ag-model-menu"[\s\S]*?<\/div>\s*<!-- Rightward Hover Flyout/);
        assert.ok(menuMatch && !menuMatch[0].includes('<select'), 'Composer model menu must not contain <select> elements');
        assert.ok(html.includes('id="ag-model-sub-popover"'), 'Hover flyout popover must exist');
        assert.ok(scriptJs.includes('new ResizeObserver'), 'Hero wave must use ResizeObserver for panel resizing');
        assert.ok(!scriptJs.includes("window.open(`/api/attachments/"), 'Must use Blob download without target=_blank window.open');
        for (const forbidden of ['!setai', '!setshiro', '!gifacces', 'trycloudflare', 'ngrok', 'Google Colab', 'OpenAI', 'Alibaba']) {
            assert.ok(!html.includes(forbidden), `Forbidden string "${forbidden}" found in templates/index.html`);
            assert.ok(!changelog.includes(forbidden), `Forbidden string "${forbidden}" found in CHANGELOG.md`);
        }
    });

    await test('Google Sign-in /auth/google nonce authorizes POST /api/auth/local-complete once (no 403) and blocks replay', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-auth-nonce-'));
        const secretToken = 'secret-boot-token-auth-nonce-test';
        const backend = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            localApiToken: secretToken,
        });
        const { server, port } = await backend.start(0);
        try {
            const pageRes = await fetch(`http://127.0.0.1:${port}/auth/google?state=st_test_1`);
            assert.strictEqual(pageRes.status, 200);
            const html = await pageRes.text();
            const m = html.match(/const authNonce = "([a-f0-9]+)"/);
            assert.ok(m && m[1], '/auth/google must embed single-use authNonce');
            const nonce = m[1];

            // Without token OR nonce -> 403 Forbidden
            const rUnauth = await fetch(`http://127.0.0.1:${port}/api/auth/local-complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ state: 'st_test_1', email: 'user@example.com' }),
            });
            assert.strictEqual(rUnauth.status, 403);

            // With single-use X-Shiro-Auth-Nonce (no X-Shiro-Local-Token needed by external browser) -> 200 OK
            const rValid = await fetch(`http://127.0.0.1:${port}/api/auth/local-complete`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Shiro-Auth-Nonce': nonce,
                },
                body: JSON.stringify({ state: 'st_test_1', uid: 'u_ext_1', email: 'extuser@example.com', name: 'Ext User' }),
            });
            assert.strictEqual(rValid.status, 200);
            const jValid = await rValid.json();
            assert.strictEqual(jValid.success, true);
            assert.strictEqual(jValid.account.email, 'extuser@example.com');

            // Replay of same nonce -> 403 Forbidden
            const rReplay = await fetch(`http://127.0.0.1:${port}/api/auth/local-complete`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Shiro-Auth-Nonce': nonce,
                },
                body: JSON.stringify({ state: 'st_test_1', email: 'attacker@example.com' }),
            });
            assert.strictEqual(rReplay.status, 403);
        } finally {
            await new Promise(resolve => server.close(resolve));
            backend.entitlementStore.stopPolling();
            backend.gatewayDiscovery.stopPolling();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Agent generated image & video attach inline to chat and download locally with Range & Content-Disposition', async () => {
        const gwRoot = 'C:/Users/shiro/Downloads/ShiroBotDcv4/ShiroHaru';
        const { loadConfig } = require(path.join(gwRoot, 'src/config'));
        const { createDataLayer } = require(path.join(gwRoot, 'src/firestore'));
        const { createGatewayApp } = require(path.join(gwRoot, 'src/app'));

        const gwCfg = loadConfig({
            rootDir: gwRoot,
            skipDotenv: true,
            env: {
                SHIROHARU_TEST_MEMORY_DB: '1',
                JWT_SECRET: 'media-delivery-test-jwt-secret-must-be-32-chars',
                OWNER_EMAILS: 'owner@shiroharu.test',
                MIN_APP_VERSION: '1.7.0',
            },
        });
        const dl = createDataLayer(gwCfg);
        const mockAdapters = {
            async *streamModel({ reqBody }) {
                const msgs = reqBody.messages || [];
                const toolMsgs = msgs.filter(m => m.role === 'tool');
                if (toolMsgs.length === 0) {
                    // Generate a PNG image and MP4 video file inside workspace via attachable paths reported in output
                    yield { event: 'tool_call', data: { id: 'tc_gen_1', name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } };
                    yield { event: 'done', data: { finish_reason: 'tool_calls' } };
                    return;
                }
                yield { event: 'delta', data: { text: 'Generated media files: output_render.png and output_clip.mp4' } };
                yield { event: 'done', data: { finish_reason: 'stop' } };
            },
        };
        const gw = createGatewayApp({ config: gwCfg, dataLayer: dl, adapters: mockAdapters, logger: { info() {}, error() {} }, heartbeatMs: 60000 });
        const gwSrv = http.createServer(gw.app);
        await new Promise(r => gwSrv.listen(0, '127.0.0.1', r));
        const gwUrl = mkUrl('http', `127.0.0.1:${gwSrv.address().port}`);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-media-'));
        const wsDir = path.join(tmpDir, 'ws');
        fs.mkdirSync(wsDir, { recursive: true });
        // Valid PNG magic bytes + minimal MP4 ftyp header
        const pngBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52]);
        const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6D, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6D, 0x70, 0x34, 0x32]);
        fs.writeFileSync(path.join(wsDir, 'output_render.png'), pngBytes);
        fs.writeFileSync(path.join(wsDir, 'output_clip.mp4'), mp4Bytes);

        let mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
        const mockLocalLlamaManager = {
            getStatus: () => ({ ...mockLlamaState }),
            loadModel: async (fp) => {
                const abs = path.resolve(fp);
                mockLlamaState = {
                    status: 'ready',
                    activePath: abs,
                    activeName: path.basename(abs, '.gguf'),
                    port: 19999,
                    baseUrl: 'http://127.0.0.1:19999',
                    ctxSize: 8192,
                    error: '',
                };
                return { ...mockLlamaState };
            },
            unloadModel: async () => {
                mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
                return { ...mockLlamaState };
            },
            shutdown: () => {},
        };

        const backend = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            safeStorage: createMockSafeStorage(),
            gatewayUrl: gwUrl,
            appVersion: '1.7.5',
            localLlamaManager: mockLocalLlamaManager,
        });
        const { server: beSrv, port: bePort } = await backend.start(0);
        try {
            const start = await backend.authManager.startLogin({ customGatewayUrl: gwUrl });
            await fetch(start.auth_url);
            const comp = await (await fetch(`${gwUrl}/auth/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ id_token: 'test-id:u_owner_med:owner@shiroharu.test:true:Owner', state: start.state }),
            })).json();
            await backend.authManager.handleCallbackUrl(comp.redirect_url);
            backend.store.addOrActivateProject(wsDir, 'media-ws');
            backend.store.saveProviders({ active_model_id: 'shiroharu', active_tier: 'high' });

            const chatRes = await fetch(`http://127.0.0.1:${bePort}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: 'sess-media-1', message: 'Generate output_render.png and output_clip.mp4', model_id: 'shiroharu', tier: 'high' }),
            });
            assert.strictEqual(chatRes.status, 200);
            const sseText = await chatRes.text();
            assert.ok(sseText.includes('"type":"chat_attachments"'), 'Generated media must emit chat_attachments SSE event');

            const doneLine = sseText.split('\n').find(l => l.startsWith('data:') && l.includes('"type":"done"'));
            assert.ok(doneLine, 'done event expected');
            const donePayload = JSON.parse(doneLine.slice(5).trim());
            const atts = donePayload.attachments || [];
            const imgAtt = atts.find(a => a.kind === 'image' && a.name === 'output_render.png');
            const vidAtt = atts.find(a => a.kind === 'video' && a.name === 'output_clip.mp4');
            assert.ok(imgAtt && imgAtt.id, 'Generated PNG attachment must be included in done payload');
            assert.ok(vidAtt && vidAtt.id, 'Generated MP4 attachment must be included in done payload');

            // Verify inline streaming + Range 206 (required for video playback) + ?download=1 Content-Disposition
            const imgStream = await fetch(`http://127.0.0.1:${bePort}/api/attachments/${encodeURIComponent(imgAtt.id)}`);
            assert.strictEqual(imgStream.status, 200);
            assert.strictEqual(imgStream.headers.get('content-type'), 'image/png');

            const vidRange = await fetch(`http://127.0.0.1:${bePort}/api/attachments/${encodeURIComponent(vidAtt.id)}`, {
                headers: { 'Range': 'bytes=0-11' },
            });
            assert.strictEqual(vidRange.status, 206);
            assert.strictEqual(vidRange.headers.get('content-type'), 'video/mp4');
            assert.strictEqual(vidRange.headers.get('content-range'), `bytes 0-11/${mp4Bytes.length}`);

            const dlRes = await fetch(`http://127.0.0.1:${bePort}/api/attachments/${encodeURIComponent(vidAtt.id)}?download=1`);
            assert.strictEqual(dlRes.status, 200);
            assert.ok(String(dlRes.headers.get('content-disposition') || '').includes('output_clip.mp4'));
        } finally {
            await new Promise(r => beSrv.close(r));
            backend.entitlementStore.stopPolling();
            backend.gatewayDiscovery.stopPolling();
            await gw.gracefulShutdown(gwSrv, 1000);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Desktop /api/chat fails immediately without retry on non-retryable UPSTREAM_AUTH_ERROR', async () => {
        const gwRoot = 'C:/Users/shiro/Downloads/ShiroBotDcv4/ShiroHaru';
        const { loadConfig } = require(path.join(gwRoot, 'src/config'));
        const { createDataLayer } = require(path.join(gwRoot, 'src/firestore'));
        const { createGatewayApp } = require(path.join(gwRoot, 'src/app'));
        const { GatewayError } = require(path.join(gwRoot, 'src/errors'));

        const gwCfg = loadConfig({
            rootDir: gwRoot,
            skipDotenv: true,
            env: {
                SHIROHARU_TEST_MEMORY_DB: '1',
                JWT_SECRET: 'auth-no-retry-test-jwt-secret-must-be-32-chars',
                OWNER_EMAILS: 'owner@shiroharu.test',
                MIN_APP_VERSION: '1.7.0',
            },
        });
        const dl = createDataLayer(gwCfg);
        let adapterCalls = 0;
        const mockAdapters = {
            async *streamModel({ modelEntry, requestId }) {
                adapterCalls++;
                throw new GatewayError({
                    code: 'UPSTREAM_AUTH_ERROR',
                    status: 502,
                    message: 'Kunci layanan AI pada server tidak valid atau telah dicabut. Admin perlu memperbarui kunci layanan di server.',
                    model: modelEntry.id,
                    action: 'none',
                    requestId,
                });
            },
        };
        const gw = createGatewayApp({ config: gwCfg, dataLayer: dl, adapters: mockAdapters, logger: { info() {}, error() {} }, heartbeatMs: 60000 });
        const gwSrv = http.createServer(gw.app);
        await new Promise(r => gwSrv.listen(0, '127.0.0.1', r));
        const gwUrl = mkUrl('http', `127.0.0.1:${gwSrv.address().port}`);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-authfail-'));
        const wsDir = path.join(tmpDir, 'ws');
        fs.mkdirSync(wsDir, { recursive: true });
        let mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
        const mockLocalLlamaManager = {
            getStatus: () => ({ ...mockLlamaState }),
            loadModel: async (fp) => {
                const abs = path.resolve(fp);
                mockLlamaState = {
                    status: 'ready',
                    activePath: abs,
                    activeName: path.basename(abs, '.gguf'),
                    port: 19999,
                    baseUrl: 'http://127.0.0.1:19999',
                    ctxSize: 8192,
                    error: '',
                };
                return { ...mockLlamaState };
            },
            unloadModel: async () => {
                mockLlamaState = { status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', ctxSize: 8192, error: '' };
                return { ...mockLlamaState };
            },
            shutdown: () => {},
        };

        const backend = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            safeStorage: createMockSafeStorage(),
            gatewayUrl: gwUrl,
            appVersion: '1.7.5',
            localLlamaManager: mockLocalLlamaManager,
        });
        const { server: beSrv, port: bePort } = await backend.start(0);
        try {
            const start = await backend.authManager.startLogin({ customGatewayUrl: gwUrl });
            await fetch(start.auth_url);
            const comp = await (await fetch(`${gwUrl}/auth/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ id_token: 'test-id:u_owner_af:owner@shiroharu.test:true:Owner', state: start.state }),
            })).json();
            await backend.authManager.handleCallbackUrl(comp.redirect_url);
            backend.store.addOrActivateProject(wsDir, 'authfail-ws');
            backend.store.saveProviders({ active_model_id: 'sandbase', active_tier: 'high' });

            const chatRes = await fetch(`http://127.0.0.1:${bePort}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: 'sess-authfail-1', message: 'halo', model_id: 'sandbase', tier: 'high' }),
            });
            assert.strictEqual(chatRes.status, 200);
            const sseText = await chatRes.text();
            assert.strictEqual(adapterCalls, 1, 'Non-retryable UPSTREAM_AUTH_ERROR must NOT retry');
            assert.ok(!sseText.includes('Menyambung ulang layanan'), 'Must not emit fake retry trace steps on auth failure');
            assert.ok(sseText.includes('UPSTREAM_AUTH_ERROR') || sseText.includes('tidak valid atau telah dicabut'));
        } finally {
            await new Promise(r => beSrv.close(r));
            backend.entitlementStore.stopPolling();
            backend.gatewayDiscovery.stopPolling();
            await gw.gracefulShutdown(gwSrv, 1000);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Theme persistence survives restarts across different ports + HTML pre-injection prevents default flash', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-theme-'));
        try {
            const be1 = createAgentBackend({
                templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
                staticDir: path.resolve(__dirname, '..', '..', 'static'),
                profileDir: path.resolve(__dirname, '..', '..', 'profile'),
                userDataDir: tmpDir,
                safeStorage: createMockSafeStorage(),
            });
            const s1 = await be1.start(0);
            try {
                const rSave = await fetch(`http://127.0.0.1:${s1.port}/api/agent/prefs`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ theme: { preset: 'midnight', custom: { bg: '#10151d', fg: '#e4e8ef', accent: '#6f9cc4' } } }),
                });
                assert.strictEqual(rSave.status, 200);
                const saved = await rSave.json();
                assert.strictEqual(saved.theme.preset, 'midnight');
            } finally {
                await new Promise(r => s1.server.close(r));
                be1.entitlementStore.stopPolling();
                be1.gatewayDiscovery.stopPolling();
            }

            // Second boot on a NEW random port must keep saved theme and inject into / HTML
            const be2 = createAgentBackend({
                templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
                staticDir: path.resolve(__dirname, '..', '..', 'static'),
                profileDir: path.resolve(__dirname, '..', '..', 'profile'),
                userDataDir: tmpDir,
                safeStorage: createMockSafeStorage(),
            });
            const s2 = await be2.start(0);
            try {
                const htmlRes = await fetch(`http://127.0.0.1:${s2.port}/`);
                assert.strictEqual(htmlRes.status, 200);
                const html = await htmlRes.text();
                assert.ok(html.includes('window.__SHIRO_SAVED_THEME__={"preset":"midnight"'), 'Index HTML must pre-inject saved disk theme');
                const prefsRes = await (await fetch(`http://127.0.0.1:${s2.port}/api/agent/prefs`)).json();
                assert.strictEqual(prefsRes.theme.preset, 'midnight');
            } finally {
                await new Promise(r => s2.server.close(r));
                be2.entitlementStore.stopPolling();
                be2.gatewayDiscovery.stopPolling();
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Anti-RE & multi-source failover: zero plaintext infra strings, encrypted gateway_config, and healthy /shiroharu-gw probe', async () => {
        const gdSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'gatewayDiscovery.js'), 'utf8');
        const amSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'authManager.js'), 'utf8');
        for (const forbidden of ['shiromanga.my.id', 'medium.lynzz.id', 'shiromanga-docs.vercel.app', 'shiroharu_gateway_endpoint']) {
            assert.ok(!gdSrc.includes(forbidden), `gatewayDiscovery.js must not contain plaintext "${forbidden}"`);
            assert.ok(!amSrc.includes(forbidden), `authManager.js must not contain plaintext "${forbidden}"`);
        }

        // Mock: primary discovery doc offline, fallback vercel/domain /api/server points to api.shiromanga.my.id -> probes /shiroharu-gw/healthz -> healthy!
        const probedUrls = [];
        const mockFailoverFetch = async (url) => {
            probedUrls.push(String(url));
            if (url.includes('firestore.googleapis.com')) {
                return new Response('{}', { status: 503 });
            }
            if (url.endsWith('/api/server')) {
                return new Response(JSON.stringify({
                    success: true,
                    status: 'online',
                    vps: {
                        host: 'api.shiromanga.my.id',
                        port: 443,
                        http_url: 'https://api.shiromanga.my.id/v1',
                    },
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (url === 'https://api.shiromanga.my.id/shiroharu-gw/healthz') {
                return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return new Response('', { status: 404 });
        };

        const disc = createGatewayDiscovery({ fetchImpl: mockFailoverFetch, minRefreshGapMs: 0 });
        const chosen = await disc.resolveUrl({ forceRefresh: true });
        assert.strictEqual(chosen, 'https://api.shiromanga.my.id/shiroharu-gw');
        assert.ok(probedUrls.includes('https://shiromanga-docs.vercel.app/api/server'));
        assert.ok(probedUrls.includes('https://api.shiromanga.my.id/shiroharu-gw/healthz'));

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-noleak-'));
        const be = createAgentBackend({
            templatesDir: path.resolve(__dirname, '..', '..', 'templates'),
            staticDir: path.resolve(__dirname, '..', '..', 'static'),
            profileDir: path.resolve(__dirname, '..', '..', 'profile'),
            userDataDir: tmpDir,
            safeStorage: createMockSafeStorage(),
            gatewayUrl: 'http://secret-vps-host.local:8790',
        });
        const s = await be.start(0);
        try {
            be.authManager.setGatewayUrl('http://secret-vps-host.local:8790');
            const diskRaw = fs.readFileSync(path.join(tmpDir, 'gateway_config.json'));
            assert.strictEqual(diskRaw.subarray(0, 6).toString('utf8'), 'DPAPI:', 'gateway_config.json must be encrypted on disk');
            assert.ok(!diskRaw.toString('utf8').includes('8790'), 'Encrypted gateway_config.json must not expose port');

            const sessRes = await (await fetch(`http://127.0.0.1:${s.port}/api/auth/session`)).json();
            assert.strictEqual(sessRes.gateway_connected, true);
            assert.strictEqual(sessRes.gateway_url, undefined, '/api/auth/session must not leak gateway_url');
        } finally {
            await new Promise(r => s.server.close(r));
            be.entitlementStore.stopPolling();
            be.gatewayDiscovery.stopPolling();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('New Agent tools: git_status_diff & undo_last_edit restore snapshots and clean new files', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-desk-tools-'));
        const wsDir = path.join(tmpDir, 'ws');
        const backupDir = path.join(tmpDir, 'snaps');
        fs.mkdirSync(wsDir, { recursive: true });
        const { execFileSync } = require('child_process');
        execFileSync('git', ['init'], { cwd: wsDir, stdio: 'ignore' });
        const f1 = path.join(wsDir, 'sample.txt');
        fs.writeFileSync(f1, 'v1-line\n', 'utf8');
        execFileSync('git', ['add', 'sample.txt'], { cwd: wsDir, stdio: 'ignore' });
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'init'], { cwd: wsDir, stdio: 'ignore' });

        try {
            const ed = await executeLocalToolAsync('edit_file', { path: 'sample.txt', target: 'v1-line', replacement: 'v2-edited' }, wsDir, { autoSnapshots: true, backupDir });
            assert.strictEqual(ed.ok, true);

            const diffRes = await executeLocalToolAsync('git_status_diff', {}, wsDir, {});
            assert.strictEqual(diffRes.ok, true);
            assert.ok(diffRes.output.includes('sample.txt') && diffRes.output.includes('v2-edited'));

            // Write a brand-new file too
            const nw = await executeLocalToolAsync('write_file', { path: 'temp_new.txt', content: 'hello new\n' }, wsDir, { autoSnapshots: true, backupDir });
            assert.strictEqual(nw.ok, true);
            assert.strictEqual(fs.existsSync(path.join(wsDir, 'temp_new.txt')), true);

            // Undo temp_new.txt creation -> file removed cleanly
            const uNew = await executeLocalToolAsync('undo_last_edit', { path: 'temp_new.txt' }, wsDir, { backupDir });
            assert.strictEqual(uNew.ok, true);
            assert.strictEqual(fs.existsSync(path.join(wsDir, 'temp_new.txt')), false);

            // Undo edit on sample.txt -> restored to v1-line
            const uOld = await executeLocalToolAsync('undo_last_edit', {}, wsDir, { backupDir });
            assert.strictEqual(uOld.ok, true);
            assert.strictEqual(fs.readFileSync(f1, 'utf8'), 'v1-line\n');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Local GGUF route streaming, browseLocalGgufModel string IPC handling, and Linux autoUpdater payload', async () => {
        const { resolveRoute, createProviderStream } = require('../server/llmProviders');
        const { parseReleasePayload } = require('../server/autoUpdater');
        const scriptJs = fs.readFileSync(path.resolve(__dirname, '..', '..', 'static', 'script.js'), 'utf8');
        assert.ok(scriptJs.includes("typeof picked === 'string'"), 'browseLocalGgufModel must handle string path returned by shiro:select-file');

        // Verify resolveRoute throws when local model not loaded, and succeeds when ready
        assert.throws(
            () => resolveRoute('local-gguf', {}, { models: [] }, {}, { status: 'idle', activePath: '', baseUrl: '' }),
            err => err && err.code === 'LOCAL_MODEL_NOT_LOADED'
        );

        const localSrv = http.createServer((req, res) => {
            if (req.url === '/v1/chat/completions' && req.method === 'POST') {
                res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                res.write('data: {"choices":[{"delta":{"content":"<think>check</think>Halo dari lokal!"}}]}\n\n');
                res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
                res.write('data: [DONE]\n\n');
                res.end();
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise(r => localSrv.listen(0, '127.0.0.1', r));
        const lPort = localSrv.address().port;
        try {
            const resolved = resolveRoute('local-gguf', {}, { models: [] }, {}, {
                status: 'ready',
                activePath: 'D:\\models\\Qwen3-4B-Q4_K_M.gguf',
                activeName: 'Qwen3-4B-Q4_K_M',
                baseUrl: `http://127.0.0.1:${lPort}`,
                ctxSize: 8192,
            });
            assert.strictEqual(resolved.route, 'local_gguf');
            assert.strictEqual(resolved.model.label, 'Qwen3-4B-Q4_K_M - Local');

            let thoughtAcc = '';
            let deltaAcc = '';
            for await (const ev of createProviderStream({
                resolved,
                req: { messages: [{ role: 'user', content: 'hi' }], max_tokens: 64, temperature: 0.2 },
            })) {
                if (ev.event === 'thought') thoughtAcc += ev.data.text;
                if (ev.event === 'delta') deltaAcc += ev.data.text;
            }
            assert.strictEqual(thoughtAcc, 'check');
            assert.strictEqual(deltaAcc, 'Halo dari lokal!');
        } finally {
            await new Promise(r => localSrv.close(r));
        }

        const linuxRel = parseReleasePayload({
            tag_name: 'v1.7.5',
            name: 'ShiroHaru v1.7.5',
            assets: [
                { name: 'ShiroHaru-Setup-1.7.5.exe', browser_download_url: 'https://example.local/win.exe', size: 100 },
                { name: 'ShiroHaru-1.7.5-linux-x64.AppImage', browser_download_url: 'https://example.local/linux.AppImage', size: 200 },
                { name: 'ShiroHaru-1.7.5-linux-x64.tar.gz', browser_download_url: 'https://example.local/linux.tar.gz', size: 150 },
            ],
        }, 'linux');
        assert.strictEqual(linuxRel.assetName, 'ShiroHaru-1.7.5-linux-x64.AppImage');
    });

    await test('Tool-call parser handles function/parameters, tool_calls wrapper, stripRawToolCallMarkup, and smart OS folder resolver', async () => {
        const { parsePromptToolCalls, stripRawToolCallMarkup } = require('../server/llmProviders');
        const { expandUserVariables, resolveWorkspacePath, getSmartUserFolders } = require('../server/pcTools');
        const allowed = new Set(['list_dir', 'read_file', 'browser_list_tabs']);

        // Screenshot 1 format: {"function": "list_dir", "parameters": {"path": "$USER/Downloads"}}
        const s1 = `<tool_call>\n{"function": "list_dir", "parameters": {"path": "."}}\n</tool_call>\n<tool_call>\n{"function": "list_dir", "parameters": {"path": "$USER/Downloads"}}\n</tool_call>`;
        const p1 = parsePromptToolCalls(s1, allowed);
        assert.strictEqual(p1.calls.length, 2);
        assert.strictEqual(p1.calls[0].name, 'list_dir');
        assert.strictEqual(p1.calls[0].args.path, '.');
        assert.strictEqual(p1.calls[1].args.path, '$USER/Downloads');
        assert.strictEqual(p1.text, '');

        // Screenshot 2 format: {"tool_calls": [...]} including profile-external browser_list_tabs
        const s2 = `<tool_call>\n{"tool_calls": [{"id": "call_1", "type": "function", "function": {"name": "read_file", "arguments": {"path": "app.py"}}}, {"id": "call_2", "type": "function", "function": {"name": "list_dir", "arguments": {"path": "USER/Pictures"}}}, {"id": "call_3", "type": "function", "function": {"name": "browser_list_tabs", "arguments": {}}}]}\n</tool_call>`;
        const p2 = parsePromptToolCalls(s2, allowed);
        assert.strictEqual(p2.calls.length, 3);
        assert.strictEqual(p2.calls[2].name, 'browser_list_tabs');
        assert.strictEqual(p2.text, '');

        // Fallback anti-leak sanitizer strips residual/unclosed <tool_call> and bare JSON tool payloads
        const leaked = 'Halo <tool_call>{"function":"list_dir","parameters":{"path":"."}} selesai';
        assert.strictEqual(stripRawToolCallMarkup(leaked), 'Halo');

        // XML-style <invoke name="..."><parameter name="...">...</parameter></invoke> format
        const xmlCalls = `<invoke name="list_dir">\n<parameter name="path">C:\\Users\\shiro\\Downloads\\nocturne</parameter>\n<parameter name="recursive">true</parameter>\n</invoke>\n<invoke name="read_file">\n<parameter name="path">C:\\Users\\shiro\\Downloads\\nocturne\\app.py</parameter>\n</invoke>`;
        const pXml = parsePromptToolCalls(xmlCalls, allowed);
        assert.strictEqual(pXml.calls.length, 2);
        assert.strictEqual(pXml.calls[0].name, 'list_dir');
        assert.strictEqual(pXml.calls[0].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne');
        assert.strictEqual(pXml.calls[0].args.recursive, true);
        assert.strictEqual(pXml.calls[1].name, 'read_file');
        assert.strictEqual(pXml.calls[1].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne\\app.py');
        assert.strictEqual(pXml.text, '');
        assert.strictEqual(stripRawToolCallMarkup('Melanjutkan.\n' + xmlCalls), 'Melanjutkan.');

        // Qwen XML-style <function=NAME><parameter=KEY>VALUE</parameter></function> (multi-call bare)
        const qwenBare = [
            '<function=read_file>',
            '<parameter=path>',
            'C:\\Users\\shiro\\Downloads\\nocturne\\app.py',
            '</parameter>',
            '</function>',
            '<function=read_file>',
            '<parameter=path>',
            'C:\\Users\\shiro\\Downloads\\nocturne\\templates\\index.html',
            '</parameter>',
            '</function>',
        ].join('\n');
        const pQwenBare = parsePromptToolCalls(qwenBare, allowed);
        assert.strictEqual(pQwenBare.calls.length, 2);
        assert.strictEqual(pQwenBare.calls[0].name, 'read_file');
        assert.strictEqual(pQwenBare.calls[0].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne\\app.py');
        assert.strictEqual(pQwenBare.calls[1].name, 'read_file');
        assert.strictEqual(pQwenBare.calls[1].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne\\templates\\index.html');
        assert.strictEqual(pQwenBare.text, '');

        // Wrapped <tool_call><function=list_dir>...</function></tool_call>
        const qwenWrapped = '<tool_call>\n<function=list_dir>\n<parameter=path>.</parameter>\n<parameter=recursive>true</parameter>\n</function>\n</tool_call>';
        const pQwenWrapped = parsePromptToolCalls(qwenWrapped, allowed);
        assert.strictEqual(pQwenWrapped.calls.length, 1);
        assert.strictEqual(pQwenWrapped.calls[0].name, 'list_dir');
        assert.strictEqual(pQwenWrapped.calls[0].args.path, '.');
        assert.strictEqual(pQwenWrapped.calls[0].args.recursive, true);
        assert.strictEqual(pQwenWrapped.text, '');

        // stripRawToolCallMarkup removes complete and truncated <function=read_file>... blocks
        assert.strictEqual(stripRawToolCallMarkup('Intro.\n' + qwenBare), 'Intro.');
        assert.strictEqual(stripRawToolCallMarkup('Intro.\n<function=read_file>\n<parameter=path>\napp.py'), 'Intro.');

        // Pseudo-tool format: [tool: list_dir]\npath: ...
        const pseudoCalls = '[tool: list_dir]\npath: C:\\Users\\shiro\\Downloads\\nocturne\n\n[tool: read_file]\npath: C:\\Users\\shiro\\Downloads\\nocturne\\app.py\n';
        const pPseudo = parsePromptToolCalls(pseudoCalls, allowed);
        assert.strictEqual(pPseudo.calls.length, 2);
        assert.strictEqual(pPseudo.calls[0].name, 'list_dir');
        assert.strictEqual(pPseudo.calls[0].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne');
        assert.strictEqual(pPseudo.calls[1].name, 'read_file');
        assert.strictEqual(pPseudo.calls[1].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne\\app.py');
        assert.strictEqual(stripRawToolCallMarkup('Note.\n\n' + pseudoCalls), 'Note.');

        // Markdown pseudo-tool format: "Tool call: browser_open\n```json\n{...}\n```"
        const browserAllowed = new Set(['list_dir', 'read_file', 'browser_open']);
        const mdBrowser = 'Tool call: browser_open\n```json\n{"url":"https://www.youtube.com/results?search_query=music+korosene"}\n```';
        const pMdBrowser = parsePromptToolCalls(mdBrowser, browserAllowed);
        assert.strictEqual(pMdBrowser.calls.length, 1);
        assert.strictEqual(pMdBrowser.calls[0].name, 'browser_open');
        assert.strictEqual(pMdBrowser.calls[0].args.url, 'https://www.youtube.com/results?search_query=music+korosene');
        assert.strictEqual(pMdBrowser.text, '');

        // Multi-call fenced JSON "Tool call: list_dir" + "Tool call: read_file"
        const mdMulti = [
            'Checking files.',
            'Tool call: list_dir',
            '```json',
            '{"path": "C:\\\\Users\\\\shiro\\\\Downloads\\\\nocturne2"}',
            '```',
            'Tool call: read_file',
            '```json',
            '{"path": "C:\\\\Users\\\\shiro\\\\Downloads\\\\nocturne2\\\\app.py"}',
            '```',
        ].join('\n');
        const pMdMulti = parsePromptToolCalls(mdMulti, browserAllowed);
        assert.strictEqual(pMdMulti.calls.length, 2);
        assert.strictEqual(pMdMulti.calls[0].name, 'list_dir');
        assert.strictEqual(pMdMulti.calls[0].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne2');
        assert.strictEqual(pMdMulti.calls[1].name, 'read_file');
        assert.strictEqual(pMdMulti.calls[1].args.path, 'C:\\Users\\shiro\\Downloads\\nocturne2\\app.py');
        assert.strictEqual(pMdMulti.text, 'Checking files.');

        // stripRawToolCallMarkup strips "Tool call: ..." blocks and stray </think> reasoning prefix
        assert.strictEqual(stripRawToolCallMarkup('Intro.\n' + mdBrowser), 'Intro.');
        assert.strictEqual(stripRawToolCallMarkup('internal thought here</think>Final reply'), 'Final reply');

        // Bare pseudo-tool format with UI noise ("kode"/"Salin"), line ranges, and Windows paths
        const bareAllowed = new Set(['run_command', 'read_file', 'list_dir', 'browser_open']);
        const bareLog = [
            'run_command',
            'kode',
            'Salin',
            'Command: where.exe cloudflared; where.exe python; where.exe py; python --version',
            '',
            'read_file',
            'kode',
            'Salin',
            'oauth_provider.py [350-550]',
            '',
            'list_dir',
            'kode',
            'Salin',
            'C:\\Users\\shiro\\Downloads\\mcp-gemini-web',
        ].join('\n');
        const pBare = parsePromptToolCalls(bareLog, bareAllowed);
        assert.strictEqual(pBare.calls.length, 3);
        assert.strictEqual(pBare.calls[0].name, 'run_command');
        assert.ok(pBare.calls[0].args.command.includes('where.exe cloudflared'));
        assert.strictEqual(pBare.calls[1].name, 'read_file');
        assert.strictEqual(pBare.calls[1].args.path, 'oauth_provider.py');
        assert.strictEqual(pBare.calls[1].args.start_line, 350);
        assert.strictEqual(pBare.calls[1].args.end_line, 550);
        assert.strictEqual(pBare.calls[2].name, 'list_dir');
        assert.strictEqual(pBare.calls[2].args.path, 'C:\\Users\\shiro\\Downloads\\mcp-gemini-web');
        assert.strictEqual(pBare.text, '');

        // Fenced non-JSON "Tool call: run_command" and prose anti-false-positive
        const fencedCmd = 'Tool call: run_command\n```powershell\npython --version\n```';
        const pFencedCmd = parsePromptToolCalls(fencedCmd, bareAllowed);
        assert.strictEqual(pFencedCmd.calls.length, 1);
        assert.strictEqual(pFencedCmd.calls[0].name, 'run_command');
        assert.strictEqual(pFencedCmd.calls[0].args.command, 'python --version');

        const proseDoc = 'Gunakan tool read_file\nuntuk memeriksa konfigurasi server secara aman.';
        assert.strictEqual(parsePromptToolCalls(proseDoc, bareAllowed).calls.length, 0);

        // Leaked untagged English monologue prefix stripped cleanly before Indonesian text
        const leakedMono = 'Now I understand the structure. Let me check:\nIs cloudflared installed?\nSekarang saya cek environment dan kode.';
        assert.strictEqual(stripRawToolCallMarkup(leakedMono, bareAllowed), 'Sekarang saya cek environment dan kode.');
        assert.strictEqual(stripRawToolCallMarkup(bareLog, bareAllowed), '');

        // Smart OS folder expansion & alias/typo resolution
        const uf = getSmartUserFolders();
        assert.ok(uf.home && uf.desktop && uf.downloads && uf.pictures);
        assert.strictEqual(expandUserVariables('$USER/Downloads'), uf.downloads);
        assert.strictEqual(expandUserVariables('USER/Pictures'), uf.pictures);
        assert.strictEqual(expandUserVariables('~/Desktop'), uf.desktop);
        // Check smart path resolver still passes
        const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-ws-'));
        try {
            assert.strictEqual(resolveWorkspacePath(tmpWs, 'downlods'), uf.downloads);
            assert.strictEqual(resolveWorkspacePath(tmpWs, 'gambar'), uf.pictures);
            assert.strictEqual(resolveWorkspacePath(tmpWs, 'unduhan/test.png'), path.resolve(uf.downloads, 'test.png'));
        } finally {
            fs.rmSync(tmpWs, { recursive: true, force: true });
        }
    });

    await test('ErrorLogStore records across all models, redacts secrets, exports TXT/JSON, and clears cleanly', async () => {
        const { createErrorLogStore } = require('../server/errorLogStore');
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiro-errlog-'));
        try {
            const store = createErrorLogStore({ dataDir: tmpDir });
            store.record({
                model: 'shiroharu-lyra2',
                tier: 'ultra_high',
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Failed with Bearer secret-token-123456 and key shiro-sk-abcdef123456',
                step: 11,
                tool: 'read_file',
            });
            store.record({
                model: 'gemini-high',
                tier: 'high',
                code: 'UPSTREAM_TIMEOUT',
                status: 504,
                message: 'Timeout with AIzaSyDummyKey123456789012345678',
            });
            const all = store.list();
            assert.strictEqual(all.length, 2);
            assert.strictEqual(all[0].model, 'gemini-high');
            assert.ok(!all[1].message.includes('secret-token-123456'));
            assert.ok(!all[1].message.includes('shiro-sk-abcdef123456'));
            assert.ok(!all[0].message.includes('AIzaSyDummyKey123456789012345678'));
            assert.strictEqual(store.list({ model: 'shiroharu' }).length, 1);
            const txt = store.formatExportText();
            assert.ok(txt.includes('UPSTREAM_UNAVAILABLE'));
            assert.ok(txt.includes('UPSTREAM_TIMEOUT'));
            store.clear();
            assert.strictEqual(store.list().length, 0);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('OrchestratorAdaptive sizes tasks dynamically and auto-escalates on truncation or context pressure', async () => {
        const { ORCHESTRATOR_LEVELS, assessOrchestratorBudget, shouldEscalateOrchestrator } = require('../server/orchestratorAdaptive');

        const trivial = assessOrchestratorBudget({
            messages: [{ role: 'user', content: 'hi' }],
            tools: [],
            workspaceActive: false,
        });
        assert.strictEqual(trivial.gatewayTier, 'low');

        const coding = assessOrchestratorBudget({
            messages: [{ role: 'user', content: 'Audit and redesign all files in C:\\Users\\shiro\\Downloads\\nocturne' }],
            tools: [{ name: 'read_file' }, { name: 'list_dir' }],
            workspaceActive: true,
        });
        assert.ok(coding.level >= 2, `Expected coding level >= 2, got ${coding.level}`);
        assert.ok(coding.contextTokens >= 190000);

        // Escalate on finish_reason=length
        const escLen = shouldEscalateOrchestrator({
            finishReason: 'length',
            text: 'partial output',
            promptTokensEst: 1000,
            currentBudget: trivial,
            escalationsCount: 0,
        });
        assert.strictEqual(escLen.escalate, true);
        assert.strictEqual(escLen.nextBudget.level, trivial.level + 1);

        // Never downgrade below currentLevel
        const noDown = assessOrchestratorBudget({
            messages: [{ role: 'user', content: 'ok' }],
            tools: [],
            workspaceActive: false,
            currentLevel: 2,
        });
        assert.ok(noDown.level >= 2);

        // Escalate on context pressure >= 72%
        const escPress = shouldEscalateOrchestrator({
            finishReason: 'stop',
            text: 'done',
            promptTokensEst: Math.floor(trivial.contextTokens * 0.75),
            currentBudget: trivial,
            escalationsCount: 0,
        });
        assert.strictEqual(escPress.escalate, true);
        assert.strictEqual(escPress.reason, 'context_pressure');

        // Guardrail: stop escalating at maxEscalations or max level
        const cappedCount = shouldEscalateOrchestrator({
            finishReason: 'length',
            currentBudget: trivial,
            escalationsCount: 3,
            maxEscalations: 3,
        });
        assert.strictEqual(cappedCount.escalate, false);
        const topLevel = ORCHESTRATOR_LEVELS[ORCHESTRATOR_LEVELS.length - 1];
        const cappedLevel = shouldEscalateOrchestrator({
            finishReason: 'length',
            currentBudget: { ...topLevel, complexityScore: 10 },
            escalationsCount: 0,
        });
        assert.strictEqual(cappedLevel.escalate, false);
    });

    console.log(`\nALL ${passed} DESKTOP & E2E TESTS PASSED.`);
}

runDesktopTests().catch(err => {
    console.error('DESKTOP TEST FAILED:', err);
    process.exit(1);
});
