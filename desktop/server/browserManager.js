const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const LOOPBACK_IP = ['127', '0', '0', '1'].join('.');

const KNOWN_BROWSERS = [
    {
        id: 'chrome',
        name: 'Google Chrome',
        engine: 'chromium',
        aliases: ['chrome', 'google chrome', 'googlechrome'],
        exeNames: ['chrome.exe'],
        userDataRel: ['Local', 'Google', 'Chrome', 'User Data'],
        fallbackPaths: [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
        privateFlag: '--incognito',
    },
    {
        id: 'edge',
        name: 'Microsoft Edge',
        engine: 'chromium',
        aliases: ['edge', 'msedge', 'microsoft edge'],
        exeNames: ['msedge.exe'],
        userDataRel: ['Local', 'Microsoft', 'Edge', 'User Data'],
        fallbackPaths: [
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
        privateFlag: '--inprivate',
    },
    {
        id: 'brave',
        name: 'Brave',
        engine: 'chromium',
        aliases: ['brave', 'brave browser'],
        exeNames: ['brave.exe'],
        userDataRel: ['Local', 'BraveSoftware', 'Brave-Browser', 'User Data'],
        fallbackPaths: [
            'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
            'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
            path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        ],
        privateFlag: '--incognito',
    },
    {
        id: 'firefox',
        name: 'Mozilla Firefox',
        engine: 'gecko',
        aliases: ['firefox', 'mozilla firefox', 'ff'],
        exeNames: ['firefox.exe'],
        userDataRel: ['Roaming', 'Mozilla', 'Firefox'],
        fallbackPaths: [
            'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
            'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Mozilla Firefox', 'firefox.exe'),
        ],
        privateFlag: '-private-window',
    },
    {
        id: 'opera',
        name: 'Opera',
        engine: 'chromium',
        aliases: ['opera'],
        exeNames: ['opera.exe', 'launcher.exe'],
        userDataRel: ['Roaming', 'Opera Software', 'Opera Stable'],
        fallbackPaths: [
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Opera', 'opera.exe'),
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Opera', 'launcher.exe'),
            'C:\\Program Files\\Opera\\opera.exe',
        ],
        privateFlag: '--private',
    },
    {
        id: 'opera_gx',
        name: 'Opera GX',
        engine: 'chromium',
        aliases: ['opera gx', 'operagx'],
        exeNames: ['opera.exe', 'launcher.exe'],
        userDataRel: ['Roaming', 'Opera Software', 'Opera GX Stable'],
        fallbackPaths: [
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Opera GX', 'opera.exe'),
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Opera GX', 'launcher.exe'),
        ],
        privateFlag: '--private',
    },
    {
        id: 'vivaldi',
        name: 'Vivaldi',
        engine: 'chromium',
        aliases: ['vivaldi'],
        exeNames: ['vivaldi.exe'],
        userDataRel: ['Local', 'Vivaldi', 'User Data'],
        fallbackPaths: [
            path.join(process.env.LOCALAPPDATA || '', 'Vivaldi', 'Application', 'vivaldi.exe'),
            'C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe',
        ],
        privateFlag: '--incognito',
    },
    {
        id: 'chromium',
        name: 'Chromium',
        engine: 'chromium',
        aliases: ['chromium'],
        exeNames: ['chrome.exe', 'chromium.exe'],
        userDataRel: ['Local', 'Chromium', 'User Data'],
        fallbackPaths: [
            path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
            'C:\\Program Files\\Chromium\\Application\\chrome.exe',
        ],
        privateFlag: '--incognito',
    },
];

function isValidSystemBrowserUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || '').trim());
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (_) {
        return false;
    }
}

