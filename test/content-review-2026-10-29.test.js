// FM-040/041, 2026-10-29: the auxiliary provider's content review refused one
// book-scan batch, the whole initialization failed, and every retry resent it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Controller } from '../src/runtime/controller.js';
import { assertCompleteModelResponse, blockedResponse, modelApiError } from '../src/agents/client.js';
import { DEFERRED } from '../src/agents/prescan.js';
import { sourceBookChanges } from '../src/core/source-book.js';

const msg = (key, role = 'assistant', content = `${role} ${key}`) => ({ key, role, content, hidden: false, hiddenBy: null });
const classify = input => ({ strategy: 's', entries: input.entries.map(entry => ({ id: entry.id, kind: 'fact', intro: `简介${entry.title}`, retrieveWhen: '相关时',
    segments: [{ id: 'body', writable: true }] })) });
function fixture({ book, refuse, settings = {} }) {
    const state = { chatId: 'c', bookName: 'main', templateEnabled: true, generating: false, messages: [msg('m0')] };
    const db = new Map(), calls = [];
    const host = { snapshot: () => structuredClone(state), generationSnapshot: () => structuredClone(state), loadWorldbook: async () => structuredClone(book),
        storage: { read: async id => structuredClone(db.get(id) ?? null), write: async (id, v) => db.set(id, structuredClone(v)) },
        clearPlan() {}, setPlan() {}, applyWindow: async () => {} };
    const model = { complete: async request => {
        const titles = (request.input.entries ?? []).map(entry => entry.title);
        calls.push({ purpose: request.purpose, titles });
        if (request.purpose === 'initialize') {
            if (refuse.current(titles)) throw blockedResponse('PROHIBITED_CONTENT');
            return classify(request.input);
        }
        return request.purpose === 'select' ? { ids: [] } : { operations: [] };
    } };
    const controller = new Controller(host, { model, settings: { enabled: true, maintenanceEvery: 1, ...settings } });
    return { calls, controller, book };
}
const refusing = predicate => ({ current: predicate });
const titles = n => Array.from({ length: n }, (_, i) => `条目${i}`);
const byTitle = (c, title) => Object.values(c.store.state.data.entries).find(e => e.title === title);

test('a refusal is reported as the provider review, with only its reason code', () => {
    // Response shape from a player problem export (an OpenAI-compatible Gemini proxy through ST).
    const payload = { choices: [{ index: 0, message: { role: 'assistant', content: 'blockReason: PROHIBITED_CONTENT\nblockReasonMessage: The prompt could not be submitted.' }, finish_reason: 'content_filter' }],
        usage: { prompt_tokens: 13919, completion_tokens: 0 } };
    assert.throws(() => assertCompleteModelResponse(payload), error => {
        assert.equal(error.dwmBlocked, true); assert.equal(error.blockReason, 'PROHIBITED_CONTENT');
        assert.match(error.message, /服务方拦下了这次请求（内容审核：PROHIBITED_CONTENT）/);
        assert.match(error.message, /设置 → 辅助模型/);
        assert.doesNotMatch(error.message, /could not be submitted/, 'the provider text is not repeated');
        return true;
    });
    for (const shape of [{ candidates: [{ finishReason: 'SAFETY' }] }, { promptFeedback: { blockReason: 'OTHER' } }, { stop_reason: 'refusal' }]) {
        assert.throws(() => assertCompleteModelResponse(shape), error => error.dwmBlocked === true);
    }
    const gateway = modelApiError({ error: { message: 'Google AI Studio API returned no candidate\nPrompt was blocked due to : PROHIBITED_CONTENT' } });
    assert.equal(gateway.dwmBlocked, true); assert.equal(gateway.blockReason, 'PROHIBITED_CONTENT');
    assert.equal(blockedResponse('<b>x</b>').blockReason, undefined, 'free text is never shown as a reason');
    assert.doesNotThrow(() => assertCompleteModelResponse({ choices: [{ finish_reason: 'stop' }] }));
});

