import assert from 'node:assert/strict';
import test from 'node:test';
import {Controller} from '../src/runtime/controller.js';
import {createSave,createEntry,makeSourceEntry,entryText,validateSave} from '../src/core/state.js';
import {compareMigration} from '../src/core/book-migration.js';
const row=(uid,comment,content)=>({uid,comment,content,constant:false,disable:false});
function oldSave(rows){
    const s=createSave('c','old');s.initialized=true;
    for(const r of rows){const e=makeSourceEntry('old',r);e.needsReview=false;e.segments[0].writable=true;e.source.baselineSegments=structuredClone(e.segments);
        s.data.entries[e.id]=e;}
    s.data.summary='历史';s.data.inventory=[{name:'钥匙',description:'铜'}];
    s.data.entries.own=createEntry({id:'own',title:'经历',text:'历史事实',lineage:['source:old:1']});
    s.base=structuredClone(s.data);s.processed=['m'];s.storyKeys=['m'];s.rememberedKeys=['m'];return s;
}
const oldRows=[row(1,'未变','原文'),row(2,'人物','旧设定'),row(3,'被删','失传'),row(4,'旧标题','几乎相同的人物设定仍在港口。'),row(5,'作废','纯历史')];
async function fixture(){
    let disk=oldSave(oldRows), fail=false;
    disk.data.entries['source:old:2'].segments[0].text='剧情发展';
    disk.data.entries['source:old:3'].segments[0].text='已玩的剧情';
    const raw=[row(9,'未变','原文'),row(2,'人物','新版设定'),row(4,'新标题','几乎相同的人物设定仍在港口。'),row(6,'新增','新资料')];
    const at={chatId:'c',bookName:'new',templateEnabled:true,messages:[{key:'m',role:'user',content:'played'}]},calls=[];
    const host={snapshot:()=>structuredClone(at),clearPlan(){},applyWindow:async()=>{},loadWorldbook:async()=>structuredClone(raw),
        storage:{read:async()=>structuredClone(disk),write:async(_,v)=>{if(fail)throw Error('disk');validateSave(v);disk=structuredClone(v)}}};
    const model={complete:async req=>{
        calls.push(req.purpose);
        if(req.purpose==='sourceMerge')return {entries:req.input.entries.map(e=>({id:e.id,segments:[{id:'body',text:'新版设定及剧情发展'}]}))};
        return {strategy:'',entries:req.input.entries.map(e=>({id:e.id,kind:'fact',segments:[{id:'body',writable:true}]}))};
    }};
    const c=new Controller(host,{model});await c.start();
    return {c,raw,calls,at,disk:()=>disk,fail:()=>{fail=true}};
}
test('D10 read-only preview; confirmed migration classifies only changed and new, preserves story and rebinds history',async()=>{
    const f=await fixture(), before=structuredClone(f.disk()),p=await f.c.previewBookMigration();
    assert.deepEqual(f.calls,[]);assert.deepEqual(before,f.disk());
    assert.deepEqual([p.same.length,p.changed.length,p.added.length,p.removed.length,p.unsure.length],[1,1,1,2,1]);
    assert.ok(p.removed.find(e=>e.title==='被删').storyChanged);
    assert.equal(p.unsure[0].suggested,'same');
    const result=await f.c.applyBookMigration({planId:p.planId});
    assert.equal(result.scanned,2);assert.deepEqual(f.calls,['initialize','sourceMerge']);
    await f.c.chatChanged();const s=f.disk();
    assert.equal(s.bookName,'new');assert.deepEqual(s.processed,['m']);assert.equal(s.data.summary,'历史');
    assert.equal(s.data.inventory[0].name,'钥匙');const kept=Object.values(s.data.entries).find(e=>e.title==='被删');assert.equal(kept.source,null);
    assert.equal(entryText(kept),'已玩的剧情');
    assert.equal(s.data.entries['source:old:5'],undefined);
    assert.equal(entryText(s.data.entries['source:new:2']),'新版设定及剧情发展');
    assert.deepEqual(s.data.entries.own.lineage,['source:new:9']);
    assert.deepEqual(s.data.entries['source:new:9'].source.metadata,f.raw[0]);assert.equal(f.c.view().sourceChanges.changed,false);
    assert.ok(s.base.entries['source:new:2']);assert.ok(!s.base.entries['source:old:2']);
});
test('D10 source and disk races fail without changing old memory',async()=>{
    const f=await fixture(),before=structuredClone(f.disk()),p=await f.c.previewBookMigration();f.raw[0].content='late';
    await assert.rejects(f.c.applyBookMigration({planId:p.planId}),/source-changed/);
    assert.deepEqual(f.disk(),before);assert.equal(f.calls.length,0);
    const latest=await f.c.previewBookMigration();f.fail();
    await assert.rejects(f.c.applyBookMigration({planId:latest.planId}),/disk/);assert.deepEqual(f.disk(),before);
});
test('D10 portable row provenance outranks its renumbered UID, unmatched duplicate titles stay distinct',()=>{
    const old=oldSave([row(1,'同名','A'),row(2,'同名','B'),row(3,'唯一','C')]);
    const rows=[row(0,'同名','B'),row(1,'同名','A'),row(2,'唯一','C')];
    const marker={format:'fish-memory-worldbook',version:1};
    const legacy=compareMigration(old,rows,'export',marker);assert.equal(legacy.same.length,1);assert.equal(legacy.unsure.length,0);assert.equal(legacy.added.length,2);
    const modern=compareMigration(old,rows,'export',{...marker,rows:Object.fromEntries(rows.map((r,i)=>[r.uid,{source:{book:'old',uid:[2,1,3][i]}}]))});
    assert.equal(modern.same.length,3);
    const unrelated=compareMigration(old,[row(1,'重用编号','全新内容')],'next',null);
    assert.equal(unrelated.unsure[0].suggested,'different');
});

