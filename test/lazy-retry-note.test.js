import test from 'node:test';
import assert from 'node:assert/strict';
import { lazyHeadline, lazyRetryNote } from '../src/ui/lazy-copy.js';

// 1.1.7 D37: a manual retry either runs or says why it did not (docs/D37-D39-DELIVERY-2026-12-03.md).
const CODES = ['mode-off', 'memory-off', 'chat-unavailable', 'source-rebound', 'context-changed', 'busy', 'scope-pending', 'template-unavailable',
    'connection-unavailable', 'empty-history', 'interval', 'no-work', 'storage', 'task-deferred', 'scheduler-error', 'disabled'];

test('every blocked retry code has its own explanation', () => {
    const texts = CODES.map(reason => lazyRetryNote({ state: 'blocked', reason }).text);
    assert.ok(texts.every(text => text && text !== '暂时无法重试，请稍后再试。'));
    assert.equal(lazyRetryNote({ state: 'blocked', reason: 'unknown-new-code' }).text, '暂时无法重试，请稍后再试。');
});

test('retry progress and results read as status lines; no retry means no line', () => {
    assert.equal(lazyRetryNote(null), null);
    assert.equal(lazyRetryNote({ state: 'checking' }).tone, 'busy');
    assert.equal(lazyRetryNote({ state: 'running', task: 'maintain' }).text, '正在重试：记录新剧情');
    assert.equal(lazyRetryNote({ state: 'completed', task: 'compact' }).text, '重试完成：整理记忆。');
    assert.equal(lazyRetryNote({ state: 'failed', task: 'maintain' }).tone, 'warn');
});

test('waiting for an automatic retry offers to retry now', () => {
    const head = lazyHeadline({ settings: { enabled: true }, lazy: { enabled: true, status: { state: 'waiting-retry', retryReason: 'output', nextRetryAt: '2026-12-03T10:00:00' } } });
    assert.equal(head.action, 'retry-now');
});
