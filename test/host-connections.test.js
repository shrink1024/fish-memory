import test from 'node:test';
import assert from 'node:assert/strict';
import {createHostConnections} from '../src/adapters/host-connections.js';
import {createTraceStore} from '../src/diagnostics/trace-store.js';
import {installCapture} from '../src/diagnostics/capture.js';
import {requestMessages} from '../src/agents/client.js';
import {Controller} from '../src/runtime/controller.js';

function fixture(){
    const profiles=[{id:'b',name:'B',api:'custom',model:'B-model','api-url':'https://aux.invalid/v1?route=private-query-sentinel','secret-id':'secret-id-fixture'}];
    const context={extensionSettings:{},ChatCompletionService:{createRequestData:v=>v},getRequestHeaders:()=>({'X-CSRF-Token':'csrf-fixture'})};
    const service={getSupportedProfiles:()=>profiles,validateProfile:()=>({selected:'openai',source:'custom'})};
    const sent=[];let status=200;
    const target={location:{href:'http://localhost'},fetch:async(url,init)=>{
        const payload=JSON.parse(init.body);
        sent.push({url,payload});
        if(status!==200)return new Response('{}',{status});
        return Response.json({choices:[{message:{content:'{"ok":true}'},finish_reason:'stop'}]});
    }};
    const traces=createTraceStore(),capture=installCapture({target,store:traces});
    const api=createHostConnections({service,context:()=>context,script:{extractMessageFromData:v=>v.choices[0].message.content},
        fetchImpl:(...args)=>target.fetch(...args),profileHeaders:()=> 'X-Custom-Auth: header-secret-fixture'});
    return {api,profiles,sent,context,capture,traces,setStatus:v=>{status=v}};
}
test('D42 only native selected credentials, never story settings; trace, view and storage have no route secrets',async()=>{
    const f=fixture(),row=(await f.api.list()).profiles[0],messages={purpose:'select',system:'s',input:'i',head:[{role:'system',content:'head'}],tail:[{role:'user',content:'tail'}]};
    const operation=f.capture.register(messages);
    const value=await f.api.generate(row.profileId,messages);operation.end();
    assert.equal(value,'{"ok":true}');assert.deepEqual(f.sent[0].payload.messages,requestMessages(messages));
    assert.equal(f.sent[0].url,'/api/backends/chat-completions/generate');
    assert.equal(f.sent[0].payload.secret_id,'secret-id-fixture');assert.equal(f.sent[0].payload.custom_include_headers,'X-Custom-Auth: header-secret-fixture');
    await new Promise(resolve=>setImmediate(resolve));
    assert.doesNotMatch(JSON.stringify([await f.api.list(),f.traces.exportData()]),/private-query-sentinel|header-secret-fixture|csrf-fixture|X-Custom-Auth|secret-id-fixture/);
    assert.equal(row.destinationHost,'aux.invalid');f.capture.dispose();
});
test('D42 changes persist as an opaque reference, survive reload and cannot redirect silently',async()=>{
    const f=fixture(),ref=(await f.api.list()).profiles[0].profileId;
    let saved;const connectionStore={load:()=>saved,save:v=>{saved=v}};
    const at={chatId:'test',bookName:'main',templateEnabled:true,messages:[]};
    const host={hostConnections:f.api,snapshot:()=>at,applyWindow:async()=>{},clearPlan(){},loadWorldbook:async()=>[],storage:{read:async()=>null,write:async()=>{}}};
    const c=new Controller(host,{connectionStore});await c.start();await c.updateConnection({mode:'host-profile',profileId:ref});
    assert.deepEqual(saved,{mode:'host-profile',profileId:ref});assert.deepEqual((await c.hostProfileModels()).models,['B-model']);
    f.profiles[0]['api-url']='https://changed.invalid';
    const next=new Controller(host,{connectionStore});await next.start();
    assert.equal(next.view().hostConnections.selected.reason,'changed');
    await assert.rejects(next.client.complete({purpose:'initialize',system:'s',input:{}}),/host-profile:changed/);
    assert.equal(f.sent.length,0);f.profiles.length=0;
    assert.equal((await next.refreshHostConnections()).selected.reason,'deleted');await next.updateConnection({mode:'raw'});assert.equal(saved,null);
    f.capture.dispose();
});
test('D42 capability, missing model, no list, 401/403/429 and pre-abort have distinct outcomes',async()=>{
    const f=fixture(),ref=(await f.api.list()).profiles[0].profileId;
    const req={purpose:'maintain',system:'s',input:'i'};
    for(const status of [401,403,429]){f.setStatus(status);await assert.rejects(f.api.generate(ref,req),e=>e.httpStatus===status);}
    const stop=new AbortController();stop.abort();await assert.rejects(f.api.generate(ref,{...req,signal:stop.signal}),{name:'AbortError'});assert.equal(f.sent.length,3);
    f.profiles[0].model='';assert.equal((await f.api.list()).profiles[0].reason,'missing-model');
    f.context.extensionSettings.disabledExtensions=['connection-manager'];assert.equal((await f.api.list()).reason,'manager-disabled');
    const missing=createHostConnections({context:()=>({})});assert.equal((await missing.list()).reason,'unsupported-host');
    f.capture.dispose();
});