for (const lazyMode of [false, true]) test(`D40: refusing one scan batch preserves its originals and completes later batches (lazy=${lazyMode})`, async () => {
    const book = titles(26).map((comment, uid) => ({ uid, comment, content: comment, constant: uid === 0 }));
    let refusingNow = true;
    const f = fixture({book, settings:{lazyMode}, refuse:refusing(names => {
        if (refusingNow && names.includes('条目5')) throw Object.assign(new Error('synthetic refusal'), {dwmResponseKind:'declined'});
        return false;
    })});
    const c = f.controller;
    await c.start();
    if (lazyMode) await c.readinessChanged(); else await c.initialize();
    assert.equal(c.store.state.initialized,true);
    assert.deepEqual(f.calls.filter(x=>x.purpose==='initialize').map(x=>x.titles.length),[24,2]);
    assert.equal(c.view().refusedScanEntries.length,24);
    assert.equal(byTitle(c,'条目24').status,'confirmed');
    assert.ok(byTitle(c,'条目0').scanBlocked);
    assert.equal(byTitle(c,'条目0').source.metadata.constant,true);
    if (lazyMode) await c.readinessChanged();
    const start=f.calls.length, snapshot=c.store.state.revision;
    const refused=await c.rescanRefusedEntries();
    assert.equal(refused.refused.length,24);assert.equal(refused.scanned.length,0);
    assert.equal(c.store.state.revision,snapshot);
    assert.deepEqual(f.calls.slice(start).map(x=>x.titles.length),[24]);
    refusingNow=false;
    const recovered=await c.rescanRefusedEntries();
    assert.equal(recovered.scanned.length,24);assert.deepEqual(recovered.refused,[]);
    assert.deepEqual(c.view().refusedScanEntries,[]);
    assert.equal(byTitle(c,'条目0').constant,true);assert.equal(byTitle(c,'条目0').tier,undefined);
    assert.equal(byTitle(c,'条目0').enabled,true);assert.equal(byTitle(c,'条目1').constant,false);
    if (lazyMode) await c.setLazyMode(false);
});

test('a provider content-filter response skips the entire original batch in one call', async () => {
    const book = titles(24).map((comment, uid) => ({ uid, comment, content: comment }));
    const f = fixture({ book, refuse: refusing(() => true) });
    await f.controller.start(); await f.controller.initialize();
    assert.equal(f.calls.filter(call => call.purpose === 'initialize').length,1);
    assert.ok(Object.values(f.controller.store.state.data.entries).every(e => e.scanBlocked && e.status === DEFERRED && !e.enabled));
});

test('other scan errors still fail initialization, and a later tier change rescans a refused entry', async () => {
    const book = titles(3).map((comment, uid) => ({ uid, comment, content: `${comment}的设定。` }));
    let mode = 'broken';
    const f = fixture({ book, refuse: refusing(names => {
        if (mode === 'broken') throw new Error('接口返回错误');
        return mode === 'refuse' && names.includes('条目1');
    }) });
    await f.controller.start();
    await assert.rejects(f.controller.initialize(), /接口返回错误/);
    assert.equal(f.controller.store.state.initialized, false);
    mode = 'refuse';
    await f.controller.initialize();
    assert.equal(byTitle(f.controller, '条目1').scanBlocked, true);
    // Same provider: a single-entry rescan is refused with the clear message and changes nothing.
    await assert.rejects(f.controller.manual({ type: 'tier', id: byTitle(f.controller, '条目1').id, tier: 'onDemand' }), /内容审核/);
    assert.equal(byTitle(f.controller, '条目1').scanBlocked, true);
    // After switching to a provider that accepts it, the entry is scanned and joins the memory.
    mode = 'accept';
    await f.controller.manual({ type: 'tier', id: byTitle(f.controller, '条目1').id, tier: 'onDemand' });
    const rescanned = byTitle(f.controller, '条目1');
    assert.equal(rescanned.status, 'confirmed'); assert.equal(rescanned.scanBlocked, undefined); assert.equal(rescanned.tier, 'onDemand');
});

test('batch tiers keep the entire refused batch at its previous tier', async () => {
    const book = titles(3).map((comment, uid) => ({ uid, comment, content: `${comment}的设定。`, disable: true }));
    let refuseNow = false;
    const f = fixture({ book, refuse: refusing(names => refuseNow && names.includes('条目2')) });
    await f.controller.start(); await f.controller.initialize();
    refuseNow = true;
    const ids = titles(3).map(name => byTitle(f.controller, name).id);
    await assert.rejects(f.controller.setEntryTiers(ids, 'onDemand'), /内容审核/);
    assert.deepEqual(titles(3).map(name => byTitle(f.controller, name).tier), [undefined, undefined, undefined]);
    await assert.rejects(f.controller.setEntryTiers([byTitle(f.controller, '条目2').id], 'onDemand'), /内容审核/);
});

