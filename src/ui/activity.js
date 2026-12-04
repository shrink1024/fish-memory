import { scanProgress } from './lazy-copy.js';

/** Small, stable task feedback. No prompt text or timer-driven panel rerenders. */
export function elapsedLabel(startedAt, now = Date.now()) {
    const value = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt);
    if (!Number.isFinite(value)) return '';
    const seconds = Math.max(0, Math.floor((now - value) / 1000));
    return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

// Activity labels the backend emits as keys or short names. 换书迁移 / 对照新旧世界书 are the D10 follow-up labels.
const ACTIVITY_LABELS = { 'entry-change:merge': '正在生成合并方案', 'entry-change:condense': '正在生成精简方案', 'entry-change:save': '正在保存修改', 'memory-dialog': '正在处理对话修改',
    migration: '正在迁移到新世界书', 换书迁移: '正在迁移到新世界书', 对照新旧世界书: '正在对照新旧世界书' };

// D10: view().progress = {stage:'migration', phase, done, total}. The phase keys and their units follow the backend.
export const MIGRATION_PHASES = [['prepare', '读取并核对新世界书', ''], ['classify', '分类新增或有改动的条目', '批'], ['merge', '合并剧情修改与新原文', '条'],
    ['verify', '保存前再次核对', ''], ['save', '保存迁移结果', '']];
/** {index (1-based), total, name, count} for a migration progress, or null for another stage or an unknown phase. */
export function migrationStep(progress) {
    if (progress?.stage !== 'migration') return null;
    const at = MIGRATION_PHASES.findIndex(([key]) => key === progress.phase);
    if (at < 0) return null;
    const [, label, unit] = MIGRATION_PHASES[at], done = Number(progress.done), total = Number(progress.total);
    // classify reports 0/0 when every changed entry was settled without a model call.
    const none = progress.phase === 'classify' && total === 0, name = none ? '没有需要分类的条目' : label;
    const count = unit && Number.isFinite(done) && total > 0 ? `${Math.max(0, Math.min(done, total))} / ${total} ${unit}` : '';
    const fraction = Number.isFinite(done) && total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
    return { index: at + 1, total: MIGRATION_PHASES.length, name, count, progress: Math.max(0.02, (at + fraction) / MIGRATION_PHASES.length) };
}
const stepName = step => `${step.name}${step.count ? ` ${step.count}` : ''}`;
/** “正在迁移到新世界书 · 第 2 步，共 5 步 · 分类新增或有改动的条目 3 / 7 批”. */
export function migrationProgressText(progress) {
    const step = migrationStep(progress);
    if (!step) return '正在迁移到新世界书';
    return `正在迁移到新世界书 · 第 ${step.index} 步，共 ${step.total} 步 · ${stepName(step)}`;
}

