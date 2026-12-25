(function () {
    var KEY = 'shiro_theme_v1';
    var PRESETS = [
        { id: 'default',  name: 'Grafit Dark',  bg: '#101114', fg: '#ececef', accent: '#7a66f2' },
        { id: 'shiro',    name: 'Shiro Light',  bg: '#f7f8fb', fg: '#15171c', accent: '#5b52e8' },
        { id: 'midnight', name: 'Midnight',     bg: '#10151d', fg: '#e4e8ef', accent: '#6f9cc4' },
        { id: 'forest',   name: 'Forest',       bg: '#121713', fg: '#e4eae3', accent: '#8fce9e' },
        { id: 'dusk',     name: 'Dusk',         bg: '#191615', fg: '#ece5e0', accent: '#d9a066' },
        { id: 'sakura',   name: 'Sakura',       bg: '#191416', fg: '#eee5e9', accent: '#e596b2' }
    ];
    var TOKENS = [
        '--bg-base', '--bg-surface', '--bg-elevated', '--bg-input', '--bg-code',
        '--border-subtle', '--border-default', '--border-hover',
        '--text-primary', '--text-secondary', '--text-muted',
        '--accent', '--accent-soft', '--ok', '--warn', '--danger', '--danger-soft',
        '--wire', '--wire-done', '--grid-dot', '--grid-line',
        '--code-fg', '--code-secondary', '--code-muted', '--code-border', '--code-hover'
    ];
    var HEX = /^#[0-9a-f]{6}$/i;

    function toRgb(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    function toHex(r) { return '#' + r.map(function (v) { return Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'); }).join(''); }
    function mix(a, b, t) { var A = toRgb(a), B = toRgb(b); return toHex(A.map(function (v, i) { return v + (B[i] - v) * t; })); }
    function rgba(h, a) { var c = toRgb(h); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
    function lum(h) {
        var c = toRgb(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }
    function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    function isLight(h) { return lum(h) > 0.35; }

    function derive(bg, fg, ac) {
        var light = isLight(bg);
        var surface = light ? '#ffffff' : mix(bg, fg, 0.035);
        var elevated = light ? mix(bg, fg, 0.045) : mix(bg, fg, 0.075);
        var ok = light ? '#2e9467' : '#5fbf8f';
        var warn = light ? '#b57a14' : '#e0a84a';
        var danger = light ? '#d04a45' : '#e5736f';
        var secondary = mix(fg, bg, 0.35);
        var muted = mix(fg, bg, 0.54);
        var codeBg = light ? '#1a1d24' : mix(bg, '#000000', 0.28);
        var codeFg = light ? '#e8e8ea' : fg;
        return {
            '--bg-base': bg,
            '--bg-surface': surface,
            '--bg-elevated': elevated,
            '--bg-input': surface,
            '--bg-code': codeBg,
            '--border-subtle': mix(bg, fg, light ? 0.1 : 0.09),
            '--border-default': mix(bg, fg, light ? 0.16 : 0.17),
            '--border-hover': mix(bg, fg, 0.3),
            '--text-primary': fg,
            '--text-secondary': secondary,
            '--text-muted': muted,
            '--accent': ac,
            '--accent-soft': rgba(ac, 0.14),
            '--ok': ok,
            '--warn': warn,
            '--danger': danger,
            '--danger-soft': rgba(danger, 0.12),
            '--wire': mix(bg, fg, 0.2),
            '--wire-done': light ? '#3f8a68' : '#4f8f72',
            '--grid-dot': mix(bg, fg, light ? 0.18 : 0.12),
            '--grid-line': mix(bg, fg, 0.07),
            '--code-fg': codeFg,
            '--code-secondary': light ? '#a3a5ab' : secondary,
            '--code-muted': light ? '#80848c' : muted,
            '--code-border': light ? '#2c2e33' : mix(codeBg, fg, 0.1),
            '--code-hover': light ? '#2a2c31' : mix(codeBg, fg, 0.09)
        };
    }

    function defaults() { var p = PRESETS[0]; return { preset: 'default', custom: { bg: p.bg, fg: p.fg, accent: p.accent } }; }
    function validCustom(c) { return c && HEX.test(c.bg) && HEX.test(c.fg) && HEX.test(c.accent); }

    function normalizeThemeObj(s) {
        if (!s || typeof s !== 'object') return null;
        var custom = validCustom(s.custom) ? { bg: s.custom.bg, fg: s.custom.fg, accent: s.custom.accent } : defaults().custom;
        if (s.preset === 'custom' && validCustom(s.custom)) return { preset: 'custom', custom: custom };
        if (PRESETS.some(function (p) { return p.id === s.preset; })) return { preset: s.preset, custom: custom };
        return null;
    }

    function persistToDisk(theme) {
        try {
            window.__SHIRO_SAVED_THEME__ = theme;
            if (typeof fetch === 'function') {
                fetch('/api/agent/prefs', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ theme: theme })
                }).catch(function () {});
            }
        } catch (e) {}
    }

    // Seed from server-injected saved disk theme (prevents reset across random localhost port changes)
    try {
        var bootedTheme = normalizeThemeObj(window.__SHIRO_SAVED_THEME__);
        if (bootedTheme) {
            localStorage.setItem(KEY, JSON.stringify(bootedTheme));
        }
    } catch (e) {}

    function get() {
        try {
            var fromBoot = normalizeThemeObj(window.__SHIRO_SAVED_THEME__);
            var s = JSON.parse(localStorage.getItem(KEY));
            var fromLs = normalizeThemeObj(s);
            if (fromLs) return fromLs;
            if (fromBoot) return fromBoot;
        } catch (e) {}
        return defaults();
    }

    function resolve(theme) {
        if (theme.preset === 'custom') return theme.custom;
        var p = PRESETS.filter(function (x) { return x.id === theme.preset; })[0] || PRESETS[0];
        return { bg: p.bg, fg: p.fg, accent: p.accent };
    }

    function syncThemeIcons(light) {
        var iconUrl = light ? '/static/icons/shiroharu-light.svg' : '/static/icons/shiroharu-dark.svg';
        document.documentElement.dataset.themeMode = light ? 'light' : 'dark';
        document.querySelectorAll('img.shiro-theme-icon').forEach(function (img) {
            if (img.getAttribute('src') !== iconUrl) img.setAttribute('src', iconUrl);
        });
        var fav = document.querySelector('link[rel="icon"]');
        if (fav) fav.setAttribute('href', iconUrl);
        try {
            if (window.shiroDesktop && typeof window.shiroDesktop.setTheme === 'function') {
                window.shiroDesktop.setTheme(light ? 'light' : 'dark');
            }
        } catch (e) {}
    }

    function apply(theme) {
        var root = document.documentElement;
        var c = resolve(theme);
        var light = isLight(c.bg);
        if (theme.preset === 'default') {
            TOKENS.forEach(function (k) { root.style.removeProperty(k); });
            root.style.colorScheme = 'dark';
        } else {
            var t = derive(c.bg, c.fg, c.accent);
            Object.keys(t).forEach(function (k) { root.style.setProperty(k, t[k]); });
            root.style.colorScheme = light ? 'light' : 'dark';
        }
        syncThemeIcons(light);
    }

    function set(theme, opts) {
        var clean = normalizeThemeObj(theme) || defaults();
        try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch (e) {}
        apply(clean);
        if (!opts || opts.persist !== false) {
            persistToDisk(clean);
        }
    }

    function isLightActive() {
        return isLight(resolve(get()).bg);
    }

    window.ShiroTheme = {
        presets: PRESETS,
        get: get,
        set: set,
        apply: apply,
        resolve: resolve,
        derive: derive,
        defaults: defaults,
        contrast: contrast,
        isLight: isLight,
        isLightActive: isLightActive,
        syncThemeIcons: syncThemeIcons,
        reset: function () { set(defaults()); }
    };

    apply(get());
    document.addEventListener('DOMContentLoaded', function () {
        apply(get());
        if (typeof fetch === 'function') {
            fetch('/api/agent/prefs').then(function (r) {
                return r.ok ? r.json() : null;
            }).then(function (d) {
                var diskTheme = normalizeThemeObj(d && d.theme);
                if (diskTheme && JSON.stringify(diskTheme) !== JSON.stringify(get())) {
                    set(diskTheme, { persist: false });
                }
            }).catch(function () {});
        }
    });
})();