function isBrowserLaunchCommand(command) {
    const cmd = String(command || '').trim();
    if (!cmd) return { blocked: false, browser: '' };
    const rx = /\b(?:start|start-process|&|cmd\s+\/c\s+start|explorer(?:\.exe)?)\s+(?:["'][^"']*\\)?(chrome|msedge|edge|brave|firefox|opera|vivaldi|chromium)(?:\.exe)?\b|\b(?:chrome|msedge|brave|firefox|vivaldi)\.exe\b/i;
    const m = cmd.match(rx);
    if (!m) return { blocked: false, browser: '' };
    const hit = (m[1] || m[0] || '').toLowerCase();
    if (/\b(?:taskkill|stop-process|get-process|where\.exe|get-item)\b/i.test(cmd)) {
        return { blocked: false, browser: '' };
    }
    return {
        blocked: true,
        browser: hit,
        message: `Launching browser "${hit}" via run_command is blocked. Use the browser_open tool (after checking browser_list) so browser target and security rules are respected.`,
    };
}

function resolveBrowserTarget(userText = '', args = {}, sessionDefault = { target: 'embedded', browser: '' }) {
    const txt = String(userText || '').toLowerCase();
    const argTarget = String(args?.target || '').toLowerCase().trim();
    const argBrowser = String(args?.browser || '').toLowerCase().trim();

    const embeddedPhrases = [
        'browser kamu sendiri', 'browser kamu', 'browser bawaan', 'browser shiro',
        'your own browser', 'built-in browser', 'embedded browser', 'in your browser',
        'jangan buka browser pc', 'dont open my pc browser', "don't open my pc browser",
        'do not open my pc browser', 'di browser ini', 'di sini saja',
    ];
    if (embeddedPhrases.some(p => txt.includes(p))) {
        return { target: 'embedded', browser: '', forbidSystem: true, reason: 'User explicitly requested built-in browser.' };
    }

    const systemPhrases = [
        'browser pc', 'browser komputer', 'browser eksternal', 'my pc browser',
        'on my pc', 'di pc saya', 'di komputer saya', 'chrome saya', 'brave saya',
        'edge saya', 'firefox saya', 'opera saya', 'vivaldi saya',
        'open in chrome', 'open in brave', 'open in edge', 'open in firefox',
        'open in opera', 'open in vivaldi', 'buka di chrome', 'buka di brave',
        'buka di edge', 'buka di firefox', 'buka di opera', 'buka di vivaldi',
        'pakai chrome', 'pakai brave', 'pakai edge', 'pakai firefox', 'pakai opera', 'pakai vivaldi',
    ];
    const mentionsSystem = systemPhrases.some(p => txt.includes(p));

    const matchNamedBrowser = (str) => {
        const s = String(str || '').toLowerCase();
        const ordered = [...KNOWN_BROWSERS].sort((a, b) => b.name.length - a.name.length);
        for (const kb of ordered) {
            if (kb.id === s || kb.aliases.some(al => new RegExp(`\\b${al.replace(/\s+/g, '\\s+')}\\b`, 'i').test(s))) {
                return kb.id;
            }
        }
        return '';
    };

    const userNamedBrowser = matchNamedBrowser(txt);
    if (mentionsSystem) {
        return {
            target: 'system',
            browser: matchNamedBrowser(argBrowser) || userNamedBrowser || 'default',
            forbidSystem: false,
            reason: 'User explicitly requested system PC browser.',
        };
    }

    if (argTarget === 'embedded') {
        return { target: 'embedded', browser: '', forbidSystem: false, reason: 'Tool explicitly selected embedded.' };
    }
    if (argTarget === 'system' || argTarget.startsWith('system:')) {
        const bId = argTarget.startsWith('system:') ? argTarget.slice(7) : (matchNamedBrowser(argBrowser) || argBrowser || 'default');
        return { target: 'system', browser: bId, forbidSystem: false, reason: 'Tool explicitly selected system browser.' };
    }

    if (sessionDefault && sessionDefault.target === 'system') {
        return {
            target: 'system',
            browser: sessionDefault.browser || 'default',
            forbidSystem: false,
            reason: 'Session default target.',
        };
    }

    return { target: 'embedded', browser: '', forbidSystem: false, reason: 'Default embedded browser.' };
}

function readChromiumProfiles(userDataDir) {
    const profiles = [];
    try {
        const localStatePath = path.join(userDataDir, 'Local State');
        if (!fs.existsSync(localStatePath)) return profiles;
        const parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
        const infoCache = parsed?.profile?.info_cache;
        if (infoCache && typeof infoCache === 'object') {
            for (const [dirName, info] of Object.entries(infoCache)) {
                profiles.push({
                    dir: dirName,
                    name: String(info?.name || info?.gaia_name || dirName),
                });
            }
        }
    } catch (_) {}
    return profiles.slice(0, 20);
}

function readFirefoxProfiles(ffRoot) {
    const profiles = [];
    try {
        const iniPath = path.join(ffRoot, 'profiles.ini');
        if (!fs.existsSync(iniPath)) return profiles;
        const raw = fs.readFileSync(iniPath, 'utf8');
        let curName = '';
        for (const line of raw.split(/\r?\n/)) {
            const t = line.trim();
            if (t.startsWith('[')) {
                if (curName) profiles.push({ dir: curName, name: curName });
                curName = '';
            } else if (/^Name=/i.test(t)) {
                curName = t.slice(5).trim();
            }
        }
        if (curName) profiles.push({ dir: curName, name: curName });
    } catch (_) {}
    return profiles.slice(0, 20);
}

function queryWindowsRegistryBrowsers() {
    if (process.platform !== 'win32') return { defaultProgId: '', entries: [] };
    try {
        const psScript = `
$res = @{ defaultProgId = ''; entries = @() }
try {
  $uc = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice' -ErrorAction SilentlyContinue
  if ($uc -and $uc.ProgId) { $res.defaultProgId = [string]$uc.ProgId }
} catch {}
$roots = @('HKLM:\\SOFTWARE\\Clients\\StartMenuInternet', 'HKCU:\\SOFTWARE\\Clients\\StartMenuInternet')
foreach ($r in $roots) {
  if (Test-Path $r) {
    Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {
      $cmdPath = Join-Path $_.PSPath 'shell\\open\\command'
      $rawCmd = ''
      if (Test-Path $cmdPath) {
        $rawCmd = [string](Get-ItemProperty -Path $cmdPath -ErrorAction SilentlyContinue).'(default)'
      }
      $disp = [string](Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue).'(default)'
      if ($rawCmd) {
        $exe = $rawCmd.Trim()
        if ($exe.StartsWith('"')) { $exe = ($exe -split '"')[1] } else { $exe = ($exe -split ' ')[0] }
        if ($exe -and (Test-Path $exe)) {
          $ver = ''
          try { $ver = [string](Get-Item $exe).VersionInfo.ProductVersion } catch {}
          $res.entries += @{ key = $_.PSChildName; name = $disp; exe_path = $exe; version = $ver }
        }
      }
    }
  }
}
$res | ConvertTo-Json -Depth 4 -Compress
`;
        const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
            windowsHide: true,
            timeout: 7000,
            encoding: 'utf8',
        }).trim();
        if (!out) return { defaultProgId: '', entries: [] };
        const parsed = JSON.parse(out);
        const entries = Array.isArray(parsed.entries) ? parsed.entries : (parsed.entries ? [parsed.entries] : []);
        return { defaultProgId: String(parsed.defaultProgId || ''), entries };
    } catch (_) {
        return { defaultProgId: '', entries: [] };
    }
}

