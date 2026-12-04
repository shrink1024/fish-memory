import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPanel } from '../src/ui/panel.js';
import { createActivityIndicator, migrationProgressText } from '../src/ui/activity.js';
import { DEFAULT_SETTINGS } from '../src/core/state.js';
import { Controller } from '../src/runtime/controller.js';
import { createPromptPreview } from '../src/ui/prompt-preview.js';

// Minimal DOM contract fixture, as in memory-dialog-ui.test.js.
class Node {
    constructor(tag, doc) {
        this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.dataset = {}; this.style = {};
        this.events = {}; this.attributes = {}; this._text = ''; this.className = ''; this.value = '';
        this.classList = { add: name => { this.className += ` ${name}`; }, toggle: () => {} };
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
    fire(type, event = {}) { for (const callback of this.events[type] ?? []) callback({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event }); }
    click(extra = {}) { if (!this.disabled) this.fire('click', extra); }
    focus() { this.ownerDocument.activeElement = this; }
}
const walk = node => [node, ...node.children.filter(child => typeof child !== 'string').flatMap(walk)];
const tick = () => new Promise(resolve => setImmediate(resolve));
const entry = (id, title) => ({ id, title, kind: 'event', enabled: true, constant: false, intro: '', retrieveWhen: '', evidence: [], version: 1,
    segments: [{ id: 'body', text: `${title}发生在旧港。`, writable: true }] });
const REBOUND = { held: [], added: [], updated: [], removed: [], changed: true, rebound: true, previousBook: '旧港来信 v0.85', currentBook: '旧港来信 v1.00' };

// The plan follows the real D10 backend: compareMigration() rows and keys.
const plan = () => ({ planId: 'migration-1', oldBook: '旧港来信 v0.85', newBook: '旧港来信 v1.00',
    same: [{ key: 'source:old:1', oldId: 'source:old:1', uid: 9, title: '码头', oldTitle: '码头', newTitle: '码头', storyChanged: false }],
    changed: [{ key: 'source:old:2', oldId: 'source:old:2', uid: 2, title: '人物', oldTitle: '人物', newTitle: '人物', storyChanged: true }],
    added: [{ key: 'source:new:6', uid: 6, title: '新增' }],
    removed: [{ key: 'source:old:3', oldId: 'source:old:3', title: '被删', storyChanged: true }, { key: 'source:old:5', oldId: 'source:old:5', title: '作废', storyChanged: false }],
    unsure: [{ key: 'source:old:4', oldId: 'source:old:4', uid: 4, title: '新标题', oldTitle: '旧标题', newTitle: '新标题', storyChanged: false, similarity: 0.92, suggested: 'same' },
        { key: 'source:old:7', oldId: 'source:old:7', uid: 7, title: '重用编号', oldTitle: '灯塔', newTitle: '重用编号', storyChanged: true, similarity: 0.12, suggested: 'different' }] });

function fixture({ view: patch = {}, controller: extra = {}, preview = plan, apply = { executed: true, held: [], scanned: 2, retained: 1, removed: 1 } } = {}) {
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const root = new Node('main', doc), calls = [], listeners = new Set();
    const view = { chatId: 'c', enabled: true, status: '', settings: { ...DEFAULT_SETTINGS }, sourceBook: '旧港来信 v0.85', activity: null, activities: [],
        save: { id: 's', revision: 3, initialized: true, processedCount: 4, data: { entries: { a: entry('a', '雨夜') }, summary: '旧港剧情', inventory: [] }, audit: [] },
        readiness: { chat: true, book: true, template: true, single: true }, diagnostics: { pendingCount: 0 }, presetApplication: { entries: [] },
        sourceChanges: structuredClone(REBOUND), entryUndo: null, memoryChat: { messages: [], pending: false }, ...patch };
    const controller = { view: () => view, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        manual: async action => { calls.push(['manual', action]); return { executed: true }; },
        memoryChat: async action => { calls.push(['memoryChat', action]); return { executed: true }; },
        memoryChatEstimate: () => ({ entries: 1, batches: 1, inputChars: 100 }),
        previewBookMigration: async () => { calls.push(['preview']); if (preview instanceof Error) throw preview; return preview(); },
        applyBookMigration: async request => { calls.push(['apply', request]); if (apply instanceof Error) throw apply; return apply; }, ...extra };
    const panel = mountPanel(root, controller);
    const find = predicate => walk(root).find(predicate);
    const button = label => { const node = find(n => n.tagName === 'BUTTON' && n.textContent === label); assert.ok(node, `missing ${label}`); return node; };
    const focus = key => { const node = find(n => n.dataset.focus === key); assert.ok(node, `missing ${key}`); return node; };
    const has = key => Boolean(find(n => n.dataset.focus === key));
    const dialog = () => find(n => n.attributes.role === 'dialog');
    const open = async () => { focus('migration-open').click(); await tick(); await tick(); assert.ok(dialog(), 'comparison dialog'); };
    return { root, panel, calls, view, find, button, focus, has, dialog, open, rerender: () => listeners.forEach(fn => fn()) };
}

test('a rebound book offers the comparison as the main action and keeps the whole rescan', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    assert.match(f.root.textContent, /主世界书已从《旧港来信 v0\.85》更换为《旧港来信 v1\.00》。同步之前，鱼忆暂停整理和挑选资料，按原世界书发送，旧记忆保留。/);
    assert.equal(f.focus('migration-open').textContent, '对照新旧世界书');
    assert.ok(f.focus('migration-open').className.includes('dwm-primary'));
    assert.equal(f.focus('rebound-rescan').textContent, '整本重新扫描…');
    assert.equal(f.find(n => n.tagName === 'BUTTON' && n.textContent === '只同步变化的条目'), undefined);
    f.focus('rebound-rescan').click(); await tick();
    assert.match(f.root.textContent, /重新扫描整个存档/);
    assert.equal(f.calls.length, 0, 'opening settings calls nothing');
    // A busy backend or an uninitialized save holds the comparison.
    const busy = fixture({ view: { activity: { id: 'x', kind: 'maintain', label: '后台整理' } } }); t.after(() => busy.panel.destroy());
    assert.equal(busy.focus('migration-open').disabled, true);
});

