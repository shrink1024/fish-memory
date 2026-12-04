// Rebuild a fresh chat baseline from the portable worldbook, never from an old chat journal.
import { createEntry, makeSourceEntry, splitSourceText, validateSave } from './state.js';
import { encodeSave, savedCapacityPercent } from './storage-codec.js';
import { isDatabaseExport, sourceBookChanges } from './source-book.js';
import { compileRules, discoverRules, evaluateRules } from '../rules/index.js';
import { invariant, plainText } from './util.js';

export const isFishWorldbook = marker => marker?.format === 'fish-memory-worldbook' && marker.version === 1;

export function uniqueWorldbookTitles(rows, titleOf) {
    const result=new Map();
    for(const row of rows){const title=titleOf(row);result.set(title,result.has(title)?null:row);}
    return result;
}

function portableSegments(row, info) {
    if (!info?.segments) return splitSourceText(row.content); // Older exports did not record edit permissions.
    let offset = 0;
    invariant(Array.isArray(info.segments) && info.segments.length <= 4096, 'export-reuse:segments');
    const segments = info.segments.map(({ length, writable }, index) => {
        invariant(Number.isSafeInteger(length) && length >= 0 && typeof writable === 'boolean', 'export-reuse:segment');
        const start = offset;
        offset += length;
        invariant(offset <= row.content.length, 'export-reuse:segment-length');
        return { id: index ? `body-${index}` : 'body', text: row.content.slice(start, offset), writable };
    });
    invariant(offset === row.content.length && segments.length, 'export-reuse:segment-length');
    return segments;
}

