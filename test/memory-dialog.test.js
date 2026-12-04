import assert from 'node:assert/strict';
import test from 'node:test';
import {Controller} from '../src/runtime/controller.js';
import {createEntry,createSave,validateSave} from '../src/core/state.js';

export async function dialogFixture(count=2, answer=()=>({reply:'question',changes:[]})) {
    let disk=createSave('chat','main');disk.initialized=true;
    for(let i=0;i<count;i++){
        const e=createEntry({id:'e'+i,title:'资料'+i,kind:'event',text:'旧港 人物记录 '+i});disk.data.entries[e.id]=e;
    }
    disk.data.entries.lock=createEntry({id:'lock',title:'只读',kind:'rule',text:'私密受保护正文'});
    disk.data.summary='旧港剧情';disk.data.inventory=[{name:'旧港钥匙',description:'铜钥匙'}];
    disk.base=structuredClone(disk.data);
    const at={chatId:'chat',bookName:'main',templateEnabled:true,messages:[],generating:false};
    const host={snapshot:()=>structuredClone(at),loadWorldbook:async()=>[],clearPlan(){},applyWindow:async()=>{},
        storage:{read:async()=>structuredClone(disk),write:async(_,v)=>{validateSave(v);disk=structuredClone(v);}}};
    let reads=[], handle=answer;
    const c=new Controller(host,{model:{complete:async r=>{reads.push(r.input);return handle(r.input);}}});await c.start();
    return {c,at,reads,disk:()=>disk,handle:fn=>handle=fn};
}
const replace=({units})=>({reply:'已找到',changes:units.filter(u=>u.text.includes('旧港')).map(u=>({kind:'replace',key:u.key,find:'旧港',text:'新港'}))});
test('D9 preview, selective save and one-step undo include summary, inventory and entries',async()=>{
    const {c,disk,reads}=await dialogFixture(2,replace);
    const estimate=c.memoryChatEstimate('改称呼');
    const r=await c.memoryChat({type:'send',text:'改称呼'});
    assert.equal(estimate.inputChars,r.readings[0].inputChars);assert.doesNotMatch(JSON.stringify(reads),/私密受保护正文/);
    assert.equal(r.proposal.changes.length,4);assert.equal(disk().data.summary,'旧港剧情');
    const changeIds=r.proposal.changes.filter(x=>x.target!=='e1').map(x=>x.id);
    const saved=await c.memoryChat({type:'apply',proposalId:r.proposal.id,changeIds});
    assert.equal(disk().data.summary,'新港剧情');assert.equal(disk().data.inventory[0].name,'新港钥匙');
    assert.match(disk().data.entries.e0.segments[0].text,/新港/);assert.match(disk().data.entries.e1.segments[0].text,/旧港/);
    await c.chatChanged();assert.deepEqual(c.view().memoryChat.messages,[]);const undo=c.view().entryUndo;
    assert.equal(undo.id,saved.undoId);assert.equal(undo.kind,'dialog');
    await c.manual({type:'entry-change-undo',expectedSaveId:undo.saveId,expectedRevision:undo.revision,undoId:undo.id,confirmed:true});
    assert.equal(disk().data.summary,'旧港剧情');assert.equal(disk().data.inventory[0].name,'旧港钥匙');assert.match(disk().data.entries.e0.segments[0].text,/旧港/);
    assert.equal(c.view().entryUndo,null);
});
test('D9 questions stay in conversation, partial batches need approval, stale and protected changes cannot write',async()=>{
    const f=await dialogFixture(50);const a=await f.c.memoryChat({type:'send',text:'帮我调整'});assert.equal(a.proposal,undefined);
    let batches=0;f.handle(r=>{if(++batches===2)throw new Error('offline');return replace(r)});
    const partial=await f.c.memoryChat({type:'send',text:'改港名',autoApply:true});
    assert.ok(partial.partial);assert.equal(partial.proposal.state,'open');assert.equal(f.disk().data.summary,'旧港剧情');
    assert.ok(f.reads.at(-1).conversation.some(m=>m.text==='question'));
    await f.c.store.updatePreferences({demo:true});
    await assert.rejects(f.c.memoryChat({type:'apply',proposalId:partial.proposal.id,changeIds:[partial.proposal.changes[0].id]}),/stale/);
    f.handle(({units})=>({reply:'',changes:units.filter(u=>u.locked).map(u=>({kind:'delete',key:u.key}))}));
    const protection=await f.c.memoryChat({type:'send',text:'删除锁定内容',autoApply:true});
    assert.ok(protection.proposal.changes.some(c=>c.refused&&c.reason==='protected'));
    assert.ok(f.disk().data.entries.lock);
    f.c.settings.lazyMode=true;await assert.rejects(f.c.memoryChat({type:'send',text:'x'}),/unavailable/);
});
test('D9 truncation subdivides a batch; direct save and undo cover create and delete',async()=>{
    const f=await dialogFixture(2,({units,allowCreate})=>{
        if(units.length>5)throw Object.assign(new Error('truncated'),{dwmStreamFault:'length'});
        return {reply:'',changes:[...(allowCreate?[{kind:'create',title:'新记录',entryKind:'event',text:'已确认'}]:[]),
            ...units.filter(u=>u.target==='e0'&&u.field==='title').map(u=>({kind:'delete',key:u.key}))]};
    });
    const r=await f.c.memoryChat({type:'send',text:'按要求调整',autoApply:true});assert.equal(r.proposal.state,'saved');
    assert.ok(!f.disk().data.entries.e0);assert.ok(Object.values(f.disk().data.entries).some(e=>e.title==='新记录'));
    const undo=f.c.view().entryUndo;
    await f.c.manual({type:'entry-change-undo',expectedSaveId:undo.saveId,expectedRevision:undo.revision,undoId:undo.id,confirmed:true});
    assert.ok(f.disk().data.entries.e0);assert.ok(!Object.values(f.disk().data.entries).some(e=>e.title==='新记录'));
});

