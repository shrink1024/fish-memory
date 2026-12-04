/** A player's explicit send tier overrides only the native enable switch. */
export function passesSourceSwitch(entry) {
    if (entry?.source && entry.tier === 'off') return false;
    if (entry?.source && (entry.tier === 'constant' || entry.tier === 'onDemand')) return entry.status !== 'deferred';
    return (entry?.source?.metadata ?? entry)?.disable !== true;
}

// Only machine-namespaced exported tables and their wrappers, never ordinary titles.
const DATABASE_EXPORT = /^TavernDB-ACU-(?:CustomExport|ReadableDataTable|OutlineTable|ImportantPersonsIndex|PersonsHeader|MemoryStart|MemoryEnd|WrapperStart|WrapperEnd)(?:$|[-:])/u;
export const isDatabaseExport = raw => typeof raw?.comment === 'string' && DATABASE_EXPORT.test(raw.comment.trim());
export const excludeExport = (save,raw) => save?.preferences?.excludeDatabaseExports === true && isDatabaseExport(raw);

// Compare the author's current source with this save's initialization baseline.
// Canonical text is used rather than a lossy hash, including activation metadata.
function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    return value;
}
// On/off and blue/green switches are flipped at runtime by card scripts. They
// decide whether an entry is used this turn, not what the author wrote, so they
// are read live (nativeSwitchOverlay) instead of blocking sends as a change.
const SWITCHES = ['disable', 'constant'];
function comparableMetadata(entry, compareSelective) {
    // Native editor drag ordering is presentation only; insertion order uses
    // the separate `order` field and must still invalidate the baseline.
    const { displayIndex: _displayIndex, ...metadata } = entry ?? {};
    for (const key of SWITCHES) delete metadata[key];
    // Compare effective native values, not the serialization shape. Helper
    // get/update/replace writes defaults across the whole book (4.11.2 fixture
    // in source-normalization.test.js). Keep unknown fields strict.
    const defaults = { comment: '', content: '', key: [], keysecondary: [], selectiveLogic: 0, scanDepth: null, vectorized: false,
        role: 0, depth: 4, order: 100, excludeRecursion: false, preventRecursion: false,
        addMemo: true, matchPersonaDescription: false, matchCharacterDescription: false,
        matchCharacterPersonality: false, matchCharacterDepthPrompt: false, matchScenario: false,
        matchCreatorNotes: false, group: '', groupOverride: false, groupWeight: 100,
        caseSensitive: null, matchWholeWords: null, useGroupScoring: null, automationId: '',
        ignoreBudget: false, outletName: '', triggers: [] };
    for (const [key, value] of Object.entries(defaults)) metadata[key] ??= value;
    for(const key of ['key','keysecondary'])if(Array.isArray(metadata[key]))metadata[key]=metadata[key].map(value=>{
        if(typeof value!=='string')return value;
        const match=value.match(/^\/(.*)\/([a-z]*)$/s);if(!match)return value;
        try{return new RegExp(match[1],match[2]).toString();}catch{return value;}
    });
    if(metadata.uid!==undefined)metadata.uid=String(metadata.uid);
    metadata.probability = entry?.useProbability ? entry.probability : 100;
    delete metadata.useProbability;
    for (const key of ['sticky', 'cooldown', 'delay', 'delayUntilRecursion']) {
        if (metadata[key] == null || metadata[key] === false || metadata[key] === 0) metadata[key] = 0;
    }
    // Secondary-key enablement is dormant without keys or under a blue lamp;
    // the helper derives this flag from its strategy enum when writing back.
    if (!compareSelective) delete metadata.selective;
    else metadata.selective ??= false;
    metadata.characterFilter = { isExclude: false, names: [], tags: [], ...(metadata.characterFilter ?? {}) };
    for(const [key,value] of Object.entries({isExclude:false,names:[],tags:[]}))metadata.characterFilter[key]??=value;
    if (metadata.extensions && typeof metadata.extensions === 'object' && !Array.isArray(metadata.extensions)) {
        const { display_index: _displayIndexExtension, ...extensions } = metadata.extensions;
        if (Object.keys(extensions).length) metadata.extensions = extensions;
        else delete metadata.extensions;
    }
    return canonical(metadata);
}
export function sourceMatches(source, raw) {
    const compareSelective = Boolean(source?.metadata?.keysecondary?.length || raw?.keysecondary?.length)
        && !source?.metadata?.constant && !raw?.constant;
    return Boolean(source && raw && source.original === (raw.content ?? '')
        && JSON.stringify(comparableMetadata(source.metadata, compareSelective)) === JSON.stringify(comparableMetadata(raw, compareSelective)));
}
function compareBook(save, raw, configEntryUids = []) {
    if (!save?.initialized) return { changed: false, added: [], removed: [], updated: [] };
    const rawByUid = new Map(raw.map(e=>[String(e.uid),e]));
    const sources = entries => new Map(Object.values(entries ?? {}).filter(entry => entry?.source && !excludeExport(save,rawByUid.get(String(entry.source.uid)) ?? entry.source.metadata)).map(entry => [String(entry.source.uid), entry.source]));
    // An incremental sync updates the baseline and is replayed like any commit.
    // Rolling back across it restores the old live sources, so check both.
    const baseline = sources(save.base.entries), live = sources(save.data?.entries);
    const config = new Set(configEntryUids.map(String));
    const current = new Map(raw.filter(entry => !config.has(String(entry.uid)) && !excludeExport(save,entry)).map(entry => [String(entry.uid), entry]));
    const added = [], removed = [], updated = [], held = [];
    const differs = (old, entry) => !sourceMatches(old, entry);
    for (const [uid, entry] of current) {
        const old = baseline.get(uid), used = live.get(uid);
        if (!old && !used) added.push(String(entry.comment || uid));
        else if ((old && differs(old, entry)) || (used && differs(used, entry)) || !old) {
            const pending = Object.values(save.sourceHeld ?? {}).find(item => item.next?.source?.book === used?.book
                && String(item.next.source.uid) === uid && sourceMatches(item.next.source, entry));
            if (pending) held.push({ id: pending.next.id, title: String(entry.comment || uid), book: used.book,
                resolutionId: pending.resolutionId, choices: ['adopt-source', 'keep-current'] });
            else updated.push(String(entry.comment || uid));
        }
    }
    for (const uid of new Set([...baseline.keys(), ...live.keys()])) if (!current.has(uid)) removed.push(String((baseline.get(uid) ?? live.get(uid)).metadata?.comment || uid));
    // Entries skipped at scan time (off in the book) that the book now turns on:
    // sent natively until scanned; offered for an optional sync, never blocking.
    // Entries the auxiliary provider refused are not offered again: the same scan would be refused.
    const pendingScan = Object.values(save.data?.entries ?? {}).filter(entry => entry.status === 'deferred' && entry.source
        && !entry.tier && !entry.scanBlocked && current.get(String(entry.source.uid)) && !current.get(String(entry.source.uid)).disable).map(entry => entry.title);
    return { changed: Boolean(added.length || removed.length || updated.length), added, removed, updated, pendingScan, held };
}

