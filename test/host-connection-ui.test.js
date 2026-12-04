import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPanel } from '../src/ui/panel.js';
import { Controller } from '../src/runtime/controller.js';
import { createHostConnections } from '../src/adapters/host-connections.js';
import { DEFAULT_SETTINGS } from '../src/core/state.js';

// Minimal DOM contract fixture, as in memory-dialog-ui.test.js.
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
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

function mount(controller) {
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const root = new Node('main', doc), panel = mountPanel(root, controller);
    const find = predicate => walk(root).find(predicate);
    const button = label => { const node = find(n => n.tagName === 'BUTTON' && n.textContent === label); assert.ok(node, `missing ${label}`); return node; };
    const picker = () => find(n => n.dataset.focus === 'connection-choice');
    const options = () => picker().children.map(o => [o.value, o.textContent, Boolean(o.disabled)]);
    const choose = async value => { picker().value = value; picker().fire('change'); await settle(); };
    const openModel = async () => { button('设置').click(); button('辅助模型').click(); await settle(); };
    return { root, panel, find, button, picker, options, choose, openModel, text: () => root.textContent };
}

// The real D42 adapter over a synthetic SillyTavern connection manager; no request is ever sent.
function hostFixture() {
    const profiles = [
        { id: 'a', name: '辅助甲', api: 'custom', model: 'model-a', 'api-url': 'https://aux.invalid/v1', 'secret-id': 'secret-id-a' },
        { id: 'b', name: '缺模型', api: 'custom', model: '', 'api-url': 'https://aux.invalid/v1' },
        { id: 'c', name: '官方乙', api: 'deepseek', model: 'model-c' },
    ];
    const context = { extensionSettings: {}, ChatCompletionService: { createRequestData: v => v }, getRequestHeaders: () => ({}) };
    const service = { getSupportedProfiles: () => profiles, validateProfile: p => ({ selected: 'openai', source: p.api }) };
    const api = createHostConnections({ service, context: () => context, script: {}, fetchImpl: async () => { throw new Error('no request in UI tests'); } });
    const at = { chatId: null, messages: [] };
    const host = { hostConnections: api, snapshot: () => at, rawGenerate: async () => '{}', clearPlan() {}, applyWindow: async () => {} };
    return { profiles, context, host };
}
// Mirrors main.js: the route under one key, the confirmed display receipt (D42 follow-up) under another.
const memoryStore = (initial = null, receipt = null) => { let saved = initial, display = receipt; return { load: () => saved, save: value => { saved = structuredClone(value); },
    loadHostDisplay: () => display, saveHostDisplay: value => { display = structuredClone(value); }, loadProfiles: () => null, saveProfiles() {},
    get saved() { return saved; }, get display() { return display; } }; };

test('D42: saved SillyTavern connections are listed after 沿用酒馆连接, unusable ones disabled with their reason', async t => {
    const f = hostFixture(), c = new Controller(f.host, { connectionStore: memoryStore() });
    const ui = mount(c); t.after(() => ui.panel.destroy());
    await ui.openModel();
    const rows = c.view().hostConnections.profiles, a = rows.find(r => r.id === 'a'), cc = rows.find(r => r.id === 'c');
    assert.deepEqual(ui.options(), [['raw', '沿用酒馆连接', false], [`host:${a.profileId}`, '酒馆连接：辅助甲', false], ['host-unavailable:b', '酒馆连接：缺模型（不可用）', true],
        [`host:${cc.profileId}`, '酒馆连接：官方乙', false], ['new', '＋ 新建单独接口…', false]]);
    assert.match(ui.text(), /有 1 套酒馆连接无法使用缺模型：这套连接没有指定模型。请在酒馆的连接管理中选择模型并保存。/);
    assert.match(ui.text(), /希望鱼忆固定使用另一套连接时，可在酒馆的连接管理中保存后在此选择/);
});