function getFileProductVersionWin(exePath) {
    if (process.platform !== 'win32' || !exePath) return '';
    try {
        return execFileSync('powershell.exe', [
            '-NoProfile', '-Command',
            `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`,
        ], { windowsHide: true, timeout: 2500, encoding: 'utf8' }).trim();
    } catch (_) {
        return '';
    }
}

function resolveUserDataBase(relParts) {
    if (!Array.isArray(relParts) || relParts.length === 0) return '';
    const root = relParts[0] === 'Roaming'
        ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
        : (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'));
    return path.join(root, ...relParts.slice(1));
}

function findFreeLocalPort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, LOOPBACK_IP, () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

function httpGetJson(host, port, urlPath, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const req = http.get({ host, port, path: urlPath }, (res) => {
            let body = '';
            res.on('data', c => { body += c; });
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
            });
        });
        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error('CDP HTTP timeout'));
        });
        req.on('error', reject);
    });
}

function createCdpConnection(wsUrl) {
    return new Promise((resolve, reject) => {
        if (typeof WebSocket !== 'function') {
            return reject(new Error('WebSocket unavailable in runtime for CDP.'));
        }
        const ws = new WebSocket(wsUrl);
        let msgId = 1;
        const pending = new Map();

        ws.addEventListener('open', () => {
            resolve({
                send(method, params = {}) {
                    return new Promise((res, rej) => {
                        const id = msgId++;
                        const timer = setTimeout(() => {
                            pending.delete(id);
                            rej(new Error(`CDP timeout on ${method}`));
                        }, 15000);
                        pending.set(id, { res, rej, timer });
                        try {
                            ws.send(JSON.stringify({ id, method, params }));
                        } catch (e) {
                            clearTimeout(timer);
                            pending.delete(id);
                            rej(e);
                        }
                    });
                },
                close() {
                    try { ws.close(); } catch (_) {}
                },
            });
        });

        ws.addEventListener('message', (ev) => {
            try {
                const msg = JSON.parse(String(ev.data || '{}'));
                if (msg.id && pending.has(msg.id)) {
                    const entry = pending.get(msg.id);
                    clearTimeout(entry.timer);
                    pending.delete(msg.id);
                    if (msg.error) entry.rej(new Error(msg.error.message || 'CDP error'));
                    else entry.res(msg.result || {});
                }
            } catch (_) {}
        });

        ws.addEventListener('error', (err) => {
            reject(new Error(err?.message || 'CDP WebSocket connection failed'));
        });
    });
}

