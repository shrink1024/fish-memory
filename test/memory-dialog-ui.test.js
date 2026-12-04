import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPanel } from '../src/ui/panel.js';
import { DEFAULT_SETTINGS } from '../src/core/state.js';

// Minimal DOM contract fixture, as in panel-redesign.test.js.
class Node {
    constructor(tag, doc) {
        this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.dataset = {}; this.style = {};
        this.events = {}; this.attributes = {}; this._text = ''; this.className = ''; this.value = '';
        this.classList = { add: name => { this.className += ` ${name}`; } };
    }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
    append(...items) { for (const item of items) { if (typeof item === 'string') { this.children.push(item); continue; } item.remove(); item.parent = this; this.children.push(item); } }
    replaceChildren(...items) { for (const child of this.children) if (typeof child !== 'string') child.parent = null; this.children = []; this._text = ''; this.append(...items); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
    contains(node) { return walk(this).includes(node); }
    querySelectorAll(selector) { return walk(this).filter(node => (selector === '[data-focus]' && node.dataset.focus) || (selector === '[data-scroll]' && node.dataset.scroll)); }
    querySelector() { return null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(type, callback) { (this.events[type] ??= new Set()).add(callback); }
    removeEventListener(type, callback) { this.events[type]?.delete(callback); }
    fire(type, event = {}) { for (const callback of this.events[type] ?? []) callback({ target: this, currentTarget: this, preventDefault() {}, ...event }); }
    click(extra = {}) { if (!this.disabled) this.fire('click', extra); }
    focus() { this.ownerDocument.activeElement = this; }
}
const walk = node => [node, ...node.children.filter(child => typeof child !== 'string').flatMap(walk)];
const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const entry = (id, title) => ({ id, title, kind: 'event', enabled: true, constant: false, intro: '', retrieveWhen: '', evidence: [], version: 1,
    segments: [{ id: 'body', text: `${title}发生在旧港。`, writable: true }] });

// The view and actions follow the real D9 backend: memoryChat = { messages, pending }, proposals with per-change ids.
function fixture({ view: patch = {}, chat = { messages: [], pending: false }, estimate = { entries: 20, batches: 1, inputChars: 12600 }, controller: extra = {} } = {}) {
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const root = new Node('main', doc), calls = [], listeners = new Set();
    const view = { chatId: 'c', enabled: true, status: '', settings: { ...DEFAULT_SETTINGS }, sourceBook: 'main', activity: null, activities: [],
        save: { id: 's', revision: 3, initialized: true, processedCount: 4, data: { entries: { a: entry('a', '雨夜'), b: entry('b', '渡轮') }, summary: '旧港剧情', inventory: [{ name: '旧港钥匙', description: '铜钥匙' }] }, audit: [] },
        readiness: { chat: true, book: true, template: true, single: true }, diagnostics: { pendingCount: 0 }, presetApplication: { entries: [] },
        sourceChanges: { held: [], added: [], updated: [], removed: [] }, entryUndo: null, memoryChat: chat, ...patch };
    const controller = { view: () => view, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        manual: async action => { calls.push(['manual', action]); return { executed: true }; },
        memoryChat: async action => { calls.push(['memoryChat', action]); return { executed: true }; },
        memoryChatEstimate: text => { calls.push(['estimate', text]); if (estimate instanceof Error) throw estimate; return estimate; }, ...extra };
    const panel = mountPanel(root, controller);
    const find = predicate => walk(root).find(predicate);
    const button = label => { const node = find(n => n.tagName === 'BUTTON' && n.textContent === label); assert.ok(node, `missing ${label}`); return node; };
    const focus = key => { const node = find(n => n.dataset.focus === key); assert.ok(node, `missing ${key}`); return node; };
    const has = key => Boolean(find(n => n.dataset.focus === key));
    const openChat = () => focus('tab-chat').click();
    return { root, panel, calls, view, find, button, focus, has, openChat, rerender: () => listeners.forEach(fn => fn()) };
}
const change = (id, extra) => ({ id, kind: 'update', op: 'replace', target: 'a', title: '雨夜', scopeId: 'global', field: 'segment', segmentId: 'body', index: undefined, before: '旧港', after: '新港', ...extra });
const proposal = (extra = {}) => ({ id: 'dialog-1', state: 'open', partial: false, completed: 40, total: 40, readings: [{ units: 40, inputChars: 12600, ms: 900 }],
    changes: [change('c1'), change('c2', { target: 'b', title: '渡轮' }),
        { id: 'c3', kind: 'summary', op: 'replace', scopeId: 'global', field: 'summary', before: '旧港', after: '新港' },
        { id: 'c4', kind: 'inventory', op: 'replace', scopeId: 'global', field: 'inventory', index: 0, part: 'name', before: '旧港', after: '新港' },
        { id: 'c5', kind: 'delete', target: 'lock', title: '只读', refused: true, reason: 'protected' }], ...extra });
const exchange = p => ({ messages: [{ role: 'user', text: '把旧港改成新港' }, { role: 'assistant', text: '找到 4 处。', readings: p.readings, proposal: p }], pending: false });

test('对话修改 is a tab of its own, absent in 超级懒人模式 and without the 1.2.0 backend', t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    assert.deepEqual(walk(f.root).filter(n => n.attributes.role === 'tab' && n.dataset.focus?.startsWith('tab-')).map(n => n.textContent.replace(/\d+$/, '')), ['资料', '对话修改', '本轮', '记录', '设置']);
    const lazy = fixture({ view: { lazy: { enabled: true, status: { state: 'ready' }, recent: [] }, settings: { ...DEFAULT_SETTINGS, lazyMode: true } } }); t.after(() => lazy.panel.destroy());
    assert.ok(!lazy.has('tab-chat'), 'lazy mode has no tabs and no dialog page');
    const older = fixture({ controller: { memoryChat: undefined } }); t.after(() => older.panel.destroy());
    assert.ok(older.has('tab-library') && !older.has('tab-chat'));
});

test('the estimate reads from the backend before sending, debounced while typing, and warns on large books', async t => {
    const f = fixture({ estimate: { entries: 3000, batches: 63, inputChars: 1105039 } }); t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /约读取 110\.5 万字 · 分 63 次请求，读取量较大/);
    assert.ok(f.find(n => n.className.includes('dwm-chat-estimate') && n.className.includes('dwm-warning')), 'a large read is a warning');
    assert.doesNotMatch(f.root.textContent, /每次发送调用一次辅助模型/);
    const input = f.focus('chat-input');
    input.value = '统一'; input.fire('input'); input.value = '统一称呼'; input.fire('input');
    assert.equal(f.calls.filter(c => c[0] === 'estimate').length, 1, 'typing does not re-estimate on every key');
    await wait(450);
    assert.deepEqual(f.calls.filter(c => c[0] === 'estimate').map(c => c[1]), ['', '统一称呼']);
    const small = fixture(); t.after(() => small.panel.destroy());
    small.openChat();
    assert.match(small.root.textContent, /约读取 1\.3 万字 · 1 次请求/);
    assert.ok(!small.find(n => n.className.includes('dwm-chat-estimate') && n.className.includes('dwm-warning')));
});