test('D42: choosing one pins it; the summary names provider, model and address, and says the key stays in SillyTavern', async t => {
    const f = hostFixture(), store = memoryStore(), c = new Controller(f.host, { connectionStore: store });
    const ui = mount(c); t.after(() => ui.panel.destroy());
    await ui.openModel();
    const a = c.view().hostConnections.profiles.find(r => r.id === 'a');
    await ui.choose(`host:${a.profileId}`);
    assert.deepEqual(store.saved, { mode: 'host-profile', profileId: a.profileId });
    assert.equal(ui.picker().value, `host:${a.profileId}`);
    assert.match(ui.text(), /正在使用：酒馆连接：辅助甲/);
    assert.match(ui.text(), /名称辅助甲服务商自定义（OpenAI 兼容）模型model-a地址https:\/\/aux\.invalid\/v1鱼忆固定使用/, 'the backend\'s display address');
    assert.match(ui.text(), /鱼忆固定使用这套连接，不随正文切换连接而改变。请求经酒馆后台发出，密钥保留在酒馆中，鱼忆不读取也不保存。/);
    assert.match(ui.text(), /如需修改地址、模型或密钥，请在酒馆的连接管理中编辑这套连接。/);
    assert.doesNotMatch(ui.text(), /secret-id-a/, 'the key reference is never shown');
    assert.ok(!ui.find(n => n.dataset.focus === '接口地址'), 'no endpoint form for a saved SillyTavern connection');
});