test('review 10-29: a refused source update keeps the story memory and stays pending; a refused new entry goes native', async () => {
    const book = [{ uid: 1, comment: 'NPC', content: '住在港口' }];
    let refuseNow = false;
    const f = fixture({ book, refuse: refusing(() => refuseNow) });
    await f.controller.start(); await f.controller.initialize();
    const id = byTitle(f.controller, 'NPC').id;
    await f.controller.manual({ type: 'edit', id, segments: [{ id: 'body', text: '已搬到北城，持有玩家的钥匙', writable: true }] });
    book[0].content = '住在港口，新增作者设定';
    book.push({ uid: 2, comment: '新条目', content: '作者新加的设定。' });
    refuseNow = true;
    await f.controller.syncSourceChanges();
    const kept = f.controller.store.state.data.entries[id];
    assert.equal(kept.segments.map(s => s.text).join(''), '已搬到北城，持有玩家的钥匙', 'the story memory survives');
    assert.equal(kept.status, 'confirmed'); assert.equal(kept.scanBlocked, undefined);
    assert.equal(f.controller.store.state.base.entries[id].source.original, '住在港口', 'the baseline does not move either');
    assert.equal(f.controller.view().sourceChanges.changed, true, 'the update is still offered for a later sync');
    assert.equal(byTitle(f.controller, '新条目').scanBlocked, true, 'a new entry has no memory to lose and is sent natively');
    assert.match(f.controller.status, /原书部分同步.*1 条的新版被辅助接口的内容审核拒收，没有同步，原资料保留；1 条被内容审核拒收，暂按原世界书发送/);
});

test('review 10-29: a batch rescan that succeeds clears the refusal marker', async () => {
    const book = titles(2).map((comment, uid) => ({ uid, comment, content: `${comment}的设定。` }));
    let refuseNow = true;
    const f = fixture({ book, refuse: refusing(() => refuseNow) });
    await f.controller.start(); await f.controller.initialize();
    assert.ok(titles(2).every(name => byTitle(f.controller, name).scanBlocked));
    refuseNow = false;
    await f.controller.setEntryTiers(titles(2).map(name => byTitle(f.controller, name).id), 'onDemand');
    for (const name of titles(2)) {
        const entry = byTitle(f.controller, name);
        assert.equal(entry.status, 'confirmed'); assert.equal(entry.tier, 'onDemand');
        assert.equal(entry.scanBlocked, undefined, 'no longer shown as refused and sent natively');
    }
});

test('D40 metadata sync never re-asks a blocked batch, and a source changed during retry cannot be committed',async()=>{
    const book=titles(2).map((comment,uid)=>({uid,comment,content:comment}));
    const mode=refusing(()=>true),f=fixture({book,refuse:mode}),c=f.controller;
    await c.start();await c.initialize();
    const before=f.calls.filter(x=>x.purpose==='initialize').length;
    book[0].constant=true;book[0].content='新原书版本';
    await c.syncSourceChanges();
    assert.equal(f.calls.filter(x=>x.purpose==='initialize').length,before);
    assert.equal(byTitle(c,'条目0').source.original,'新原书版本');
    mode.current=()=>{book[0].content='请求期间的第三版';return false;};
    const revision=c.store.state.revision;
    await assert.rejects(c.rescanRefusedEntries(),/source-changed/);
    assert.equal(c.store.state.revision,revision);
    assert.equal(c.view().refusedScanEntries.length,2);
});

test('D40 one click saves accepted batches, retains the rest and leaves player and native switches intact',async()=>{
    const book=titles(30).map((comment,uid)=>({uid,comment,content:comment,constant:uid===1}));
    const mode=refusing(()=>true), f=fixture({book,refuse:mode}), c=f.controller;
    await c.start();await c.initialize();
    await c.manual({type:'tier',id:byTitle(c,'条目0').id,tier:'off'});
    book[2].disable=true;
    const progress=[...c.store.state.processed];
    mode.current=names=>names.includes('条目29');
    const result=await c.rescanRefusedEntries();
    assert.equal(result.scanned.length,24);assert.equal(result.refused.length,6);
    assert.deepEqual(result.skipped,[]);
    assert.deepEqual(c.store.state.processed,progress);
    await c.chatChanged();
    assert.equal(byTitle(c,'条目0').tier,'off');assert.equal(byTitle(c,'条目0').enabled,false);
    assert.equal(byTitle(c,'条目1').constant,true);assert.equal(byTitle(c,'条目2').enabled,false);
    assert.equal(c.store.state.base.entries[byTitle(c,'条目1').id].scanBlocked,undefined);
    assert.equal(c.view().refusedScanEntries.length,6);
    mode.current=()=>{throw new TypeError('network offline')};
    const revision=c.store.state.revision;
    await assert.rejects(c.rescanRefusedEntries(),/offline/);
    assert.equal(c.store.state.revision,revision);assert.equal(c.view().refusedScanEntries.length,6);
});
