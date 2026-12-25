/**
 * Multi-hunk tolerant edit matcher with 4-level ladder, ambiguity protection,
 * LCS failure diagnostics, atomic application, and compact unified diff generation.
 */

function detectEol(text) {
    const crlf = (text.match(/\r\n/g) || []).length;
    const lf = (text.match(/(?<!\r)\n/g) || []).length;
    return crlf > lf ? '\r\n' : '\n';
}

function getLineStarts(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') starts.push(i + 1);
    }
    return starts;
}

function offsetToLine(lineStarts, offset) {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= offset) lo = mid + 1;
        else hi = mid - 1;
    }
    return Math.max(1, hi + 1);
}

function findAllOccurrences(haystack, needle) {
    const hits = [];
    if (!needle) return hits;
    let pos = 0;
    while (true) {
        const idx = haystack.indexOf(needle, pos);
        if (idx === -1) break;
        hits.push({ start: idx, end: idx + needle.length });
        pos = idx + Math.max(1, needle.length);
    }
    return hits;
}

/**
 * Normalize \r\n to \n while recording an index map back to original offsets.
 */
function normalizeWithOffsetMap(original) {
    let norm = '';
    const map = []; // normIdx -> origIdx (CRLF maps to index of \r so trailing CRLF is never split)
    for (let i = 0; i < original.length; i++) {
        if (original[i] === '\r' && original[i + 1] === '\n') {
            map.push(i);
            norm += '\n';
            i++;
            continue;
        }
        map.push(i);
        norm += original[i];
    }
    map.push(original.length);
    return { norm, map };
}

function splitLinesWithOffsets(normText) {
    const lines = [];
    let start = 0;
    for (let i = 0; i <= normText.length; i++) {
        if (i === normText.length || normText[i] === '\n') {
            lines.push({
                text: normText.slice(start, i),
                start,
                end: i, // excludes '\n'
            });
            start = i + 1;
        }
    }
    return lines;
}

function detectIndent(line) {
    const m = String(line || '').match(/^([ \t]*)/);
    return m ? m[1] : '';
}

function reindentReplacement(replacementNorm, fileFirstLine, targetFirstLine) {
    const fileIndent = detectIndent(fileFirstLine);
    const targetIndent = detectIndent(targetFirstLine);
    if (fileIndent === targetIndent) return replacementNorm;

    const repLines = replacementNorm.split('\n');
    const usesTabs = fileIndent.includes('\t') && !targetIndent.includes('\t');
    const targetWidth = targetIndent.replace(/\t/g, '    ').length;
    const fileWidth = fileIndent.replace(/\t/g, '    ').length;

    return repLines.map((ln) => {
        if (!ln.trim()) return '';
        const curIndent = detectIndent(ln);
        const body = ln.slice(curIndent.length);
        // Preserve relative indentation relative to targetFirstLine
        if (targetIndent && curIndent.startsWith(targetIndent)) {
            return fileIndent + curIndent.slice(targetIndent.length) + body;
        }
        const curWidth = curIndent.replace(/\t/g, '    ').length;
        const relDelta = Math.max(0, curWidth - targetWidth);
        if (usesTabs) {
            const extraTabs = '\t'.repeat(Math.floor(relDelta / 4));
            const extraSpaces = ' '.repeat(relDelta % 4);
            return fileIndent + extraTabs + extraSpaces + body;
        }
        const totalSpaces = Math.max(0, fileWidth + relDelta);
        if (fileIndent.includes('\t')) {
            const baseTabs = fileIndent.match(/^\t*/)[0].length;
            const extra = Math.max(0, curWidth - targetWidth);
            return '\t'.repeat(baseTabs) + ' '.repeat(extra) + body;
        }
        return ' '.repeat(totalSpaces) + body;
    }).join('\n');
}

function buildLineContextSnippet(normLines, startLineIdx, endLineIdx) {
    const lo = Math.max(0, startLineIdx - 2);
    const hi = Math.min(normLines.length - 1, endLineIdx + 2);
    const out = [];
    for (let i = lo; i <= hi; i++) {
        out.push(`  ${i + 1}| ${normLines[i].text.slice(0, 140)}`);
    }
    return out.join('\n');
}