test('the comparison shows five counts, groups in the approved order and the suggested defaults', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    await f.open();
    assert.deepEqual(f.calls, [['preview']]);
    const box = f.dialog(), text = box.textContent;
    const cells = walk(box).filter(n => n.className.includes('dwm-migration-stat ')).map(n => n.textContent);
    assert.deepEqual(cells, ['1内容相同', '1有改动', '1新书新增', '2新书已删除', '2需要确认']);
    assert.ok(walk(box).find(n => n.className.includes('dwm-stat-warn')).textContent.endsWith('需要确认'));
    const groups = walk(box).filter(n => n.tagName === 'SUMMARY').map(n => n.textContent);
    assert.deepEqual(groups, ['需要确认：编号相同、标题不同（2）', '有改动（1）', '新书新增（1）', '新书已删除（2）', '内容相同（1）']);
    const opened = walk(box).filter(n => n.tagName === 'DETAILS' && n.open).map(n => n.children[0].textContent);
    assert.deepEqual(opened, ['需要确认：编号相同、标题不同（2）', '新书已删除（2）'], 'unsure and story-changed removals open; same stays folded');
    assert.match(text, /「旧标题」→「新标题」/);
    assert.match(text, /正文相似度 92%，默认按同一条处理，请核对/);
    assert.match(text, /正文相似度 12%，默认当作不同条目，请核对/);
    assert.match(text, /当作不同条目时，新条目按新增处理；旧条目剧情中改过，保留为独立资料/);
    assert.match(text, /剧情中改过，会与新原文合并；合并不了的标为“待决定”/);
    assert.match(text, /剧情中改过，默认保留为独立资料/);
    const pressed = key => walk(box).find(n => n.dataset.focus?.startsWith(`migrate-${key}-`) && n.attributes['aria-pressed'] === 'true').dataset.focus;
    assert.equal(pressed('source:old:4'), 'migrate-source:old:4-same');
    assert.equal(pressed('source:old:7'), 'migrate-source:old:7-different');
    assert.equal(pressed('source:old:3'), 'migrate-source:old:3-keep');
    assert.equal(pressed('source:old:5'), 'migrate-source:old:5-delete');
    // changed + unsure(same) = 2; added + unsure(different) = 2; removed delete = 1; kept = 被删 + 灯塔 (story-changed, taken as different).
    assert.match(text, /确认后：更新 2 条、新增 2 条、删除 1 条、保留 2 条。只有新增和正文有改动的条目会调用辅助模型（至多 4 条）/);
    assert.ok(f.has('migration-cancel') && f.has('migration-rescan') && f.has('migration-apply'));
});

