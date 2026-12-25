const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { isSubPath, realpathNearest } = require('./guardrails');

const MAX_VERIFY_BYTES = 1024 * 1024; // 1 MB
const VERIFY_TIMEOUT_MS = 5000;
const TEST_TIMEOUT_MS = 30000;

function killTree(pid, child) {
    if (process.platform === 'win32' && pid && pid > 0) {
        try {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
                timeout: 3000,
            });
            return;
        } catch (_) {}
    }
    if (child) {
        try { child.kill('SIGKILL'); } catch (_) {}
    }
}

function runSubprocess(exe, args, { cwd, env, timeoutMs = VERIFY_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        let child;
        try {
            child = spawn(exe, args, {
                cwd: cwd || process.cwd(),
                env: env || process.env,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (err) {
            return resolve({ ok: false, code: -1, spawnError: err.code || err.message, stdout: '', stderr: err.message });
        }

        const finish = (res) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(res);
        };

        const timer = setTimeout(() => {
            killTree(child.pid, child);
            finish({ ok: false, timedOut: true, code: -1, stdout, stderr: `${stderr}\n[Timed out after ${timeoutMs}ms]`.trim() });
        }, timeoutMs);

        child.stdout.on('data', (d) => {
            if (stdout.length < 32000) stdout += d.toString('utf8');
        });
        child.stderr.on('data', (d) => {
            if (stderr.length < 32000) stderr += d.toString('utf8');
        });
        child.on('error', (err) => finish({ ok: false, code: -1, spawnError: err.code || err.message, stdout, stderr: err.message }));
        child.on('close', (code) => finish({ ok: code === 0, code: code ?? -1, stdout, stderr }));
    });
}

function trimErrorOutput(text, maxChars = 1500) {
    const clean = String(text || '').trim();
    if (clean.length <= maxChars) return clean;
    const head = clean.slice(0, Math.floor(maxChars * 0.65));
    const tail = clean.slice(-Math.floor(maxChars * 0.30));
    return `${head}\n... [truncated] ...\n${tail}`;
}

function getJsonErrorLineCol(raw, errMsg) {
    const posMatch = String(errMsg || '').match(/position\s+(\d+)/i);
    if (!posMatch) return errMsg;
    const pos = Number(posMatch[1]);
    if (!Number.isFinite(pos) || pos < 0) return errMsg;
    const before = raw.slice(0, pos);
    const lines = before.split('\n');
    return `${errMsg} (line ${lines.length}, col ${lines[lines.length - 1].length + 1})`;
}

/**
 * Post-edit lightweight syntax verification.
 * Skips files outside workspace or > 1 MB. Uses ELECTRON_RUN_AS_NODE=1 for Node checks.
 */
async function verifyEditedFile(absPath, { workspaceRoot = '' } = {}) {
    if (!absPath || !fs.existsSync(absPath)) {
        return { skipped: true, ok: true, summary: '[verify: skipped (missing)]' };
    }
    if (workspaceRoot) {
        const canonWs = realpathNearest(path.resolve(workspaceRoot));
        const canonFile = realpathNearest(path.resolve(absPath));
        if (!isSubPath(canonWs, canonFile)) {
            return { skipped: true, ok: true, summary: '[verify: skipped (outside workspace)]' };
        }
    }
    let st;
    try { st = fs.statSync(absPath); } catch (_) {
        return { skipped: true, ok: true, summary: '[verify: skipped]' };
    }
    if (!st.isFile() || st.size > MAX_VERIFY_BYTES) {
        return { skipped: true, ok: true, summary: '[verify: skipped (>1MB)]' };
    }

    const ext = path.extname(absPath).toLowerCase();
    const cwd = workspaceRoot && fs.existsSync(workspaceRoot) ? workspaceRoot : path.dirname(absPath);

    if (ext === '.json') {
        try {
            const raw = fs.readFileSync(absPath, 'utf8');
            JSON.parse(raw);
            return { ok: true, skipped: false, summary: '[verify: OK (json)]' };
        } catch (err) {
            const detail = getJsonErrorLineCol(fs.readFileSync(absPath, 'utf8'), err.message);
            return { ok: false, skipped: false, summary: `[verify: FAILED (json)] ${trimErrorOutput(detail, 1500)}` };
        }
    }

    if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
        const res = await runSubprocess(process.execPath, ['--check', absPath], {
            cwd,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            timeoutMs: VERIFY_TIMEOUT_MS,
        });
        if (res.ok) return { ok: true, skipped: false, summary: '[verify: OK]' };
        return {
            ok: false,
            skipped: false,
            summary: `[verify: FAILED]\n${trimErrorOutput(res.stderr || res.stdout || 'Syntax check failed')}`,
        };
    }

    if (ext === '.py') {
        const pyCandidates = process.platform === 'win32'
            ? [['py', ['-3', '-m', 'py_compile', absPath]], ['python', ['-m', 'py_compile', absPath]]]
            : [['python3', ['-m', 'py_compile', absPath]], ['python', ['-m', 'py_compile', absPath]]];

        for (const [exe, args] of pyCandidates) {
            const res = await runSubprocess(exe, args, { cwd, timeoutMs: VERIFY_TIMEOUT_MS });
            if (res.spawnError === 'ENOENT') continue;
            if (res.ok) return { ok: true, skipped: false, summary: '[verify: OK (py_compile)]' };
            return {
                ok: false,
                skipped: false,
                summary: `[verify: FAILED (py_compile)]\n${trimErrorOutput(res.stderr || res.stdout)}`,
            };
        }
        return { skipped: true, ok: true, summary: '[verify: skipped (python unavailable)]' };
    }

    if (ext === '.ts' || ext === '.tsx') {
        const tscBin = path.join(cwd, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
        const tsconfig = path.join(cwd, 'tsconfig.json');
        if (!fs.existsSync(tscBin) || !fs.existsSync(tsconfig)) {
            return { skipped: true, ok: true, summary: '[verify: skipped]' };
        }
        const tscJs = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc');
        if (!fs.existsSync(tscJs)) {
            return { skipped: true, ok: true, summary: '[verify: skipped]' };
        }
        const res = await runSubprocess(process.execPath, [tscJs, '--noEmit', '-p', tsconfig], {
            cwd,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            timeoutMs: VERIFY_TIMEOUT_MS,
        });
        if (res.ok) return { ok: true, skipped: false, summary: '[verify: OK (tsc)]' };
        if (res.timedOut) return { skipped: true, ok: true, summary: '[verify: skipped (tsc timeout)]' };
        return {
            ok: false,
            skipped: false,
            summary: `[verify: FAILED (tsc)]\n${trimErrorOutput(res.stdout || res.stderr)}`,
        };
    }

    return { skipped: true, ok: true, summary: '' };
}

function summarizeTestFailure(combinedOutput) {
    const lines = String(combinedOutput || '').split(/\r?\n/);
    const kept = [];
    let stackCount = 0;
    for (const ln of lines) {
        const t = ln.trim();
        if (!t) continue;
        if (/^(?:not ok|✖|FAIL|AssertionError|Error:|TypeError:|ReferenceError:|SyntaxError:|expected|actual|operator|message:)/i.test(t) || /\[FAIL\]/.test(t)) {
            kept.push(ln);
            stackCount = 0;
        } else if (/^\s*at\s+/.test(ln)) {
            if (stackCount < 8) {
                kept.push(ln);
                stackCount++;
            }
        }
    }
    const result = kept.length > 0 ? kept.join('\n') : combinedOutput;
    return trimErrorOutput(result, 1500);
}

/**
 * Targeted test runner returning concise pass count or focused failure diagnostics (<= 1500 chars).
 */
async function runTargetedTest({ workspaceRoot = '', file = '', command = '' } = {}) {
    const ws = path.resolve(workspaceRoot || process.cwd());
    if (!fs.existsSync(ws)) {
        return { ok: false, code: 'OUT_OF_WORKSPACE', message: `Workspace not found: ${ws}`, hint: 'Activate a valid project folder.' };
    }

    let exe = process.execPath;
    let args = [];
    let env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };

    if (file) {
        const targetFile = path.isAbsolute(file) ? path.resolve(file) : path.resolve(ws, file);
        const canonWs = realpathNearest(ws);
        const canonTarget = realpathNearest(targetFile);
        if (!isSubPath(canonWs, canonTarget)) {
            return { ok: false, code: 'OUT_OF_WORKSPACE', message: `Test file escapes workspace: ${file}`, hint: 'Provide a test file path inside the active workspace.' };
        }
        if (!fs.existsSync(targetFile)) {
            return { ok: false, code: 'NO_MATCH', message: `Test file not found: ${file}`, hint: 'Use search_files to locate the test file.' };
        }
        args = ['--test', targetFile];
    } else if (command) {
        // Parse safe simple token command without shell:true (allow node/npm/npx/pytest)
        const parts = String(command).trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
        if (parts.length === 0) {
            return { ok: false, code: 'NO_MATCH', message: 'Empty test command.', hint: 'Provide a test file or command.' };
        }
        const cleaned = parts.map(p => p.replace(/^["']|["']$/g, ''));
        const head = cleaned[0].toLowerCase();
        if (head === 'node') {
            exe = process.execPath;
            args = cleaned.slice(1);
        } else if (head === 'npm' || head === 'npm.cmd') {
            exe = process.platform === 'win32' ? 'npm.cmd' : 'npm';
            args = cleaned.slice(1);
        } else if (head === 'pytest' || head === 'python' || head === 'py') {
            exe = cleaned[0];
            args = cleaned.slice(1);
        } else {
            return {
                ok: false,
                code: 'NO_MATCH',
                message: `Unsupported test runner "${cleaned[0]}". Use node, npm, pytest, or pass file.`,
                hint: 'Pass file: "test/my.test.js" or use run_command for custom runners.',
            };
        }
    } else {
        // Auto-resolve from package.json scripts.test
        const pkgPath = path.join(ws, 'package.json');
        if (fs.existsSync(pkgPath)) {
            try {
                const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                if (pkg?.scripts?.test) {
                    exe = process.platform === 'win32' ? 'npm.cmd' : 'npm';
                    args = ['test'];
                } else {
                    args = ['--test'];
                }
            } catch (_) {
                args = ['--test'];
            }
        } else {
            args = ['--test'];
        }
    }

    const res = await runSubprocess(exe, args, { cwd: ws, env, timeoutMs: TEST_TIMEOUT_MS });
    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    if (res.timedOut) {
        return {
            ok: false,
            code: 'TIMEOUT',
            message: `Targeted test timed out after ${TEST_TIMEOUT_MS / 1000}s.`,
            hint: 'Run a single test file via file param to isolate the hang.',
            output: trimErrorOutput(combined, 1500),
        };
    }

    if (res.ok) {
        const passMatch = combined.match(/pass\s+(\d+)/i) || combined.match(/(\d+)\s+passing/i) || combined.match(/ALL\s+(\d+).*PASSED/i);
        const failMatch = combined.match(/fail\s+(\d+)/i);
        const summary = passMatch
            ? `[TESTS PASSED: ${passMatch[1]} passed, ${failMatch ? failMatch[1] : 0} failed]`
            : `[TESTS PASSED: exit 0]`;
        return { ok: true, output: summary };
    }

    const failureSummary = summarizeTestFailure(combined);
    return {
        ok: false,
        code: 'NO_MATCH',
        message: 'One or more tests failed.',
        hint: 'Inspect the failing assertion/stack frames below and fix the root cause.',
        output: `[TESTS FAILED (exit ${res.code})]\n${failureSummary}`,
    };
}

module.exports = {
    verifyEditedFile,
    runTargetedTest,
    trimErrorOutput,
};