test('a send carries the text and the save mode; a rebound book closes the input with a reason', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    f.openChat();
    const input = f.focus('chat-input');
    input.value = '统一称呼'; input.fire('input');
    input.fire('keydown', { key: 'Enter' }); await tick();
    assert.deepEqual(f.calls.find(c => c[0] === 'memoryChat'), ['memoryChat', { type: 'send', text: '统一称呼', autoApply: false }]);
    const rebound = fixture({ view: { sourceChanges: { held: [], added: [], updated: [], removed: [], changed: true, rebound: true, previousBook: '甲', currentBook: '乙' } },
        estimate: Object.assign(new Error('主世界书已更换'), { dwmSourceRebound: true }) });
    t.after(() => rebound.panel.destroy());
    rebound.openChat();
    assert.equal(rebound.focus('chat-input').disabled, true);
    assert.equal(rebound.focus('chat-send').disabled, true);
    assert.match(rebound.root.textContent, /主世界书已更换。请先备份聊天，并在“设置 → 高级”中重新扫描整个存档，再使用对话修改。/);
    const unavailable = fixture({ estimate: new Error('dialog:unavailable') }); t.after(() => unavailable.panel.destroy());
    unavailable.openChat();
    assert.equal(unavailable.focus('chat-input').disabled, true);
    assert.match(unavailable.root.textContent, /暂时无法使用对话修改/);
});