function findBestCandidateWindow(normLines, targetLines) {
    const tTrimmed = targetLines.map(l => l.trim()).filter(Boolean);
    if (tTrimmed.length === 0 || normLines.length === 0) return null;

    const tSet = new Set(tTrimmed);
    const winSize = Math.max(1, Math.min(normLines.length, targetLines.length + 2));
    let bestScore = 0;
    let bestStart = 0;

    // Fast pre-score by matching trimmed lines in sliding window
    for (let i = 0; i <= normLines.length - 1; i++) {
        const end = Math.min(normLines.length, i + winSize);
        let hits = 0;
        const used = new Set();
        for (let j = i; j < end; j++) {
            const trimmed = normLines[j].text.trim();
            if (trimmed && tSet.has(trimmed) && !used.has(trimmed)) {
                hits++;
                used.add(trimmed);
            }
        }
        const score = hits / Math.max(1, tSet.size);
        if (score > bestScore) {
            bestScore = score;
            bestStart = i;
        }
    }

    if (bestScore < 0.25) return null;
    const bestEnd = Math.min(normLines.length - 1, bestStart + winSize - 1);
    return {
        startLine: bestStart + 1,
        endLine: bestEnd + 1,
        score: Math.round(bestScore * 100),
        snippet: buildLineContextSnippet(normLines, bestStart, bestEnd),
    };
}