export function createActivityIndicator(doc, { onStop, onRecover, now = Date.now, timers = doc.defaultView ?? globalThis } = {}) {
    const make = (tag, className) => { const node = doc.createElement(tag); node.className = className; return node; };
    const element = make('section', 'dwm-activity'); element.hidden = true; element.setAttribute('aria-label', '鱼忆运行状态');
    const mark = make('span', 'dwm-activity-mark'); mark.setAttribute('aria-hidden', 'true');
    const copy = make('div', 'dwm-activity-copy'), line = make('div', 'dwm-activity-line');
    const label = make('strong', 'dwm-activity-label'); label.setAttribute('role', 'status'); label.setAttribute('aria-live', 'polite');
    const clock = make('span', 'dwm-activity-clock'); clock.setAttribute('aria-live', 'off');
    const hint = make('span', 'dwm-activity-hint');
    const bar = make('div', 'dwm-activity-bar'), fill = make('i', '');
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '建立记忆进度'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.append(fill);
    const action = make('button', 'dwm-activity-stop'); action.type = 'button';
    const recover = make('button', 'dwm-activity-recover'); recover.type = 'button'; recover.hidden = true; recover.textContent = '重试补记';
    const dismiss = make('button', 'dwm-activity-dismiss'); dismiss.type = 'button'; dismiss.textContent = '收起';
    dismiss.setAttribute('aria-label', '收起鱼忆运行提示');
    line.append(label, clock); copy.append(line, hint, bar); element.append(mark, copy, action, recover, dismiss);
    let migrating = null, activity = null, progress = null, previous = null, context, notice = '', actionError = '', timer = null, stopping = null, destroyed = false, finishTimer = null, recovery = false, recoveryKind = 'maintain', dismissedInitialization = '';
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const tick = () => set(clock, activity ? elapsedLabel(activity.startedAt, now()) : '');
    function paint() {
        if (destroyed) return;
        element.hidden = !activity && !notice;
        element.dataset.phase = activity ? activity.phase : 'finished';
        // The narrow strip keeps the step in the title and the stage name on the hint line.
        const step = migrating ? migrationStep(migrating) : null;
        set(label, activity ? `鱼忆 · ${step ? `正在迁移到新世界书 · 第 ${step.index} 步，共 ${step.total} 步` : ACTIVITY_LABELS[activity.label] ?? activity.label}` : `鱼忆 · ${notice}`);
        const hintText = actionError || [step && `${stepName(step)}。`, activity?.hint].filter(Boolean).join('');
        set(hint, hintText); hint.hidden = !hintText;
        bar.hidden = progress === null;
        bar.setAttribute('aria-label', activity?.kind === 'migration' ? '迁移进度' : '建立记忆进度');
        if (progress !== null) { const percent = String(Math.round(progress * 100)); bar.setAttribute('aria-valuenow', percent); fill.style.width = `${percent}%`; }
        action.hidden = !activity;
        action.disabled = !activity?.cancellable || stopping === activity?.id || activity?.phase === 'cancelling';
        set(action, stopping === activity?.id || activity?.phase === 'cancelling' ? '正在停止…' : activity?.stopLabel || '停止任务');
        action.title = activity?.cancellable ? '' : activity?.hint || '正在保存，请稍候';
        dismiss.hidden = Boolean(activity); recover.hidden = Boolean(activity) || !recovery || !notice;
        set(recover, recoveryKind === 'initialize' ? '建立记忆 / 重试' : '重试补记');
        tick();
        if (activity && timer === null && timers.setInterval) timer = timers.setInterval(tick, 1000);
        if (!activity && timer !== null) { timers.clearInterval(timer); timer = null; }
    }
    action.addEventListener('click', async () => {
        if (!activity?.cancellable || action.disabled) return;
        const id = activity.id; stopping = id; actionError = ''; paint();
        try {
            const result = await onStop?.(id);
            if (result?.stopped === false && activity?.id === id) actionError = result.reason || '当前任务尚未停止。';
        }
        catch (error) { if (activity?.id === id) actionError = error?.message || '未能停止，请重试。'; }
        finally { if (stopping === id) { stopping = null; paint(); } }
    });
    recover.addEventListener('click', async () => { recover.disabled = true; try { await onRecover?.(recoveryKind); } finally { recover.disabled = false; } });
    dismiss.addEventListener('click', () => { dismissedInitialization = notice; notice = ''; paint(); });
    return {
        element,
        render(view) {
            if (destroyed) return;
            const nextContext = view.chatId ?? view.save?.id ?? view.sourceBook ?? '';
            if (context !== nextContext) { previous = null; notice = ''; dismissedInitialization = ''; context = nextContext; if (finishTimer !== null) timers.clearTimeout?.(finishTimer); finishTimer = null; }
            if (activity?.id !== view.activity?.id) actionError = '';
            activity = view.activity ?? null;
            migrating = activity?.kind === 'migration' && migrationStep(view.progress) ? view.progress : null;
            // Same whole-scan measure as 超级懒人模式, from the real batch counts.
            progress = activity?.kind === 'initialize' ? scanProgress(view.lazy?.status) : migrating ? migrationStep(migrating).progress : null;
            if (activity) { previous = activity; notice = ''; if (finishTimer !== null) timers.clearTimeout?.(finishTimer); finishTimer = null; }
            else if (previous) {
                notice = view.status || (view.error ? '本次处理未完成，已有资料保留' : '本次处理已结束');
                recovery = Boolean((previous.kind === 'maintain' && view.save?.initialized || previous.kind === 'initialize') && (view.error || view.autoPostPaused) && view.enabled !== false);
                recoveryKind = previous.kind === 'initialize' ? 'initialize' : 'maintain';
                previous = null;
                if (!view.error && !view.autoPostPaused && !/停止|取消|待补记|未完成/.test(notice) && timers.setTimeout) {
                    finishTimer = timers.setTimeout(() => { notice = ''; finishTimer = null; paint(); }, 4000);
                }
            }
            if (!activity && view.initialization && view.enabled !== false && !view.save?.initialized && view.initialization.state !== 'running') {
                if (dismissedInitialization !== view.initialization.message) notice = view.initialization.message;
                recovery = Boolean(view.initialization.retry); recoveryKind = 'initialize';
                if (finishTimer !== null) timers.clearTimeout?.(finishTimer); finishTimer = null;
            }
            if (!activity && view.enabled === false && recoveryKind === 'initialize') { notice = ''; recovery = false; }
            paint();
        },
        destroy() { destroyed = true; if (finishTimer !== null) timers.clearTimeout?.(finishTimer); if (timer !== null) timers.clearInterval(timer); timer = null; element.remove(); },
    };
}

/** Keep feedback above the native composer, also when the manager is closed. */
export function mountActivityFooter(doc, controller) {
    const indicator = createActivityIndicator(doc, { onStop: id => controller.requestStop(id),
        onRecover: kind => (kind === 'initialize' ? controller.initialize() : controller.maintain()).catch(() => {}) });
    indicator.element.className += ' dwm-activity-footer';
    let observer = null, destroyed = false;
    const place = () => {
        if (destroyed) return;
        const anchor = doc.querySelector('#form_sheld') ?? doc.querySelector('#send_form');
        if (anchor?.parentNode && indicator.element.parentNode !== anchor.parentNode) anchor.parentNode.insertBefore(indicator.element, anchor);
    };
    const render = (view = controller.view()) => { if (!destroyed) { indicator.render(view); indicator.element.classList.toggle('dwm-activity-claimed', Boolean(view.activityClaimed)); place(); } };
    const unsubscribe = controller.subscribe(render);
    render();
    const host = doc.querySelector('#sheld');
    if (host && doc.defaultView?.MutationObserver) {
        observer = new doc.defaultView.MutationObserver(place); observer.observe(host, { childList: true });
    }
    return { destroy() { destroyed = true; unsubscribe(); observer?.disconnect(); indicator.destroy(); } };
}
