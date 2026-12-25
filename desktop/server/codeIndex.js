const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const MAX_CODE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB cap
const IGNORE_DIRS = new Set([
    '.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build',
    '.next', '.nuxt', '.cache', '.pytest_cache', '.mypy_cache', 'target', 'bin', 'obj',
]);
const SKIP_BINARY_EXT = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.exe', '.dll',
    '.so', '.zip', '.7z', '.tar', '.gz', '.mp4', '.mp3', '.wav', '.woff2', '.woff',
    '.docx', '.xlsx', '.pptx', '.asar', '.db', '.sqlite',
]);

const outlineCache = new Map(); // normalizedPath -> { sha256, mtimeMs, size, result }
let cachedRgAvailable = null;

function normalizePathKey(absPath) {
    const p = path.resolve(String(absPath || ''));
    return process.platform === 'win32' ? p.toLowerCase() : p;
}

function invalidateOutlineCache(absPath) {
    if (!absPath) {
        outlineCache.clear();
        return;
    }
    outlineCache.delete(normalizePathKey(absPath));
}

function hasNulBytes(bufOrPath) {
    try {
        if (Buffer.isBuffer(bufOrPath)) {
            const len = Math.min(bufOrPath.length, 4096);
            for (let i = 0; i < len; i++) {
                if (bufOrPath[i] === 0) return true;
            }
            return false;
        }
        const fd = fs.openSync(bufOrPath, 'r');
        try {
            const probe = Buffer.allocUnsafe(4096);
            const n = fs.readSync(fd, probe, 0, 4096, 0);
            for (let i = 0; i < n; i++) {
                if (probe[i] === 0) return true;
            }
            return false;
        } finally {
            fs.closeSync(fd);
        }
    } catch (_) {
        return false;
    }
}

/**
 * Pass 1 lexer-lite: blanks out string literals, template literals (preserving ${} depth),
 * line comments, block comments, and JS regex literals while preserving exact line count & length.
 */
function maskSourceForBraces(source, lang) {
    const src = String(source || '');
    const out = new Array(src.length);
    const isPy = lang === 'python';
    const isJsLike = lang === 'js' || lang === 'ts';
    const isHashComment = isPy || lang === 'php';
    const isSlashComment = !isPy;

    let i = 0;
    const n = src.length;
    const tplBraceStack = []; // tracks ${} nesting inside template literals

    const blankRange = (start, end) => {
        for (let k = start; k < end; k++) {
            out[k] = src[k] === '\n' ? '\n' : ' ';
        }
    };

    const prevNonSpace = (idx) => {
        for (let k = idx - 1; k >= 0; k--) {
            const ch = src[k];
            if (ch !== ' ' && ch !== '\t' && ch !== '\r') return ch;
        }
        return '';
    };

    while (i < n) {
        const ch = src[i];
        const next = i + 1 < n ? src[i + 1] : '';

        // Line comment: //
        if (isSlashComment && ch === '/' && next === '/') {
            const start = i;
            while (i < n && src[i] !== '\n') i++;
            blankRange(start, i);
            continue;
        }
        // Hash comment (#)
        if (isHashComment && ch === '#') {
            const start = i;
            while (i < n && src[i] !== '\n') i++;
            blankRange(start, i);
            continue;
        }
        // Block comment: /* ... */
        if (isSlashComment && ch === '/' && next === '*') {
            const start = i;
            i += 2;
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
            if (i < n) i += 2;
            blankRange(start, i);
            continue;
        }
        // Python triple-quoted strings
        if (isPy && ((ch === '"' && next === '"' && src[i + 2] === '"') || (ch === "'" && next === "'" && src[i + 2] === "'"))) {
            const q = ch;
            const start = i;
            i += 3;
            while (i < n) {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === q && src[i + 1] === q && src[i + 2] === q) { i += 3; break; }
                i++;
            }
            blankRange(start, i);
            continue;
        }
        // JS/TS template literal `...`
        if (isJsLike && ch === '`') {
            out[i] = ' ';
            i++;
            while (i < n) {
                if (src[i] === '\\') {
                    blankRange(i, Math.min(n, i + 2));
                    i += 2;
                    continue;
                }
                if (src[i] === '$' && src[i + 1] === '{') {
                    out[i] = ' ';
                    out[i + 1] = ' ';
                    i += 2;
                    tplBraceStack.push(0);
                    break;
                }
                if (src[i] === '`') {
                    out[i] = ' ';
                    i++;
                    break;
                }
                out[i] = src[i] === '\n' ? '\n' : ' ';
                i++;
            }
            continue;
        }
        // Resuming template literal when closing } of ${...}
        if (isJsLike && tplBraceStack.length > 0) {
            if (ch === '{') {
                tplBraceStack[tplBraceStack.length - 1]++;
                out[i] = ch;
                i++;
                continue;
            }
            if (ch === '}') {
                if (tplBraceStack[tplBraceStack.length - 1] === 0) {
                    tplBraceStack.pop();
                    out[i] = ' ';
                    i++;
                    // Continue scanning the enclosing template literal
                    while (i < n) {
                        if (src[i] === '\\') {
                            blankRange(i, Math.min(n, i + 2));
                            i += 2;
                            continue;
                        }
                        if (src[i] === '$' && src[i + 1] === '{') {
                            out[i] = ' ';
                            out[i + 1] = ' ';
                            i += 2;
                            tplBraceStack.push(0);
                            break;
                        }
                        if (src[i] === '`') {
                            out[i] = ' ';
                            i++;
                            break;
                        }
                        out[i] = src[i] === '\n' ? '\n' : ' ';
                        i++;
                    }
                    continue;
                }
                tplBraceStack[tplBraceStack.length - 1]--;
                out[i] = ch;
                i++;
                continue;
            }
        }
        // Single or double quoted string
        if (ch === '"' || ch === "'") {
            const q = ch;
            const start = i;
            i++;
            while (i < n && src[i] !== '\n') {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === q) { i++; break; }
                i++;
            }
            blankRange(start, i);
            continue;
        }
        // JS regex literal heuristic
        if (isJsLike && ch === '/' && next !== '/' && next !== '*') {
            const prev = prevNonSpace(i);
            if (!prev || '(=,:;!?&|[{}\n+-*%^~'.includes(prev)) {
                let j = i + 1;
                let inClass = false;
                let closed = false;
                while (j < n && src[j] !== '\n') {
                    if (src[j] === '\\') { j += 2; continue; }
                    if (src[j] === '[') { inClass = true; j++; continue; }
                    if (src[j] === ']') { inClass = false; j++; continue; }
                    if (src[j] === '/' && !inClass) { closed = true; j++; break; }
                    j++;
                }
                if (closed) {
                    while (j < n && /[a-z]/i.test(src[j])) j++;
                    blankRange(i, j);
                    i = j;
                    continue;
                }
            }
        }

        out[i] = ch;
        i++;
    }
    return out.join('');
}