test('D10 a user can override a high-similarity suggestion and explicitly drop a deleted story row',async()=>{
    const f=await fixture(),p=await f.c.previewBookMigration();
    const r=await f.c.applyBookMigration({planId:p.planId,decisions:{[p.unsure[0].key]:'different',[p.removed.find(v=>v.storyChanged).key]:'delete'}});
    assert.equal(r.scanned,3);assert.equal(f.disk().data.entries['source:old:3'],undefined);
    assert.equal(f.disk().data.entries['source:new:4'].title,'新标题');
});

test('D10 every migration phase is observable; a competing operation gets busy and cannot replace the plan',async()=>{
    const f=await fixture(),c=f.c,plan=await c.previewBookMigration();
    assert.match(c.view().initialization.message,/对照新旧世界书.*重新扫描整个存档/);
    const phases=[], requests=[];
    const off=c.subscribe(v=>{
        if(v.progress?.stage==='migration')phases.push({...v.progress,cancellable:v.activity?.cancellable});
    });
    let release,entered;
    const barrier=new Promise(r=>{entered=r});
    const original=c.client.completeValidated;
    c.client.completeValidated=async(r,validate)=>{
        requests.push(r.purpose);
        if(r.purpose==='sourceMerge'){entered();await new Promise(resolve=>{release=resolve;});}
        return original(r,validate);
    };
    try{
        const pending=c.applyBookMigration({planId:plan.planId});await barrier;
        await assert.rejects(c.previewBookMigration(),/^Error: migration:busy$/);
        await assert.rejects(c.applyBookMigration({planId:'outdated'}),/^Error: migration:busy$/);
        assert.equal(c.view().progress.phase,'merge');
        assert.equal(f.disk().bookName,'old');release();await pending;
        assert.deepEqual([...new Set(phases.map(p=>p.phase))],['prepare','classify','merge','verify','save']);
        for(const phase of ['prepare','classify','merge','verify','save']){
            const rows=phases.filter(p=>p.phase===phase);assert.equal(rows[0].done,0);assert.equal(rows.at(-1).done,rows.at(-1).total);
        }
        assert.equal(phases.find(p=>p.phase==='save').cancellable,false);
        assert.equal(c.view().progress,null);
        assert.deepEqual(requests,['initialize','sourceMerge'],'transport purpose and timeout policy stay compatible');
        const traces=c.traces.exportData().records;
        assert.deepEqual(traces.map(r=>r.task),['migrationClassify','migrationMerge']);
        assert.ok(traces.every(r=>r.label.includes('迁移')));
        assert.deepEqual(c.diagnostics.requests.map(r=>r.task),['migrationClassify','migrationMerge']);
        await assert.rejects(c.previewBookMigration(),/migration:unavailable/);
        await assert.rejects(c.applyBookMigration({planId:plan.planId}),/migration:stale/);
    }finally{release?.();off();}
});
