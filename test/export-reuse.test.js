import test from 'node:test';
import assert from 'node:assert/strict';
import {Controller} from '../src/runtime/controller.js';
import {entryText, entryTier} from '../src/core/state.js';
const fixture = async (rows = []) => {
    let disk, calls = 0, writes = 0;
    const at = {chatId:'new',bookName:'main',messages:[{key:'opening',role:'assistant',content:'new opening'}],templateEnabled:true};
    const host = {snapshot:()=>structuredClone(at),loadWorldbook:async()=>structuredClone(rows),
        storage:{read:async()=>disk,write:async(_,v)=>{disk=structuredClone(v);writes++;}},
        applyWindow:async()=>{}, clearPlan(){}};
    const c = new Controller(host,{model:{complete:()=>{calls++;throw Error('unexpected model call');}}});
    await c.start();return {c,at,host,stats:()=>({calls,writes})};
};
const document = rows => ({entries:Object.fromEntries(rows.map(r=>[r.uid,r])),fishMemoryExport:{format:'fish-memory-worldbook',version:1}});
test('reuses a legacy export before initialization, with zero model calls, a matching primary baseline and no invented floor progress',async()=>{
    const raw = {uid:77,comment:'人物',content:'原设定',constant:true};
    const f = await fixture([raw]);
    const rows = [{uid:0,comment:'人物',content:'新设定',disable:true},{uid:1,comment:'线索',content:'潮汐记录',constant:true}];
    const r = await f.c.reuseExportedWorldbook({text:JSON.stringify(document(rows))});
    assert.equal(r.count,2);assert.deepEqual(f.stats(),{calls:0,writes:1});
    const save=f.c.store.state,person=save.data.entries['source:main:77'];
    assert.equal(entryText(person),'新设定');assert.equal(entryTier(person),'off');assert.equal(person.source.original,'原设定');
    assert.equal(entryTier(Object.values(save.data.entries).find(e=>e.title==='线索')),'constant');
    assert.deepEqual(save.processed,[]);assert.deepEqual(save.rememberedKeys,[]);
    assert.equal(f.c.view().sourceChanges.changed,false);
    await assert.rejects(f.c.reuseExportedWorldbook({text:JSON.stringify(document(rows))}));assert.equal(f.stats().writes,1);
});

test('current exports preserve segmented permissions and original source identity with duplicate titles',async()=>{
    const {createSave,createEntry,makeSourceEntry}=await import('../src/core/state.js');
    const {exportMemoryWorldbook}=await import('../src/core/transfer.js');
    const rows=[{uid:9,comment:'同名人物',content:'原文A'},{uid:21,comment:'同名人物',content:'原文B'}];
    const previous=createSave('old','main');previous.initialized=true;
    for(const row of rows){
        const source=makeSourceEntry('main',row);
        previous.data.entries[source.id]=createEntry({...source,kind:'npc',intro:'稳定简介',tier:'onDemand',
            segments:[{id:'one',text:'固定。',writable:false},{id:'two',text:'变动'+row.uid,writable:true}]});
    }
    const f=await fixture(rows);
    await f.c.reuseExportedWorldbook({text:JSON.stringify(exportMemoryWorldbook(previous))});
    for(const row of rows){
        const e=f.c.store.state.data.entries['source:main:'+row.uid];
        assert.equal(e.kind,'npc');assert.equal(e.intro,'稳定简介');assert.equal(entryText(e),'固定。变动'+row.uid);
        assert.deepEqual(e.segments.map(s=>s.writable),[false,true]);
    }
    assert.equal(f.stats().calls,0);
});

test('an exported primary takes the ordinary initialize path without model work, including duplicate titles',async()=>{
    const rows=[{uid:0,comment:'同名',content:'一',constant:true},{uid:1,comment:'同名',content:'二',disable:true}];
    const f=await fixture(rows);
    f.host.worldbookExportMarker=()=>document(rows).fishMemoryExport;
    const r=await f.c.initialize();assert.equal(r.count,2);
    assert.equal(f.c.store.state.data.entries['source:main:1'].enabled,false);
    assert.deepEqual(f.stats(),{calls:0,writes:1});
});

test('ordinary books, changed sources and failed writes cannot adopt a partial baseline',async()=>{
    const f=await fixture([{uid:8,comment:'测试',content:'旧原文'}]);
    const input=document([{uid:0,comment:'测试',content:'导出正文'}]);
    await assert.rejects(f.c.reuseExportedWorldbook({text:JSON.stringify({entries:input.entries})}),/not-fish-export/);
    const load=f.host.loadWorldbook;
    let reads=0;f.host.loadWorldbook=async()=>[{uid:8,comment:'测试',content:String(++reads)}];
    await assert.rejects(f.c.reuseExportedWorldbook({text:JSON.stringify(input)}),/source-changed/);
    f.host.loadWorldbook=load;
    f.host.storage.write=async()=>{throw Error('disk offline')};
    await assert.rejects(f.c.reuseExportedWorldbook({text:JSON.stringify(input)}),/disk offline/);
    assert.equal(f.c.store.state.initialized,false);assert.deepEqual(f.stats(),{calls:0,writes:0});
});

test('identically named legacy rows from a file can reuse a bound copy of that export by UID',async()=>{
    const rows=[{uid:2,comment:'同名',content:'一'},{uid:5,comment:'同名',content:'二',disable:true}];
    const f=await fixture(rows);f.host.worldbookExportMarker=()=>document(rows).fishMemoryExport;
    await f.c.reuseExportedWorldbook({text:JSON.stringify(document(rows))});
    assert.deepEqual(Object.keys(f.c.store.state.data.entries),['source:main:2','source:main:5']);
});

test('the fresh-chat picker lists books without scanning; only the explicit export marker qualifies',async()=>{
    const f=await fixture([{uid:0,comment:'鱼忆 · 玩家物品（global）',content:'名字不作证明'}]);
    f.host.listWorldbooks=()=>['main','backup'];f.host.worldbookExportMarker=()=>undefined;
    assert.deepEqual((await f.c.reuseWorldbookPreview()).books,[{name:'main'},{name:'backup'}]);
    assert.deepEqual(await f.c.reuseWorldbookPreview('main'),{bookName:'main',count:1,reusable:false});
    await assert.rejects(f.c.reuseExportedWorldbook({bookName:'main'}),/not-fish-export/);
    f.host.worldbookExportMarker=()=>document([]).fishMemoryExport;
    assert.equal((await f.c.reuseWorldbookPreview('backup')).reusable,true);
    assert.deepEqual(f.stats(),{calls:0,writes:0});
});

test('an unknown Fish export version cannot silently fall through to paid initialization',async()=>{
    const f=await fixture([{uid:0,comment:'test',content:'x'}]);
    f.host.worldbookExportMarker=()=>({format:'fish-memory-worldbook',version:100});
    await assert.rejects(f.c.initialize(),/unsupported-version/);
    await assert.rejects(f.c.reuseExportedWorldbook({text:'{"unfinished":'}),/invalid-json/);
    assert.deepEqual(f.stats(),{calls:0,writes:0});
});
