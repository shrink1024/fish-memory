// D40: wording of a manual rescan of refused scan batches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { refusedRescanSummary } from '../src/ui/panel.js';

test('rescan summary reports each outcome and the empty case', () => {
    assert.equal(refusedRescanSummary({ executed: false, scanned: [], refused: [], skipped: [] }), '没有需要重新扫描的条目。');
    assert.equal(refusedRescanSummary({ executed: true, scanned: ['a', 'b'], refused: [], skipped: [] }), '2 条已扫描完成。');
    assert.equal(refusedRescanSummary({ executed: true, scanned: ['a'], refused: ['b'], skipped: ['c'] }),
        '1 条已扫描完成；1 条仍被拒绝，可更换辅助模型或预设后再试；1 条已跳过（原世界书已变化或条目已有改动）。');
});