export async function prepareExportReuse({ document, primary, primaryMarker, boundExport, save }, progress = () => {}) {
    let book = document;
    if (typeof document === 'string') {
        try { book = JSON.parse(document); }
        catch { throw new Error('export-reuse:invalid-json'); }
    }
    const marker = book?.fishMemoryExport;
    if (marker?.format === 'fish-memory-worldbook') invariant(isFishWorldbook(marker), 'export-reuse:unsupported-version');
    invariant(isFishWorldbook(marker) && book.entries && typeof book.entries === 'object', 'export-reuse:not-fish-export');
    const rows = Object.values(book.entries);
    const rules = discoverRules(primary), config = new Set(rules.configEntryUids.map(String)), compiled = compileRules(rules.script);
    const excluded = row => save.preferences?.excludeDatabaseExports && isDatabaseExport(row);
    const uidMap = new Map(), entries = {};
    for (const row of primary) {
        if (config.has(String(row.uid)) || excluded(row)) continue;
        invariant(!uidMap.has(String(row.uid)), 'export-reuse:duplicate-source');
        uidMap.set(String(row.uid), row);

    }
    for (const row of rows) {
        invariant(row && (typeof row.uid === 'string' || Number.isSafeInteger(row.uid)) && typeof row.content === 'string', 'export-reuse:invalid-row');

    }
    const titleMap=uniqueWorldbookTitles([...uidMap.values()],r=>r.comment), uniqueRows=uniqueWorldbookTitles(rows,r=>r.comment);
    if (!boundExport && isFishWorldbook(primaryMarker) && rows.length === primary.length) {
        const byId = new Map(primary.map(row => [String(row.uid), row]));
        boundExport = rows.every(row => {
            const native = byId.get(String(row.uid));
            return native && native.comment === row.comment && native.content === row.content
                && Boolean(native.disable) === Boolean(row.disable) && Boolean(native.constant) === Boolean(row.constant);
        });
    }
    const seen = new Set(), used = new Set();
    let count = 0, preservedNative = 0;
    for (let i = 0; i < rows.length; i++) {
        if (i % 200 === 0) { progress(i, rows.length); await new Promise(resolve => setTimeout(resolve, 0)); }
        const row = rows[i], id = String(row.uid);
        invariant(!seen.has(id), 'export-reuse:duplicate-uid'); seen.add(id);
        if (excluded(row) || row.comment?.trim() === '[DWM Rules]') continue;
        plainText(row.content, '源条目正文', 10000000);
        const info = Object.hasOwn(marker.rows ?? {}, id) ? marker.rows[id] : null;
        // An explicit new-export origin outranks display names. Old exports renumbered
        // UIDs from zero, so never equate a legacy export UID with an unrelated native UID.
        let native;
        if (boundExport) native = uidMap.get(id);
        else if (info) native = info.source?.book === save.bookName ? uidMap.get(String(info.source.uid)) : undefined;
        else if (!marker.rows && uniqueRows.get(row.comment) === row) native = titleMap.get(row.comment);
        let sourceEntry;
        if (native) {
            invariant(!used.has(String(native.uid)), 'export-reuse:duplicate-origin');
            used.add(String(native.uid));
            sourceEntry = makeSourceEntry(save.bookName, native);
            sourceEntry.source.baselineSegments = sourceEntry.segments;
        }
        const tier = row.disable ? 'off' : row.constant ? 'constant' : 'onDemand';
        const entry = createEntry({
            id:sourceEntry?.id ?? `import:worldbook:${id}`, source:sourceEntry?.source,
            origin:sourceEntry ? undefined : 'import', title:row.comment || `条目 ${id}`,
            kind:info?.kind ?? 'fact', intro:info?.intro ?? '',
            retrieveWhen:info?.retrieveWhen ?? (Array.isArray(row.key) ? row.key.filter(key=>typeof key === 'string').join('、').slice(0,4000) : ''), important:info?.important === true,
            needsReview:!info, importanceIndependent:true, segments:portableSegments(row, info), tier, enabled:tier !== 'off', constant:tier === 'constant',
        });
        if (evaluateRules(compiled, entry).locked) for (const segment of entry.segments) segment.writable = false;
        entries[entry.id] = entry; count++;
    }
    // Native rows absent from the export remain native until separately scanned.
    for (const [uid, row] of uidMap) if (!used.has(uid)) {
        const original = makeSourceEntry(save.bookName, row);
        original.status = 'deferred'; original.enabled = false;
        original.source.baselineSegments = original.segments;
        entries[original.id] = original; preservedNative++;
    }
    progress(rows.length, rows.length);
    invariant(!save.initialized, 'export-reuse:already-initialized');
    const data = { ...save.data, entries };
    const next = { ...save, initialized:true, revision:save.revision + 1, data, base:structuredClone(data), preferences:{...save.preferences} };
    delete next.initializationCheckpoint; delete next.preferences.autoInitialization;
    validateSave(next);
    const encoded = encodeSave(next);
    return { next, encoded, count, preservedNative, capacityPercent:savedCapacityPercent(next),
        sourceChanges:sourceBookChanges(next, primary, rules.configEntryUids) };
}

// Browsers run parsing, validation and pool encoding in a module worker.
// The cooperative path also supports non-browser hosts without Worker.
export function buildExportReuse(input, signal, onProgress) {
    const locally = () => prepareExportReuse(input, (done,total) => {
        if (signal.aborted) throw signal.reason;
        onProgress(done,total);
    });
    if (typeof Worker === 'undefined') return locally();
    return new Promise((resolve, reject) => {
        let worker;
        try { worker = new Worker(new URL('./export-reuse-worker.js', import.meta.url), {type:'module'}); }
        catch { resolve(locally()); return; }
        const finish = (fn, value) => { worker.terminate(); signal.removeEventListener('abort', abort); fn(value); };
        const abort = () => finish(reject, signal.reason);
        signal.addEventListener('abort', abort, {once:true});
        if (signal.aborted) { abort(); return; }
        worker.onmessage = ({data}) => {
            if (data.progress) { onProgress(...data.progress); return; }
            if (data.error) finish(reject, Object.assign(new Error(data.error.message), {kind:data.error.kind}));
            else finish(resolve, data.result);
        };
        worker.onerror = () => {
            worker.terminate(); signal.removeEventListener('abort', abort);
            resolve(locally());
        };
        try { worker.postMessage(input); } catch (error) { finish(reject, error); }
    });
}