test('choices update the summary and are passed to applyBookMigration with the plan id', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    await f.open();
    f.focus('migrate-source:old:4-different').click();
    f.focus('migrate-source:old:3-delete').click();
    assert.match(f.dialog().textContent, /确认后：更新 1 条、新增 3 条、删除 3 条、保留 1 条。/);
    assert.match(f.dialog().textContent, /当作不同条目时，新条目按新增处理，旧条目随之删除/);
    f.focus('migration-apply').click(); await tick(); await tick();
    assert.deepEqual(f.calls.at(-1), ['apply', { planId: 'migration-1', decisions: {
        'source:old:4': 'different', 'source:old:7': 'different', 'source:old:3': 'delete', 'source:old:5': 'delete' } }]);
    assert.equal(f.dialog(), undefined, 'the dialog closes once the migration starts');
});

test('cancel and the rescan alternative leave without calling apply', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    await f.open();
    f.focus('migration-cancel').click(); await tick();
    assert.equal(f.dialog(), undefined);
    await f.open();
    f.focus('migration-rescan').click(); await tick();
    assert.equal(f.dialog(), undefined);
    assert.match(f.root.textContent, /重新扫描整个存档/);
    assert.ok(!f.calls.some(c => c[0] === 'apply'));
});

test('the result notice reports rescanned, kept and removed entries and points held ones to 待决定', async t => {
    const f = fixture({ apply: { executed: true, held: ['source:旧港来信 v1.00:2'], scanned: 2, retained: 1, removed: 1 } }); t.after(() => f.panel.destroy());
    await f.open();
    f.focus('migration-apply').click(); await tick(); await tick();
    // The backend rebinds: the rebound clears and the held entry shows in the existing banner.
    f.view.sourceChanges = { held: [{ id: 'source:旧港来信 v1.00:2', title: '人物', choices: ['adopt-source', 'keep-current'] }], added: [], updated: [], removed: [], changed: false };
    f.rerender();
    const text = f.root.textContent;
    assert.match(text, /已迁移到《旧港来信 v1\.00》：重新扫描 2 条新增或有改动的条目，保留 1 条旧条目作为独立资料，删除 1 条。故事脉络、事件和物品均已保留。/);
    assert.match(text, /另有 1 条条目的剧情修改未能与新原文自动合并，暂按当前版本使用，请在下方提示中逐条选择处理方式。/);
    assert.match(text, /原书有 1 条更新无法自动合并，需要选择处理方式：人物/);
    assert.ok(!/主世界书已从/.test(text), 'the rebound banner is gone');
    f.focus('migration-result-dismiss').click(); await tick();
    assert.doesNotMatch(f.root.textContent, /故事脉络、事件和物品均已保留/);
    // Nothing to rescan and nothing held.
    const quiet = fixture({ apply: { executed: true, held: [], scanned: 0, retained: 0, removed: 0 } }); t.after(() => quiet.panel.destroy());
    await quiet.open(); quiet.focus('migration-apply').click(); await tick(); await tick();
    assert.match(quiet.root.textContent, /已迁移到《旧港来信 v1\.00》，没有需要重新扫描的条目。故事脉络、事件和物品均已保留。/);
    assert.doesNotMatch(quiet.root.textContent, /另有/);
});

test('migration progress shows in the state bar, the banner and the activity strip', async t => {
    const activity = { id: 'm', kind: 'migration', label: 'migration', phase: 'running', cancellable: true, startedAt: Date.now() };
    const f = fixture({ view: { activity, activities: [activity], progress: { stage: 'migration', done: 1, total: 3 } } }); t.after(() => f.panel.destroy());
    const state = f.find(n => n.className === 'dwm-statebar');
    assert.match(state.textContent, /正在迁移到新世界书 · 1 \/ 3/);
    assert.match(f.root.textContent, /正在迁移到新世界书 · 1 \/ 3。完成前旧记忆保持不变。/);
    assert.equal(f.focus('migration-open').disabled, true);
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const indicator = createActivityIndicator(doc, { timers: {} });
    indicator.render({ chatId: 'c', activity });
    assert.match(indicator.element.textContent, /鱼忆 · 正在迁移到新世界书/);
    indicator.destroy();
});

