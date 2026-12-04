import { requestMessages, auxiliaryResponseLength } from '../agents/client.js';
import { sha256Fingerprint } from '../core/content-hash.js';
import { redactDiagnosticSecrets, registerDiagnosticSecrets } from '../diagnostics/secrets.js';
import { postAuxiliary } from './auxiliary-transport.js';
import { throwIfAborted } from '../platform/abort.js';

// Host's native chat-completion destinations where the profile contains no explicit base URL.
const standardHosts={openai:'api.openai.com',claude:'api.anthropic.com',makersuite:'generativelanguage.googleapis.com',
    openrouter:'openrouter.ai',mistralai:'api.mistral.ai',deepseek:'api.deepseek.com',cohere:'api.cohere.ai',
    perplexity:'api.perplexity.ai',groq:'api.groq.com',ai21:'api.ai21.com',chutes:'llm.chutes.ai',electronhub:'api.electronhub.ai',
    nanogpt:'nano-gpt.com',xai:'api.x.ai',aimlapi:'api.aimlapi.com',moonshot:'api.moonshot.ai',fireworks:'api.fireworks.ai',
    cometapi:'api.cometapi.com',zai:'api.z.ai',pollinations:'gen.pollinations.ai',workers_ai:'api.cloudflare.com'};
const proxySources=new Set(['openai','claude','makersuite','mistralai','deepseek','xai','moonshot','zai']);
const issue=reason=>Object.assign(new Error('host-profile:'+reason),{kind:'host-profile',reason});
const address=value=>{
    try {const u=new URL(value);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u;}catch{}
    throw issue('invalid-endpoint');
};
// A display receipt is deliberately not a routable copy of a host profile.
const routeSegment = /^(?:v\d+(?:beta|alpha)?|api|openai|compatible-mode|coding|paas|tokenplan|personal|chat|completions|models|inference|generative|service|public)$/i;
function safeAddress(value) {
    if (!value) return null;
    try {
        const u=address(value);
        const path=u.pathname.split('/').filter(Boolean).map(segment=>routeSegment.test(segment)?segment:'…');
        return u.origin + (path.length ? '/'+path.join('/') : '');
    } catch { return null; }
}
function displayLabel(value) {
    if(typeof value!=='string')return '';
    const text=redactDiagnosticSecrets(value).trim();
    if(/[\r\n]|(?:authorization|bearer|api[-_ ]?key|password|secret)\s*[:= ]|\bsk-[\w-]{12,}|AIza[\w-]{20,}/i.test(text))return '…';
    if(/^https?:\/\//i.test(text))return safeAddress(text)??'…';
    return text.split(/[?#]/,1)[0].slice(0,200);
}
export function hostProfileDisplay(row) {
    if(!row || typeof row!=='object')return null;
    const url=safeAddress(row.address);
    let host='';
    try { const u=address('https://'+row.destinationHost);if(u.host===row.destinationHost)host=u.host; }catch{}
    return {name:displayLabel(row.name),provider:displayLabel(row.provider),model:displayLabel(row.model),destinationHost:host,address:url};
}
export function createHostConnections({service,context,script,proxies=()=>[],fetchImpl,profileHeaders=()=>''}){
    const get=()=>{
        if(typeof service?.getSupportedProfiles!=='function'||typeof service?.validateProfile!=='function'
            ||typeof context().ChatCompletionService?.createRequestData!=='function')throw issue('unsupported-host');
        if(context().extensionSettings?.disabledExtensions?.includes('connection-manager'))throw issue('manager-disabled');
        return service.getSupportedProfiles();
    };
    async function resolve(p){
        let mapping;
        try {mapping=service.validateProfile(p);} catch {throw issue('unsupported-profile');}
        const source=mapping.source, model=p.model;
        if(!p.id||typeof p.id!=='string')throw issue('invalid-id');
        if(mapping.selected!=='openai'||!source)throw issue('not-chat-completion');
        if(!model||typeof model!=='string')throw issue('missing-model');
        // Only honor a reverse proxy for native vendors that actually route through it.
        const proxy=p.proxy && p.proxy!=='None' && proxySources.has(source) ? proxies().find(item=>item.name===p.proxy) : null;
        if(p.proxy && p.proxy!=='None' && proxySources.has(source) && !proxy)throw issue('missing-proxy');
        const providerUrl=p['api-url'], endpoint=source==='custom'?address(providerUrl):proxy?.url?address(proxy.url):null;
        let host=endpoint?.host??standardHosts[source];
        if(source==='pollinations' && providerUrl==='anonymous')host='text.pollinations.ai';
        if(source==='siliconflow')host=providerUrl==='cn'?'api.siliconflow.cn':'api.siliconflow.com';
        if(source==='minimax')host=providerUrl==='cn'?'api.minimaxi.com':'api.minimax.io';
        // Some native providers need a region, tenant or deployment not represented by this profile contract.
        if(!host)throw issue('destination-unavailable');
        // Freeze the actual destination before awaiting the digest: ST may edit a profile in place.
        const id=p.id, name=p.name, secretId=p['secret-id'], preset=p.preset;
        const proxyConfig=proxy?.url ? {url:proxy.url,password:proxy.password} : null;
        const binding=await sha256Fingerprint(JSON.stringify([id,source,model,providerUrl??'',proxyConfig?.url??'',secretId??'']));
        const profileId=encodeURIComponent(id)+'~'+binding;
        return {summary:{id,profileId,...hostProfileDisplay({name,provider:source,model,destinationHost:host,address:endpoint?.href??'https://'+host}),available:true},
            proxy:proxyConfig,preset,providerUrl,secretId,source,model,endpoint};
    }
    async function list(){
        let profiles;
        try {profiles=get();}catch(error){return {available:false,reason:error.reason??'profiles-unavailable',profiles:[]};}
        const rows=await Promise.all(profiles.map(async p=>{
            try{return (await resolve(p)).summary;}
            catch(error){return {id:p.id,name:displayLabel(p.name),available:false,reason:error.reason??'invalid-profile'};}
        }));
        return {available:true,profiles:rows};
    }
    async function locate(ref){
        const cut=typeof ref==='string'?ref.lastIndexOf('~'):-1;
        if(cut<1)throw issue('invalid-id');
        let id;try{id=decodeURIComponent(ref.slice(0,cut));}catch{throw issue('invalid-id');}
        let rows;try{rows=get();}catch(error){throw error.kind==='host-profile'?error:issue('profiles-unavailable');}
        const p=rows.find(row=>row.id===id);
        if(!p)throw issue('deleted');
        const details=await resolve(p);if(details.summary.profileId!==ref)throw issue('changed');
        return details;
    }
    async function inspect(ref){
        if(!ref)return {available:false,reason:'not-selected'};
        try{return (await locate(ref)).summary;}
        catch(error){return {available:false,reason:error.reason??'invalid-profile'};}
    }
    async function generate(ref,params){
        throwIfAborted(params.signal);
        const {source,model,proxy,preset,providerUrl,secretId,endpoint}=await locate(ref);throwIfAborted(params.signal);
        const customHeaders=source==='custom'?profileHeaders({preset,endpoint}):'';
        if(typeof secretId==='string' && secretId.length>=8)registerDiagnosticSecrets([secretId]);
        if(endpoint?.search)registerDiagnosticSecrets([endpoint.search,endpoint.search.slice(1),...endpoint.search.slice(1).split('&'),...[...endpoint.searchParams.values()].filter(x=>x.length>=4)]);
        if(proxy?.password)registerDiagnosticSecrets([proxy.password]);
        if(customHeaders){
            const values=String(customHeaders).split(/\r?\n/).map(line=>line.slice(line.indexOf(':')+1).trim().replace(/^['"]|['"]$/g,''));
            registerDiagnosticSecrets([customHeaders,...values,...values.map(v=>v.replace(/^Bearer\s+/i,''))].filter(Boolean));
        }
        const fields={custom:'custom_url',zai:'zai_endpoint',siliconflow:'siliconflow_endpoint',minimax:'minimax_endpoint',pollinations:'pollinations_endpoint'};
        const data=context().ChatCompletionService.createRequestData({
            messages:requestMessages(params),model,chat_completion_source:source,
            // An empty explicit selection must never inherit the active story profile's key.
            secret_id:secretId||'fish-memory-no-selected-secret',stream:Boolean(params.stream),
            max_tokens:params.responseLength??auxiliaryResponseLength(params.purpose,params.input),
            ...(fields[source]?{[fields[source]]:providerUrl}:{}),...(proxy?.url?{reverse_proxy:proxy.url,proxy_password:proxy.password}:{}),
            ...(customHeaders?{custom_include_headers:customHeaders}:{}),
            ...(params.reasoningEffort && params.reasoningEffort!=='inherit'?{reasoning_effort:params.reasoningEffort}:{}),
        });
        const result=await postAuxiliary({params,context:context(),script,fetchImpl,api:'openai',data,url:'/api/backends/chat-completions/generate'});
        await locate(ref);throwIfAborted(params.signal);return result;
    }
    return {list,inspect,generate};
}