function resolveSingleEdit(original, normData, normLines, editObj) {
    const rawTarget = String(editObj.target ?? editObj.find ?? '');
    const rawReplacement = String(editObj.replacement ?? editObj.replace ?? '');
    if (!rawTarget) {
        return {
            ok: false,
            code: 'NO_MATCH',
            message: 'Edit target string is empty.',
            hint: 'Provide a non-empty target snippet from the file.',
        };
    }

    const eol = detectEol(original);
    const normTarget = rawTarget.replace(/\r\n/g, '\n');
    const normReplacement = rawReplacement.replace(/\r\n/g, '\n');
    const wantAll = Boolean(editObj.replace_all);
    const occurrence = editObj.occurrence ? Math.max(1, parseInt(editObj.occurrence, 10)) : null;

    const finalizeHits = (hits, level, repTransformer = null) => {
        if (hits.length === 0) return null;
        if (hits.length > 1 && !wantAll && !occurrence) {
            const origStarts = getLineStarts(original);
            const candidates = hits.slice(0, 5).map((h, idx) => {
                const ln = offsetToLine(origStarts, h.start);
                const ctx = buildLineContextSnippet(normLines, Math.max(0, ln - 1), Math.max(0, ln - 1));
                return `Match #${idx + 1} at line ${ln}:\n${ctx}`;
            }).join('\n');
            return {
                ok: false,
                code: 'AMBIGUOUS_MATCH',
                message: `Target matched ${hits.length} locations (level ${level}). Specify occurrence or include more surrounding lines.\n${candidates}`,
                hint: 'Add 2-3 unique surrounding context lines to target, or pass occurrence: N / replace_all: true.',
            };
        }
        const selected = wantAll
            ? hits
            : (occurrence ? (hits[occurrence - 1] ? [hits[occurrence - 1]] : []) : [hits[0]]);
        if (selected.length === 0) {
            return {
                ok: false,
                code: 'NO_MATCH',
                message: `Requested occurrence ${occurrence} exceeds total matches (${hits.length}).`,
                hint: `Use occurrence between 1 and ${hits.length}.`,
            };
        }
        return {
            ok: true,
            level,
            spans: selected.map((h) => {
                const repNorm = repTransformer ? repTransformer(h) : normReplacement;
                const repFinal = eol === '\r\n' ? repNorm.replace(/\n/g, '\r\n') : repNorm;
                return { start: h.start, end: h.end, replacement: repFinal };
            }),
        };
    };

    // Level 1: Exact substring on original
    const l1 = findAllOccurrences(original, rawTarget);
    if (l1.length > 0) {
        return finalizeHits(l1, 1, () => normReplacement);
    }

    // Level 2: EOL-normalized (\r\n -> \n)
    const l2Norm = findAllOccurrences(normData.norm, normTarget);
    if (l2Norm.length > 0) {
        const mapped = l2Norm.map(h => ({
            start: normData.map[h.start],
            end: normData.map[h.end],
        }));
        return finalizeHits(mapped, 2);
    }

    // Prepare line-based matching (Levels 3 & 4)
    const targetLines = normTarget.split('\n');
    const tCount = targetLines.length;

    // Level 3: Trailing-whitespace-insensitive per line
    if (tCount <= normLines.length) {
        const tTrimEnd = targetLines.map(l => l.replace(/[ \t]+$/, ''));
        const l3 = [];
        for (let i = 0; i <= normLines.length - tCount; i++) {
            let match = true;
            for (let j = 0; j < tCount; j++) {
                if (normLines[i + j].text.replace(/[ \t]+$/, '') !== tTrimEnd[j]) {
                    match = false;
                    break;
                }
            }
            if (match) {
                const nStart = normLines[i].start;
                const nEnd = normLines[i + tCount - 1].end;
                l3.push({
                    start: normData.map[nStart],
                    end: normData.map[nEnd],
                });
            }
        }
        if (l3.length > 0) {
            return finalizeHits(l3, 3);
        }
    }

    // Level 4: Indentation-insensitive line-block match (with relative re-indent of replacement)
    if (tCount <= normLines.length) {
        const tTrimAll = targetLines.map(l => l.trim());
        const hasNonEmpty = tTrimAll.some(Boolean);
        if (hasNonEmpty) {
            const l4 = [];
            for (let i = 0; i <= normLines.length - tCount; i++) {
                let match = true;
                for (let j = 0; j < tCount; j++) {
                    if (normLines[i + j].text.trim() !== tTrimAll[j]) {
                        match = false;
                        break;
                    }
                }
                if (match) {
                    const nStart = normLines[i].start;
                    const nEnd = normLines[i + tCount - 1].end;
                    // Find first non-empty line in target & matched block for indent delta
                    let refIdx = 0;
                    for (let j = 0; j < tCount; j++) {
                        if (tTrimAll[j]) { refIdx = j; break; }
                    }
                    l4.push({
                        start: normData.map[nStart],
                        end: normData.map[nEnd],
                        fileRefLine: normLines[i + refIdx].text,
                        targetRefLine: targetLines[refIdx],
                    });
                }
            }
            if (l4.length > 0) {
                return finalizeHits(l4, 4, (h) => reindentReplacement(normReplacement, h.fileRefLine, h.targetRefLine));
            }
        }
    }

    // Level 5: Diagnostic failure (no auto-guess)
    const best = findBestCandidateWindow(normLines, targetLines);
    const diag = best
        ? `\nClosest candidate (~${best.score}% match) at lines ${best.startLine}-${best.endLine}:\n${best.snippet}`
        : '';
    return {
        ok: false,
        code: 'NO_MATCH',
        message: `Target snippet not found in file.${diag}`,
        hint: best
            ? `Adjust target to match lines ${best.startLine}-${best.endLine} shown above, or read that range with read_file.`
            : 'Use grep_search or read_file with ranges to locate the exact lines first.',
    };
}