test('D10 follow-up: the five migration stages show by name with their own units, in the state bar, banner and activity strip', async t => {
    // Keys and units follow the backend: prepare/verify/save 0/1–1/1, classify in batches (0/0 when none), merge in entries.
    const cases = [
        [{ stage: 'migration', phase: 'prepare', done: 0, total: 1 }, '正在迁移到新世界书 · 第 1 步，共 5 步 · 读取并核对新世界书'],
        [{ stage: 'migration', phase: 'classify', done: 3, total: 7 }, '正在迁移到新世界书 · 第 2 步，共 5 步 · 分类新增或有改动的条目 3 / 7 批'],
        [{ stage: 'migration', phase: 'classify', done: 0, total: 0 }, '正在迁移到新世界书 · 第 2 步，共 5 步 · 没有需要分类的条目'],
        [{ stage: 'migration', phase: 'merge', done: 1, total: 4 }, '正在迁移到新世界书 · 第 3 步，共 5 步 · 合并剧情修改与新原文 1 / 4 条'],
        [{ stage: 'migration', phase: 'verify', done: 1, total: 1 }, '正在迁移到新世界书 · 第 4 步，共 5 步 · 保存前再次核对'],
        [{ stage: 'migration', phase: 'save', done: 0, total: 1 }, '正在迁移到新世界书 · 第 5 步，共 5 步 · 保存迁移结果'],
    ];
    for (const [progress, text] of cases) assert.equal(migrationProgressText(progress), text);
    // The backend's own activity label for the migration and for the read-only comparison.
    const activity = { id: 'm', kind: 'migration', label: '换书迁移', phase: 'running', cancellable: true, startedAt: Date.now() };
    const f = fixture({ view: { activity, activities: [activity], progress: { stage: 'migration', phase: 'merge', done: 1, total: 4 } } }); t.after(() => f.panel.destroy());
    assert.match(f.find(n => n.className === 'dwm-statebar').textContent, /正在迁移到新世界书 · 第 3 步，共 5 步 · 合并剧情修改与新原文 1 \/ 4 条/);
    assert.match(f.root.textContent, /合并剧情修改与新原文 1 \/ 4 条。完成前旧记忆保持不变。/);
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const indicator = createActivityIndicator(doc, { timers: {} });
    indicator.render({ chatId: 'c', activity, progress: { stage: 'migration', phase: 'classify', done: 3, total: 7 } });
    const strip = cls => walk(indicator.element).find(n => n.className === cls).textContent;
    assert.equal(strip('dwm-activity-label'), '鱼忆 · 正在迁移到新世界书 · 第 2 步，共 5 步');
    assert.equal(strip('dwm-activity-hint'), '分类新增或有改动的条目 3 / 7 批。');
    const bar = walk(indicator.element).find(n => n.className === 'dwm-activity-bar');
    assert.equal(bar.hidden, false); assert.equal(bar.attributes['aria-label'], '迁移进度'); assert.equal(bar.attributes['aria-valuenow'], String(Math.round((1 + 3 / 7) / 5 * 100)));
    const preview = { id: 'p', kind: 'migration-preview', label: '对照新旧世界书', phase: 'running', cancellable: true, startedAt: Date.now() };
    indicator.render({ chatId: 'c', activity: preview });
    assert.match(indicator.element.textContent, /鱼忆 · 正在对照新旧世界书/);
    assert.equal(bar.hidden, true);
    indicator.destroy();
});

test('D10 follow-up: the request summary names the migration classify and merge requests', async t => {
    const at = new Date().toISOString();
    const f = fixture({ view: { diagnostics: { pendingCount: 0, requests: [
        { task: 'migrationClassify', ok: true, at, durationMs: 1200, inputChars: 900, outputChars: 300 },
        { task: 'migrationMerge', ok: false, at, durationMs: 800, inputChars: 400, outputChars: 0 }] } } });
    t.after(() => f.panel.destroy());
    f.focus('tab-log').click(); await tick();
    f.focus('log-view-traces').click(); await tick();
    const names = walk(f.root).filter(n => n.className === 'dwm-request').map(n => n.children[0].children[0].textContent);
    assert.deepEqual(names, ['换书迁移 · 合并剧情', '换书迁移 · 分类条目']);
});

