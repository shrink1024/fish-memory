import { clone, uid, invariant } from './util.js';
import { entryText, sourceId, makeSourceEntry, validateSave } from './state.js';
import { excludeExport, sourceMatches } from './source-book.js';
import { isFishWorldbook, uniqueWorldbookTitles } from './export-reuse.js';
import { discoverRules, compileRules, applyRules, evaluateRules } from '../rules/index.js';
import { auditChanges, diffData } from './operations.js';

function similarity(left,right) {
    const normalize=s=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
    const a=normalize(left),b=normalize(right);if(!a||!b)return 0;if(a===b)return 1;
    const pairs=new Map();for(let i=1;i<a.length;i++){const k=a.slice(i-1,i+1);pairs.set(k,(pairs.get(k)??0)+1);}
    let hits=0;for(let i=1;i<b.length;i++){const k=b.slice(i-1,i+1),n=pairs.get(k)??0;if(n){hits++;pairs.set(k,n-1);}}
    return 2*hits/Math.max(1,a.length+b.length-2);
}
const touched=(e,base)=>Boolean(e&&(entryText(e)!==e.source.original || e.tier ||
    base&&['title','intro','kind','retrieveWhen','important'].some(k=>e[k]!==base[k])));
export function compareMigration(save,raw,newBook,marker) {
    const rules=discoverRules(raw),config=new Set(rules.configEntryUids.map(String));
    const current=raw.filter(r=>!config.has(String(r.uid))&&!excludeExport(save,r));
    const old=new Map();
    for(const e of [...Object.values(save.base.entries), ...Object.values(save.data.entries)])
        if(e.source?.book===save.bookName)old.set(String(e.source.uid),e);
    const byUid=new Map(current.map(r=>[String(r.uid),r]));
    invariant(byUid.size===current.length,'migration:duplicate-uid');
    const oldTitle=e=>e.source.metadata?.comment??'';
    const oldNames=uniqueWorldbookTitles([...old.values()],oldTitle),newNames=uniqueWorldbookTitles(current,r=>r.comment);
    const used=new Set(), byNew=new Map(), plan={planId:uid('migration'),oldBook:save.bookName,newBook,same:[],changed:[],added:[],removed:[],unsure:[]};
    const pair=(row,e,uncertain=false)=>{
        invariant(!used.has(e.id)&&!byNew.has(row),'migration:ambiguous-origin');used.add(e.id);byNew.set(row,e);
        const title=row.comment || String(row.uid),item={key:e.id,oldId:e.id,uid:row.uid,title,oldTitle:e.title,newTitle:title,storyChanged:touched(e,save.base.entries[e.id])};
        if(uncertain){item.similarity=similarity(e.source.original,row.content??'');item.suggested=item.similarity>=0.75?'same':'different';plan.unsure.push(item);}
        else {const aligned={...e.source,metadata:{...e.source.metadata,uid:row.uid}};
            (sourceMatches(aligned,row)?plan.same:plan.changed).push(item);}
    };
    const portable=isFishWorldbook(marker);
    for(const r of current){
        const origin=portable && marker.rows?.[r.uid]?.source;
        if(origin?.book===save.bookName&&old.has(String(origin.uid)))pair(r,old.get(String(origin.uid)));
    }
    // Ordinary editions retain native UIDs. Legacy portable exports renumbered them, so only use unique titles there.
    for(const r of current)if(!portable&&!byNew.has(r)){const e=old.get(String(r.uid));if(e&&!used.has(e.id)&&oldTitle(e)===r.comment)pair(r,e);}
    for(const r of current)if(!byNew.has(r)&&(!portable||!marker.rows)){
        const e=oldNames.get(r.comment);if(r.comment && e&&!used.has(e.id)&&newNames.get(r.comment)===r)pair(r,e);
    }
    for(const r of current)if(!byNew.has(r)){
        const e=old.get(String(r.uid));
        if(!portable && e&&!used.has(e.id))pair(r,e,true);
        else plan.added.push({key:sourceId(newBook,r.uid),uid:r.uid,title:r.comment||String(r.uid)});
    }
    for(const e of old.values())if(!used.has(e.id))plan.removed.push({key:e.id,oldId:e.id,title:e.title,storyChanged:touched(e,save.base.entries[e.id])});
    return plan;
}