test('D42: a connection changed in SillyTavern pauses until confirmed; old → new comes from the backend comparison', async t => {
    const f = hostFixture(), store = memoryStore(), c = new Controller(f.host, { connectionStore: store });
    const ui = mount(c); t.after(() => ui.panel.destroy());
    await ui.openModel();
    const before = c.view().hostConnections.profiles.find(r => r.id === 'a');
    await ui.choose(`host:${before.profileId}`);
    f.profiles[0].model = 'model-a2'; f.profiles[0]['api-url'] = 'https://other.invalid/tenant-7/v1?key=abc#frag';
    await c.refreshHostConnections(); await settle();
    assert.equal(c.view().hostConnections.selected.reason, 'changed');
    assert.match(ui.text(), /酒馆连接“辅助甲”的设置已在酒馆中修改：模型由 model-a 改为 model-a2；地址由 https:\/\/aux\.invalid\/v1 改为 https:\/\/other\.invalid\/…\/v1。确认前，鱼忆暂停使用这套连接。/);
    assert.doesNotMatch(ui.text(), /tenant-7|key=abc|#frag|secret-id-a/, 'unknown path segments, query, fragment and key references stay hidden');
    assert.equal(ui.picker().value, `host:${before.profileId}`, 'the selection stays on the paused connection');
    assert.ok(ui.options().some(([value, label]) => value === `host:${before.profileId}` && label === '酒馆连接：辅助甲（设置已变化，待确认）'));
    assert.match(ui.text(), /正在使用：酒馆连接：辅助甲（已暂停）/);

    // After a reload the comparison still knows the confirmed values: no page-local memory is needed.
    const reloaded = new Controller(f.host, { connectionStore: memoryStore(store.saved, store.display) });
    await reloaded.start();
    const fresh = mount(reloaded); t.after(() => fresh.panel.destroy());
    await fresh.openModel();
    assert.match(fresh.text(), /酒馆连接“辅助甲”的设置已在酒馆中修改：模型由 model-a 改为 model-a2；地址由 https:\/\/aux\.invalid\/v1 改为 https:\/\/other\.invalid\/…\/v1。/);
    assert.doesNotMatch(fresh.text(), /修改前的设置无法读取/);
    const confirmed = [];
    const confirm = reloaded.confirmHostConnectionChange.bind(reloaded);
    reloaded.confirmHostConnectionChange = request => { confirmed.push(request); return confirm(request); };
    fresh.button('确认继续使用').click(); await settle();
    const after = reloaded.view().hostConnections.profiles.find(r => r.id === 'a');
    assert.deepEqual(confirmed, [{ selectedId: before.profileId, profileId: after.profileId }], 'the backend confirm path with its confirmProfileId');
    assert.equal(reloaded.view().hostConnections.selectedId, after.profileId);
    assert.doesNotMatch(fresh.text(), /确认继续使用/);
    assert.match(fresh.text(), /模型model-a2地址https:\/\/other\.invalid\/…\/v1/);
});

test('D42: only a key or proxy changed — the page says the shown values are equal; no receipt says it cannot read them', async t => {
    const f = hostFixture(), store = memoryStore(), c = new Controller(f.host, { connectionStore: store });
    const ui = mount(c); t.after(() => ui.panel.destroy());
    await ui.openModel();
    const a = c.view().hostConnections.profiles.find(r => r.id === 'a');
    await ui.choose(`host:${a.profileId}`);
    f.profiles[0]['secret-id'] = 'secret-id-a2';
    await c.refreshHostConnections(); await settle();
    assert.deepEqual(c.view().hostConnections.comparison.changedFields, []);
    assert.match(ui.text(), /酒馆连接“辅助甲”的设置已在酒馆中修改。确认前，鱼忆暂停使用这套连接。名称、服务商、模型和地址均未变化，其余设置（例如密钥或反向代理）已有修改。/);
    assert.equal(ui.button('确认继续使用').disabled, false);

    // A selection saved before the receipt existed, whose profile was changed before the upgrade: before is null.
    const legacy = new Controller(f.host, { connectionStore: memoryStore({ mode: 'host-profile', profileId: a.profileId }) });
    await legacy.start();
    const old = mount(legacy); t.after(() => old.panel.destroy());
    await old.openModel();
    assert.equal(legacy.view().hostConnections.comparison.before, null);
    assert.match(old.text(), /酒馆连接“辅助甲”的设置已在酒馆中修改。确认前，鱼忆暂停使用这套连接。修改前的设置无法读取，请核对下方的当前设置后再确认。/);
    assert.ok(old.button('确认继续使用'));
});

test('D42: a stale confirm click and an older backend without comparison', async t => {
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const row = { id: 'a', profileId: 'a~2', name: '辅助甲', provider: 'custom', model: 'model-a2', destinationHost: 'other.invalid', available: true };
    const host = { available: true, profiles: [row], selectedId: 'a~1', selected: { available: false, reason: 'changed' },
        comparison: { before: { name: '辅助甲', provider: 'custom', model: 'model-a', destinationHost: 'aux.invalid', address: 'https://aux.invalid/v1' },
            after: { name: '辅助甲', provider: 'custom', model: 'model-a2', destinationHost: 'other.invalid', address: 'https://other.invalid/v1' },
            reason: 'changed', changedFields: ['model', 'destinationHost', 'address'], confirmProfileId: 'a~2' } };
    const view = { chatId: null, enabled: true, status: '', settings: { ...DEFAULT_SETTINGS }, activity: null, activities: [], save: null, readiness: {}, diagnostics: { pendingCount: 0 },
        presetApplication: { entries: [] }, sourceChanges: { held: [], added: [], updated: [], removed: [] }, connectionMode: 'host-profile', connectionProfiles: [], hostConnections: host };
    const calls = [];
    const controller = { view: () => view, subscribe: () => () => {}, refreshHostConnections: async () => ({}),
        confirmHostConnectionChange: async request => { calls.push(request); throw new Error('host-profile:changed'); } };
    const root = new Node('main', doc), panel = mountPanel(root, controller); t.after(() => panel.destroy());
    const find = predicate => walk(root).find(predicate), button = label => find(n => n.tagName === 'BUTTON' && n.textContent === label);
    button('设置').click(); button('辅助模型').click(); await settle();
    assert.match(root.textContent, /模型由 model-a 改为 model-a2；地址由 https:\/\/aux\.invalid\/v1 改为 https:\/\/other\.invalid\/v1/);
    button('确认继续使用').click(); await settle();
    assert.deepEqual(calls, [{ selectedId: 'a~1', profileId: 'a~2' }]);
    assert.match(root.textContent, /这套连接在确认前又有变化，或已改选其他连接。请核对最新设置后重新确认。/);
    assert.doesNotMatch(root.textContent, /host-profile:changed/);

    // Without `comparison` (an older backend) the page falls back to the values it saw itself.
    const legacyHost = { available: true, profiles: [{ ...row, profileId: 'a~1', model: 'model-a', destinationHost: 'aux.invalid' }], selectedId: 'a~1', selected: null };
    const legacyView = { ...view, hostConnections: legacyHost }, updates = [];
    const legacy = { view: () => legacyView, subscribe: fn => { legacy.fn = fn; return () => {}; }, refreshHostConnections: async () => ({}),
        updateConnection: async request => { updates.push(request); return { executed: true }; } };
    const root2 = new Node('main', doc), panel2 = mountPanel(root2, legacy); t.after(() => panel2.destroy());
    const find2 = predicate => walk(root2).find(predicate), button2 = label => find2(n => n.tagName === 'BUTTON' && n.textContent === label);
    button2('设置').click(); button2('辅助模型').click(); await settle();
    legacyView.hostConnections = { available: true, profiles: [row], selectedId: 'a~1', selected: { available: false, reason: 'changed' } }; legacy.fn(); await settle();
    assert.match(root2.textContent, /模型由 model-a 改为 model-a2；地址由 aux\.invalid 改为 other\.invalid/);
    button2('确认继续使用').click(); await settle();
    assert.deepEqual(updates, [{ mode: 'host-profile', profileId: 'a~2' }]);
});

test('D42: a deleted connection pauses with （不可用） and keeps its original name after a reload; an unsupported host lists none', async t => {
    const f = hostFixture(), store = memoryStore(), c = new Controller(f.host, { connectionStore: store });
    const ui = mount(c); t.after(() => ui.panel.destroy());
    await ui.openModel();
    const a = c.view().hostConnections.profiles.find(r => r.id === 'a');
    await ui.choose(`host:${a.profileId}`);
    f.profiles.splice(0, 1);
    await c.refreshHostConnections(); await settle();
    assert.equal(c.view().hostConnections.selected.reason, 'deleted');
    assert.match(ui.text(), /所选的酒馆连接“辅助甲”已在酒馆中删除。鱼忆的辅助任务已暂停，请重新选择连接。/);
    assert.deepEqual(ui.options()[1], [`host:${a.profileId}`, '酒馆连接：辅助甲（不可用）', false]);
    // After a reload the list no longer has the profile; its original name comes from the backend's receipt.
    const reloaded = new Controller(f.host, { connectionStore: memoryStore(store.saved, store.display) });
    await reloaded.start();
    assert.equal(reloaded.view().hostConnections.comparison.reason, 'deleted');
    const fresh = mount(reloaded); t.after(() => fresh.panel.destroy());
    await fresh.openModel();
    assert.match(fresh.text(), /所选的酒馆连接“辅助甲”已在酒馆中删除。鱼忆的辅助任务已暂停，请重新选择连接。/);
    assert.match(fresh.text(), /正在使用：酒馆连接：辅助甲（已暂停）/);
    assert.ok(fresh.options().some(([value, label]) => value === `host:${a.profileId}` && label === '酒馆连接：辅助甲（不可用）'));
    assert.ok(!fresh.find(n => n.tagName === 'BUTTON' && n.textContent === '确认继续使用'), 'a deleted connection has nothing to confirm');
    await ui.choose('raw');
    assert.equal(c.connectionMode, 'raw');

    const bare = new Controller({ snapshot: () => ({ chatId: null, messages: [] }), rawGenerate: async () => '{}' }, { connectionStore: memoryStore() });
    const none = mount(bare); t.after(() => none.panel.destroy());
    await none.openModel();
    assert.deepEqual(none.options().map(o => o[0]), ['raw', 'new']);
    assert.match(none.text(), /当前酒馆版本未提供连接管理功能，无法使用酒馆里保存的连接。/);
    f.context.extensionSettings.disabledExtensions = ['connection-manager'];
    await c.refreshHostConnections(); await settle();
    assert.match(ui.text(), /酒馆的“连接管理”扩展已停用/);
});

test('D42: host-profile failures read as formal Chinese in the task error, the selection and an action error', async t => {
    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const root = new Node('main', doc);
    const view = { chatId: 'c', enabled: true, status: '辅助任务未完成', settings: { ...DEFAULT_SETTINGS }, sourceBook: 'main', activity: null, activities: [],
        save: { id: 's', revision: 1, initialized: true, processedCount: 1, data: { entries: {} }, audit: [] }, readiness: { chat: true, book: true, template: true, single: true },
        diagnostics: { pendingCount: 0 }, presetApplication: { entries: [] }, sourceChanges: { held: [], added: [], updated: [], removed: [] },
        error: 'host-profile:changed', errorInfo: { kind: 'host-profile', reason: 'changed' }, connectionMode: 'host-profile', connectionProfiles: [],
        hostConnections: { available: true, profiles: [], selectedId: 'x~1', selected: { available: false, reason: 'header-origin-changed' } } };
    const controller = { view: () => view, subscribe: () => () => {}, refreshHostConnections: async () => ({}),
        updateConnection: async () => { throw new Error('host-profile:busy'); } };
    const panel = mountPanel(root, controller); t.after(() => panel.destroy());
    assert.match(root.textContent, /所选的酒馆连接已在酒馆中修改（服务商、模型、地址或密钥有变化），辅助任务已暂停。请在“设置 → 辅助模型”中核对后确认继续使用。/);
    const find = predicate => walk(root).find(predicate);
    find(n => n.tagName === 'BUTTON' && n.textContent === '设置').click(); find(n => n.tagName === 'BUTTON' && n.textContent === '辅助模型').click();
    assert.match(root.textContent, /暂时无法使用，鱼忆的辅助任务已暂停。这套连接所用预设中的自定义请求头属于另一个接口地址。/);
    const picker = find(n => n.dataset.focus === 'connection-choice');
    picker.value = 'raw'; picker.fire('change'); await settle();
    assert.match(root.textContent, /有任务正在进行，请待其完成或停止后再切换连接。/);
    assert.doesNotMatch(root.textContent, /host-profile:busy/);
});

test('D42: in 超级懒人模式 a connection failure names the saved SillyTavern connection and where it is edited', async () => {
    const { lazyAttention } = await import('../src/ui/lazy-copy.js');
    const card = lazyAttention({ reason: 'connection', attempts: 2, at: new Date().toISOString() }, { connectionMode: 'host-profile' });
    assert.match(card.body[0], /^当前使用酒馆里保存的连接。/);
    assert.match(card.fine, /连接本身需在酒馆的连接管理中修改/);
    assert.match(lazyAttention({ reason: 'connection' }, { connectionMode: 'raw' }).body[0], /^当前使用酒馆的连接。/);
});

test('D42: 超级懒人模式 shows lazy.connectionIssue — confirm for a changed connection, an instruction otherwise', async t => {
    // The real controller's issue for a changed profile feeds the same copy.
    const f = hostFixture(), real = new Controller(f.host, { connectionStore: memoryStore() });
    await real.refreshHostConnections();
    const a = real.view().hostConnections.profiles.find(r => r.id === 'a');
    await real.updateConnection({ mode: 'host-profile', profileId: a.profileId });
    f.profiles[0].model = 'model-a2';
    await real.refreshHostConnections();
    const issue = real.view().lazy.connectionIssue;
    assert.equal(issue.reason, 'host-profile'); assert.equal(issue.profileReason, 'changed'); assert.ok(issue.comparison.confirmProfileId);
    assert.deepEqual(real.view().lazy.attention, issue);

    const doc = { createElement(tag) { return new Node(tag, this); }, defaultView: {} };
    const calls = [], listeners = new Set();
    const lazy = { enabled: true, status: { state: 'needs-attention' }, recent: [], connectionIssue: issue, attention: issue, retry: null };
    const view = { chatId: 'c', enabled: true, status: '', settings: { ...DEFAULT_SETTINGS, lazyMode: true }, activity: null, activities: [], lazy, connectionMode: 'host-profile',
        save: { id: 's', revision: 1, initialized: true, processedCount: 1, data: { entries: {} }, audit: [] }, readiness: { chat: true, book: true, template: true, single: true },
        diagnostics: { pendingCount: 0 }, presetApplication: { entries: [] }, sourceChanges: { held: [], added: [], updated: [], removed: [] }, connectionProfiles: [],
        hostConnections: real.view().hostConnections };
    const controller = { view: () => view, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, refreshHostConnections: async () => ({}), setLazyMode: async () => ({ executed: true }),
        confirmHostConnectionChange: async request => { calls.push(request); return { executed: true }; } };
    const root = new Node('main', doc), panel = mountPanel(root, controller); t.after(() => panel.destroy());
    const find = predicate => walk(root).find(predicate);
    assert.match(root.textContent, /需要处理酒馆连接的设置已修改/);
    assert.match(root.textContent, /鱼忆所用的酒馆连接“辅助甲”已在酒馆中修改：模型由 model-a 改为 model-a2。确认之前，自动处理暂停，期间按原世界书发送，剧情不受影响。/);
    assert.match(root.textContent, /核对无误后，请点击“确认继续使用”。/);
    const confirm = find(n => n.dataset.focus === 'lazy-host-confirm');
    assert.equal(confirm.textContent, '确认继续使用');
    confirm.click(); await settle();
    assert.deepEqual(calls, [{ selectedId: a.profileId, profileId: issue.comparison.confirmProfileId }]);

    // Deleted: no confirm, the original name and where to choose another connection.
    const deleted = { reason: 'host-profile', profileReason: 'deleted', comparison: { before: issue.comparison.before, after: null, reason: 'deleted', changedFields: [], confirmProfileId: null } };
    view.lazy = { ...lazy, connectionIssue: deleted, attention: deleted }; listeners.forEach(fn => fn());
    assert.match(root.textContent, /鱼忆所用的酒馆连接“辅助甲”已在酒馆中删除，自动处理已暂停，期间按原世界书发送，剧情不受影响。请切换到高级模式，在“设置 → 辅助模型”中重新选择连接。/);
    assert.ok(!find(n => n.dataset.focus === 'lazy-host-confirm'));
    assert.ok(find(n => n.dataset.focus === 'lazy-to-manual-card'));
    // Another reason uses the same formal sentence as the settings page.
    const disabled = { reason: 'host-profile', profileReason: 'manager-disabled', comparison: { before: issue.comparison.before, after: null, reason: 'manager-disabled', changedFields: [], confirmProfileId: null } };
    view.lazy = { ...lazy, connectionIssue: disabled, attention: disabled }; listeners.forEach(fn => fn());
    assert.match(root.textContent, /酒馆连接“辅助甲”暂时无法使用，自动处理已暂停.*酒馆的“连接管理”扩展已停用。/);
    // Behind a 换书 attention the connection issue still gets its own card.
    view.lazy = { ...lazy, connectionIssue: issue, attention: { reason: 'source-rebound', rebound: true, previousBook: '甲', currentBook: '乙' } }; listeners.forEach(fn => fn());
    assert.match(root.textContent, /主世界书已更换/);
    assert.ok(find(n => n.dataset.focus === 'lazy-host-confirm'));
    const { lazyRetryNote } = await import('../src/ui/lazy-copy.js');
    assert.equal(lazyRetryNote({ state: 'blocked', reason: 'host-profile', profileReason: 'changed' }).text, '所选的酒馆连接暂时无法使用，请先按上方提示处理连接，再重试。');
});