test('backend migration codes become formal sentences; the old memory is said to be untouched', async t => {
    const cases = [
        ['migration:busy', /有其他任务正在进行，或酒馆正在载入聊天、生成回复。请待其完成后再试。旧记忆保持不变。/],
        ['migration:unavailable', /当前无法对照新旧世界书：记忆尚未就绪、主世界书没有更换，或有其他任务正在进行。请稍后再试。旧记忆保持不变。/],
        ['migration:duplicate-uid', /新世界书中有编号重复的条目，无法逐条对照。/],
        ['migration:ambiguous-origin', /多个条目对应同一条旧条目/],
    ];
    for (const [code, expected] of cases) {
        const f = fixture({ preview: new Error(code) }); t.after(() => f.panel.destroy());
        f.focus('migration-open').click(); await tick(); await tick();
        assert.equal(f.dialog(), undefined);
        assert.match(f.find(n => n.className === 'dwm-error').textContent, expected);
    }
    const applyCases = [
        ['migration:stale', /对照之后，存档、聊天或世界书已有变化，或有其他任务正在进行，本次对照已失效。请重新对照新旧世界书。旧记忆保持不变。/],
        ['migration:source-changed', /对照之后，新世界书的内容已有变化，本次对照已失效。/],
        ['migration:connection-changed', /辅助模型的连接或请求设置已有变化，迁移未完成。/],
        ['migration:refused', /辅助模型拒绝扫描部分新增或有改动的条目，迁移未完成。/],
        ['migration:decision', /处理方式的选择无效/],
        ['migration:missing-baseline', /缺少部分条目的原书记录/],
        ['存档已切换，本次处理已作废', /聊天已切换，本次迁移已作废。旧记忆保持不变。/],
        ['disk', /迁移未完成，旧记忆保持不变。\ndisk/],
    ];
    for (const [message, expected] of applyCases) {
        const f = fixture({ apply: new Error(message) }); t.after(() => f.panel.destroy());
        await f.open(); f.focus('migration-apply').click(); await tick(); await tick();
        assert.match(f.find(n => n.className === 'dwm-error').textContent, expected, message);
        assert.doesNotMatch(f.root.textContent, /已迁移到/);
    }
    // A stop is not an error.
    const stopped = fixture({ apply: Object.assign(new Error('aborted'), { dwmCancelled: true }) }); t.after(() => stopped.panel.destroy());
    await stopped.open(); stopped.focus('migration-apply').click(); await tick(); await tick();
    assert.equal(stopped.find(n => n.className === 'dwm-error'), undefined);
});

test('a comparison made stale by another book change or chat switch asks for a new one', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    await f.open();
    f.view.sourceChanges = { ...REBOUND, currentBook: '旧港来信 v1.10' }; f.rerender();
    assert.match(f.dialog().textContent, /对照之后，世界书或聊天已有变化，这次对照已失效。请重新对照。/);
    assert.ok(!f.has('migration-apply'));
    assert.equal(f.focus('migrate-source:old:4-different').disabled, true);
    f.focus('migration-reopen').click(); await tick(); await tick();
    assert.equal(f.calls.filter(c => c[0] === 'preview').length, 2);
});

test('超级懒人模式 explains where the comparison is and offers the switch to 高级模式', async t => {
    const lazy = { enabled: true, status: { state: 'needs-attention' }, recent: [], attention: { reason: 'source-rebound', rebound: true, previousBook: '旧港来信 v0.85', currentBook: '旧港来信 v1.00' } };
    const f = fixture({ view: { lazy, settings: { ...DEFAULT_SETTINGS, lazyMode: true } }, controller: { setLazyMode: async value => { f.calls.push(['lazy', value]); f.view.lazy = null; f.view.settings = { ...DEFAULT_SETTINGS }; return { executed: true }; } } });
    t.after(() => f.panel.destroy());
    assert.match(f.root.textContent, /请切换到高级模式，点“资料”页顶部提示中的“对照新旧世界书”，确认后只同步有变化的条目，已有的剧情记忆保留。/);
    assert.ok(!f.has('migration-open'), 'the comparison itself stays in 高级模式');
    f.focus('lazy-to-manual-card').click(); await tick();
    f.button('确认').click(); await tick(); await tick();
    assert.deepEqual(f.calls.at(-1), ['lazy', false]);
    assert.equal(f.focus('migration-open').textContent, '对照新旧世界书');
    // Without the D10 backend the card keeps the rescan instructions.
    const older = fixture({ view: { lazy, settings: { ...DEFAULT_SETTINGS, lazyMode: true } }, controller: { previewBookMigration: undefined, applyBookMigration: undefined } });
    t.after(() => older.panel.destroy());
    assert.match(older.root.textContent, /在“设置 → 高级”中点“重新扫描整个存档”/);
});

test('对话修改 after a rebound points to the comparison instead of a rescan only', async t => {
    const f = fixture(); t.after(() => f.panel.destroy());
    f.focus('tab-chat').click(); await tick();
    assert.equal(f.focus('chat-input').disabled, true);
    assert.match(f.root.textContent, /主世界书已更换。请先点上方提示中的“对照新旧世界书”完成同步，或备份后整本重新扫描，再使用对话修改。/);
    assert.ok(f.has('migration-open'), 'the banner stays above the dialog page');
});