function remapArchive(save, plan, pairs, retained, removed, rows) {
    const next=clone(save), names=new Map(pairs.map(p=>[p.oldId,sourceId(plan.newBook,p.uid)]));
    for(const key of retained)names.set(key,uid('retained'));
    const targetRows=new Map(pairs.map(p=>[p.oldId,rows.get(String(p.uid))]));
    // A previously imported copy of the newly bound book has its own play history. Keep it as independent material.
    for(const e of [...Object.values(next.base.entries),...Object.values(next.data.entries)])if(e.source?.book===plan.newBook && !names.has(e.id)){
        names.set(e.id,uid('retained'));retained.add(e.id);
    }
    const id=x=>names.get(x)??x;
    const convert=e=>{
        if(!e)return e;
        const original=e.id,r=targetRows.get(original);
        e.id=id(original);e.lineage=e.lineage?.map(id)??[];
        if(retained.has(original)||(!r&&e.source?.book===plan.oldBook)){e.source=null;e.origin='import';}
        else if(r && e.source){e.source={...e.source,book:plan.newBook,uid:r.uid,metadata:{...e.source.metadata,uid:r.uid}};delete e.source.external;}
        return e;
    };
    const mapEntries=entries=>Object.fromEntries(Object.entries(entries??{}).filter(([key])=>!removed.has(key))
        .map(([key,e])=>[id(key),convert(e)]));
    for(const data of [next.base,next.data])data.entries=mapEntries(data.entries);
    const refs=r=>{if(r.targetId)r.targetId=id(r.targetId);if(r.sourceIds)r.sourceIds=r.sourceIds.map(id);};
    for(const c of next.journal){c.patch.entries=mapEntries(c.patch.entries);if(c.entryChange)refs(c.entryChange);
        for(const m of c.merges??[])refs(m);if(c.restoreEntry)c.restoreEntry.id=id(c.restoreEntry.id);if(c.sourceResolution)c.sourceResolution.id=id(c.sourceResolution.id);}
    for(const r of next.audit){r.entryId=id(r.entryId);if(r.merge)refs(r.merge);}
    next.sourceHeld=Object.fromEntries(Object.entries(next.sourceHeld??{}).filter(([key])=>!removed.has(key)&&!retained.has(key))
        .map(([key,h])=>[id(key),{...h,next:convert(h.next)}]));
    if(next.entryChanges){
        const remapRemoved=records=>Object.fromEntries(Object.entries(records??{}).map(([k,v])=>{
            if(v){v.id=id(v.id);if(v.targetId)v.targetId=id(v.targetId);if(v.lineage)v.lineage=v.lineage.map(id);}
            return [id(k),v];
        }));
        next.entryChanges.removed=remapRemoved(next.entryChanges.removed);
        for(const slot of ['undo','automaticUndo']){
            const u=next.entryChanges[slot];if(!u)continue;
            if(Object.keys(u.before).some(k=>retained.has(k)||removed.has(k))){delete next.entryChanges[slot];continue;}
            u.before=mapEntries(u.before);u.after=mapEntries(u.after);u.removedBefore=remapRemoved(u.removedBefore);
        }
    }
    next.bookName=plan.newBook;delete next.initializationCheckpoint;return next;
}