function detectLanguage(ext) {
    const e = String(ext || '').toLowerCase();
    if (['.js', '.cjs', '.mjs', '.jsx'].includes(e)) return 'js';
    if (['.ts', '.tsx', '.mts', '.cts'].includes(e)) return 'ts';
    if (['.py', '.pyw'].includes(e)) return 'python';
    if (e === '.go') return 'go';
    if (e === '.rs') return 'rust';
    if (['.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.java', '.cs'].includes(e)) return 'c_family';
    if (e === '.php') return 'php';
    if (e === '.json') return 'json';
    if (['.md', '.markdown'].includes(e)) return 'markdown';
    return 'generic';
}

function findMatchingBraceEndLine(maskedLines, startIdx) {
    let depth = 0;
    let sawOpen = false;
    for (let i = startIdx; i < maskedLines.length; i++) {
        const ln = maskedLines[i];
        for (let c = 0; c < ln.length; c++) {
            const ch = ln[c];
            if (ch === '{') {
                depth++;
                sawOpen = true;
            } else if (ch === '}') {
                depth--;
                if (sawOpen && depth <= 0) {
                    return i + 1;
                }
            }
        }
        // Single-line statement without braces (e.g. type alias / arrow const without block)
        if (!sawOpen && i >= startIdx + 2) {
            return startIdx + 1;
        }
    }
    return sawOpen ? maskedLines.length : startIdx + 1;
}

function findPythonEndLine(rawLines, startIdx) {
    const first = rawLines[startIdx] || '';
    const baseIndent = first.match(/^(\s*)/)[1].replace(/\t/g, '    ').length;
    let lastBodyLine = startIdx + 1;
    for (let i = startIdx + 1; i < rawLines.length; i++) {
        const ln = rawLines[i];
        const trimmed = ln.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const indent = ln.match(/^(\s*)/)[1].replace(/\t/g, '    ').length;
        if (indent <= baseIndent) {
            return lastBodyLine;
        }
        lastBodyLine = i + 1;
    }
    return lastBodyLine;
}

