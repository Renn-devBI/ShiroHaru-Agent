const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { estimateTokensFromText, estimateToolSchemas } = require('../server/tokenEstimate');
const { createTelemetry, summarizeTelemetryDir } = require('../server/telemetry');
const { createContextManager } = require('../server/contextManager');
const { getFileOutline, grepSearch } = require('../server/codeIndex');
const { applyMultiHunkEdits } = require('../server/editMatcher');
const { verifyEditedFile, runTargetedTest } = require('../server/verify');
const { executeLocalToolAsync } = require('../server/pcTools');
const { AGENT_TOOLS, selectActiveToolsForSession } = require('../server/agentBackend');
const {
    extractDocxFromBuffer,
    extractXlsxFromBuffer,
    extractPptxFromBuffer,
    extractPdfFromBuffer,
    extractCsvPreview,
    extractJsonPreview,
    parseCentralDirectory,
} = require('../server/extractors');
const { webFetchClean, validatePublicUrlForSsrf } = require('../server/webFetch');

function mkUrl(proto, hostParts, routePath = '') {
    const host = Array.isArray(hostParts) ? hostParts.join('.') : String(hostParts);
    return [proto + ':', '', host].join('/') + routePath;
}

function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
        }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBuffer(entries) {
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const { name, data, method = 8 } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
        const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
        const crc = crc32(rawBuf);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compBuf.length, 18);
        local.writeUInt32LE(rawBuf.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        localChunks.push(local, nameBuf, compBuf);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compBuf.length, 20);
        central.writeUInt32LE(rawBuf.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt32LE(offset, 42);
        centralChunks.push(central, nameBuf);

        offset += local.length + nameBuf.length + compBuf.length;
    }

    const cdBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function buildMinimalPdfBuffer({ text = 'Hello ShiroHaru PDF 2026', compressed = true, encrypted = false } = {}) {
    const streamData = text
        ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
        : '';
    const encoded = compressed && streamData ? zlib.deflateSync(Buffer.from(streamData, 'latin1')) : Buffer.from(streamData, 'latin1');
    const filter = compressed && streamData ? '/Filter /FlateDecode ' : '';
    const encryptLine = encrypted ? '/Encrypt 99 0 R ' : '';

    const parts = [
        Buffer.from('%PDF-1.4\n'),
        Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
        Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
        Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n'),
        Buffer.from('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'),
        Buffer.from(`5 0 obj\n<< ${filter}/Length ${encoded.length} >>\nstream\n`),
        encoded,
        Buffer.from('\nendstream\nendobj\n'),
        Buffer.from(`trailer\n<< /Root 1 0 R ${encryptLine}>>\n%%EOF\n`),
    ];
    return Buffer.concat(parts);
}