function buildCompactUnifiedDiff(oldText, newText, fileLabel = 'file', contextLines = 2) {
    const a = String(oldText || '').replace(/\r\n/g, '\n').split('\n');
    const b = String(newText || '').replace(/\r\n/g, '\n').split('\n');

    // Find prefix/suffix unchanged bounds for fast hunking
    let prefix = 0;
    const minLen = Math.min(a.length, b.length);
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

    let suffix = 0;
    while (suffix < (minLen - prefix) && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

    const aMidEnd = a.length - suffix;
    const bMidEnd = b.length - suffix;
    if (prefix === aMidEnd && prefix === bMidEnd) {
        return { diff: '(no changes)', added: 0, removed: 0 };
    }

    const ctxStart = Math.max(0, prefix - contextLines);
    const ctxEndA = Math.min(a.length, aMidEnd + contextLines);
    const ctxEndB = Math.min(b.length, bMidEnd + contextLines);

    const added = Math.max(0, bMidEnd - prefix);
    const removed = Math.max(0, aMidEnd - prefix);

    const out = [
        `--- a/${fileLabel}`,
        `+++ b/${fileLabel}`,
        `@@ -${ctxStart + 1},${ctxEndA - ctxStart} +${ctxStart + 1},${ctxEndB - ctxStart} @@`,
    ];
    for (let i = ctxStart; i < prefix; i++) out.push(` ${a[i]}`);
    const maxShow = 40;
    const remSlice = a.slice(prefix, aMidEnd);
    const addSlice = b.slice(prefix, bMidEnd);
    for (const ln of remSlice.slice(0, maxShow)) out.push(`-${ln}`);
    if (remSlice.length > maxShow) out.push(`-... (${remSlice.length - maxShow} more removed lines)`);
    for (const ln of addSlice.slice(0, maxShow)) out.push(`+${ln}`);
    if (addSlice.length > maxShow) out.push(`+... (${addSlice.length - maxShow} more added lines)`);
    for (let i = aMidEnd; i < ctxEndA; i++) out.push(` ${a[i]}`);

    return { diff: out.join('\n'), added, removed };
}

function applyMultiHunkEdits(originalContent, rawEdits = [], fileLabel = 'file') {
    const rawStr = String(originalContent ?? '');
    const hasBom = rawStr.charCodeAt(0) === 0xFEFF;
    const body = hasBom ? rawStr.slice(1) : rawStr;

    const edits = Array.isArray(rawEdits) ? rawEdits : [];
    if (edits.length === 0) {
        return {
            ok: false,
            code: 'NO_MATCH',
            message: 'No edits provided.',
            hint: 'Provide edits: [{ target, replacement }] or target/replacement.',
        };
    }

    const normData = normalizeWithOffsetMap(body);
    const normLines = splitLinesWithOffsets(normData.norm);

    const allSpans = [];
    const matchLevels = [];
    for (let i = 0; i < edits.length; i++) {
        const res = resolveSingleEdit(body, normData, normLines, edits[i] || {});
        if (!res.ok) {
            return {
                ...res,
                failedEditIndex: i,
                message: edits.length > 1 ? `Edit #${i + 1} failed: ${res.message}` : res.message,
            };
        }
        matchLevels.push(res.level);
        for (const sp of res.spans) {
            allSpans.push({ ...sp, editIndex: i });
        }
    }

    // Check overlapping spans before mutating anything (atomicity)
    const sortedAsc = [...allSpans].sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < sortedAsc.length; i++) {
        if (sortedAsc[i].start < sortedAsc[i - 1].end) {
            return {
                ok: false,
                code: 'OVERLAPPING_EDITS',
                message: `Overlapping edit ranges detected between edit #${sortedAsc[i - 1].editIndex + 1} and edit #${sortedAsc[i].editIndex + 1}.`,
                hint: 'Combine overlapping hunks into a single edit entry.',
            };
        }
    }

    // Apply bottom to top
    let nextBody = body;
    for (let i = sortedAsc.length - 1; i >= 0; i--) {
        const sp = sortedAsc[i];
        nextBody = nextBody.slice(0, sp.start) + sp.replacement + nextBody.slice(sp.end);
    }

    const finalContent = hasBom ? '\uFEFF' + nextBody : nextBody;
    const diffInfo = buildCompactUnifiedDiff(body, nextBody, fileLabel, 2);

    return {
        ok: true,
        newContent: finalContent,
        matchLevels,
        hunksApplied: sortedAsc.length,
        diff: diffInfo.diff,
        added: diffInfo.added,
        removed: diffInfo.removed,
    };
}

module.exports = {
    applyMultiHunkEdits,
    buildCompactUnifiedDiff,
    detectEol,
};
