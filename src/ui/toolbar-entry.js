/** Native icon styling, with an independent action outside the drawer protocol. */
export function mountToolbarEntry(doc, bindEntry) {
    const toolbar = doc.getElementById('top-settings-holder');
    if (!toolbar || doc.getElementById('dwm-toolbar-entry')) return null;
    const entry = doc.createElement('div'); entry.id = 'dwm-toolbar-entry'; entry.className = 'dwm-toolbar-entry';
    const button = doc.createElement('button'); button.id = 'dwm-toolbar-button'; button.type = 'button';
    // Like a pinned native surface, this nonmodal window owns its open state;
    // ST's global close-other-icons pass must not dim it while it stays open.
    button.className = 'dwm-toolbar-button drawer-icon drawerPinnedOpen fa-solid fa-fish fa-fw closedIcon';
    button.title = '鱼忆｜动态世界书与记忆'; button.setAttribute('aria-label', '打开鱼忆管理窗口');
    // The native keyboard helper clicks .drawer-icon on Enter. This is already
    // a real button: retain its default activation and prevent a second click.
    button.addEventListener('keydown', event => {
        if (['Enter', ' '].includes(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) event.stopPropagation();
    });
    bindEntry(button); entry.append(button);
    const worldInfoEntry = toolbar.querySelector(':scope > #WI-SP-button');
    if (worldInfoEntry) worldInfoEntry.after(entry); else toolbar.append(entry);
    return button;
}

/**
 * The wand (extensions) menu beside the composer. Hosts and themes restyle the
 * top bar in many ways, so this native list item is the entry that always works.
 */
export function mountWandEntry(doc, onOpen) {
    const menu = doc.getElementById('extensionsMenu');
    if (!menu || doc.getElementById('dwm-wand-entry')) return null;
    const item = doc.createElement('div'); item.id = 'dwm-wand-entry';
    item.className = 'list-group-item flex-container flexGap5 interactable'; item.tabIndex = 0;
    item.title = '鱼忆｜动态世界书与记忆'; item.setAttribute('role', 'button'); item.setAttribute('aria-label', '打开鱼忆管理窗口');
    const icon = doc.createElement('div'); icon.className = 'fa-solid fa-fish extensionsMenuExtensionButton';
    const label = doc.createElement('span'); label.textContent = '鱼忆';
    item.append(icon, label);
    item.addEventListener('click', event => onOpen(event));
    item.addEventListener('keydown', event => {
        if (['Enter', ' '].includes(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); onOpen(event); }
    });
    menu.append(item);
    return item;
}

/**
 * Recover when a host/theme mounts or replaces its toolbar or wand menu after
 * extension boot. The toolbar icon is optional (设置 → 常用); the wand entry is not.
 */
export function watchToolbarEntry(doc, bindEntry, Observer = doc.defaultView?.MutationObserver, { visible = () => true, onOpen = null } = {}) {
    let button = null, stopped = false;
    const refresh = () => {
        if (stopped) return;
        const present = doc.getElementById('dwm-toolbar-entry');
        if (visible()) { if (!present) button = mountToolbarEntry(doc, bindEntry); }
        else if (present) { present.remove(); button = null; }
        if (onOpen && !doc.getElementById('dwm-wand-entry')) mountWandEntry(doc, onOpen);
    };
    refresh();
    const observer = Observer ? new Observer(refresh) : null;
    if (doc.body) observer?.observe(doc.body, { childList: true, subtree: true });
    return { refresh, destroy() {
        stopped = true; observer?.disconnect(); button?.parentNode?.remove();
        doc.getElementById('dwm-toolbar-entry')?.remove(); doc.getElementById('dwm-wand-entry')?.remove();
    } };
}

const ICON_KEY = 'dwm-toolbar-icon';
/** Per-device preference, like the bubble dock. Storage may be unavailable. */
export function toolbarIconPreference(storage) {
    let shown = true;
    try { shown = storage?.getItem(ICON_KEY) !== 'off'; } catch { /* default on */ }
    return { get: () => shown, set(value) { shown = Boolean(value); try { storage?.setItem(ICON_KEY, shown ? 'on' : 'off'); } catch { /* keep in memory */ } } };
}