function createBrowserManager({ userDataDir } = {}) {
    const baseDir = path.resolve(userDataDir || path.join(os.homedir(), '.shiroharu'));
    const profilesRoot = path.join(baseDir, 'browser-profiles');
    const prefsPath = path.join(baseDir, 'browser_prefs.json');
    fs.mkdirSync(profilesRoot, { recursive: true });

    let cachedBrowsers = [];
    let lastScanAt = 0;
    const sessionDefaults = new Map();
    const activeCdpSessions = new Map();

    function getPrefs() {
        const defaults = {
            default_target: 'embedded',
            default_system_browser: '',
            allow_system_browsers: true,
            profile_mode: 'isolated',
            keep_logins: false,
            adblock_enabled: true,
            copyright_notice_acknowledged: false,
        };
        try {
            if (fs.existsSync(prefsPath)) {
                return { ...defaults, ...JSON.parse(fs.readFileSync(prefsPath, 'utf8')) };
            }
        } catch (_) {}
        return defaults;
    }

    function savePrefs(patch = {}) {
        const cur = getPrefs();
        const next = { ...cur };
        if (typeof patch.default_target === 'string') next.default_target = patch.default_target;
        if (typeof patch.default_system_browser === 'string') next.default_system_browser = patch.default_system_browser;
        if (typeof patch.allow_system_browsers === 'boolean') next.allow_system_browsers = patch.allow_system_browsers;
        if (['isolated', 'clone', 'real'].includes(patch.profile_mode)) next.profile_mode = patch.profile_mode;
        if (typeof patch.keep_logins === 'boolean') next.keep_logins = patch.keep_logins;
        if (typeof patch.adblock_enabled === 'boolean') next.adblock_enabled = patch.adblock_enabled;
        if (typeof patch.copyright_notice_acknowledged === 'boolean') next.copyright_notice_acknowledged = patch.copyright_notice_acknowledged;
        fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
        fs.writeFileSync(prefsPath, JSON.stringify(next, null, 2), 'utf8');
        return next;
    }

    function detectInstalledBrowsers(force = false) {
        if (!force && cachedBrowsers.length > 0 && (Date.now() - lastScanAt < 5 * 60 * 1000)) {
            return cachedBrowsers;
        }
        if (process.platform !== 'win32') {
            cachedBrowsers = [];
            lastScanAt = Date.now();
            return cachedBrowsers;
        }

        const reg = queryWindowsRegistryBrowsers();
        const defProg = reg.defaultProgId.toLowerCase();
        const foundMap = new Map();

        const isDefaultFor = (id, regKey = '') => {
            if (!defProg) return false;
            if (id === 'chrome' && defProg.includes('chrome')) return true;
            if (id === 'edge' && (defProg.includes('msedge') || defProg.includes('edge'))) return true;
            if (id === 'brave' && defProg.includes('brave')) return true;
            if (id === 'firefox' && defProg.includes('firefox')) return true;
            if (id === 'opera_gx' && defProg.includes('operagx')) return true;
            if (id === 'opera' && defProg.includes('opera') && !defProg.includes('operagx')) return true;
            if (id === 'vivaldi' && defProg.includes('vivaldi')) return true;
            if (regKey && defProg.includes(regKey.toLowerCase())) return true;
            return false;
        };

        for (const ent of reg.entries) {
            const exeLower = String(ent.exe_path || '').toLowerCase();
            const nameLower = String(ent.name || ent.key || '').toLowerCase();
            const matched = KNOWN_BROWSERS.find(kb => {
                if (kb.id === 'opera_gx') return nameLower.includes('gx') || exeLower.includes('opera gx');
                if (kb.id === 'opera') return (nameLower.includes('opera') || exeLower.includes('\\opera\\')) && !nameLower.includes('gx');
                return kb.aliases.some(a => nameLower.includes(a)) || kb.exeNames.some(ex => exeLower.endsWith('\\' + ex));
            });

            if (matched) {
                const udBase = resolveUserDataBase(matched.userDataRel);
                const profiles = matched.engine === 'gecko' ? readFirefoxProfiles(udBase) : readChromiumProfiles(udBase);
                foundMap.set(matched.id, {
                    id: matched.id,
                    name: matched.name,
                    engine: matched.engine,
                    exe_path: ent.exe_path,
                    version: ent.version || '',
                    is_default: isDefaultFor(matched.id, ent.key),
                    control_level: matched.engine === 'chromium' && matched.id !== 'opera_gx' ? 'automation_cdp' : 'launch_only',
                    profiles,
                    user_data_dir: udBase,
                });
            } else if (ent.exe_path && ent.version) {
                const customId = String(ent.key || path.basename(ent.exe_path, '.exe')).toLowerCase().replace(/[^a-z0-9_]/g, '_');
                if (!foundMap.has(customId)) {
                    foundMap.set(customId, {
                        id: customId,
                        name: ent.name || ent.key || customId,
                        engine: 'chromium',
                        exe_path: ent.exe_path,
                        version: ent.version,
                        is_default: isDefaultFor(customId, ent.key),
                        control_level: 'launch_only',
                        profiles: [],
                        user_data_dir: '',
                    });
                }
            }
        }

        for (const kb of KNOWN_BROWSERS) {
            if (foundMap.has(kb.id)) continue;
            const hit = kb.fallbackPaths.find(p => p && fs.existsSync(p));
            if (hit) {
                const udBase = resolveUserDataBase(kb.userDataRel);
                const profiles = kb.engine === 'gecko' ? readFirefoxProfiles(udBase) : readChromiumProfiles(udBase);
                foundMap.set(kb.id, {
                    id: kb.id,
                    name: kb.name,
                    engine: kb.engine,
                    exe_path: hit,
                    version: getFileProductVersionWin(hit),
                    is_default: isDefaultFor(kb.id),
                    control_level: kb.engine === 'chromium' && kb.id !== 'opera_gx' ? 'automation_cdp' : 'launch_only',
                    profiles,
                    user_data_dir: udBase,
                });
            }
        }

        cachedBrowsers = Array.from(foundMap.values()).sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0) || a.name.localeCompare(b.name));
        lastScanAt = Date.now();
        return cachedBrowsers;
    }

    function listBrowsers() {
        const sys = detectInstalledBrowsers(false);
        return {
            embedded: {
                id: 'embedded',
                name: 'ShiroHaru Built-in Browser',
                engine: 'chromium',
                control_level: 'full_embedded',
                is_default: true,
            },
            system: sys.map(b => ({
                id: b.id,
                name: b.name,
                engine: b.engine,
                version: b.version,
                is_default: b.is_default,
                control_level: b.control_level,
                profiles: b.profiles,
            })),
        };
    }

    function setSessionTarget(sessionId, target = 'embedded', browser = '') {
        const sid = String(sessionId || 'default');
        const t = String(target || 'embedded').toLowerCase();
        if (t === 'embedded') {
            sessionDefaults.set(sid, { target: 'embedded', browser: '' });
            return { ok: true, target: 'embedded', browser: '' };
        }
        const bId = t.startsWith('system:') ? t.slice(7) : String(browser || 'default').toLowerCase();
        sessionDefaults.set(sid, { target: 'system', browser: bId });
        return { ok: true, target: 'system', browser: bId };
    }

    function getSessionTarget(sessionId) {
        return sessionDefaults.get(String(sessionId || 'default')) || { target: getPrefs().default_target || 'embedded', browser: getPrefs().default_system_browser || '' };
    }

    function findInstalledBrowser(browserQuery) {
        const list = detectInstalledBrowsers(false);
        const q = String(browserQuery || '').toLowerCase().trim();
        if (!q || q === 'default') {
            return list.find(b => b.is_default) || list[0] || null;
        }
        return list.find(b =>
            b.id === q
            || b.name.toLowerCase() === q
            || b.name.toLowerCase().includes(q)
        ) || null;
    }

    async function stopCdpSession(sessionId) {
        const sid = String(sessionId || 'default');
        const sess = activeCdpSessions.get(sid);
        if (!sess) return false;
        activeCdpSessions.delete(sid);
        try { sess.cdp?.close(); } catch (_) {}
        try { if (sess.proc && !sess.proc.killed) sess.proc.kill(); } catch (_) {}
        return true;
    }

    async function stopAllCdpSessions() {
        for (const sid of Array.from(activeCdpSessions.keys())) {
            await stopCdpSession(sid);
        }
    }

    function getActiveCdpInfo(sessionId) {
        const sess = activeCdpSessions.get(String(sessionId || 'default'));
        if (!sess) return null;
        return {
            browser_id: sess.browserId,
            browser_name: sess.browserName,
            port: sess.port,
            control_level: 'automation_cdp',
        };
    }

    async function openInSystemBrowser({
        sessionId = 'default',
        url,
        browser = 'default',
        profile = '',
        profileMode = '',
        newWindow = false,
        isPrivate = false,
        automation = true,
        downloadDir = '',
    } = {}) {
        const prefs = getPrefs();
        if (!prefs.allow_system_browsers) {
            return { ok: false, error: 'System browser access is disabled in Settings -> Browsers.' };
        }
        if (!isValidSystemBrowserUrl(url)) {
            return { ok: false, error: `Blocked URL scheme for system browser: "${url}". Only http:// and https:// are allowed.` };
        }

        const detected = findInstalledBrowser(browser);
        if (!detected) {
            const avail = detectInstalledBrowsers(false).map(b => `${b.name} (${b.id})`).join(', ') || 'none';
            return {
                ok: false,
                error: `Requested browser "${browser}" is not installed on this PC. Available system browsers: ${avail}. Do not silently switch to another browser.`,
                available_browsers: detectInstalledBrowsers(false).map(b => ({ id: b.id, name: b.name, control_level: b.control_level })),
            };
        }

        const kbMeta = KNOWN_BROWSERS.find(k => k.id === detected.id);
        const effMode = profileMode || prefs.profile_mode || 'isolated';
        const wantCdp = automation && detected.control_level === 'automation_cdp' && effMode !== 'real';

        if (wantCdp) {
            const sid = String(sessionId || 'default');
            const existing = activeCdpSessions.get(sid);
            if (existing && existing.browserId === detected.id && existing.cdp) {
                try {
                    await existing.cdp.send('Page.navigate', { url });
                    if (downloadDir) {
                        await existing.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: path.resolve(downloadDir) }).catch(() => {});
                    }
                    return {
                        ok: true,
                        target: 'system',
                        browser: detected.id,
                        browser_name: detected.name,
                        control_level: 'automation_cdp',
                        port: existing.port,
                        output: `Navigated ${detected.name} (system CDP) to ${url}`,
                    };
                } catch (_) {
                    await stopCdpSession(sid);
                }
            } else if (existing) {
                await stopCdpSession(sid);
            }

            const port = await findFreeLocalPort();
            const agentUserData = path.join(profilesRoot, detected.id, 'agent');
            fs.mkdirSync(agentUserData, { recursive: true });
            const args = [
                `--remote-debugging-port=${port}`,
                `--remote-debugging-address=${LOOPBACK_IP}`,
                `--user-data-dir=${agentUserData}`,
                '--no-first-run',
                '--no-default-browser-check',
            ];
            if (isPrivate && kbMeta?.privateFlag) args.push(kbMeta.privateFlag);
            args.push(url);

            const proc = spawn(detected.exe_path, args, {
                detached: false,
                stdio: 'ignore',
                windowsHide: false,
                shell: false,
            });

            let cdp = null;
            let wsUrl = '';
            const deadline = Date.now() + 9000;
            while (Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 350));
                try {
                    const targets = await httpGetJson(LOOPBACK_IP, port, '/json/list', 1500);
                    const pageTarget = Array.isArray(targets)
                        ? targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
                        : null;
                    if (pageTarget) {
                        wsUrl = pageTarget.webSocketDebuggerUrl;
                        cdp = await createCdpConnection(wsUrl);
                        await cdp.send('Page.enable').catch(() => {});
                        await cdp.send('Runtime.enable').catch(() => {});
                        if (downloadDir) {
                            await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: path.resolve(downloadDir) }).catch(() => {});
                        }
                        break;
                    }
                } catch (_) {}
            }

            if (cdp) {
                activeCdpSessions.set(sid, {
                    browserId: detected.id,
                    browserName: detected.name,
                    port,
                    proc,
                    cdp,
                    wsUrl,
                    userDataDir: agentUserData,
                });
                proc.on('exit', () => {
                    if (activeCdpSessions.get(sid)?.proc === proc) {
                        activeCdpSessions.delete(sid);
                    }
                });
                return {
                    ok: true,
                    target: 'system',
                    browser: detected.id,
                    browser_name: detected.name,
                    control_level: 'automation_cdp',
                    port,
                    output: `Opened ${url} in ${detected.name} (system, CDP automation active on ${LOOPBACK_IP}:${port}).`,
                };
            }
            return {
                ok: true,
                target: 'system',
                browser: detected.id,
                browser_name: detected.name,
                control_level: 'launch_only',
                output: `Opened ${url} in ${detected.name} (system, launch-only).`,
            };
        }

        const args = [];
        if (newWindow) args.push(detected.engine === 'gecko' ? '-new-window' : '--new-window');
        if (isPrivate && kbMeta?.privateFlag) args.push(kbMeta.privateFlag);
        if (profile && detected.engine === 'chromium') args.push(`--profile-directory=${profile}`);
        if (profile && detected.engine === 'gecko') args.push('-P', profile);
        args.push(url);

        const child = spawn(detected.exe_path, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
            shell: false,
        });
        child.unref();

        return {
            ok: true,
            target: 'system',
            browser: detected.id,
            browser_name: detected.name,
            control_level: 'launch_only',
            output: `Opened ${url} in ${detected.name} (system, launch-only).`,
        };
    }

    async function executeCdpAction(sessionId, action, args = {}) {
        const sess = activeCdpSessions.get(String(sessionId || 'default'));
        if (!sess || !sess.cdp) {
            return { ok: false, error: 'not_controllable', output: 'Active system browser is launch-only or no CDP session is attached.' };
        }
        const cdp = sess.cdp;
        try {
            if (action === 'screenshot') {
                const fmt = args.format === 'jpeg' ? 'jpeg' : 'png';
                const shot = await cdp.send('Page.captureScreenshot', {
                    format: fmt,
                    quality: fmt === 'jpeg' ? (Number(args.quality) || 80) : undefined,
                    fromSurface: true,
                });
                return {
                    ok: Boolean(shot?.data),
                    screenshot_base64: shot?.data || '',
                    screenshot_mime: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
                    output: `Captured screenshot from ${sess.browserName} (CDP).`,
                };
            }
            if (action === 'snapshot' || action === 'read') {
                const evalRes = await cdp.send('Runtime.evaluate', {
                    returnByValue: true,
                    expression: `(() => {
                        const sel = 'a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[role="link"]';
                        const nodes = Array.from(document.querySelectorAll(sel)).slice(0, 45);
                        const items = nodes.map((el, i) => {
                            el.setAttribute('data-shiro-idx', String(i + 1));
                            const label = (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
                            return '[' + (i + 1) + '] ' + el.tagName.toLowerCase() + ' "' + label + '"';
                        });
                        return { url: location.href, title: document.title, text: (document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 3500), items };
                    })()`,
                });
                const v = evalRes?.result?.value || {};
                return {
                    ok: true,
                    url: v.url || '',
                    title: v.title || '',
                    output: `Title: ${v.title || ''}\nURL: ${v.url || ''}\n\n${v.text || ''}\n\nInteractive Elements:\n${(v.items || []).join('\n')}`,
                };
            }
            if (action === 'click') {
                const idx = Number(args.element_index || args.ref || 0);
                const sel = JSON.stringify(String(args.target || ''));
                const res = await cdp.send('Runtime.evaluate', {
                    returnByValue: true,
                    expression: `(() => {
                        let el = ${idx} > 0 ? document.querySelector('[data-shiro-idx="${idx}"]') : null;
                        if (!el && ${sel}) { try { el = document.querySelector(${sel}); } catch (_) {} }
                        if (!el) return { ok: false, output: 'Element not found' };
                        el.click();
                        return { ok: true, output: 'Clicked element in CDP browser' };
                    })()`,
                });
                return res?.result?.value || { ok: false, output: 'CDP click failed' };
            }
            if (action === 'type') {
                const idx = Number(args.element_index || args.ref || 0);
                const txt = JSON.stringify(String(args.text || ''));
                const submit = Boolean(args.press_enter || args.submit);
                const res = await cdp.send('Runtime.evaluate', {
                    returnByValue: true,
                    expression: `(() => {
                        let el = ${idx} > 0 ? document.querySelector('[data-shiro-idx="${idx}"]') : document.querySelector('input:not([type=hidden]),textarea');
                        if (!el) return { ok: false, output: 'Input not found' };
                        el.focus();
                        el.value = ${txt};
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        if (${submit}) { const f = el.closest('form'); if (f) f.submit(); }
                        return { ok: true, output: 'Typed into CDP browser input' };
                    })()`,
                });
                return res?.result?.value || { ok: false, output: 'CDP type failed' };
            }
            return { ok: false, error: 'not_controllable', output: `CDP action "${action}" not supported.` };
        } catch (err) {
            return { ok: false, output: `CDP error: ${err.message}` };
        }
    }

    setImmediate(() => {
        try { detectInstalledBrowsers(true); } catch (_) {}
    });

    return {
        getPrefs,
        savePrefs,
        detectInstalledBrowsers,
        listBrowsers,
        setSessionTarget,
        getSessionTarget,
        resolveBrowserTarget,
        isBrowserLaunchCommand,
        isValidSystemBrowserUrl,
        openInSystemBrowser,
        executeCdpAction,
        stopCdpSession,
        stopAllCdpSessions,
        getActiveCdpInfo,
    };
}

module.exports = {
    createBrowserManager,
    resolveBrowserTarget,
    isBrowserLaunchCommand,
    isValidSystemBrowserUrl,
};
