import assert from 'node:assert/strict';
import test from 'node:test';
import {AgentClient,parseObject,auxiliaryFailureReason,modelApiError,compatibleConnection} from '../src/agents/client.js';
import {readStreamResponse} from '../src/agents/stream-response.js';
import {classifyEntries,classifyOrDefer} from '../src/agents/tasks.js';
import {entryText,makeSourceEntry} from '../src/core/state.js';
import {isDatabaseExport} from '../src/core/source-book.js';

test('classification accepts readable original book ids only when they name the exact supplied sources',async()=>{
 const entries=['中文 《梦》 （甲）','另一书：Ｂ Ｃ','literal%20name'].map(book=>makeSourceEntry(book,{uid:3,comment:'同 名（全角）',content:'不可丢失的原始资料。'}));
 const rows=entries.map(e=>({id:'source:'+e.source.book+':3',kind:'fact',intro:'介绍',segments:[{id:'body',writable:true}]}));
 const call=rows=>classifyEntries({complete:async()=>({entries:rows})},entries);
 const out=await call([...rows].reverse());assert.deepEqual(out.entries.map(e=>e.id),entries.map(e=>e.id));assert.ok(out.entries.every(e=>entryText(e)==='不可丢失的原始资料。'));
 for(const bad of [[...rows.slice(0,2),rows[0]],[...rows.slice(0,2),{...rows[2],id:'同 名（全角）'}]])await assert.rejects(call(bad));
});
test('only complete whole JSON with literal quoted control characters qualifies for the format repair',()=>{
 const raw='{"operations":[{"text":"第一行\n第二行\t末尾"}]}';
 assert.equal(parseObject(raw).operations[0].text,'第一行\n第二行\t末尾');
 for(const text of [raw.slice(0,-1),raw+'无关文字','说明'+raw,raw+raw,raw.replace(':','::')])assert.throws(()=>parseObject(text));
});
test('typed auxiliary failures distinguish transport, refusal, load and output without another call',async()=>{
 const cases=[
  ['unreachable',async()=>{throw new TypeError('Failed to fetch')}],
  ['network',async()=>new Response(new ReadableStream({start(c){c.error(new TypeError('lost connection'))}}))],
  ['rate-limited',async()=>new Response('{}',{status:429})],['overloaded',async()=>new Response('{}',{status:503})],
  ['refused',async()=>new Response(JSON.stringify({choices:[{message:{refusal:'declined',content:''},finish_reason:'stop'}]}))],
  ['incomplete',async()=>new Response(JSON.stringify({choices:[{message:{content:'{"ops":'},finish_reason:'length'}]}))],
 ];
 for(const [reason,response] of cases){let calls=0;const c=new AgentClient(compatibleConnection({endpoint:'https://unit.invalid',model:'m',fetchImpl:async()=>{calls++;return response()}}));
  await assert.rejects(c.complete({purpose:'test',system:'s',input:{}}),e=>auxiliaryFailureReason(e)===reason);assert.equal(calls,1);}
 assert.equal(auxiliaryFailureReason(modelApiError({error:{message:'Custom OpenAI endpoint failed with status 429: overloaded'}},502)),'rate-limited');
 assert.throws(()=>parseObject('{"a":wrong}'),e=>auxiliaryFailureReason(e)==='format');
});
test('stream reports reasoning length without exposing the reasoning content',async()=>{
 const events=[{choices:[{index:0,delta:{reasoning_content:'合成思考'}}]},{choices:[{index:0,delta:{content:'{}'},finish_reason:'stop'}]}];
 const parts=events.map(x=>'data: '+JSON.stringify(x)+'\n\n').concat('data: [DONE]\n\n');const history=[];
 const body=new ReadableStream({pull(controller){if(parts.length)controller.enqueue(new TextEncoder().encode(parts.shift()));else controller.close()}});
 const result=await readStreamResponse(new Response(body),{onProgress:p=>history.push(p)});
 assert.ok(history.some(p=>p.chars===0 && p.receiveState==='thinking' && p.reasoningChars===4 && p.receivedBytes>0));
 assert.equal(result.choices[0].message.content,'{}');assert.doesNotMatch(JSON.stringify(history),/合成思考/);
});
test('DB export recognition requires a known namespace and export category',()=>{
 for(const comment of ['TavernDB-ACU-WrapperStart','TavernDB-ACU-CustomExport-人物表-1','TavernDB-ACU-ReadableDataTable'])assert.ok(isDatabaseExport({comment}));
 for(const comment of ['普通角色表','TavernDB-ACU-AgentWorldbookConfig','TavernDB-ACU-CustomExportation','提到了 TavernDB-ACU-WrapperStart'])assert.equal(isDatabaseExport({comment}),false);
});
test('missing, duplicate and ambiguous classification are never repaired by order',async()=>{
 const list=['一 号','一%20号'].map(name=>makeSourceEntry(name,{uid:0,comment:'同名',content:'原文'}));
 await assert.rejects(classifyEntries({complete:async()=>({entries:list.map(()=>({id:'source:错误:0',kind:'fact',segments:[{id:'s',writable:true}]}))})},list));
});

test('an explicit refusal cannot start a batch split', async () => {
    const entries = ['a','b'].map((name,uid) => makeSourceEntry('book',{uid,comment:name,content:'synthetic'}));
    let calls = 0;
    const client = new AgentClient(compatibleConnection({endpoint:'https://unit.invalid', model:'fixture', fetchImpl:async () => {
        calls++;
        return Response.json({choices:[{message:{refusal:'declined',content:''},finish_reason:'stop'}]});
    }}));
    const result=await classifyOrDefer(client,entries);
 assert.deepEqual(result.blocked,entries.map(entry=>entry.id));
    assert.equal(calls,1);
});

test('a refused long-source fragment defers only its parent without replaying any preplanned fragment',async()=>{
    const long=makeSourceEntry('book',{uid:1,comment:'长条目',content:'甲'.repeat(110000)});
    const normal=makeSourceEntry('book',{uid:2,comment:'普通条目',content:'普通正文'});
    const seen=[];
    const client={complete:async ({input})=>{
        seen.push(input.entries.map(e=>e.id));
        if(input.entries.some(e=>e.id==='scan:0:0')) throw Object.assign(new Error('refused'),{dwmResponseKind:'declined'});
        return {entries:input.entries.map(e=>({id:e.id,kind:'fact',intro:'i',segments:[{id:'body',writable:true}]}))};
    }};
    const result=await classifyOrDefer(client,[long,normal],'',undefined,{batchChars:50000});
    assert.deepEqual(result.blocked,[long.id]);
    assert.equal(entryText(result.entries[0]),entryText(long));
    assert.ok(result.entries[0].segments.every(s=>!s.writable));
    assert.equal(result.entries[1].status,'confirmed');
    const requested=seen.flat();
    assert.deepEqual(new Set(requested),new Set(['scan:0:0','scan:0:1','scan:0:2',normal.id]));
    assert.equal(requested.length,4);
});