/** External books only manage explicitly imported UIDs; newly added source
 * entries do not silently expand this save's paid processing scope. */
export function sourceBookChanges(save, raw, configEntryUids = [], extraBooks = {}) {
    if (!save?.initialized) return { changed: false, added: [], removed: [], updated: [] };
    const forBook = (book, entries) => Object.fromEntries(Object.entries(entries ?? {}).filter(([,e]) => e.source?.book === book));
    const scoped = book => ({ ...save, base: { ...save.base, entries: forBook(book, save.base.entries) }, data: { ...save.data, entries: forBook(book, save.data.entries) } });
    const result = compareBook(scoped(save.bookName), raw, configEntryUids);
    const names = new Set([...Object.values(save.base.entries), ...Object.values(save.data.entries)].map(e => e.source?.book).filter(b => b && b !== save.bookName));
    const unavailable = [];
    for (const book of names) {
        if (!Array.isArray(extraBooks[book])) { unavailable.push(book); continue; }
        const scope = scoped(book), ids = new Set([...Object.values(scope.base.entries), ...Object.values(scope.data.entries)].map(e => String(e.source.uid)));
        const change = compareBook(scope, extraBooks[book].filter(e => ids.has(String(e.uid))));
        // A copied external entry survives removal from its optional update source.
        for (const key of ['added','updated','pendingScan']) result[key] = [...(result[key] ?? []), ...(change[key] ?? []).map(title => `${book} · ${title}`)];
        result.held.push(...change.held);
        result.changed ||= Boolean(change.added.length || change.updated.length);
    }
    if (unavailable.length) result.unavailable = unavailable;
    return result;
}

/** Selection and injection follow the book's live switches for entries the
 * player has not tiered. Returns the same save when nothing differs. Never-
 * scanned entries stay out of selection; the adapter sends them natively. */
export function nativeSwitchOverlay(save, raw, extraBooks = {}, { applySwitches = true } = {}) {
    if (!save?.initialized || !Array.isArray(raw)) return save;
    const current = new Map(raw.map(entry => [`${save.bookName}\0${entry.uid}`, entry]));
    for (const [book, entries] of Object.entries(extraBooks)) for (const entry of entries ?? []) current.set(`${book}\0${entry.uid}`, entry);
    let view = null;
    for (const entry of Object.values(save.data.entries)) {
        if (!entry.source) continue;
        const native = current.get(`${entry.source.book}\0${entry.source.uid}`);
        if (excludeExport(save,native ?? entry.source.metadata)) {
            view ??= structuredClone(save);
            delete view.data.entries[entry.id];
            continue;
        }
        if (!applySwitches || !native || entry.tier) continue;
        const enabled = !native.disable && entry.status !== 'deferred', constant = Boolean(native.constant);
        if (enabled === entry.enabled && constant === Boolean(entry.constant)) continue;
        view ??= structuredClone(save);
        Object.assign(view.data.entries[entry.id], { enabled, constant });
    }
    return view ?? save;
}