function parseJsTsSymbols(rawLines, maskedLines) {
    const imports = [];
    const exportsList = [];
    const symbols = [];
    let braceDepth = 0;
    const containerStack = []; // { kind, name, endLine, depth }

    for (let i = 0; i < rawLines.length; i++) {
        const lineNo = i + 1;
        const raw = rawLines[i];
        const masked = maskedLines[i];
        const trimmed = raw.trim();
        const maskedTrim = masked.trim();

        while (containerStack.length > 0 && lineNo > containerStack[containerStack.length - 1].endLine) {
            containerStack.pop();
        }

        // Imports
        const impMatch = trimmed.match(/^import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/)
            || trimmed.match(/require\(\s*['"]([^'"]+)['"]\s*\)/);
        if (impMatch && !imports.includes(impMatch[1])) {
            imports.push(impMatch[1]);
        }

        // Exports
        const modExp = trimmed.match(/^module\.exports\s*=\s*\{([^}]+)\}/);
        if (modExp) {
            modExp[1].split(',').map(s => s.trim().split(':')[0].trim()).filter(Boolean).forEach(e => {
                if (!exportsList.includes(e)) exportsList.push(e);
            });
        } else {
            const namedExp = trimmed.match(/^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/);
            if (namedExp && !exportsList.includes(namedExp[1])) {
                exportsList.push(namedExp[1]);
            }
        }

        const inClass = containerStack.length > 0 && containerStack[containerStack.length - 1].kind === 'class';
        const nestLevel = containerStack.length;

        if (nestLevel <= 1) {
            let match = null;
            let kind = '';
            let sig = '';

            if ((match = maskedTrim.match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/))) {
                kind = 'class';
                sig = `class ${match[1]}`;
            } else if ((match = maskedTrim.match(/^(?:export\s+)?(?:default\s+)?(async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/))) {
                kind = 'function';
                const rawSig = trimmed.match(/function\*?\s+([A-Za-z_$][\w$]*\s*\([^)]*\))/);
                sig = `${match[1] ? 'async ' : ''}function ${rawSig ? rawSig[1].slice(0, 64) : match[2] + '()'}`;
            } else if ((match = maskedTrim.match(/^(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/))) {
                const kw = maskedTrim.match(/\b(interface|type|enum)\b/)[1];
                kind = kw;
                sig = `${kw} ${match[1]}`;
            } else if (!inClass && braceDepth <= 1 && (match = maskedTrim.match(/^(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/))) {
                kind = 'arrow';
                sig = `${match[1]} ${match[2]} = () =>`;
            } else if (!inClass && braceDepth === 0 && (match = maskedTrim.match(/^(?:export\s+)?const\s+([A-Z][A-Z0-9_]{2,})\s*=\s*(?:\{|\[|Object\.freeze)/))) {
                kind = 'const';
                sig = `const ${match[1]}`;
            } else if (inClass && nestLevel === 1 && (match = maskedTrim.match(/^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+)*(async\s+|get\s+|set\s+)?([A-Za-z_$#][\w$]*)\s*\(([^)]*)\)\s*(?::[^{]+)?\{/))) {
                const methodName = match[2];
                if (!['if', 'for', 'while', 'switch', 'catch', 'return'].includes(methodName)) {
                    kind = 'method';
                    sig = `${match[1] ? match[1].trim() + ' ' : ''}method ${methodName}(${match[3].trim().slice(0, 40)})`;
                }
            }

            if (kind && sig) {
                const endLine = findMatchingBraceEndLine(maskedLines, i);
                symbols.push({
                    start: lineNo,
                    end: endLine,
                    kind,
                    sig,
                    indent: nestLevel,
                });
                if (kind === 'class' && endLine > lineNo) {
                    containerStack.push({ kind: 'class', name: match[1], endLine });
                }
            }
        }

        for (let c = 0; c < masked.length; c++) {
            if (masked[c] === '{') braceDepth++;
            else if (masked[c] === '}') braceDepth = Math.max(0, braceDepth - 1);
        }
    }

    return { imports, exports: exportsList, symbols };
}

function parsePythonSymbols(rawLines) {
    const imports = [];
    const symbols = [];
    const classStack = []; // { endLine, indent }

    for (let i = 0; i < rawLines.length; i++) {
        const lineNo = i + 1;
        const raw = rawLines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        while (classStack.length > 0 && lineNo > classStack[classStack.length - 1].endLine) {
            classStack.pop();
        }

        const imp = trimmed.match(/^(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/);
        if (imp) {
            const mod = imp[1] || imp[2];
            if (mod && !imports.includes(mod)) imports.push(mod);
            continue;
        }

        const indentLen = raw.match(/^(\s*)/)[1].replace(/\t/g, '    ').length;
        let m;
        if ((m = trimmed.match(/^class\s+([A-Za-z_]\w*)(?:\(([^)]*)\))?:/))) {
            const endLine = findPythonEndLine(rawLines, i);
            const nest = classStack.length;
            if (nest <= 1) {
                symbols.push({ start: lineNo, end: endLine, kind: 'class', sig: `class ${m[1]}`, indent: nest });
                classStack.push({ endLine, indent: indentLen });
            }
        } else if ((m = trimmed.match(/^(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/))) {
            const endLine = findPythonEndLine(rawLines, i);
            const nest = classStack.length;
            if (nest <= 2) {
                symbols.push({
                    start: lineNo,
                    end: endLine,
                    kind: nest > 0 ? 'method' : 'def',
                    sig: `${m[1] ? 'async ' : ''}def ${m[2]}(${m[3].trim().slice(0, 48)})`,
                    indent: nest,
                });
            }
        }
    }
    return { imports, exports: [], symbols };
}

function parseBraceLangSymbols(rawLines, maskedLines, lang) {
    const imports = [];
    const symbols = [];
    for (let i = 0; i < rawLines.length; i++) {
        const lineNo = i + 1;
        const raw = rawLines[i];
        const mTrim = maskedLines[i].trim();
        const rTrim = raw.trim();
        if (!mTrim) continue;

        if (lang === 'rust') {
            const u = rTrim.match(/^use\s+([^;]+);/);
            if (u) { imports.push(u[1].slice(0, 40)); continue; }
            let m;
            if ((m = mTrim.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: 'fn', sig: `fn ${m[1]}`, indent: /^\s{2,}/.test(raw) ? 1 : 0 });
            } else if ((m = mTrim.match(/^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|impl)\s+([A-Za-z_][\w:<>,\s]*)/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: m[1], sig: `${m[1]} ${m[2].trim().slice(0, 48)}`, indent: 0 });
            }
        } else if (lang === 'go') {
            let m;
            if ((m = mTrim.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: 'func', sig: rTrim.replace(/\{.*$/, '').trim().slice(0, 72), indent: 0 });
            } else if ((m = mTrim.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: m[2], sig: `type ${m[1]} ${m[2]}`, indent: 0 });
            }
        } else if (lang === 'php') {
            let m;
            if ((m = mTrim.match(/^(?:abstract\s+|final\s+)?(class|interface|trait)\s+([A-Za-z_]\w*)/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: m[1], sig: `${m[1]} ${m[2]}`, indent: 0 });
            } else if ((m = mTrim.match(/^(?:public\s+|protected\s+|private\s+|static\s+)*function\s+([A-Za-z_]\w*)\s*\(/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: 'function', sig: `function ${m[1]}()`, indent: /^\s{2,}/.test(raw) ? 1 : 0 });
            }
        } else {
            // C/C++/Java/C#
            const inc = rTrim.match(/^#include\s+[<"]([^>"]+)[>"]/);
            if (inc) { imports.push(inc[1]); continue; }
            let m;
            if ((m = mTrim.match(/^(?:public\s+|private\s+|protected\s+|static\s+|abstract\s+|final\s+|sealed\s+)*(class|struct|interface|enum)\s+([A-Za-z_]\w*)/))) {
                symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: m[1], sig: `${m[1]} ${m[2]}`, indent: 0 });
            } else if ((m = mTrim.match(/^(?:public\s+|private\s+|protected\s+|static\s+|virtual\s+|async\s+|inline\s+)*[A-Za-z_][\w:<>*&\s\[\]]+\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{/))) {
                if (!['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) {
                    symbols.push({ start: lineNo, end: findMatchingBraceEndLine(maskedLines, i), kind: 'fn', sig: `${m[1]}()`, indent: /^\s{2,}/.test(raw) ? 1 : 0 });
                }
            }
        }
    }
    return { imports, exports: [], symbols };
}

function parseMarkdownOutline(rawLines) {
    const symbols = [];
    let inFence = false;
    for (let i = 0; i < rawLines.length; i++) {
        const trimmed = rawLines[i].trim();
        if (trimmed.startsWith('```')) { inFence = !inFence; continue; }
        if (inFence) continue;
        const m = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (m) {
            symbols.push({
                start: i + 1,
                end: i + 1,
                kind: `h${m[1].length}`,
                sig: `${m[1]} ${m[2].slice(0, 70)}`,
                indent: Math.max(0, m[1].length - 1),
            });
        }
    }
    return { imports: [], exports: [], symbols };
}

function parseJsonOutline(rawText, rawLines) {
    const symbols = [];
    try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const keys = Object.keys(parsed);
            for (const k of keys.slice(0, 200)) {
                const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const re = new RegExp(`^\\s{0,4}"${escaped}"\\s*:`);
                const idx = rawLines.findIndex(ln => re.test(ln));
                const val = parsed[k];
                const typeTag = Array.isArray(val) ? `array[${val.length}]` : (val === null ? 'null' : typeof val);
                symbols.push({
                    start: idx >= 0 ? idx + 1 : 1,
                    end: idx >= 0 ? idx + 1 : 1,
                    kind: 'key',
                    sig: `"${k}": ${typeTag}`,
                    indent: 0,
                });
            }
        } else if (Array.isArray(parsed)) {
            symbols.push({ start: 1, end: rawLines.length, kind: 'array', sig: `root array[${parsed.length}]`, indent: 0 });
        }
    } catch (_) {}
    return { imports: [], exports: [], symbols };
}

function formatOutlineOutput({ relPath, lineCount, sha8, imports, exportsList, symbols, maxSymbols }) {
    const out = [`${relPath}  ${lineCount} lines  sha=${sha8}`];
    if (imports && imports.length > 0) {
        const shown = imports.slice(0, 8);
        const extra = imports.length > 8 ? ` (+${imports.length - 8})` : '';
        out.push(`imports: ${shown.join(', ')}${extra}`);
    }
    const capped = symbols.slice(0, maxSymbols);
    for (const s of capped) {
        const pad = '  '.repeat(Math.min(2, s.indent || 0));
        const rangeStr = s.end > s.start ? `L${s.start}-${s.end}` : `L${s.start}`;
        out.push(`${pad}${rangeStr.padEnd(11)} ${s.sig}`);
    }
    if (symbols.length > maxSymbols) {
        out.push(`[+${symbols.length - maxSymbols} more, use read_file ranges]`);
    }
    if (exportsList && exportsList.length > 0) {
        out.push(`exports: ${exportsList.slice(0, 12).join(', ')}${exportsList.length > 12 ? ` (+${exportsList.length - 12})` : ''}`);
    }
    return out.join('\n');
}

function getFileOutline(absPath, { relPath = '', maxSymbols = 400, workspaceRoot = '' } = {}) {
    if (!absPath || !fs.existsSync(absPath)) {
        return { ok: false, code: 'NO_MATCH', message: `File not found: ${absPath}`, hint: 'Use search_files or list_dir to verify the path.' };
    }
    let st;
    try { st = fs.statSync(absPath); } catch (err) {
        return { ok: false, code: 'NO_MATCH', message: `Cannot stat file: ${err.message}`, hint: 'Verify file path and permissions.' };
    }
    if (!st.isFile()) {
        return { ok: false, code: 'NO_MATCH', message: `Not a file: ${absPath}`, hint: 'Use list_dir for directories.' };
    }
    if (st.size > MAX_CODE_FILE_BYTES) {
        return {
            ok: false,
            code: 'TOO_LARGE',
            message: `File exceeds 2 MB outline limit (${st.size} bytes).`,
            hint: 'Use grep_search or read_file with explicit start_line/end_line ranges.',
        };
    }

    const key = normalizePathKey(absPath);
    const cached = outlineCache.get(key);
    const effMax = Math.max(10, Math.min(400, Number(maxSymbols) || 400));
    if (cached && cached.size === st.size && Math.abs(cached.mtimeMs - st.mtimeMs) < 1 && cached.maxSymbols === effMax) {
        return cached.result;
    }

    let rawBuf;
    try { rawBuf = fs.readFileSync(absPath); } catch (err) {
        return { ok: false, code: 'NO_MATCH', message: `Failed reading file: ${err.message}`, hint: 'Verify file permissions.' };
    }
    if (hasNulBytes(rawBuf)) {
        return {
            ok: false,
            code: 'BINARY_FILE',
            message: `Binary file cannot be outlined: ${path.basename(absPath)}`,
            hint: 'Use read_file if this is a supported document (.pdf/.docx/.xlsx/.pptx).',
        };
    }

    const sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
    const sha8 = sha256.slice(0, 8);
    if (cached && cached.sha256 === sha256 && cached.maxSymbols === effMax) {
        cached.mtimeMs = st.mtimeMs;
        return cached.result;
    }

    const displayPath = relPath || (workspaceRoot ? path.relative(workspaceRoot, absPath).replace(/\\/g, '/') : path.basename(absPath));
    const rawText = rawBuf.toString('utf8');
    const rawLines = rawText.replace(/\r\n/g, '\n').split('\n');
    const ext = path.extname(absPath).toLowerCase();
    const lang = detectLanguage(ext);

    let parsed = { imports: [], exports: [], symbols: [] };
    try {
        if (lang === 'js' || lang === 'ts') {
            const masked = maskSourceForBraces(rawText, lang);
            parsed = parseJsTsSymbols(rawLines, masked.replace(/\r\n/g, '\n').split('\n'));
        } else if (lang === 'python') {
            parsed = parsePythonSymbols(rawLines);
        } else if (lang === 'markdown') {
            parsed = parseMarkdownOutline(rawLines);
        } else if (lang === 'json') {
            parsed = parseJsonOutline(rawText, rawLines);
        } else if (['rust', 'go', 'php', 'c_family'].includes(lang)) {
            const masked = maskSourceForBraces(rawText, lang);
            parsed = parseBraceLangSymbols(rawLines, masked.replace(/\r\n/g, '\n').split('\n'), lang);
        }
    } catch (_) {
        parsed = { imports: [], exports: [], symbols: [] };
    }

    let result;
    if (!parsed.symbols || parsed.symbols.length === 0) {
        const headLines = rawLines.slice(0, 40).map((ln, idx) => `${String(idx + 1).padStart(4)}| ${ln}`).join('\n');
        result = {
            ok: true,
            path: absPath,
            relPath: displayPath,
            lines: rawLines.length,
            sha256,
            symbols: [],
            note: 'outline unavailable',
            output: `${displayPath}  ${rawLines.length} lines  sha=${sha8}\n[outline unavailable — showing first ${Math.min(40, rawLines.length)} lines]\n${headLines}`,
        };
    } else {
        const formatted = formatOutlineOutput({
            relPath: displayPath,
            lineCount: rawLines.length,
            sha8,
            imports: parsed.imports,
            exportsList: parsed.exports,
            symbols: parsed.symbols,
            maxSymbols: effMax,
        });
        result = {
            ok: true,
            path: absPath,
            relPath: displayPath,
            lines: rawLines.length,
            sha256,
            symbols: parsed.symbols.slice(0, effMax),
            imports: parsed.imports,
            exports: parsed.exports,
            output: formatted,
        };
    }

    outlineCache.set(key, { sha256, mtimeMs: st.mtimeMs, size: st.size, maxSymbols: effMax, result });
    return result;
}

/**
 * Glob -> RegExp supporting *, **, ?, {a,b} matched against relative POSIX paths.
 */
function globToRegExp(globStr) {
    const raw = String(globStr || '').trim().replace(/\\/g, '/');
    if (!raw) return null;
    // If glob has no slash (e.g. "*.js"), match basename or any depth
    const pattern = raw.includes('/') ? raw : `**/${raw}`;
    let rx = '^';
    let i = 0;
    while (i < pattern.length) {
        const ch = pattern[i];
        if (ch === '*') {
            if (pattern[i + 1] === '*') {
                if (pattern[i + 2] === '/') {
                    rx += '(?:.*/)?';
                    i += 3;
                } else {
                    rx += '.*';
                    i += 2;
                }
            } else {
                rx += '[^/]*';
                i++;
            }
        } else if (ch === '?') {
            rx += '[^/]';
            i++;
        } else if (ch === '{') {
            const close = pattern.indexOf('}', i + 1);
            if (close > i) {
                const alts = pattern.slice(i + 1, close).split(',').map(a => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                rx += `(?:${alts.join('|')})`;
                i = close + 1;
            } else {
                rx += '\\{';
                i++;
            }
        } else if (/[.+^$()|[\]\\]/.test(ch)) {
            rx += '\\' + ch;
            i++;
        } else {
            rx += ch;
            i++;
        }
    }
    rx += '$';
    return new RegExp(rx, process.platform === 'win32' ? 'i' : '');
}

function isRipgrepAvailable() {
    if (cachedRgAvailable !== null) return cachedRgAvailable;
    try {
        execFileSync('rg', ['--version'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
        cachedRgAvailable = true;
    } catch (_) {
        cachedRgAvailable = false;
    }
    return cachedRgAvailable;
}

function formatGrepOutput(groupedMatches, { totalMatches, outputMode = 'matches', truncated = false } = {}) {
    const files = Array.from(groupedMatches.keys());
    if (files.length === 0) {
        return '[0 matches, 0 files]';
    }
    const out = [];
    if (outputMode === 'files') {
        for (const f of files) out.push(f);
    } else if (outputMode === 'count') {
        for (const f of files) out.push(`${f}: ${groupedMatches.get(f).matchCount}`);
    } else {
        for (const f of files) {
            const entry = groupedMatches.get(f);
            out.push(f);
            let prevLine = -1;
            for (const row of entry.lines) {
                if (prevLine !== -1 && row.line > prevLine + 1) {
                    out.push('  --');
                }
                const sep = row.isMatch ? ':' : '-';
                const txt = String(row.text || '').replace(/\r$/, '').slice(0, 200);
                out.push(`  ${row.line}${sep} ${txt}`);
                prevLine = row.line;
            }
        }
    }
    const truncTag = truncated ? ', truncated' : '';
    out.push(`[${totalMatches} matches, ${files.length} files${truncTag}]`);
    return out.join('\n');
}

function grepWithRipgrep(searchRoot, opts) {
    return new Promise((resolve) => {
        const args = ['--json', '--max-filesize', '2M', '--no-messages'];
        if (!opts.regex) args.push('--fixed-strings');
        if (!opts.caseSensitive) args.push('--ignore-case');
        if (opts.contextLines > 0) args.push('--context', String(opts.contextLines));
        if (opts.fileGlob) args.push('--glob', opts.fileGlob);
        for (const ig of IGNORE_DIRS) {
            args.push('--glob', `!${ig}/**`);
        }
        args.push('--', opts.pattern, searchRoot);

        let stdout = '';
        let truncated = false;
        let settled = false;
        const child = spawn('rg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

        const finish = (ok, errMsg = '') => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (!ok) return resolve(null);

            const grouped = new Map();
            let totalMatches = 0;
            for (const line of stdout.split(/\r?\n/)) {
                if (!line.trim()) continue;
                let ev;
                try { ev = JSON.parse(line); } catch (_) { continue; }
                if (ev.type !== 'match' && ev.type !== 'context') continue;
                const rawFile = ev.data?.path?.text || '';
                const rel = path.relative(searchRoot, rawFile).replace(/\\/g, '/') || path.basename(rawFile);
                const lineNum = Number(ev.data?.line_number || 0);
                const text = String(ev.data?.lines?.text || '').replace(/\r?\n$/, '');
                if (text.length > 2000) continue;

                if (ev.type === 'match') {
                    if (totalMatches >= opts.maxResults) {
                        truncated = true;
                        break;
                    }
                    totalMatches++;
                }
                if (!grouped.has(rel)) grouped.set(rel, { matchCount: 0, lines: [], seenLines: new Set() });
                const entry = grouped.get(rel);
                if (ev.type === 'match') entry.matchCount++;
                if (!entry.seenLines.has(lineNum)) {
                    entry.seenLines.add(lineNum);
                    entry.lines.push({ line: lineNum, text, isMatch: ev.type === 'match' });
                } else if (ev.type === 'match') {
                    const existing = entry.lines.find(r => r.line === lineNum);
                    if (existing) existing.isMatch = true;
                }
            }
            resolve({
                ok: true,
                engine: 'rg',
                totalMatches,
                fileCount: grouped.size,
                truncated,
                output: formatGrepOutput(grouped, { totalMatches, outputMode: opts.outputMode, truncated }),
            });
        };

        const timer = setTimeout(() => {
            truncated = true;
            try { child.kill('SIGKILL'); } catch (_) {}
            finish(true);
        }, 5000);

        child.stdout.on('data', (chunk) => {
            if (stdout.length < 2 * 1024 * 1024) {
                stdout += chunk.toString('utf8');
            } else {
                truncated = true;
                try { child.kill('SIGKILL'); } catch (_) {}
            }
        });
        child.on('error', () => finish(false));
        child.on('close', () => finish(true));
    });
}

function grepWithNodeFallback(searchRoot, opts) {
    const startAll = Date.now();
    const GLOBAL_BUDGET_MS = 5000;
    const FILE_BUDGET_MS = 300;
    const globRx = opts.fileGlob ? globToRegExp(opts.fileGlob) : null;

    let matcherFn;
    if (opts.regex) {
        const flags = opts.caseSensitive ? '' : 'i';
        const rx = new RegExp(opts.pattern, flags);
        matcherFn = (line) => rx.test(line);
    } else {
        const needle = opts.caseSensitive ? opts.pattern : opts.pattern.toLowerCase();
        matcherFn = opts.caseSensitive
            ? (line) => line.includes(needle)
            : (line) => line.toLowerCase().includes(needle);
    }

    const grouped = new Map();
    let totalMatches = 0;
    let truncated = false;

    const stRoot = fs.statSync(searchRoot);
    const stack = stRoot.isFile() ? [searchRoot] : [searchRoot];

    const scanFile = (absFile) => {
        if (Date.now() - startAll > GLOBAL_BUDGET_MS || totalMatches >= opts.maxResults) {
            truncated = true;
            return;
        }
        const ext = path.extname(absFile).toLowerCase();
        if (SKIP_BINARY_EXT.has(ext)) return;

        const rel = stRoot.isFile()
            ? path.basename(absFile)
            : path.relative(searchRoot, absFile).replace(/\\/g, '/');

        if (globRx && !globRx.test(rel)) return;

        let st;
        try { st = fs.statSync(absFile); } catch (_) { return; }
        if (!st.isFile() || st.size === 0 || st.size > MAX_CODE_FILE_BYTES) return;
        if (hasNulBytes(absFile)) return;

        let content;
        try { content = fs.readFileSync(absFile, 'utf8'); } catch (_) { return; }

        const fileStart = Date.now();
        const lines = content.split(/\r?\n/);
        const matchIndices = [];

        for (let i = 0; i < lines.length; i++) {
            if ((i & 63) === 0 && (Date.now() - fileStart > FILE_BUDGET_MS || Date.now() - startAll > GLOBAL_BUDGET_MS)) {
                truncated = true;
                break;
            }
            const ln = lines[i];
            if (ln.length > 2000) continue;
            if (matcherFn(ln)) {
                matchIndices.push(i);
                totalMatches++;
                if (totalMatches >= opts.maxResults) {
                    truncated = true;
                    break;
                }
            }
        }

        if (matchIndices.length === 0) return;

        const matchSet = new Set(matchIndices);
        const includeSet = new Set();
        const ctx = opts.contextLines;
        for (const idx of matchIndices) {
            const lo = Math.max(0, idx - ctx);
            const hi = Math.min(lines.length - 1, idx + ctx);
            for (let k = lo; k <= hi; k++) includeSet.add(k);
        }
        const sortedIndices = Array.from(includeSet).sort((a, b) => a - b);
        grouped.set(rel, {
            matchCount: matchIndices.length,
            lines: sortedIndices.map(idx => ({
                line: idx + 1,
                text: lines[idx],
                isMatch: matchSet.has(idx),
            })),
        });
    };

    if (stRoot.isFile()) {
        scanFile(searchRoot);
    } else {
        while (stack.length > 0 && !truncated) {
            if (Date.now() - startAll > GLOBAL_BUDGET_MS) {
                truncated = true;
                break;
            }
            const cur = stack.pop();
            let entries;
            try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
            entries.sort((a, b) => b.name.localeCompare(a.name));
            for (const ent of entries) {
                if (ent.isDirectory()) {
                    if (IGNORE_DIRS.has(ent.name)) continue;
                    stack.push(path.join(cur, ent.name));
                } else if (ent.isFile()) {
                    scanFile(path.join(cur, ent.name));
                    if (truncated) break;
                }
            }
        }
    }

    return {
        ok: true,
        engine: 'node',
        totalMatches,
        fileCount: grouped.size,
        truncated,
        output: formatGrepOutput(grouped, { totalMatches, outputMode: opts.outputMode, truncated }),
    };
}

async function grepSearch(searchRoot, params = {}) {
    const pattern = String(params.pattern ?? '');
    if (!pattern) {
        return { ok: false, code: 'NO_MATCH', message: 'grep_search pattern is empty.', hint: 'Provide a non-empty text or regex pattern.' };
    }
    if (pattern.length > 500) {
        return { ok: false, code: 'TOO_LARGE', message: 'grep_search pattern exceeds 500 characters.', hint: 'Use a shorter, more specific search pattern.' };
    }
    const regex = Boolean(params.regex);
    if (regex) {
        try {
            new RegExp(pattern, params.case_sensitive ? '' : 'i');
        } catch (err) {
            return { ok: false, code: 'NO_MATCH', message: `Invalid regex: ${err.message}`, hint: 'Fix the regex syntax or set regex: false for literal search.' };
        }
    }
    if (!searchRoot || !fs.existsSync(searchRoot)) {
        return { ok: false, code: 'NO_MATCH', message: `Search path not found: ${searchRoot}`, hint: 'Use list_dir to inspect valid folders.' };
    }

    const opts = {
        pattern,
        regex,
        caseSensitive: Boolean(params.case_sensitive),
        fileGlob: String(params.file_glob || '').trim(),
        contextLines: Math.max(0, Math.min(5, parseInt(params.context_lines || 0, 10) || 0)),
        maxResults: Math.max(1, Math.min(200, parseInt(params.max_results || 50, 10) || 50)),
        outputMode: ['matches', 'files', 'count'].includes(String(params.output_mode || '').toLowerCase())
            ? String(params.output_mode).toLowerCase()
            : 'matches',
    };

    if (!params.forceNode && isRipgrepAvailable()) {
        const rgRes = await grepWithRipgrep(searchRoot, opts);
        if (rgRes) return rgRes;
    }
    return grepWithNodeFallback(searchRoot, opts);
}

module.exports = {
    getFileOutline,
    grepSearch,
    globToRegExp,
    maskSourceForBraces,
    hasNulBytes,
    invalidateOutlineCache,
    MAX_CODE_FILE_BYTES,
};