test('D9 view reports actual request progress on 3000 rows, with settled counts and partial reason',async()=>{
    const f=await dialogFixture(3000), seen=[];
    f.handle(input=>{
        const state=f.c.view().memoryChat.requestProgress;
        if(!seen.length||state.startedRequests!==seen.at(-1).startedRequests)seen.push(state);
        if(state.startedRequests===4)throw new TypeError('network failed');
        return replace(input);
    });
    const estimate=f.c.memoryChatEstimate('批量修改'), r=await f.c.memoryChat({type:'send',text:'批量修改',autoApply:true});
    assert.ok(estimate.batches>4);
    assert.deepEqual(seen.map(p=>p.completedRequests),[0,1,2,3]);
    const p=f.c.view().memoryChat.messages.at(-1).proposal;
    assert.equal(p.partialReason,'network');assert.equal(r.partial,'network');
    assert.deepEqual(p.requestProgress,{state:'partial',startedRequests:4,completedRequests:4,successfulRequests:3,failedRequests:1,totalRequests:estimate.batches,reason:'network'});
    assert.equal(f.disk().revision,0);
    f.handle(()=>({reply:'已读',changes:[]}));
    await f.c.memoryChat({type:'reset'});await f.c.memoryChat({type:'send',text:'读全书'});
    const done=f.c.view().memoryChat.requestProgress;
    assert.equal(done.completedRequests,done.totalRequests);assert.equal(done.successfulRequests,estimate.batches);
});
test('D9 availability and durable undo receipt are visible without persisting the conversation',async()=>{
    const f=await dialogFixture(1,replace), status=()=>f.c.view().memoryChat.availability;
    assert.deepEqual(status(),{available:true,reason:null});
    f.at.bookName='new';assert.equal(status().reason,'source-rebound');f.at.bookName='main';
    f.c.sourceChanges.changed=true;assert.equal(status().reason,'source-changed');f.c.sourceChanges.changed=false;
    f.c.settings.lazyMode=true;assert.equal(status().reason,'lazy-mode');f.c.settings.lazyMode=false;
    f.at.generating=true;assert.equal(status().reason,'generating');f.at.generating=false;
    const r=await f.c.memoryChat({type:'send',text:'private-dialog-instruction-only',autoApply:true});
    const slot=f.c.view().entryUndo;
    await f.c.manual({type:'entry-change-undo',expectedSaveId:slot.saveId,expectedRevision:slot.revision,undoId:slot.id,confirmed:true});
    assert.equal(f.c.view().memoryChat.messages.at(-1).proposal.state,'undone');
    await f.c.chatChanged();const restored=f.c.view().memoryChat;
    assert.equal(restored.messages.length,0);assert.equal(restored.receipts.at(-1).proposalId,r.proposal.id);
    assert.equal(restored.receipts.at(-1).state,'undone');assert.doesNotMatch(JSON.stringify(f.disk()),/private-dialog-instruction-only/);
});