test('a mutable host profile cannot redirect a checked request across an asynchronous digest',async()=>{
    const f=fixture(),b=(await f.api.list()).profiles[0],p=f.profiles[0];
    const request=f.api.generate(b.profileId,{system:'archive',input:'{}',purpose:'select'});p['api-url']='https://other.invalid/private';p['secret-id']='different-key-id';
    await assert.rejects(request,/changed/);
    for(const sent of f.sent){
        assert.equal(sent.payload.custom_url,'https://aux.invalid/v1?route=private-query-sentinel');assert.equal(sent.payload.secret_id,'secret-id-fixture');
    }
    f.capture.dispose();
});

test('D42 a refreshed controller shows confirmed and current public details, even after deletion, in lazy mode', async()=>{
    const f=fixture(), profile=f.profiles[0];
    let route, receipt;
    const connectionStore={load:()=>route,save:v=>{route=structuredClone(v);},loadHostDisplay:()=>receipt,saveHostDisplay:v=>{receipt=structuredClone(v);}};
    const at={chatId:'profile-tests',bookName:'main',messages:[{key:'m',role:'user',content:'fixture'}],templateEnabled:true};
    const host={hostConnections:f.api,snapshot:()=>at,applyWindow:async()=>{},clearPlan(){},loadWorldbook:async()=>[],storage:{read:async()=>null,write:async()=>{}}};
    const make=()=>new Controller(host,{connectionStore,lazyClock:{setTimer:()=>1,clearTimer(){}}});
    const c=make();await c.start();
    const ref=(await c.refreshHostConnections()).profiles[0].profileId;
    await c.updateConnection({mode:'host-profile',profileId:ref});
    assert.deepEqual(route,{mode:'host-profile',profileId:ref});
    assert.equal(receipt.display.address,'https://aux.invalid/v1');
    profile.name='new name';profile.model='new-model';profile['api-url']='https://else.invalid/private-key-in-path/v2?key=never-save-this#fragment';
    const reloaded=make();await reloaded.start();await reloaded.setLazyMode(true);
    const {comparison}=reloaded.view().hostConnections;
    assert.equal(comparison.before.name,'B');assert.equal(comparison.before.model,'B-model');assert.equal(comparison.after.model,'new-model');
    assert.equal(comparison.after.address,'https://else.invalid/…/v2');
    assert.equal(reloaded.view().lazy.attention.profileReason,'changed');
    assert.equal(reloaded.view().lazy.connectionIssue.comparison.confirmProfileId,comparison.confirmProfileId);
    assert.deepEqual(await reloaded.lazyRetry(),{executed:false,reason:'host-profile',profileReason:'changed'});
    assert.equal(f.sent.length,0);
    let serialized=JSON.stringify([reloaded.view(),receipt,route,reloaded.traces.exportData()]);
    assert.doesNotMatch(serialized,/private-query-sentinel|private-key-in-path|never-save-this|header-secret-fixture|secret-id-fixture|#fragment/);
    const currentRef=comparison.confirmProfileId;
    profile.model='changed-again';await assert.rejects(reloaded.confirmHostConnectionChange({selectedId:ref,profileId:currentRef}),/host-profile:changed/);
    profile.model='new-model';await reloaded.setLazyMode(false);
    await reloaded.confirmHostConnectionChange({selectedId:ref,profileId:currentRef});
    assert.equal(receipt.display.name,'new name');assert.equal(route.profileId,currentRef);
    f.profiles.length=0;
    const deleted=make();await deleted.start();await deleted.setLazyMode(true);
    assert.equal(deleted.view().hostConnections.comparison.before.name,'new name');assert.equal(deleted.view().hostConnections.comparison.after,null);
    assert.equal(deleted.view().lazy.attention.profileReason,'deleted');assert.equal(deleted.view().lazy.connectionIssue.comparison.confirmProfileId,null);
    await deleted.setLazyMode(false);await deleted.updateConnection({mode:'raw'});assert.equal(receipt,null);
    f.capture.dispose();
});