test('saving a proposal sends only the ticked change ids; refusals fold under 未采用 with their reason', async t => {
    const f = fixture({ chat: exchange(proposal()) }); t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /修改方案：共 4 处/);
    assert.match(f.root.textContent, /故事脉络/); assert.match(f.root.textContent, /物品「旧港钥匙」的名称/);
    assert.match(f.root.textContent, /未采用 · 1只读：内容受保护或被作者锁定，不能修改/);
    const box = f.focus('change-dialog-1-c2'); box.checked = false; box.fire('change');
    f.button('保存选中的 3 处').click(); await tick();
    assert.deepEqual(f.calls.find(c => c[0] === 'memoryChat'), ['memoryChat', { type: 'apply', proposalId: 'dialog-1', changeIds: ['c1', 'c3', 'c4'] }]);
});

test('a partial proposal says how much was read and must be saved by hand', t => {
    const f = fixture({ chat: exchange(proposal({ partial: true, completed: 1260, total: 3000 })) }); t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /只处理了整本世界书的一部分（已读取约 42%，1,260 \/ 3,000 段资料）/);
    assert.match(f.root.textContent, /需要核对后手动保存；“直接保存”不适用于未完成的方案/);
    assert.ok(f.has('apply-dialog-1'), 'the partial proposal still offers a manual save');
});

test('a saved proposal marks what was left out and undoes through entry-change-undo', async t => {
    const saved = proposal({ state: 'saved', undoId: 'dialog-undo-1', appliedIds: ['c1', 'c3', 'c4'] });
    const f = fixture({ chat: exchange(saved), view: { entryUndo: { id: 'dialog-undo-1', kind: 'dialog', titles: ['雨夜'], canUndo: true, saveId: 's', revision: 4 } } });
    t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /已保存 3 处修改/); assert.match(f.root.textContent, /没有保存：渡轮/);
    f.button('撤销这次修改').click(); await tick();
    assert.deepEqual(f.calls.find(c => c[0] === 'manual'), ['manual', { type: 'entry-change-undo', undoId: 'dialog-undo-1', confirmed: true, expectedSaveId: 's', expectedRevision: 4 }]);
    assert.match(f.root.textContent, /已撤销这次修改/);
    const stale = fixture({ chat: exchange(proposal({ state: 'stale' })) }); t.after(() => stale.panel.destroy());
    stale.openChat();
    stale.button('按最新资料重新生成').click(); await tick();
    assert.deepEqual(stale.calls.find(c => c[0] === 'memoryChat'), ['memoryChat', { type: 'regenerate', proposalId: 'dialog-1' }]);
});