export async function migratedArchive(save,raw,plan,decisions,scan,merge) {
    const allowed=new Map([...plan.unsure.map(p=>[p.key,['same','different']]),...plan.removed.map(p=>[p.key,['keep','delete']])]);
    for(const [key,value] of Object.entries(decisions))invariant(allowed.get(key)?.includes(value),'migration:decision');
    const rows=new Map(raw.map(r=>[String(r.uid),r])),pairs=[...plan.same,...plan.changed],added=[...plan.added],retained=new Set(),removed=new Set();
    for(const p of plan.removed)((decisions[p.key]??(p.storyChanged?'keep':'delete'))==='keep'?retained:removed).add(p.oldId);
    for(const p of plan.unsure){
        if((decisions[p.key]??p.suggested)==='same')pairs.push(p);
        else{added.push(p);(p.storyChanged?retained:removed).add(p.oldId);}
    }
    const draft=remapArchive(save,plan,pairs,retained,removed,rows);
    const before=clone(draft.data), pending=[], previousByNew=new Map(), held=[];
    const rule=compileRules(discoverRules(raw).script);
    for(const p of pairs){
        const row=rows.get(String(p.uid)),id=sourceId(plan.newBook,row.uid),live=draft.data.entries[id],base=draft.base.entries[id];
        const prior=live??base;
        if(!prior)throw new Error('migration:missing-baseline');
        if(prior.source.original!==(row.content??'')){
            previousByNew.set(id,{live:prior,base:base??prior});pending.push(makeSourceEntry(plan.newBook,row));continue;
        }
        if(draft.sourceHeld[id]&&!sourceMatches(draft.sourceHeld[id].next.source,row))delete draft.sourceHeld[id];
        for(const e of [base,live].filter(Boolean)){
            const oldTitle=e.source.metadata.comment;
            e.source.metadata=clone(row);e.source.original=row.content??'';
            if(e.title===oldTitle)e.title=row.comment||String(row.uid);
            if(!e.tier){e.constant=Boolean(row.constant);e.enabled=!row.disable&&e.status!=='deferred';}
        }
    }
    for(const p of added)pending.push(makeSourceEntry(plan.newBook,rows.get(String(p.uid))));
    const result=await scan(pending), merges=[];
    const accepted=applyRules(result,rule).entries;
    for(const e of accepted){
        invariant(!e.scanBlocked,'migration:refused');e.source.baselineSegments=clone(e.segments);
        const previous=previousByNew.get(e.id), old=previous?.live;
        if(old && entryText(old)!==old.source.original){
            const writable=x=>x.segments.filter(s=>s.writable).map(s=>s.text).join('');
            if(!old.segments.some(s=>s.writable)||!e.segments.some(s=>s.writable)||evaluateRules(rule,old).locked){
                draft.sourceHeld[e.id]={next:e,resolutionId:uid('migration-held')};held.push(e.id);continue;
            }
            merges.push({id:e.id,title:e.title,next:e,used:old,current:writable(old),oldSource:writable(previous.base)});
        }
        draft.base.entries[e.id]=clone(e);
        draft.data.entries[e.id]=old?{...e,title:old.title!==previous.base.title?old.title:e.title,
            ...(old.tier?{tier:old.tier,enabled:old.tier!=='off'}:{}),scopeId:old.scopeId,
            evidence:old.evidence,lastEvidence:old.lastEvidence,lineage:old.lineage,version:old.version+1}:clone(e);
        if(old)for(const field of ['intro','retrieveWhen','important','identityNames','importanceIndependent']){
            if(JSON.stringify(old[field])!==JSON.stringify(previous.base[field])&&old[field]!==undefined)draft.data.entries[e.id][field]=clone(old[field]);
        }
        delete draft.sourceHeld[e.id];
    }
    if(merges.length)for(const m of await merge(merges)){
        if(m.held){const p=previousByNew.get(m.id);draft.sourceHeld[m.id]={next:draft.base.entries[m.id],resolutionId:uid('migration-held')};
            draft.data.entries[m.id]=p.live;draft.base.entries[m.id]=p.base;held.push(m.id);}
        else draft.data.entries[m.id].segments=m.segments;
    }
    // Re-apply new author locks to unchanged data as well.
    draft.data.entries=Object.fromEntries(applyRules(Object.values(draft.data.entries),rule).entries.map(e=>[e.id,e]));
    const at=new Date().toISOString();
    draft.journal.push({id:uid('commit'),anchorLength:draft.processed.length,endKey:draft.processed.at(-1)??null,
        reason:'source-sync',patch:diffData(before,draft.data),inventoryDisabledAt:draft.inventoryDisabledAt});
    for(const record of auditChanges(before,draft.data,'source-migration',at))draft.audit.push(record);
    validateSave(draft);
    return {draft,held,scanned:pending.length,retained:retained.size,removed:removed.size};
}