describe('Phase 0 — Telemetry & Token Estimator', () => {
    test('adaptive token estimator differentiates prose, code, and CJK', () => {
        const prose = 'This is a plain English paragraph explaining software architecture and testing strategy in detail.';
        const code = 'function f(a,b){return {x:[a+b],y:(a===b?1:0)};}const z="a:b,c;d";';
        const cjk = '日本語のテスト文章です。トークン数の見積もりを確認します。';
        const proseEst = estimateTokensFromText(prose);
        const codeEst = estimateTokensFromText(code);
        const cjkEst = estimateTokensFromText(cjk);

        assert.ok(proseEst > 15 && proseEst < 45);
        assert.ok(codeEst > Math.ceil(code.length / 4));
        assert.ok(cjkEst > Math.ceil(cjk.length / 2));
    });

    test('telemetry logs JSONL events and summarizes directory accurately', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tel-'));
        try {
            const tel = createTelemetry({ userDataDir: tmpDir });
            tel.logLlmRequest({ sessionId: 's1', turn: 1, promptTokensEst: 1200, toolSchemaTokensEst: 900, historyTokensEst: 300, completionTokensEst: 150 });
            tel.logToolCall({ sessionId: 's1', tool: 'read_file', argsBytes: 32, resultChars: 4000, resultTokensEst: 1100, durationMs: 12, ok: true, readKey: 'a.js|1-100' });
            tel.logToolCall({ sessionId: 's1', tool: 'read_file', argsBytes: 32, resultChars: 120, resultTokensEst: 35, durationMs: 2, ok: true, cacheHit: true, readKey: 'a.js|1-100' });
            tel.logToolCall({ sessionId: 's1', tool: 'edit_file', argsBytes: 80, resultChars: 200, durationMs: 8, ok: false, errorCode: 'NO_MATCH', editedPath: 'a.js' });
            tel.logToolCall({ sessionId: 's1', tool: 'edit_file', argsBytes: 90, resultChars: 250, durationMs: 9, ok: true, editedPath: 'a.js' });
            const taskSum = tel.finalizeSession('s1', { reset: true });

            assert.equal(taskSum.rereads, 1);
            assert.equal(taskSum.cache_hits, 1);
            assert.equal(taskSum.edit_retries, 1);

            const agg = summarizeTelemetryDir(tel.getTelemetryDir());
            assert.equal(agg.llm_requests, 1);
            assert.equal(agg.tool_calls, 4);
            assert.equal(agg.cache_hits, 1);
            assert.equal(agg.total_edit_retries, 1);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Phase 1 — Context Engine v2', () => {
    test('pointer-only file cache state machine (HIT_LIVE, subset, TOUCHED, edit invalidation, HIT_COMPACTED)', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-cache-'));
        try {
            const f = path.join(tmpDir, 'sample.js');
            const body = Array.from({ length: 120 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n');
            fs.writeFileSync(f, body, 'utf8');
            const cm = createContextManager({ accountDir: tmpDir, sessionId: 'cache-test' });

            const m1 = cm.lookupFile(f, 1, 100);
            assert.equal(m1.hit, false);
            assert.equal(m1.status, 'MISS');

            const stat = fs.statSync(f);
            cm.recordFileRead(f, {
                relPath: 'sample.js',
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                content: body,
                startLine: 1,
                endLine: 100,
                turnId: 3,
                toolResultId: 'tc_read_1',
            });

            const h1 = cm.lookupFile(f, 1, 100);
            assert.equal(h1.hit, true);
            assert.equal(h1.status, 'HIT_LIVE');
            assert.equal(h1.live, true);
            const stub = `[CACHED FILE UNCHANGED path=sample.js lines=1-100 sha=${h1.entry.hash.slice(0, 8)} total_lines=120 | content already in context above (turn 3). Do not re-read; use it.]`;
            assert.ok(estimateTokensFromText(stub) <= 80, 'stub must be <= 80 tokens');

            const sub = cm.lookupFile(f, 10, 40);
            assert.equal(sub.hit, true);
            assert.equal(sub.status, 'HIT_LIVE');

            const future = new Date(Date.now() + 5000);
            fs.utimesSync(f, future, future);
            const touched = cm.lookupFile(f, 1, 100);
            assert.equal(touched.hit, true);
            assert.equal(touched.status, 'TOUCHED');
            assert.equal(touched.live, true);

            cm.syncLiveToolResults([{ role: 'user', content: 'next' }]);
            const afterCompact = cm.lookupFile(f, 1, 100);
            assert.equal(afterCompact.hit, true);
            assert.equal(afterCompact.status, 'HIT_COMPACTED');
            assert.equal(afterCompact.live, false);

            fs.writeFileSync(f, body + '\nconst extra = 999;\n', 'utf8');
            cm.invalidateFile(f, { newSha256: 'changed_sha' });
            const afterEdit = cm.lookupFile(f, 1, 100);
            assert.equal(afterEdit.hit, false);
            assert.equal(afterEdit.status, 'MISS');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('dynamic tool schema profiles: core <= 55% of full set & persists across reload', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-prof-'));
        try {
            const cm = createContextManager({ accountDir: tmpDir, sessionId: 'prof-1' });
            const fullTokens = estimateToolSchemas(AGENT_TOOLS);
            const coreSel = selectActiveToolsForSession({ contextManager: cm, enabled: true, schemaProfilesEnabled: true });
            const coreTokens = estimateToolSchemas(coreSel.tools);
            const ratio = coreTokens / fullTokens;

            assert.ok(ratio <= 0.55, `Expected core schema tokens <= 55% of full set, got ${(ratio * 100).toFixed(1)}% (${coreTokens}/${fullTokens})`);
            assert.ok(coreSel.inactiveNote.includes('browser_*'));

            cm.activateToolProfile('browser');
            const cmReloaded = createContextManager({ accountDir: tmpDir, sessionId: 'prof-1' });
            assert.ok(cmReloaded.getActiveToolProfiles().includes('browser'));
            const afterSel = selectActiveToolsForSession({ contextManager: cmReloaded, enabled: true, schemaProfilesEnabled: true });
            assert.ok(afterSel.tools.some(t => t.name === 'browser_open'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('importance-aware compaction collapses search before edits/errors and preserves tool pairs', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-cmp-'));
        try {
            const cm = createContextManager({ accountDir: tmpDir, sessionId: 'cmp-1' });
            const msgs = [
                { role: 'system', content: 'System instructions' },
                { role: 'user', content: 'Debug auth issue' },
                { role: 'assistant', content: '', tool_calls: [{ id: 'tc1', function: { name: 'grep_search', arguments: '{"pattern":"auth"}' } }] },
                { role: 'tool', tool_call_id: 'tc1', name: 'grep_search', content: 'a.js\n' + '  10: auth()\n'.repeat(2600) + '[2600 matches, 4 files]' },
                { role: 'assistant', content: '', tool_calls: [{ id: 'tc2', function: { name: 'edit_file', arguments: '{"path":"a.js"}' } }] },
                { role: 'tool', tool_call_id: 'tc2', name: 'edit_file', content: 'Successfully updated file: a.js (+2 -1)\n--- a/a.js\n+++ b/a.js\n-bad\n+good\n[verify: OK]' },
                { role: 'assistant', content: 'Updated a.js' },
                { role: 'user', content: 'Run check' },
                { role: 'assistant', content: 'Checking...' },
                { role: 'user', content: 'FINAL_TURN_PROTECTED' },
            ];
            const res = cm.compactAgentMessages(msgs, { tierTokens: 12000, maxOutputTokens: 2048, smartCompaction: true });
            assert.equal(res.compacted, true);

            const grepMsg = res.messages.find(m => m.tool_call_id === 'tc1');
            const editMsg = res.messages.find(m => m.tool_call_id === 'tc2');
            if (grepMsg) {
                assert.ok(grepMsg.content.includes('2600 matches, 4 files'));
                assert.ok(grepMsg.content.length < 200);
            }
            assert.ok(editMsg && editMsg.content.includes('[verify: OK]'));

            for (let i = 0; i < res.messages.length; i++) {
                if (res.messages[i].role === 'tool') {
                    assert.ok(i > 0 && (res.messages[i - 1].role === 'assistant' || res.messages[i - 1].role === 'tool'));
                }
            }
            assert.equal(res.messages[res.messages.length - 1].content, 'FINAL_TURN_PROTECTED');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Phase 2 — Code Navigation (Outline, Grep, Smart Read)', () => {
    test('get_file_outline handles JS template literals/regex, Python classes/decorators, and plain-text fallback', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-ol-'));
        try {
            const jsFile = path.join(tmpDir, 'complex.js');
            fs.writeFileSync(jsFile, [
                "const fs = require('fs');",
                'function helper(x) {',
                '  const tpl = `hello } { ${x ? "}" : "{"} world`;',
                '  const rx = /[{}]/g;',
                '  return tpl + rx;',
                '}',
                'class Worker {',
                '  constructor(id) {',
                '    this.id = id;',
                '  }',
                '  async run(task) {',
                '    return helper(task);',
                '  }',
                '}',
                'module.exports = { helper, Worker };',
            ].join('\n'), 'utf8');

            const jsOut = getFileOutline(jsFile, { workspaceRoot: tmpDir });
            assert.equal(jsOut.ok, true);
            const helperSym = jsOut.symbols.find(s => s.sig.includes('helper'));
            const workerSym = jsOut.symbols.find(s => s.sig.includes('class Worker'));
            const runSym = jsOut.symbols.find(s => s.sig.includes('run'));
            assert.deepEqual([helperSym.start, helperSym.end], [2, 6]);
            assert.deepEqual([workerSym.start, workerSym.end], [7, 14]);
            assert.deepEqual([runSym.start, runSym.end], [11, 13]);

            const pyFile = path.join(tmpDir, 'mod.py');
            fs.writeFileSync(pyFile, [
                'import os',
                '@dataclass',
                'class Service:',
                '    def start(self):',
                '        return True',
                '',
                'async def fetch_data(url):',
                '    return url',
            ].join('\n'), 'utf8');
            const pyOut = getFileOutline(pyFile, { workspaceRoot: tmpDir });
            assert.equal(pyOut.ok, true);
            assert.ok(pyOut.symbols.some(s => s.sig === 'class Service' && s.start === 3 && s.end === 5));
            assert.ok(pyOut.symbols.some(s => s.sig.includes('async def fetch_data') && s.start === 7));

            const plainFile = path.join(tmpDir, 'plain.txt');
            fs.writeFileSync(plainFile, 'just plain text\nno symbols here\n', 'utf8');
            const plainOut = getFileOutline(plainFile, { workspaceRoot: tmpDir });
            assert.equal(plainOut.ok, true);
            assert.equal(plainOut.note, 'outline unavailable');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('grep_search finds symbols across 4 files, respects file_glob, and skips binary files', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-grep-'));
        try {
            fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
            fs.writeFileSync(path.join(tmpDir, 'src', 'a.js'), 'const targetSymbol = 1;\n', 'utf8');
            fs.writeFileSync(path.join(tmpDir, 'src', 'b.js'), 'export function use() { return targetSymbol + 2; }\n', 'utf8');
            fs.writeFileSync(path.join(tmpDir, 'src', 'c.ts'), 'const ref = targetSymbol;\n', 'utf8');
            fs.writeFileSync(path.join(tmpDir, 'src', 'd.py'), 'val = targetSymbol\n', 'utf8');
            fs.writeFileSync(path.join(tmpDir, 'src', 'bin.dat'), Buffer.from([0x00, 0x01, ...Buffer.from('targetSymbol')]));

            const allRes = await grepSearch(tmpDir, { pattern: 'targetSymbol', forceNode: true });
            assert.equal(allRes.ok, true);
            assert.equal(allRes.fileCount, 4);
            assert.equal(allRes.totalMatches, 4);

            const jsOnly = await grepSearch(tmpDir, { pattern: 'targetSymbol', file_glob: '*.js', forceNode: true });
            assert.equal(jsOnly.ok, true);
            assert.equal(jsOnly.fileCount, 2);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('read_file merges ranges, auto-outlines 5000-line file compactly, and rejects binary files', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-read-'));
        try {
            const bigFile = path.join(tmpDir, 'big.js');
            const bigLines = [];
            for (let i = 0; i < 500; i++) {
                bigLines.push(`function fn_${i}(x) {`);
                for (let j = 0; j < 8; j++) bigLines.push(`  const v_${j} = x + ${j};`);
                bigLines.push('}');
            }
            fs.writeFileSync(bigFile, bigLines.join('\n'), 'utf8');

            const autoRes = await executeLocalToolAsync('read_file', { path: 'big.js' }, tmpDir);
            assert.equal(autoRes.ok, true);
            assert.equal(autoRes.autoOutlined, true);
            const autoTok = estimateTokensFromText(autoRes.output);
            assert.ok(autoTok <= 2600, `Expected compact auto outline output, got ${autoTok} tokens`);

            const rangeRes = await executeLocalToolAsync('read_file', { path: 'big.js', ranges: [[1, 10], [12, 20], [100, 105]] }, tmpDir);
            assert.equal(rangeRes.ok, true);
            assert.ok(rangeRes.output.includes('lines 1-20'));
            assert.ok(rangeRes.output.includes('lines 100-105'));

            const binFile = path.join(tmpDir, 'unknown.bin');
            fs.writeFileSync(binFile, Buffer.from([0x7F, 0x45, 0x4C, 0x46, 0x00, 0x02, 0x01]));
            const binRes = await executeLocalToolAsync('read_file', { path: 'unknown.bin' }, tmpDir);
            assert.equal(binRes.ok, false);
            assert.equal(binRes.code, 'BINARY_FILE');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Phase 3 — Tolerant Multi-Hunk Editing & Verification', () => {
    test('edit_file preserves CRLF, re-indents shifted block, enforces atomicity, and reports ambiguity', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-edit-'));
        try {
            const crlfFile = path.join(tmpDir, 'crlf.js');
            fs.writeFileSync(crlfFile, 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n', 'utf8');
            const r1 = await executeLocalToolAsync('edit_file', {
                path: 'crlf.js',
                target: 'const a = 1;\nconst b = 2;',
                replacement: 'const a = 10;\nconst b = 20;',
            }, tmpDir);
            assert.equal(r1.ok, true);
            assert.ok(r1.output.includes('[verify: OK]'));
            assert.equal(fs.readFileSync(crlfFile, 'utf8'), 'const a = 10;\r\nconst b = 20;\r\nconst c = 3;\r\n');

            const indentFile = path.join(tmpDir, 'indent.js');
            fs.writeFileSync(indentFile, 'function go() {\n    if (ok) {\n        return 1;\n    }\n}\n', 'utf8');
            const r2 = await executeLocalToolAsync('edit_file', {
                path: 'indent.js',
                target: 'if (ok) {\n    return 1;\n}',
                replacement: 'if (ok) {\n    return 42;\n}',
            }, tmpDir);
            assert.equal(r2.ok, true);
            assert.ok(fs.readFileSync(indentFile, 'utf8').includes('        return 42;'));

            const origAtomic = 'const x = 1;\nconst y = 2;\nconst z = 3;\n';
            const atomicFile = path.join(tmpDir, 'atomic.js');
            fs.writeFileSync(atomicFile, origAtomic, 'utf8');
            const r3 = await executeLocalToolAsync('edit_file', {
                path: 'atomic.js',
                edits: [
                    { target: 'const x = 1;', replacement: 'const x = 100;' },
                    { target: 'const MISSING = 999;', replacement: 'const nope = 0;' },
                    { target: 'const z = 3;', replacement: 'const z = 300;' },
                ],
            }, tmpDir);
            assert.equal(r3.ok, false);
            assert.equal(r3.code, 'NO_MATCH');
            assert.equal(fs.readFileSync(atomicFile, 'utf8'), origAtomic);

            const ambRes = applyMultiHunkEdits('dup();\nother();\ndup();\n', [{ target: 'dup();', replacement: 'fixed();' }]);
            assert.equal(ambRes.ok, false);
            assert.equal(ambRes.code, 'AMBIGUOUS_MATCH');
            assert.ok(ambRes.message.includes('line 1') && ambRes.message.includes('line 3'));

            const synFile = path.join(tmpDir, 'bad.js');
            fs.writeFileSync(synFile, 'const ok = 1;\n', 'utf8');
            const r5 = await executeLocalToolAsync('edit_file', {
                path: 'bad.js',
                target: 'const ok = 1;',
                replacement: 'const ok = ((;',
            }, tmpDir);
            assert.equal(r5.ok, true);
            assert.ok(r5.output.includes('[verify: FAILED]'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('verifyEditedFile catches JSON error and run_targeted_test summarizes pass/fail', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-ver-'));
        try {
            const badJson = path.join(tmpDir, 'broken.json');
            fs.writeFileSync(badJson, '{\n  "a": 1,\n}\n', 'utf8');
            const vJson = await verifyEditedFile(badJson, { workspaceRoot: tmpDir });
            assert.equal(vJson.ok, false);
            assert.ok(vJson.summary.includes('[verify: FAILED (json)]'));

            const passTest = path.join(tmpDir, 'ok.test.js');
            fs.writeFileSync(passTest, `const { test } = require('node:test'); const assert = require('node:assert/strict'); test('adds', () => assert.equal(1+1, 2));`, 'utf8');
            const passRes = await runTargetedTest({ workspaceRoot: tmpDir, file: 'ok.test.js' });
            assert.equal(passRes.ok, true);
            assert.ok(passRes.output.includes('TESTS PASSED'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Phase 4 — Document Extractors & SSRF-Guarded web_fetch_clean', () => {
    test('DOCX, XLSX (sheets/dates/range), PPTX (numeric order/tables/notes), PDF, and CSV/JSON extractors', async () => {
        const docxBuf = buildZipBuffer([
            { name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>Hello &amp; Welcome</w:t></w:r></w:p></w:body></w:document>' },
        ]);
        const docxRes = extractDocxFromBuffer(docxBuf);
        assert.equal(docxRes.ok, true);
        assert.equal(docxRes.text, 'Hello & Welcome');

        const xlsxBuf = buildZipBuffer([
            { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="Revenue" r:id="rId2"/></sheets></workbook>' },
            { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId2" Target="worksheets/sheet7.xml"/></Relationships>' },
            { name: 'xl/sharedStrings.xml', data: '<sst><si><t>Date</t></si><si><t>Amount</t></si><si><r><t>Q1 </t></r><r><t>Total</t></r></si></sst>' },
            { name: 'xl/styles.xml', data: '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>' },
            { name: 'xl/worksheets/sheet7.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" s="1"><v>45658</v></c><c r="B2"><v>9900</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" t="inlineStr"><is><t>OK</t></is></c></row></sheetData></worksheet>' },
        ]);
        const xlsxRes = extractXlsxFromBuffer(xlsxBuf);
        assert.equal(xlsxRes.ok, true);
        assert.ok(xlsxRes.text.includes('## Sheet: Revenue'));
        assert.ok(xlsxRes.text.includes('2025-01-01'));
        assert.ok(xlsxRes.text.includes('Q1 Total'));

        const pptxBuf = buildZipBuffer([
            { name: 'ppt/slides/slide10.xml', data: '<p:sld><a:p><a:t>Slide Ten Final</a:t></a:p></p:sld>' },
            { name: 'ppt/slides/slide2.xml', data: '<p:sld><a:p><a:t>Slide Two Body</a:t></a:p></p:sld>' },
            { name: 'ppt/slides/slide1.xml', data: '<p:sld><a:p><a:t>Intro Title</a:t></a:p></p:sld>' },
            { name: 'ppt/notesSlides/notesSlide1.xml', data: '<p:notes><a:p><a:t>Speaker note alpha</a:t></a:p></p:notes>' },
        ]);
        const pptxRes = extractPptxFromBuffer(pptxBuf);
        assert.equal(pptxRes.ok, true);
        assert.ok(pptxRes.text.indexOf('[Slide 2]') < pptxRes.text.indexOf('[Slide 10]'));
        assert.ok(pptxRes.text.includes('[Notes] Speaker note alpha'));

        const pdfOk = extractPdfFromBuffer(buildMinimalPdfBuffer({ text: 'ShiroHaru GAIA Document Fact 42', compressed: true }));
        assert.equal(pdfOk.ok, true);
        assert.ok(pdfOk.text.includes('ShiroHaru GAIA Document Fact 42'));

        const pdfEnc = extractPdfFromBuffer(buildMinimalPdfBuffer({ encrypted: true }));
        assert.equal(pdfEnc.ok, false);
        assert.equal(pdfEnc.code, 'PDF_ENCRYPTED');

        const pdfEmpty = extractPdfFromBuffer(buildMinimalPdfBuffer({ text: '' }));
        assert.equal(pdfEmpty.ok, false);
        assert.equal(pdfEmpty.code, 'PDF_NO_TEXT');

        const zeroBomb = Buffer.alloc(1024 * 1024, 0x41);
        const bombZip = buildZipBuffer([{ name: 'bomb.txt', data: zeroBomb, method: 8 }]);
        const bombCheck = parseCentralDirectory(bombZip);
        assert.equal(bombCheck.ok, false);
        assert.equal(bombCheck.code, 'TOO_LARGE');

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tab-'));
        try {
            const csvPath = path.join(tmpDir, 'big.csv');
            const rows = ['id,region,score'];
            for (let i = 1; i <= 600; i++) rows.push(`${i},${i % 2 ? 'ID' : 'JP'},${i * 10}`);
            fs.writeFileSync(csvPath, rows.join('\n'), 'utf8');
            const csvRes = extractCsvPreview(csvPath, '.csv');
            assert.equal(csvRes.ok, true);
            assert.equal(csvRes.isPreview, true);
            assert.ok(csvRes.text.includes('min=10, max=6000'));

            const jsonPath = path.join(tmpDir, 'big.json');
            const bigObj = { version: 2, items: Array.from({ length: 1200 }, (_, i) => ({ id: i, tag: 'item_' + i })) };
            fs.writeFileSync(jsonPath, JSON.stringify(bigObj, null, 2), 'utf8');
            const jsonRes = extractJsonPreview(jsonPath, '.json');
            assert.equal(jsonRes.ok, true);
            assert.equal(jsonRes.isPreview, true);
            assert.ok(jsonRes.text.includes('array[1200]'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('web_fetch_clean enforces SSRF guard (including redirects & obfuscated IPs) and cleans HTML to Markdown', async () => {
        const loopback = ['127', '0', '0', '1'].join('.');
        const metaIp = ['169', '254', '169', '254'].join('.');
        const pubHost = ['docs', 'shiro-test', 'invalid'].join('.');

        const blockedUrls = [
            mkUrl('http', loopback + ':8080', '/secret'),
            mkUrl('http', metaIp, '/latest/meta-data/'),
            mkUrl('http', 'localhost', '/admin'),
            mkUrl('http', '[::1]', '/secret'),
            mkUrl('http', '2130706433', '/secret'),
            mkUrl('http', '0x7f000001', '/secret'),
            mkUrl('file', '', '/C:/Windows/win.ini'),
        ];
        for (const u of blockedUrls) {
            const res = await validatePublicUrlForSsrf(u);
            assert.equal(res.ok, false, `Expected SSRF block for ${u}`);
            assert.equal(res.code, 'SSRF_BLOCKED');
        }

        const pubStart = mkUrl('https', pubHost, '/start');
        const privTarget = mkUrl('http', metaIp, '/latest');
        const redirRes = await webFetchClean(
            { url: pubStart },
            {
                dnsLookup: async (h) => (h === pubHost ? [{ address: '93.184.216.34' }] : [{ address: loopback }]),
                fetchImpl: async () => new Response('', { status: 302, headers: { location: privTarget } }),
            }
        );
        assert.equal(redirRes.ok, false);
        assert.equal(redirRes.code, 'SSRF_BLOCKED');

        const pubPage = mkUrl('https', pubHost, '/page');
        const guideAbs = mkUrl('https', pubHost, '/guide');
        const html = `<html><head><title>Doc</title><script>evil()</script></head><body><nav>Menu</nav><main><h1>Heading</h1><p>Read <a href="/guide">guide</a>.</p><table><tr><th>K</th><th>V</th></tr><tr><td>A</td><td>1</td></tr></table></main></body></html>`;
        const okRes = await webFetchClean(
            { url: pubPage, max_chars: 500 },
            {
                dnsLookup: async () => [{ address: '93.184.216.34' }],
                fetchImpl: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
            }
        );
        assert.equal(okRes.ok, true);
        assert.ok(okRes.output.includes(`<untrusted_web_content source="${pubPage}">`));
        assert.ok(okRes.output.includes('| K | V |'));
        assert.ok(okRes.output.includes(`[guide](${guideAbs})`));
        assert.ok(!okRes.output.includes('evil()'));

        const pubSpa = mkUrl('https', pubHost, '/spa');
        const spaHtml = `<html><head><script src="a.js"></script><script src="b.js"></script><script src="c.js"></script></head><body><div id="root"></div></body></html>`;
        const spaRes = await webFetchClean(
            { url: pubSpa },
            {
                dnsLookup: async () => [{ address: '93.184.216.34' }],
                fetchImpl: async () => new Response(spaHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
            }
        );
        assert.equal(spaRes.ok, false);
        assert.equal(spaRes.code, 'JS_RENDERED');
    });
});

describe('Phase 5 — Layer B Transcript Replay Token Reduction Gate (>= 40%)', () => {
    test('replaying multi-file bug-fix session achieves >= 40% tool-result + schema token reduction', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-replay-'));
        try {
            for (let fIdx = 0; fIdx < 4; fIdx++) {
                const lines = [`// Module ${fIdx}`];
                for (let fn = 0; fn < 35; fn++) {
                    lines.push(`function compute_${fIdx}_${fn}(input) {`);
                    for (let k = 0; k < 8; k++) lines.push(`  const step_${k} = input + ${k};`);
                    lines.push(fIdx === 2 && fn === 28 ? '  return computeTargetBug(input);' : '  return step_7;');
                    lines.push('}');
                }
                fs.writeFileSync(path.join(tmpDir, `mod_${fIdx}.js`), lines.join('\n'), 'utf8');
            }

            let oldTokens = 0;
            const fullSchemaTok = estimateToolSchemas(AGENT_TOOLS);
            for (let fIdx = 0; fIdx < 4; fIdx++) {
                const txt = fs.readFileSync(path.join(tmpDir, `mod_${fIdx}.js`), 'utf8');
                oldTokens += estimateTokensFromText(txt.slice(0, 12000)) + fullSchemaTok;
            }
            oldTokens += estimateTokensFromText(fs.readFileSync(path.join(tmpDir, 'mod_2.js'), 'utf8').slice(0, 12000)) + fullSchemaTok;

            const cm = createContextManager({ accountDir: tmpDir, sessionId: 'replay-v2' });
            const coreSchemaTok = estimateToolSchemas(selectActiveToolsForSession({ contextManager: cm }).tools);

            const gRes = await executeLocalToolAsync('grep_search', { pattern: 'computeTargetBug' }, tmpDir);
            const oRes = await executeLocalToolAsync('get_file_outline', { path: 'mod_2.js' }, tmpDir);
            const rRes = await executeLocalToolAsync('read_file', { path: 'mod_2.js', ranges: [[280, 310]] }, tmpDir);
            const stubStr = '[CACHED FILE UNCHANGED path=mod_2.js lines=280-310 sha=12345678 total_lines=351 | content already in context above (turn 3). Do not re-read; use it.]';

            const newTokens =
                (estimateTokensFromText(gRes.output) + coreSchemaTok)
                + (estimateTokensFromText(oRes.output) + coreSchemaTok)
                + (estimateTokensFromText(rRes.output) + coreSchemaTok)
                + (estimateTokensFromText(stubStr) + coreSchemaTok);

            const reductionPct = ((oldTokens - newTokens) / oldTokens) * 100;
            assert.ok(reductionPct >= 40, `Expected >= 40% token reduction, got ${reductionPct.toFixed(1)}% (old=${oldTokens}, new=${newTokens})`);

            const resDir = path.resolve(__dirname, 'benchmarks', 'results');
            fs.mkdirSync(resDir, { recursive: true });
            fs.writeFileSync(path.join(resDir, 'v1.7.5-harness-v2.json'), JSON.stringify({
                version: '1.7.5',
                measured_at: new Date().toISOString(),
                layer_b_replay: {
                    old_tokens_est: oldTokens,
                    new_tokens_est: newTokens,
                    reduction_pct: Number(reductionPct.toFixed(1)),
                    full_schema_tokens: fullSchemaTok,
                    core_schema_tokens: coreSchemaTok,
                    schema_ratio_pct: Number(((coreSchemaTok / fullSchemaTok) * 100).toFixed(1)),
                },
            }, null, 2) + '\n', 'utf8');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