// D9 补充: requestProgress, partialReason, availability and receipts come from the backend view.
test('while sending, the page shows live request progress from the backend, not a stale or estimated count', t => {
    const running = { state: 'running', startedRequests: 4, completedRequests: 3, successfulRequests: 2, failedRequests: 1, totalRequests: 12, reason: null };
    const f = fixture({ chat: { messages: [{ role: 'user', text: '统一称呼' }], pending: true, requestProgress: running }, estimate: { entries: 3000, batches: 11, inputChars: 900000 },
        view: { activity: { id: 'd', kind: 'memory-dialog', phase: 'running', cancellable: true }, activities: [{ id: 'd', kind: 'memory-dialog', phase: 'running', cancellable: true }] } });
    t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /已完成 3 \/ 12 次请求，其中 1 次未成功，已重新请求/);
    assert.doesNotMatch(f.root.textContent, /本次约分/);
    f.view.memoryChat = { ...f.view.memoryChat, requestProgress: { ...running, completedRequests: 7, failedRequests: 0 } }; f.rerender();
    assert.match(f.root.textContent, /已完成 7 \/ 12 次请求/); assert.doesNotMatch(f.root.textContent, /未成功/);
    // A finished run's numbers are not shown for the next send before it starts.
    f.view.memoryChat = { ...f.view.memoryChat, requestProgress: { ...running, state: 'completed', completedRequests: 12 } }; f.rerender();
    assert.doesNotMatch(f.root.textContent, /已完成 12 \/ 12/);
});

test('a partial proposal gives requests done out of total and why it stopped', t => {
    const requestProgress = { state: 'partial', startedRequests: 4, completedRequests: 4, successfulRequests: 3, failedRequests: 1, totalRequests: 63, reason: 'network' };
    const f = fixture({ chat: exchange(proposal({ partial: true, completed: 1260, total: 3000, partialReason: 'network', requestProgress })) }); t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /辅助模型中途未能完成（网络连接中断），只处理了整本世界书的一部分：已完成 4 \/ 63 次请求，其中 1 次未成功。下面的改动只涉及已读取的部分/);
    assert.doesNotMatch(f.root.textContent, /段资料/);
    for (const [reason, text] of [['no-progress', '辅助模型分页续读时没有新的进展，已停止继续请求'], ['incomplete', '辅助模型的输出未完整返回'], ['refused', '辅助模型拒绝处理部分内容'],
        ['rate-limited', '辅助接口请求过于频繁，已被限流'], ['changed', '所选的酒馆连接已在酒馆中修改'], ['missing-model', '所选的酒馆连接暂时无法使用'], ['something-new', '其中一次请求未能完成']]) {
        const p = fixture({ chat: exchange(proposal({ partial: true, partialReason: reason, requestProgress: { ...requestProgress, reason, failedRequests: 0, completedRequests: 2 } })) });
        p.openChat();
        assert.match(p.root.textContent, new RegExp(`辅助模型中途未能完成（${text}），只处理了整本世界书的一部分：已完成 2 / 63 次请求。`), reason);
        p.panel.destroy();
    }
});

test('availability and its reason come from the view: some close the input, others only hold the send button', t => {
    for (const [reason, text] of [['uninitialized', '当前聊天尚未建立记忆。请先完成初始化，再使用对话修改。'], ['chat-unavailable', '当前没有可用的聊天'],
        ['source-changed', '原世界书有更新。请先在“资料”页同步变化的条目'], ['source-rebound', '主世界书已更换。请先备份聊天']]) {
        const f = fixture({ chat: { messages: [], pending: false, availability: { available: false, reason } } });
        f.openChat();
        assert.equal(f.focus('chat-input').disabled, true, reason); assert.equal(f.focus('chat-send').disabled, true, reason);
        assert.ok(f.root.textContent.includes(text), reason);
        f.panel.destroy();
    }
    for (const [reason, text] of [['generating', '酒馆正在生成回复，完成后才能发送。'], ['scope-pending', '本轮剧情的资料范围尚待确认，待本轮回复完成后才能发送。'], ['busy', '其他任务正在进行，完成后才能发送。']]) {
        const f = fixture({ chat: { messages: [], pending: false, availability: { available: false, reason } }, estimate: new Error(`dialog:${reason}`) });
        f.openChat();
        assert.equal(f.focus('chat-input').disabled, false, reason); assert.equal(f.focus('chat-send').disabled, true, reason);
        assert.ok(f.root.textContent.includes(text), reason);
        assert.doesNotMatch(f.root.textContent, /暂时无法估算/);
        f.panel.destroy();
    }
    // Available per the backend: no inference from the source state.
    const ok = fixture({ chat: { messages: [], pending: false, availability: { available: true, reason: null } }, view: { sourceChanges: { held: [], added: [], updated: [], removed: [], changed: true } } });
    t.after(() => ok.panel.destroy());
    ok.openChat();
    assert.equal(ok.focus('chat-input').disabled, false);
    assert.doesNotMatch(ok.root.textContent, /原世界书有更新/);
});