test('D10 follow-up: migration:busy on 确认同步 reopens the same comparison with the choices kept; a retry applies it', async t => {
    let busy = true;
    const f = fixture({ controller: { applyBookMigration: async request => { f.calls.push(['apply', request]); if (busy) throw new Error('migration:busy'); return { executed: true, held: [], scanned: 1, retained: 0, removed: 0 }; } } });
    t.after(() => f.panel.destroy());
    await f.open();
    f.focus('migrate-source:old:4-different').click();
    f.focus('migration-apply').click(); await tick(); await tick();
    assert.ok(f.dialog(), 'the comparison stays open');
    assert.match(f.dialog().textContent, /有其他任务正在进行，或酒馆正在载入聊天、生成回复，迁移尚未开始。本次对照仍然有效，所选的处理方式已保留；请待其完成后再点“确认同步”。旧记忆保持不变。/);
    assert.equal(f.find(n => n.dataset.focus?.startsWith('migrate-source:old:4-') && n.attributes['aria-pressed'] === 'true').dataset.focus, 'migrate-source:old:4-different');
    assert.equal(f.find(n => n.className === 'dwm-error'), undefined, 'not reported as a failure');
    assert.equal(f.calls.filter(c => c[0] === 'preview').length, 1, 'no second comparison is needed');
    busy = false;
    f.focus('migration-apply').click(); await tick(); await tick();
    assert.equal(f.calls.at(-1)[1].decisions['source:old:4'], 'different');
    assert.equal(f.dialog(), undefined);
    assert.match(f.root.textContent, /已迁移到《旧港来信 v1\.00》/);
    // A fresh comparison clears the earlier busy note.
    await f.open();
    assert.doesNotMatch(f.dialog().textContent, /迁移尚未开始/);
});

test('e6c816f: a renamed primary book with identical rows still shows both ways out in 发送前预览', async t => {
    // The real backend: same rows under a new name is still a rebound, so the preview names the comparison and the rescan.
    const books = { old: [{ uid: 1, comment: '林舟', content: '人物设定' }] };
    const live = { chatId: 'renamed', bookName: 'old', templateEnabled: true, generating: false, messages: [{ key: 'm1', role: 'assistant', content: '合成开场', hidden: false }] };
    let disk = null;
    const calls = [];
    const host = { snapshot: () => structuredClone(live), clearPlan() {}, applyWindow: async () => {},
        listWorldbooks: async () => Object.keys(books).map(name => ({ name, primary: name === live.bookName })),
        loadWorldbook: async (name = live.bookName) => { if (!books[name]) throw Error('missing book'); return structuredClone(books[name]); },
        storage: { read: async () => structuredClone(disk), write: async (_, value) => { disk = structuredClone(value); } } };
    const c = new Controller(host, { settings: { lazyMode: false }, lazyClock: { setTimer: () => 1, clearTimer() {} }, model: { complete: async request => {
        calls.push(request);
        return request.purpose === 'initialize' ? { strategy: '', entries: request.input.entries.map(e => ({ id: e.id, kind: 'npc', segments: [{ id: 'body', writable: true }] })) } : { operations: [] };
    } } });
    await c.start(); await c.initialize(); calls.length = 0;
    books.new = structuredClone(books.old); live.bookName = 'new'; await c.chatChanged();
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const preview = createPromptPreview(doc, c); preview.setContext('renamed'); t.after(() => preview.destroy());
    walk(preview.element).find(n => n.tagName === 'BUTTON' && n.textContent === '刷新预览').click();
    for (let i = 0; i < 20; i++) await tick();
    const text = preview.element.textContent;
    assert.match(text, /主世界书已更换。可在“资料”中对照新旧世界书并迁移，或先导出聊天备份，再在“设置 → 高级”中重新扫描整个存档。完成前保留旧资料。/);
    assert.doesNotMatch(text, /预览未完成/);
    assert.deepEqual(calls, [], 'the preview makes no model call');
    // The 资料 banner offers the same two actions.
    const f = fixture({ view: { sourceChanges: { ...REBOUND, previousBook: 'old', currentBook: 'new' } } }); t.after(() => f.panel.destroy());
    assert.equal(f.focus('migration-open').textContent, '对照新旧世界书');
    assert.equal(f.focus('rebound-rescan').textContent, '整本重新扫描…');
});