test('D9 permits distinct creations from later batches and separate selection of repeated matches in one field',async()=>{
    const f=await dialogFixture(60);
    f.c.store.state.data.entries.e0.segments[0].text='旧港，旧港';
    f.handle(({units})=>({reply:'',changes:units.filter(u=>u.field==='segment').flatMap(u=>[
        {kind:'create',title:'新'+u.target,entryKind:'event',text:'条目对应的事件'},
        ...(u.target==='e0'?[{kind:'replace',key:u.key,find:'旧港',text:'新港',all:true}]:[])] )}));
    const p=(await f.c.memoryChat({type:'send',text:'每人建一条记录并改称呼'})).proposal;
    assert.equal(p.changes.filter(c=>c.kind==='create'&&!c.refused).length,60);
    const matches=p.changes.filter(c=>c.kind==='update');
    assert.equal(matches.length,2);
    await f.c.memoryChat({type:'apply',proposalId:p.id,changeIds:[matches[1].id,...p.changes.filter(c=>c.kind==='create').map(c=>c.id)]});
    assert.equal(f.disk().data.entries.e0.segments[0].text,'旧港，新港');assert.equal(Object.keys(f.disk().data.entries).length,121);
});

test('a dialog edit of a source survives reload and undo, with immutable source and protected segments',async()=>{
    const f=await dialogFixture(1,replace);
    const entry=f.c.store.state.data.entries.e0;
    entry.segments.push({id:'locked',text:'固定内容',writable:false});
    entry.source={book:'main',uid:1,original:entry.segments.map(s=>s.text).join(''),metadata:{uid:1,comment:entry.title,content:entry.segments.map(s=>s.text).join('')},baselineSegments:structuredClone(entry.segments)};
    const oldId=entry.id;entry.id='source:main:1';delete f.c.store.state.data.entries[oldId];delete f.c.store.state.base.entries[oldId];
    f.c.store.state.data.entries[entry.id]=entry;f.c.store.state.base.entries[entry.id]=structuredClone(entry);
    f.c.host.loadWorldbook=async()=>[structuredClone(entry.source.metadata)];
    await f.c.memoryChat({type:'send',text:'修改可写资料',autoApply:true});
    const good=structuredClone(f.disk());await f.c.chatChanged();
    assert.match(f.c.store.state.data.entries[entry.id].segments[0].text,/新港/);
    for(const mutate of [e=>e.segments[1].text='tampered',e=>e.segments[1].writable=true,e=>e.segments.pop(),e=>e.source.original='changed']){
        const bad=structuredClone(good);mutate(bad.entryChanges.undo.after[entry.id]);assert.throws(()=>validateSave(bad));
    }
    const undo=f.c.view().entryUndo;await f.c.manual({type:'entry-change-undo',expectedSaveId:undo.saveId,expectedRevision:undo.revision,undoId:undo.id,confirmed:true});
    await f.c.chatChanged();assert.deepEqual(f.c.store.state.data.entries[entry.id].segments,entry.segments);
});