test('undo state comes from the backend: an undone proposal and, after a reload, the latest receipt', async t => {
    const undone = proposal({ state: 'undone', undoId: 'dialog-undo-1', appliedIds: ['c1', 'c3'] });
    const f = fixture({ chat: { ...exchange(undone), receipts: [{ proposalId: 'dialog-1', undoId: 'dialog-undo-1', state: 'undone', count: 2, at: new Date().toISOString() }] } });
    t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /已撤销这次修改/); assert.ok(!f.find(n => n.tagName === 'BUTTON' && n.textContent === '撤销这次修改'));
    assert.doesNotMatch(f.root.textContent, /上一次对话修改/, 'a proposal still in the conversation has no separate receipt');
    const at = new Date().toISOString();
    const reloaded = fixture({ chat: { messages: [], pending: false, receipts: [{ proposalId: 'dialog-0', undoId: 'u0', state: 'saved', count: 1, at: '2026-01-01T00:00:00.000Z' }, { proposalId: 'dialog-9', undoId: 'u9', state: 'undone', count: 5, at }] } });
    t.after(() => reloaded.panel.destroy());
    reloaded.openChat();
    assert.match(reloaded.root.textContent, /上一次对话修改（\d{2}:\d{2}）保存了 5 处改动，之后已撤销。/);
    const saved = fixture({ chat: { messages: [], pending: false, receipts: [{ proposalId: 'dialog-9', undoId: 'u9', state: 'saved', count: 5, at }] },
        view: { entryUndo: { id: 'u9', kind: 'dialog', titles: [], canUndo: true, saveId: 's', revision: 8 } } });
    t.after(() => saved.panel.destroy());
    saved.openChat();
    assert.match(saved.root.textContent, /保存了 5 处改动。/);
    saved.focus('receipt-undo-dialog-9').click(); await tick();
    assert.deepEqual(saved.calls.find(c => c[0] === 'manual'), ['manual', { type: 'entry-change-undo', undoId: 'u9', confirmed: true, expectedSaveId: 's', expectedRevision: 8 }]);
});

test('each occurrence of a 全部替换 is its own row, numbered and shown in place, and can be ticked alone', async t => {
    const text = '旧港的灯塔，旧港的码头';
    const save = { id: 's', revision: 3, initialized: true, processedCount: 4, audit: [],
        data: { entries: { a: { ...entry('a', '雨夜'), segments: [{ id: 'body', text, writable: true }] } }, summary: '', inventory: [] } };
    const p = proposal({ changes: [change('o1', { offset: 0 }), change('o2', { offset: 6 }), ...Array.from({ length: 3 }, (_, i) => ({ id: `n${i}`, kind: 'create', title: `新${i}`, after: '跨批次新增' }))] });
    const f = fixture({ chat: exchange(p), view: { save } }); t.after(() => f.panel.destroy());
    f.openChat();
    assert.match(f.root.textContent, /第 1 处（共 2 处）/); assert.match(f.root.textContent, /第 2 处（共 2 处）/);
    assert.match(f.root.textContent, /新增条目 · 3/);
    const second = f.find(n => n.dataset.focus === 'change-dialog-1-o2' && n.tagName === 'INPUT');
    second.checked = false; second.fire('change');
    f.button('保存选中的 4 处').click(); await tick();
    assert.deepEqual(f.calls.find(c => c[0] === 'memoryChat')[1].changeIds, ['o1', 'n0', 'n1', 'n2']);
    // The diff shows the occurrence with the text around it.
    assert.ok(walk(f.root).some(n => n.textContent.includes('的码头') && n.textContent.includes('，') && n.className.includes('dwm-disclosure')));
});
