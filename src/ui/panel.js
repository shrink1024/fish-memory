import { parseSupplementaryMemory } from '../core/transfer.js';
import { buildRuleDocument, compileRules, formToScript } from '../rules/index.js';
import { diffText } from './diff.js';
import { createTraceViewer } from './trace-viewer.js';
import { createPromptPreview } from './prompt-preview.js';
import { createActivityIndicator, migrationProgressText } from './activity.js';
import { DEFAULT_SETTINGS, MAINTENANCE_EVERY_MAX, templateHint, entryTier, gatedTier } from '../core/state.js';
import { lazyAttention, lazyHeadline, lazyRecord, lazyClock, lazyRetryNote, hostProvider, hostAddress, hostChanges, hostChangeText, HOST_HIDDEN_CHANGE } from './lazy-copy.js';

const TIERS = [['constant', '常驻', '每轮都发送'], ['onDemand', '按需', '发送前由鱼忆判断要不要发'], ['off', '关闭', '不发送，后台也不再更新']];
const TIER_NAMES = Object.fromEntries(TIERS.map(([id, name]) => [id, name]));
const TOAST_MS = 4500; // matches the dwm-toast animation in style.css
const KIND_NAMES = { fact: '设定', rule: '规则', npc: '人物', npc_pool: '路人', event: '事件', inventory: '物品' };
const TASK_NAMES = { initialize: '扫描世界书', strategy: '统合记忆策略', maintain: '后台整理', select: '发送前选材', compact: '整理事件', preferences: '扫描预设', sourceMerge: '合并原书更新', memoryDialog: '对话修改',
    migrationClassify: '换书迁移 · 分类条目', migrationMerge: '换书迁移 · 合并剧情' };
const REASONS = { 'extra-book': '从其他世界书加入', maintenance: '后台整理', compact: '整理记忆', compaction: '整理记忆', 'source-sync': '同步原书', 'inventory-catchup': '补记物品',
    edit: '编辑正文', reset: '复原', classify: '调整保护', promote: '晋升人物', 'promote-from-pool': '从路人建立条目',
    tier: '调整档位', tiers: '批量调整档位', 'tier-reset': '恢复扫描档位', 'import-memory': '导入旧总结',
    'restore-entry': '复原', 'source-held-resolve': '处理原书新版本', 'entry-delete': '删除资料', 'entry-merge': '合并资料', 'entry-condense': '精简资料',
    'entry-undo': '撤销', 'automatic-merge': '整理记忆 · 自动合并', 'rollback-remove': '删楼回退',
    'summary-edit': '修改故事脉络', 'summary-edit-undo': '撤销脉络修改', dialog: '对话修改',
    'database-exports-excluded': '排除数据库插件条目', 'database-exports-restored': '恢复数据库插件条目' };
// Rejected records keep the old text; they explain why one change was not applied.
const REJECTED = { 'patch-not-found': '要修改的原句在正文中找不到', 'patch-ambiguous': '要修改的原句在正文中出现了多次，无法确定位置',
    'patch-overlap': '与同一次整理的另一处修改范围重叠', 'patch-duplicate-update': '同一次整理重复修改了这条资料', 'patch-protected': '要修改的部分受保护',
    'patch-protected-reference': '修改会复制受保护的内容', 'patch-segment-missing': '要修改的段落已不存在', 'patch-invalid': '修改内容不完整',
    'patch-rewrite-rejected': '后台试图整段改写正文', 'patch-span-too-long': '一处修改的范围过长', 'patch-span-multiline': '一处修改跨越了多行',
    'patch-span-too-wide': '一处修改覆盖了正文的大部分', 'patch-merge-needs-confirmation': '日常整理不合并条目', 'merge-identity-unconfirmed': '未能确认是同一对象',
    'merge-overlap': '同一条资料被重复用于合并', 'merge-target-protected': '目标条目受保护，不能追加', 'duplicate-character': '已有同名条目，未重复建立',
    'summary-edited-content': '整理结果带回了你从故事脉络中删掉的内容' };
// Summary edits fail with plain machine codes (summary-edit:<code>).
const SUMMARY_ISSUES = { changed: '故事脉络在你编辑时已有变化，请核对后再保存。', busy: '正在挑选资料或生成回复，完成后再保存。',
    unavailable: '当前无法编辑故事脉络。', 'undo-changed': '故事脉络之后又有更新，这次修改已经不能撤销。' };
const summaryFailure = error => {
    const code = /^summary-edit:(.+)$/.exec(error?.message ?? '')?.[1];
    return code ? new Error(SUMMARY_ISSUES[code] ?? '故事脉络未能保存，请稍后重试。') : error;
};
const rejected = record => record?.outcome === 'rejected';
const reasonOf = record => rejected(record) ? '后台整理 · 未采用' : REASONS[record?.reason] ?? record?.reason ?? '资料更新';
let panelSequence = 0;
const textOf = entry => (entry?.segments ?? []).map(segment => segment.text).join('');
// Backend errors carry machine codes; the panel writes the player-facing sentence.
const ISSUES = {
    dwmEntryChangeIssue: { selection: '选中的条目里有不能处理的条目，请重新选择。', protected: '有条目受保护或被作者锁定，不能合并或精简。', source: '原书条目不能删除、合并或精简，需要时可以设为关闭。',
        scope: '只能合并同一资料范围里的条目。', mode: '操作类型无效，请重新操作。', result: '方案内容不完整，请重新生成。', length: '有条目超出长度上限，请删减后再保存。',
        changed: '资料在这期间有变化，请重新核对后再操作。', confirmation: '操作需要确认，请重新操作。', busy: '后台正在处理，请稍后再试。',
        'undo-changed': '相关条目之后又被修改过，这次操作已经不能撤销。', 'source-changed': '原世界书在这期间有变化，请先同步后再操作。' },
    dwmPresetSourceIssue: { busy: '后台正在处理，请稍后再切换预设。', missing: '这套预设已不存在或被改名，请重新选择。', changed: '预设在这期间有变化，请重新选择。' },
    dwmHeaderIssue: { limit: '自定义请求头最多 20 条。', name: '请求头名称无效，或者是浏览器自行管理的名称（如 Host、Cookie、Origin）。', duplicate: '请求头名称重复了。',
        missing: '有请求头没有填写值，也没有可以沿用的已保存值。', value: '请求头的值含有换行或非法字符，或者超过 16384 个字符。' },
};
// 辅助请求失败的原因（D31 提供 kind，HTTP 状态码沿用 errorInfo.status）。说明放在原始报错之前，帮助玩家判断该换模型、换接口还是稍后重试。
const AUX_FAILURES = {
    refused: '辅助模型拒绝处理本批内容，结果未采用。重试通常仍会被拒绝，可更换辅助模型后重试。',
    unreachable: '浏览器无法连接辅助接口地址，请求未能发出。请检查地址是否完整正确；部分接口不允许浏览器直接访问，可在“设置 → 辅助模型 → 当前连接”中改用“沿用酒馆连接”或酒馆里保存的连接，由酒馆后台发出请求。',
    overloaded: '辅助接口暂时不可用（服务器繁忙），结果未采用。请稍后重试，或更换接口。',
    'rate-limited': '辅助接口请求过于频繁，已被限流，结果未采用。请稍后重试，或在“设置 → 高级”中调低“扫描并发数”。',
    network: '网络连接中断，结果未采用。请检查网络后重试。',
    incomplete: '辅助模型的输出未完整返回，结果未采用。请在收发记录中核对；若输出被截断，可在“设置 → 高级”中调低“每次整理最多读多少字”后重试。',
    format: '辅助模型未按要求的格式返回结果，结果未采用。请重试；若仍失败，请检查辅助模型是否支持按要求返回 JSON。',
};
// 存档未确认的原因（D34 errorInfo.storageReason）。
const STORAGE_REASONS = {
    'unconfirmed-write': '酒馆未确认本次保存，记忆未更新，已有资料保留。请确认酒馆仍在运行、聊天可以正常保存后重试。',
    'readback-unavailable': '保存后未能读回聊天进行核对，记忆未更新，已有资料保留。请确认酒馆仍在运行后重试。',
    'readback-mismatch': '保存后读回的聊天与本次提交不一致，记忆未更新。请重新载入聊天，核对本存档后再重试。',
    'live-chat-changing': '其他插件或工具仍在修改当前聊天，本次保存未能确认，记忆未更新。请待其完成后重新载入聊天，再重试。',
    'tt-cold-reader-unavailable': '当前 TT 版本无法读取尚未载入的候选回复，为避免丢失内容，本次未保存，存档保持不变。请将 TT 更新至 2.3.0 或以上版本后重试。',
};
// 沿用鱼忆导出的世界书（D38）。后台以 export-reuse:<code> 报错。
const REUSE_ISSUES = {
    'invalid-json': '文件无法解析，请选择鱼忆“导出世界书”生成的 JSON 文件。',
    'not-fish-export': '这本世界书不是鱼忆导出的世界书，无法直接沿用。可点击“开始初始化”扫描建立记忆。',
    'unsupported-version': '这份导出文件来自更新版本的鱼忆，请先将鱼忆更新到最新版本。',
    'requires-new-chat': '只有尚未建立记忆的聊天可以沿用。已建立记忆的聊天，可在“资料 → ⋯ → 从其他世界书加入条目”中加入。',
    busy: '其他任务正在进行，请待其完成或停止后再沿用。',
    'source-changed': '世界书在读取期间有变化，请重新选择。',
    'save-changed': '聊天或角色在读取期间有变化，请重新选择。',
};
const reuseFailure = error => {
    const code = /^export-reuse:(.+)$/.exec(error?.message ?? '')?.[1];
    return code ? new Error(REUSE_ISSUES[code] ?? '导出文件的内容不完整或已损坏，未能沿用。请重新导出后再试。') : error;
};
const REFUSED_ISSUES = {
    busy: '其他任务正在进行，请待其完成或停止后再重新扫描。',
    changed: '聊天、连接或预设在扫描期间有变化，原资料已保留，请重新扫描。',
    'source-changed': '原世界书在扫描期间有变化，原资料已保留，请重新扫描。',
};
const refusedFailure = error => {
    const code = /^refused-scan:(.+)$/.exec(error?.message ?? '')?.[1];
    return code ? new Error(REFUSED_ISSUES[code] ?? '重新扫描未完成，原资料已保留，请稍后再试。') : error;
};
/** D40: summary of a manual rescan of entries the auxiliary model refused. */
export function refusedRescanSummary(result) {
    const scanned = result?.scanned?.length ?? 0, refused = result?.refused?.length ?? 0, skipped = result?.skipped?.length ?? 0;
    if (!scanned && !refused && !skipped) return '没有需要重新扫描的条目。';
    const parts = [];
    if (scanned) parts.push(`${scanned} 条已扫描完成`);
    if (refused) parts.push(`${refused} 条仍被拒绝，可更换辅助模型或预设后再试`);
    if (skipped) parts.push(`${skipped} 条已跳过（原世界书已变化或条目已有改动）`);
    return `${parts.join('；')}。`;
}
// 1.2.0 酒馆里保存的连接（D42）。后台以 host-profile:<code> 报错（或 kind 为 host-profile 并带 reason），列表行与当前选择也带同样的 reason。
const HOST_PROFILE_ISSUES = {
    'unsupported-host': '当前酒馆版本未提供连接管理功能，无法使用酒馆里保存的连接。',
    'manager-disabled': '酒馆的“连接管理”扩展已停用。请在酒馆的扩展管理中启用后，再选择保存的连接。',
    'profiles-unavailable': '暂时无法读取酒馆里保存的连接，请稍后重试。',
    'not-loaded': '尚未读取酒馆里保存的连接，请打开“设置 → 辅助模型”后重试。',
    'not-chat-completion': '这套连接不是聊天补全（Chat Completion）类型，鱼忆无法使用。',
    'missing-model': '这套连接没有指定模型。请在酒馆的连接管理中选择模型并保存。',
    'invalid-endpoint': '这套连接的接口地址无效。请在酒馆的连接管理中检查地址。',
    'missing-proxy': '这套连接所用的反向代理已不存在。请在酒馆中检查反向代理设置。',
    'destination-unavailable': '无法确定这套连接的请求地址（该服务商所需的区域或部署信息不在连接配置中），鱼忆暂不支持。',
    'unsupported-profile': '酒馆无法识别这套连接的配置，鱼忆无法使用。',
    'header-origin-changed': '这套连接所用预设中的自定义请求头属于另一个接口地址。为避免请求头发往其他地址，本次请求未发出。请在酒馆中核对该连接所用的预设。',
    deleted: '所选的酒馆连接已在酒馆中删除，辅助任务已暂停。请在“设置 → 辅助模型”中重新选择连接。',
    changed: '所选的酒馆连接已在酒馆中修改（服务商、模型、地址或密钥有变化），辅助任务已暂停。请在“设置 → 辅助模型”中核对后确认继续使用。',
    'invalid-id': '连接记录无效，请在“设置 → 辅助模型”中重新选择连接。',
    'invalid-profile': '这套连接的配置无法读取，请在酒馆的连接管理中检查。',
    'not-selected': '尚未选择酒馆连接。',
    busy: '有任务正在进行，请待其完成或停止后再切换连接。',
};
const hostProfileCode = error => error?.kind === 'host-profile' ? error.reason ?? 'invalid-profile' : /^host-profile:(.+)$/.exec(error?.message ?? '')?.[1];
const hostProfileText = code => !code ? '' : HOST_PROFILE_ISSUES[code] ?? '所选的酒馆连接暂时无法使用，请在“设置 → 辅助模型”中检查。';
// A confirm click that the backend refused because the selection or its new version moved on.
const HOST_CONFIRM_STALE = '这套连接在确认前又有变化，或已改选其他连接。请核对最新设置后重新确认。';
/** The native profile id inside an opaque selection reference (`encodeURIComponent(id)~fingerprint`). */
const hostNativeId = ref => {
    const cut = typeof ref === 'string' ? ref.lastIndexOf('~') : -1;
    if (cut < 1) return null;
    try { return decodeURIComponent(ref.slice(0, cut)); } catch { return null; }
};
const auxFailureText = info => AUX_FAILURES[info.kind]
    ?? (info.status === 429 ? AUX_FAILURES['rate-limited'] : [502, 503, 504, 529].includes(info.status) ? AUX_FAILURES.overloaded : '');
// 1.2.0 对话修改. The backend fails with dialog:<code>; suggestions it would not accept carry a reason code.
const REBOUND_CHAT = '主世界书已更换。请先备份聊天，并在“设置 → 高级”中重新扫描整个存档，再使用对话修改。';
// With 换书迁移 (D10) the rebound is resolved from the banner on the 资料 page; the full rescan stays the alternative.
const REBOUND_CHAT_MIGRATION = '主世界书已更换。请先点上方提示中的“对照新旧世界书”完成同步，或备份后整本重新扫描，再使用对话修改。';
const DIALOG_ISSUES = { busy: '其他任务正在进行，或酒馆正在生成回复。完成后再试。', unavailable: '当前聊天的记忆尚未就绪，暂时无法使用对话修改。',
    stale: '资料、作者规则或聊天在这期间有变化，这个方案已过期。可以按最新资料重新生成。', selection: '勾选的改动中有不能保存的项，请重新勾选。',
    instruction: '请先说明要如何修改或补充。', action: '操作无效，请重新操作。', protected: '方案中有改动涉及受保护的内容，未保存。',
    overlap: '方案中有几处改动的范围重叠，未保存。', length: '保存后有条目会超出作者规定的长度上限，未保存。', undo: '修改记录无效，无法撤销。' };
const DIALOG_REFUSALS = { protected: '内容受保护或被作者锁定，不能修改', 'author-rule': '不符合作者规则（锁定或长度上限）',
    'unknown-target': '要修改的资料不在本次读取的内容中', 'unknown-change': '改动类型无效', 'unknown-field': '要修改的字段无效',
    'invalid-text': '改动内容无效，或含有受保护的引用', 'empty-anchor': '没有指明要修改的原文', 'anchor-missing': '要修改的原句在资料中找不到',
    'anchor-ambiguous': '要修改的原句在资料中出现了多次，无法确定位置', length: '修改后超出长度上限', conflict: '与同一方案中的其他改动冲突（同一条资料已被删除或修改）',
    overlap: '与同一方案中的另一处修改范围重叠', 'duplicate-batch-create': '新增内容只在第一批中提出，后续批次的新增已跳过，以免重复',
    scope: '指定的资料范围不存在', 'inventory-disabled': '物品记录未开启', 'invalid-item': '物品名称为空，或含有受保护的引用',
    'entry-kind': '条目类型无效', 'invalid-entry': '新增条目缺少标题或正文，或含有受保护的引用' };
const refusalText = reason => DIALOG_REFUSALS[reason] ?? '不符合保存要求';
// view().memoryChat.availability.reason (D9 补充). Some close the input; others only hold the send button until they clear.
const DIALOG_BLOCKED = { 'lazy-mode': '超级懒人模式下不提供对话修改。', 'chat-unavailable': '当前没有可用的聊天，或聊天尚未载入完成，暂时无法使用对话修改。',
    uninitialized: '当前聊天尚未建立记忆。请先完成初始化，再使用对话修改。', 'source-changed': '原世界书有更新。请先在“资料”页同步变化的条目，再使用对话修改。' };
const DIALOG_WAITING = { busy: '其他任务正在进行，完成后才能发送。', generating: '酒馆正在生成回复，完成后才能发送。',
    'scope-pending': '本轮剧情的资料范围尚待确认，待本轮回复完成后才能发送。' };
// Why a partial proposal stopped early: requestProgress.reason / proposal.partialReason.
const DIALOG_STOPS = { network: '网络连接中断', unreachable: '无法连接辅助接口', incomplete: '辅助模型的输出未完整返回', cut: '辅助模型的输出中途断开',
    length: '辅助模型的输出达到长度上限', refused: '辅助模型拒绝处理部分内容', format: '辅助模型未按要求的格式返回结果', 'rate-limited': '辅助接口请求过于频繁，已被限流',
    overloaded: '辅助接口暂时繁忙', timeout: '辅助接口等待超时', quota: '辅助接口的订阅或额度不可用', api: '辅助接口返回了错误',
    'no-progress': '辅助模型分页续读时没有新的进展，已停止继续请求', stopped: '已手动停止', 'batch-failed': '其中一次请求未能完成',
    'host-profile': '所选的酒馆连接暂时无法使用', changed: '所选的酒馆连接已在酒馆中修改', deleted: '所选的酒馆连接已在酒馆中删除' };
const dialogStopText = reason => DIALOG_STOPS[reason] ?? (HOST_PROFILE_ISSUES[reason] ? '所选的酒馆连接暂时无法使用' : '其中一次请求未能完成');
const issueText = error => {
    for (const [field, table] of Object.entries(ISSUES)) if (error?.[field]) return table[error[field]] ?? '';
    return hostProfileText(hostProfileCode(error));
};
const dialogFailure = (error, rebound = REBOUND_CHAT) => {
    if (error?.dwmSourceRebound) return rebound;
    const code = /^dialog:(.+)$/.exec(error?.message ?? '')?.[1];
    if (code) return code === 'format' ? AUX_FAILURES.format : DIALOG_ISSUES[code] ?? DIALOG_WAITING[code] ?? DIALOG_BLOCKED[code] ?? '对话修改未完成，请稍后重试。';
    const aux = error && auxFailureText({ kind: error.kind ?? error.dwmResponseKind, status: error.status ?? error.httpStatus });
    return issueText(error) || (aux ? `${aux}\n${error.message ?? ''}`.trim() : '') || error?.message || '对话修改未完成，请稍后重试。';
};
// 1.2.0 换书迁移 (D10). The backend fails with migration:<code>; a failed migration leaves the old memory untouched.
const MIGRATION_ISSUES = {
    busy: '有其他任务正在进行，或酒馆正在载入聊天、生成回复。请待其完成后再试。',
    unavailable: '当前无法对照新旧世界书：记忆尚未就绪、主世界书没有更换，或有其他任务正在进行。请稍后再试。',
    stale: '对照之后，存档、聊天或世界书已有变化，或有其他任务正在进行，本次对照已失效。请重新对照新旧世界书。',
    'source-changed': '对照之后，新世界书的内容已有变化，本次对照已失效。请重新对照新旧世界书。',
    'connection-changed': '迁移期间，辅助模型的连接或请求设置已有变化，迁移未完成。请重新对照新旧世界书后再试。',
    'duplicate-uid': '新世界书中有编号重复的条目，无法逐条对照。请在酒馆中检查这本世界书，或改为整本重新扫描。',
    'ambiguous-origin': '新世界书中有多个条目对应同一条旧条目，无法逐条对照。请改为整本重新扫描。',
    decision: '处理方式的选择无效，请重新对照新旧世界书。',
    refused: '辅助模型拒绝扫描部分新增或有改动的条目，迁移未完成。可更换辅助模型后重试，或改为整本重新扫描。',
    'missing-baseline': '存档中缺少部分条目的原书记录，无法迁移。请改为整本重新扫描。' };
const migrationCode = error => /^migration:(.+)$/.exec(error?.message ?? '')?.[1];
// migration:busy on 确认同步 is checked before the held plan, so the comparison and its choices stay valid.
const MIGRATION_BUSY_KEPT = '有其他任务正在进行，或酒馆正在载入聊天、生成回复，迁移尚未开始。本次对照仍然有效，所选的处理方式已保留；请待其完成后再点“确认同步”。旧记忆保持不变。';
const migrationFailure = error => {
    const code = migrationCode(error);
    const text = code ? MIGRATION_ISSUES[code] ?? '迁移未完成，请重新对照新旧世界书。'
        : error?.message === '存档已切换，本次处理已作废' ? '聊天已切换，本次迁移已作废。' : '';
    if (text) return `${text}旧记忆保持不变。`;
    const host = hostProfileText(hostProfileCode(error));
    if (host) return `${host}\n迁移未完成，旧记忆保持不变。`;
    const aux = error && auxFailureText({ kind: error.kind ?? error.dwmResponseKind, status: error.status ?? error.httpStatus });
    return `${aux ? `${aux}\n` : ''}迁移未完成，旧记忆保持不变。${error?.message ? `\n${error.message}` : ''}`;
};
/** The notice after a migration, from {scanned, retained, removed, held}. */
function migrationSummary(result, book = '') {
    const count = value => Array.isArray(value) ? value.length : Number(value) || 0;
    const scanned = count(result?.scanned), retained = count(result?.retained), removed = count(result?.removed), held = count(result?.held);
    const parts = [scanned && `重新扫描 ${scanned} 条新增或有改动的条目`, retained && `保留 ${retained} 条旧条目作为独立资料`, removed && `删除 ${removed} 条`].filter(Boolean);
    return `已迁移到${book ? `《${book}》` : '新世界书'}${parts.length ? `：${parts.join('，')}` : '，没有需要重新扫描的条目'}。故事脉络、事件和物品均已保留。`
        + (held ? `另有 ${held} 条条目的剧情修改未能与新原文自动合并，暂按当前版本使用，请在下方提示中逐条选择处理方式。` : '');
}
const display = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
const timeOf = value => {
    if (!value) return '尚无时间记录';
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
};
const countOf = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('zh-CN') : '—';
// What a row shows at a glance: changed from the source book, or made by 鱼忆.
const origin = entry => !entry.source ? 'new' : textOf(entry) !== (entry.source.original ?? '') ? 'changed' : 'same';
const protection = entry => {
    const locked = (entry.segments ?? []).filter(segment => !segment.writable).length;
    return !locked ? 'none' : locked === entry.segments.length ? 'all' : 'part';
};

/**
 * Player workspace. `statusSlot` and `titleSlot` let the floating window show
 * the state line in its own title bar; `appearance` exposes the bubble dock.
 */
export function mountPanel(container, controller, { exportProblem, statusSlot = null, titleSlot = null, appearance = null } = {}) {
    if (!container?.ownerDocument) throw new TypeError('需要可挂载的容器');
    const doc = container.ownerDocument;
    const traceViewer = createTraceViewer(doc, controller.traces, { exportProblem });
    const promptPreview = createPromptPreview(doc, controller);
    const activityIndicator = createActivityIndicator(doc, { onStop: id => cancelTask(id),
        onRecover: kind => call(() => kind === 'initialize' ? controller.initialize() : controller.maintain()) });
    const panelId = `dwm-workspace-${++panelSequence}`;
    let tab = 'library', section = 'entries', settingsNav = 'basic', logView = 'memory', diagnosticsMode = 'actual';
    let selected = null, search = '', kindFilter = '', tierFilter = '', changedOnly = false;
    let selectMode = false, selectAnchor = null, batchTier = null, tierMenu = null, moreMenu = false, dialog = null;
    const picked = new Set(), help = new Set();
    // Author `gate` entries: the scan's important flag alone does not make them constant.
    let heldIds = new Set(), heldSources = new Map(), heldChoice = null;
    let gateIds = new Set(), alwaysRuleIds = new Set(), overviewFilter = '', currentBook = '';
    const sourceOf = e => e.tier ? 'manual' : alwaysRuleIds.has(e.id) ? 'rule' : e.constant ? 'book' : e.important && tierOf(e) === 'constant' ? 'scan' : e.scanBlocked ? 'refused' : !e.enabled ? 'off' : 'default';
    const sourceNames = { manual: '手动设定', rule: '作者规则', book: '原书蓝灯', scan: '扫描判为重要', off: '原书关闭', refused: '按原世界书发送（未扫描）', default: '扫描默认' };
    const matchesOverview = e => !overviewFilter || overviewFilter === 'review' ? !overviewFilter || e.needsReview : overviewFilter === 'protected' ? protection(e) !== 'none' : overviewFilter === 'recent-additions' ? recentlyAdded.has(e.id) : overviewFilter === 'external' ? e.source && e.source.book !== currentBook : sourceOf(e) === overviewFilter;
    const tierOf = entry => gateIds.has(entry.id) ? gatedTier(entry) : entryTier(entry);
    let restoreId = null, restoreTier = true, lastDialog = null, dialogReturnKey = null, lastPressedKey = null;
    let detailView = 'content', editing = false, mobileDetail = false, visibleCount = 120;
    let toastText = '', toastAt = 0;
    let localError = '', notice = '', busy = false, destroyed = false, cancelRequested = false, composing = false, queuedRender = false;
    let extraDraft = null, extraSearch = '', recentlyAdded = new Set();
    let reuseDraft = null, retryAsked = false;
    let connectionDownload = null;
    let transferDraft = null, transferBook = '', transferSource = 'book', transferDownload = null;
    // 1.1.4: deleting own entries, and model proposals that the player confirms before saving.
    let deleteIds = [], proposal = null, proposalEdit = null, undoDismissed = null, rollbackDismissed = null;
    const clearTransferDownload = () => { if (transferDownload) { transferDownload.api.revokeObjectURL(transferDownload.url); transferDownload = null; } };
    let ruleNL = '', ruleScript = '', ruleOutput = '', ruleMatch = { field: 'title', op: 'contains', value: '', action: 'lock', limit: '' };
    let recentTurnsDraft = null, timeoutDraft = null, mvuDraft = null, lastSaveId = null, localPreview = null;
    const numberDrafts = new Map();
    let inventoryDraft = null;
    const summaryDrafts = new Map();
    let applicationSelection = new Set(), applicationPositions = {}, applicationKey = null;
    let connectionChoice = null, profileNameDraft = '', connectionDraftKey = null;
    // D42: the saved SillyTavern connections are read once per visit to 设置 → 辅助模型; the host's profile events refresh them meanwhile.
    // Summaries seen in this page session, by selection reference, so a later change or deletion can still name what was selected.
    let hostRefreshed = false;
    const hostSeen = new Map();
    const entryDrafts = new Map(), poolDrafts = new Map(), expanded = new Set(), scrollPositions = new Map();
    const connectionDraft = { endpoint: '', model: '', apiKey: '', maxOutputTokens: undefined, headers: [] };
    const storage = (() => { try { return doc.defaultView?.localStorage ?? null; } catch { return null; } })();
    let listWidth = (() => { try { return Number(storage?.getItem('dwm.list-width.v1')) || null; } catch { return null; } })();
    // 超级懒人模式: the upgrade note is per browser; switching to 高级模式 on purpose also dismisses it.
    let lazyIntroDismissed = (() => { try { return storage?.getItem('dwm.lazy-intro-dismissed.v1') === '1'; } catch { return false; } })();
    let lazyDownload = null, pendingFocusKey = null;
    const clearLazyDownload = () => { if (lazyDownload) { lazyDownload.api.revokeObjectURL(lazyDownload.url); lazyDownload = null; } };
    let databaseNoticeDismissed = (() => { try { return storage?.getItem('dwm.database-notice-dismissed.v1') === '1'; } catch { return false; } })();
    const dismissDatabaseNotice = () => { databaseNoticeDismissed = true; try { storage?.setItem('dwm.database-notice-dismissed.v1', '1'); } catch { /* The notice simply returns next load. */ } };
    const dismissLazyIntro = () => { lazyIntroDismissed = true; try { storage?.setItem('dwm.lazy-intro-dismissed.v1', '1'); } catch { /* The note simply returns next load. */ } };
    // 1.2.0 对话修改. 直接保存 is a per-browser habit, like the list width. The conversation itself lives in the controller.
    let chatAutoApply = (() => { try { return storage?.getItem('dwm.chat-auto-apply.v1') === '1'; } catch { return false; } })();
    let chatSeen = -1, chatScrollTop = 0, chatDraft = '', chatEstimateText = '', chatEstimate = null, chatEstimateTimer = null;
    let chatSending = null, chatFailure = null;
    const chatExcluded = new Map(), chatShown = new Set(), chatUndone = new Set();
    // 1.2.0 换书迁移: the comparison is read-only; choices stay here until 确认同步. The result notice stays until dismissed.
    const canMigrate = typeof controller.previewBookMigration === 'function' && typeof controller.applyBookMigration === 'function';
    const reboundChat = canMigrate ? REBOUND_CHAT_MIGRATION : REBOUND_CHAT, chatFailureText = error => dialogFailure(error, reboundChat);
    let migration = null, migrationChoices = new Map(), migrationResult = null, migrationIssue = '';

    /* ---------- builders ---------- */
    const h = (tag, className = '', content) => {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (content !== undefined) el.textContent = String(content);
        return el;
    };
    const focusKey = (element, key) => { element.dataset.focus = key; return element; };
    const field = (label, value, onChange, { area = false, type = 'text', placeholder = '', key = label, hint = '' } = {}) => {
        const wrap = h('label', 'dwm-field');
        wrap.append(h('span', 'dwm-label', label));
        const input = focusKey(h(area ? 'textarea' : 'input'), key);
        if (!area) input.type = type;
        input.value = value ?? ''; input.placeholder = placeholder;
        input.addEventListener('input', () => onChange(input.value));
        wrap.append(input);
        if (hint) wrap.append(h('span', 'dwm-muted dwm-hint', hint));
        return { wrap, input };
    };
    const button = (label, action, { primary = false, danger = false, ghost = false, disabled = false, navigation = false, key = label, className = '', title = '' } = {}) => {
        const b = focusKey(h('button', `dwm-button ${primary ? 'dwm-primary' : ''} ${danger ? 'dwm-danger' : ''} ${ghost ? 'dwm-ghost' : ''} ${className}`, label), key);
        b.type = 'button'; b.disabled = disabled || (!navigation && busy);
        if (title) b.title = title;
        // WebKit does not focus a button on mouse click; remember it for focus return.
        b.addEventListener('click', () => { lastPressedKey = b.dataset.focus; });
        b.addEventListener('click', action);
        return b;
    };
    const row = (...children) => { const el = h('div', 'dwm-row'); el.append(...children.filter(Boolean)); return el; };
    const prose = (text, empty = '暂无记录。') => h('div', 'dwm-prose', text || empty);
    const badge = (text, className = '') => h('span', `dwm-badge ${className}`, text);
    const lamp = tier => { const el = h('span', `dwm-lamp dwm-lamp-${tier}`); el.setAttribute('aria-hidden', 'true'); return el; };
    function details(title, key, className = 'dwm-disclosure') {
        const el = h('details', className);
        el.open = expanded.has(key);
        const summary = focusKey(h('summary', '', title), `disclosure-${key}`);
        el.append(summary);
        el.addEventListener('toggle', () => { if (el.open) expanded.add(key); else expanded.delete(key); });
        return el;
    }
    function selectField(label, value, options, onChange, key = label) {
        const wrap = h('label', 'dwm-field'); wrap.append(h('span', 'dwm-label', label));
        const input = focusKey(h('select'), key);
        for (const [id, text, disabled] of options) { const option = h('option', '', text); option.value = id; if (disabled) option.disabled = true; input.append(option); }
        input.value = value;
        input.addEventListener('change', () => onChange(input.value));
        wrap.append(input); return { wrap, input };
    }
    /** Push-button switch: one pressed option among several. */
    function segments(options, value, onPick, { key, label = '', small = false, disabled = false, withLamps = false } = {}) {
        const group = h('div', `dwm-seg ${small ? 'dwm-seg-small' : ''}`); group.setAttribute('role', 'group');
        if (label) group.setAttribute('aria-label', label);
        for (const [id, text, hint] of options) {
            const b = focusKey(h('button', ''), `${key}-${id}`); b.type = 'button';
            if (withLamps) b.append(lamp(id));
            b.append(h('span', '', text));
            if (hint) b.title = hint;
            b.setAttribute('aria-pressed', String(String(value) === String(id)));
            b.disabled = disabled || busy;
            b.addEventListener('click', () => { if (String(value) !== String(id)) onPick(id); });
            group.append(b);
        }
        return group;
    }
    /** On/off switch with its label. */
    function toggle(label, checked, description, onChange, disabled = false) {
        const wrap = h('div', 'dwm-setting');
        const copy = h('div', 'dwm-setting-label'); copy.append(h('strong', '', label));
        if (description) copy.append(h('span', 'dwm-muted', description));
        const input = focusKey(h('button', 'dwm-switch'), label); input.type = 'button';
        input.setAttribute('role', 'switch'); input.setAttribute('aria-checked', String(Boolean(checked))); input.setAttribute('aria-label', label);
        input.disabled = disabled || busy;
        input.addEventListener('click', () => onChange(!checked));
        wrap.append(copy, input); wrap.labelBox = copy; wrap.switchControl = input; return wrap;
    }
    /** One settings line: label (+ optional help) on the left, controls on the right. */
    function setting(label, controls, { description = '', helpKey = '', helpText = '' } = {}) {
        const wrap = h('div', 'dwm-setting');
        const copy = h('div', 'dwm-setting-label');
        const title = h('strong', '', label);
        if (helpKey) title.append(helpButton(helpKey));
        copy.append(title);
        if (description) copy.append(h('span', 'dwm-muted', description));
        if (helpKey && help.has(helpKey)) copy.append(h('span', 'dwm-helptext', helpText));
        const right = h('div', 'dwm-setting-control'); right.append(...[controls].flat().filter(Boolean));
        wrap.append(copy, right); return wrap;
    }
    function helpButton(key) {
        const b = focusKey(h('button', 'dwm-help', 'ⓘ'), `help-${key}`); b.type = 'button'; b.setAttribute('aria-label', '说明');
        b.setAttribute('aria-expanded', String(help.has(key)));
        b.addEventListener('click', () => { if (help.has(key)) help.delete(key); else help.add(key); render(); });
        return b;
    }
    const group = (...children) => { const el = h('div', 'dwm-group'); el.append(...children.filter(Boolean)); return el; };
    const heading = (text, aside) => { const el = h('div', 'dwm-page-head'); el.append(h('h3', '', text)); if (aside) el.append(...[aside].flat()); return el; };

    async function call(operation, success = '已保存') {
        if (busy || destroyed) return;
        busy = true; cancelRequested = false; localError = ''; notice = ''; render();
        try { const result = await operation(); if (!cancelRequested) notice = result?.executed === false ? result.reason : result?.message || success; }
        catch (error) { if (cancelRequested || error?.dwmCancelled || error?.dwmYielded) notice = controller.view().status; else localError = issueText(error) || error?.message || '操作未完成，请稍后重试。'; }
        finally { busy = false; cancelRequested = false; if (!destroyed) render(); }
    }
    /** Long automatic work (a retry can rerun a whole scan) must not lock the window the way `call` does. */
    function background(operation, success = '') {
        if (destroyed) return;
        localError = ''; notice = '';
        Promise.resolve().then(operation).then(result => { if (!destroyed && success && result?.executed !== false) { notice = success; render(); } })
            .catch(error => { if (destroyed || error?.dwmCancelled || error?.dwmYielded) return; localError = error?.message || '操作未完成，请稍后重试。'; render(); });
        render();
    }
    async function cancelTask(id) {
        localError = '';
        try {
            const result = await controller.requestStop?.(id);
            if (result?.stopped) { cancelRequested = true; notice = controller.view().status || '已请求停止'; }
            else notice = result?.reason || '当前任务尚未停止。';
            render(); return result;
        }
        catch (error) { localError = error?.message || '取消失败，请稍后重试。'; }
        render();
    }
    function initialize(view) {
        if (view.save?.initialized && !doc.defaultView?.confirm?.('请先用酒馆导出此聊天 JSONL 备份。重新扫描会在成功后替换当前动态资料；失败会保留已有资料。是否重新扫描整个存档？')) return;
        call(() => controller.initialize(), '存档扫描已完成');
    }
    function progressText(progress) {
        if (typeof progress === 'string') return progress;
        // D10: five named stages; an older backend without `phase` keeps the plain count.
        if (progress?.stage === 'migration' && progress.phase) return migrationProgressText(progress);
        const stage = progress?.stage === 'export-reuse' ? '沿用旧聊天的记忆' : progress?.stage === 'refused-scan' ? '重新扫描未扫描的条目' : progress?.stage === 'migration' ? '正在迁移到新世界书' : typeof progress?.stage === 'string' ? progress.stage : '正在处理';
        const done = Number(progress?.done), total = Number(progress?.total);
        return Number.isFinite(done) && Number.isFinite(total) && total > 0 ? `${stage} · ${Math.max(0, done)} / ${total}` : stage;
    }
    function navigate(nextTab) { tab = nextTab; localError = ''; notice = ''; tierMenu = null; moreMenu = false; render(); }
    function openEntry(id) {
        search = ''; kindFilter = ''; tierFilter = ''; changedOnly = false; visibleCount = 120;
        selected = id; section = 'entries'; mobileDetail = true; detailView = 'content'; editing = false; tab = 'library'; render(); focusDetail();
    }
    function focusDetail() { container.querySelector('[data-detail-heading]')?.focus({ preventScroll: true }); }
    function captureInteraction() {
        const active = container.contains(doc.activeElement) ? doc.activeElement : null;
        for (const el of container.querySelectorAll('[data-scroll]')) {
            // Hidden mobile lists report zero; keep their last visible position.
            if (typeof el.getClientRects === 'function' && !el.getClientRects().length) continue;
            scrollPositions.set(el.dataset.scroll, [el.scrollTop, el.scrollLeft]);
        }
        return active ? { key: active.dataset.focus, start: active.selectionStart, end: active.selectionEnd, top: active.scrollTop } : null;
    }
    function restoreInteraction(state) {
        for (const el of container.querySelectorAll('[data-scroll]')) {
            const position = scrollPositions.get(el.dataset.scroll);
            if (position) { el.scrollTop = position[0]; el.scrollLeft = position[1]; }
        }
        if (!state?.key) return;
        const replacement = [...container.querySelectorAll('[data-focus]')].find(el => el.dataset.focus === state.key);
        // 复原 turns itself off once applied; keep the player in the entry instead of dropping focus.
        if (!replacement || replacement.disabled) { if (state.key.startsWith('restore-')) focusDetail(); return; }
        replacement.focus({ preventScroll: true });
        if (Number.isInteger(state.start) && ['text', 'search', 'password', 'url', 'tel'].includes(replacement.type)) replacement.setSelectionRange(state.start, state.end);
        else if (Number.isInteger(state.start) && replacement.tagName === 'TEXTAREA') replacement.setSelectionRange(state.start, state.end);
        replacement.scrollTop = state.top ?? 0;
    }

    /* ---------- frame ---------- */
    const TABS = [['library', '资料'], ['chat', '对话修改'], ['round', '本轮'], ['log', '记录'], ['settings', '设置']];
    // 对话修改 needs the 1.2.0 backend and is not offered in 超级懒人模式.
    const workspaceTabs = view => TABS.filter(([id]) => id !== 'chat' || (typeof controller.memoryChat === 'function' && !view.lazy?.enabled && !view.settings?.lazyMode));
    function render() {
        if (destroyed) return;
        if (composing) { queuedRender = true; return; }
        const interaction = captureInteraction();
        let view;
        try { view = controller.view(); }
        catch (error) { container.replaceChildren(h('p', 'dwm-error', error?.message || '无法读取当前状态')); return; }
        if (lastSaveId !== (view.save?.id ?? null)) {
            lastSaveId = view.save?.id ?? null; selected = null; mobileDetail = false; editing = false; detailView = 'content'; localPreview = null; overviewFilter = ''; extraDraft = null;
            entryDrafts.clear(); poolDrafts.clear(); scrollPositions.clear(); picked.clear(); selectMode = false; tierMenu = null; dialog = null; migration = null; migrationChoices = new Map();
            transferDraft = null; transferBook = ''; clearTransferDownload(); clearLazyDownload();
        }
        const lazy = Boolean(view.lazy?.enabled);
        if (lazy || tab !== 'settings' || settingsNav !== 'model') hostRefreshed = false;
        appearance?.setVariant?.(lazy ? 'lazy' : 'full');
        gateIds = new Set(view.gateIds ?? []); alwaysRuleIds = new Set(view.authorAlwaysIds ?? []); currentBook = view.sourceBook; heldIds = new Set(view.sourceSync?.held ?? []); heldSources = new Map((view.sourceChanges?.held ?? []).map(item => [item.id, item]));
        promptPreview.setContext(`${view.save?.id ?? ''}:${view.sourceBook ?? ''}`);
        const root = h('div', `dwm-panel${lazy ? ' dwm-panel-lazy' : ''}`);
        const shell = h('div', 'dwm-shell');
        if (titleSlot) titleSlot.textContent = lazy ? '超级懒人模式' : titleText(view);
        if (lazy) {
            statusSlot?.replaceChildren();
            if (!statusSlot) { const head = h('header', 'dwm-head'); head.append(h('strong', 'dwm-head-title', '鱼忆 · 超级懒人模式')); shell.append(head); }
            shell.append(renderLazy(view));
        } else renderWorkspace(shell, view);
        if (dialog === 'migration' && !migration) dialog = null;
        if (dialog) shell.append(renderDialog(view));
        // A toast plays once. Every render rebuilds the shell, so resume the animation
        // where it was instead of replaying it, and drop the notice once it has faded.
        if (notice !== toastText) { toastText = notice; toastAt = Date.now(); }
        const toastAge = Date.now() - toastAt;
        if (notice && toastAge >= TOAST_MS) { notice = ''; toastText = ''; }
        if (notice) {
            const toast = h('div', 'dwm-toast', notice); toast.setAttribute('role', 'status');
            if (toastAge > 0) { toast.style?.setProperty?.('animation-delay', `-${toastAge}ms`); toast.removeAttribute?.('role'); }
            shell.append(toast);
        }
        root.append(shell); container.replaceChildren(root); restoreInteraction(interaction);
        if (dialog && dialog !== lastDialog) {
            dialogReturnKey = interaction?.key ?? lastPressedKey ?? null;
            root.querySelector('[data-modal-cancel]')?.focus({ preventScroll: true });
        } else if (!dialog && lastDialog) {
            const back = dialogReturnKey && [...root.querySelectorAll('[data-focus]')].find(el => el.dataset.focus === dialogReturnKey);
            if (back && !back.disabled) back.focus({ preventScroll: true });
            else focusDetail();
        }
        lastDialog = dialog;
        // A mode switch lands after its setting is saved; move focus once the new layout exists.
        const target = pendingFocusKey && [...root.querySelectorAll('[data-focus]')].find(el => el.dataset.focus === pendingFocusKey);
        if (target) { pendingFocusKey = null; target.focus({ preventScroll: true }); }
        traceViewer.setActive(!lazy && tab === 'log' && logView === 'traces' && diagnosticsMode === 'actual');
    }
    function renderWorkspace(shell, view) {
        const status = renderStatus(view);
        if (statusSlot) statusSlot.replaceChildren(status);
        else { const head = h('header', 'dwm-head'); head.append(h('strong', 'dwm-head-title', titleText(view) ? `鱼忆 · ${titleText(view)}` : '鱼忆'), status); shell.append(head); }
        const tabs = workspaceTabs(view);
        if (!tabs.some(([id]) => id === tab)) tab = 'library';
        const nav = h('nav', 'dwm-tabs'); nav.setAttribute('aria-label', '鱼忆工作台'); nav.setAttribute('role', 'tablist');
        tabs.forEach(([id, title], index) => {
            const b = button(title, () => navigate(id), { navigation: true, key: `tab-${id}`, className: `dwm-tab ${tab === id ? 'dwm-active-tab' : ''}` });
            if (id === 'library' && view.save?.initialized) b.append(h('span', 'dwm-tab-count', Object.keys(view.save.data?.entries ?? {}).length));
            b.id = `${panelId}-tab-${id}`; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab === id)); b.setAttribute('aria-controls', `${panelId}-content`); b.tabIndex = tab === id ? 0 : -1;
            b.addEventListener('keydown', event => {
                const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
                if (next < 0) return;
                event.preventDefault(); navigate(tabs[next][0]); container.querySelector(`#${panelId}-tab-${tabs[next][0]}`)?.focus();
            }); nav.append(b);
        }); shell.append(nav);
        // All task cancellation comes from the runtime's actual activity. Do not
        // offer cancellation for a UI-only "busy" flag during an atomic save.
        activityIndicator.render(view);
        if (view.activity) shell.append(activityIndicator.element);
        if (view.task && (view.activity || view.task.phase === 'failed')) {
            const strip = h('div', 'dwm-banner'); strip.setAttribute('role', 'status');
            const task = view.task, chars = task.chars ?? 0, reasoning = task.reasoningChars ?? 0;
            // Reasoning models may stream nothing but thoughts for minutes on long saves.
            // “已接收 0 字符” then reads as a dead request and players stop it.
            const thinking = task.phase === 'recv' && !chars && reasoning > 0;
            const phase = task.phase === 'failed' ? (task.stopped ? '已停止，结果未采用' : '响应未完成，结果未采用')
                : thinking ? '模型思考中' : ({ send: '发送请求', recv: '接收响应', check: '校验结果', save: '保存结果' })[task.phase];
            const count = thinking ? `已接收思考内容 ${countOf(reasoning)} 字符` : chars || task.phase === 'recv' ? `已接收 ${countOf(chars)} 字符` : '';
            strip.append(h('strong', '', `流式响应 · ${phase ?? '处理中'}`));
            if (count) strip.append(h('span', 'dwm-muted', ` · ${count}`));
            if (thinking) strip.append(h('span', 'dwm-muted', ' · 输入较长时，模型需要较长时间读取和思考，请勿中途停止'));
            shell.append(strip);
        }
        shell.append(renderFeedback(view));
        const content = h('div', `dwm-content dwm-content-${tab}`); content.id = `${panelId}-content`;
        // Every render rebuilds this node; keep each tab's scroll position.
        content.dataset.scroll = `content-${tab}-${tab === 'log' ? logView : tab === 'library' ? section : ''}`; content.setAttribute('role', 'tabpanel'); content.setAttribute('aria-labelledby', `${panelId}-tab-${tab}`);
        if (tab === 'settings') renderSettings(content, view);
        else if (!view.save?.initialized && tab !== 'log') renderFirstRun(content, view);
        else if (tab === 'library') renderLibrary(content, view);
        else if (tab === 'chat') renderChat(content, view);
        else if (tab === 'round') renderRound(content, view);
        else renderLog(content, view);
        shell.append(content);
    }
    const titleText = view => [view.sourceBook, view.save ? `已记入 ${countOf(view.save.processedCount)} 条消息` : ''].filter(Boolean).join(' · ');
    function renderStatus(view) {
        const state = h('div', 'dwm-statebar'); state.setAttribute('role', 'status'); state.setAttribute('aria-live', 'polite'); state.setAttribute('aria-atomic', 'true');
        const pending = Number(view.diagnostics?.pendingCount ?? view.diagnostics?.memory?.pendingCount) || 0;
        const dot = kind => h('span', `dwm-status-dot ${kind}`);
        if (!view.settings?.enabled) state.append(dot('dwm-status-idle'), h('span', '', '插件总开关已关闭'), button('打开', () => call(() => controller.updateSettings({ enabled: true })), { ghost: true, className: 'dwm-link-button' }));
        else if (view.save?.initialized && view.saveEnabled === false) state.append(dot('dwm-status-idle'), h('span', '', '此存档记忆已暂停'), button('启用', () => call(() => controller.setSaveEnabled(true)), { ghost: true, className: 'dwm-link-button' }));
        else if (view.progress) state.append(dot('dwm-status-busy'), h('span', '', progressText(view.progress)));
        else if (view.error) state.append(dot('dwm-status-error'), h('span', '', view.status || '需要处理'));
        else if (!view.save?.initialized) state.append(dot('dwm-status-idle'), h('span', '', view.status && view.status !== '未初始化' ? view.status : '此存档还没有建立记忆'));
        else if (view.autoPostPaused && !view.activity) state.append(dot('dwm-status-busy'), h('span', '', '自动整理暂停到下一条回复'), button('立即补记', () => call(() => controller.maintain()), { ghost: true, className: 'dwm-link-button' }));
        // The newest replies are held back on purpose; only replies that can be recorded count as waiting.
        else if (pending > 0 && view.maintenance?.eligibleReplies !== 0) {
            const m = view.maintenance, counted = Number.isInteger(m?.eligibleReplies);
            const text = counted ? `已积累 ${m.eligibleReplies}/${m.every} 条回复` : `${countOf(pending)} 条消息待整理`;
            state.append(dot(''), h('span', '', text), button('立即整理', () => call(() => controller.maintain(), '补记完成'), { ghost: true, className: 'dwm-link-button', disabled: Boolean(view.activity),
                title: m?.retainedReplies ? `处理全部待整理剧情，包括暂缓的最新 ${m.retainedReplies} 条回复` : '' }));
        }
        else state.append(dot(''), h('span', '', view.status && !['可用', '已就绪'].includes(view.status) ? view.status : '已就绪'));
        return state;
    }
    function renderFeedback(view) {
        const feedback = h('div', 'dwm-feedback');
        if (localError) { const error = h('p', 'dwm-error', localError); error.setAttribute('role', 'alert'); feedback.append(error); }
        const capacity = view.lazy?.attention?.reason === 'capacity' ? view.lazy.attention.percent ?? view.lazy.capacityPercent : null;
        if (Number.isFinite(capacity)) { const warn = h('p', 'dwm-warning', `存档已占用容量的 ${Math.round(capacity)}%。请先在酒馆导出本聊天的备份，再删减不需要的条目。`); warn.setAttribute('role', 'status'); feedback.append(warn); }
        if (view.lazy && !lazyIntroDismissed && tab !== 'settings' && typeof controller.setLazyMode === 'function') {
            const box = h('div', 'dwm-banner'), line = h('p');
            line.append(h('strong', '', '新增超级懒人模式'), h('span', '', '：开启后，鱼忆将自动扫描、同步原世界书并整理记忆，无需手动操作。'));
            box.append(line, row(button('去设置开启', () => { settingsNav = 'basic'; pendingFocusKey = '超级懒人模式'; navigate('settings'); }, { primary: true, navigation: true, key: 'lazy-intro-open' }),
                button('不再提示', () => { dismissLazyIntro(); pendingFocusKey = `tab-${tab}`; render(); }, { ghost: true, navigation: true, key: 'lazy-intro-dismiss' })));
            feedback.append(box);
        }
        const refusedNotice = renderRefusedNotice(view);
        if (refusedNotice) feedback.append(refusedNotice);
        const databaseNotice = renderDatabaseNotice(view);
        if (databaseNotice) feedback.append(databaseNotice);
        if (view.error) {
            const info = view.errorInfo ?? {};
            const explain = info.kind === 'storage-version' && info.storageFormat === 'reverted-dev2-source-layers'
                ? '这份存档由测试版 1.1.5-dev.2 写入，该存档格式已在后续版本撤回，当前版本无法读取。为避免覆盖原有数据，鱼忆已暂停处理这个聊天。请恢复使用 dev.2 之前导出的聊天备份。'
                : info.action === 'rollback' ? '删除或切换楼层后，鱼忆未能保存回退后的记忆。为避免发送已删除楼层的内容，下次发送前会再次回退，回退完成前不注入记忆。请确认酒馆仍在运行、聊天可以正常保存。'
                : info.kind === 'host-profile' ? hostProfileText(info.reason ?? hostProfileCode({ message: view.error }))
                : STORAGE_REASONS[info.storageReason] ?? auxFailureText(info);
            const error = details(`任务未完成：${view.status || '需要处理'}`, 'task-error', 'dwm-disclosure dwm-error-box');
            if (explain) error.append(h('p', '', explain));
            error.append(prose(view.error));
            error.append(row(view.save?.initialized && /记忆待补齐|正在维护|补记/.test(view.status) && button('重试补记', () => call(() => controller.maintain())),
                typeof exportProblem === 'function' && button('导出本次问题', () => {
                    // The export and its fallback download link live on the 收发 page.
                    tab = 'log'; logView = 'traces'; diagnosticsMode = 'actual'; render(); traceViewer.exportProblem();
                }, { ghost: true, key: 'error-export-problem' })));
            error.append(h('p', 'dwm-muted', '向作者反馈时，请附上导出的文件。文件包含相关剧情与提示词，发送前可先核对。'));
            feedback.append(error);
        }
        const back = view.rollback;
        const summaryReverts = back?.revertedSummaryEdits ?? [];
        if (back && back.id !== rollbackDismissed && (back.affectedEntries?.length || back.summaryChanged || back.inventoryChanged || summaryReverts.length)) {
            const restored = back.affectedEntries.filter(e => e.action === 'restored'), removed = back.affectedEntries.filter(e => e.action === 'removed');
            // A rollback past the player's own summary edit must say so, even when no entry changed.
            const summaryPart = summaryReverts.some(e => e.action === 'edit') ? '故事脉络回到你手动修改之前的版本'
                : summaryReverts.length ? '你撤销过的故事脉络修改重新生效' : back.summaryChanged ? '故事脉络回到之前的版本' : '';
            const parts = [restored.length && `恢复 ${restored.length} 条资料`, removed.length && `移除 ${removed.length} 条资料`,
                summaryPart, back.inventoryChanged && '物品回到之前的状态'].filter(Boolean);
            const box = h('div', 'dwm-banner dwm-rollback-banner'); box.setAttribute('role', 'status');
            const line = h('p');
            line.append(h('strong', '', '记忆已随聊天回退'), h('span', '', `：删除或切换楼层后，鱼忆撤回了这些楼层带来的记忆，${parts.join('，')}。`));
            box.append(line);
            if (back.affectedEntries.length) {
                const names = h('p', 'dwm-muted');
                back.affectedEntries.slice(0, 6).forEach((item, index) => {
                    if (index) names.append('、');
                    const live = item.action === 'restored' && view.save?.data?.entries?.[item.id];
                    names.append(live ? button(item.title || '未命名条目', () => openEntry(item.id), { navigation: true, ghost: true, className: 'dwm-link-button', key: `rollback-${item.id}` })
                        : h('span', '', `${item.title || '未命名条目'}（已移除）`));
                });
                if (back.affectedEntries.length > 6) names.append(` 等 ${back.affectedEntries.length} 条`);
                box.append(names);
            }
            if (summaryReverts.length) box.append(row(button('查看故事脉络', () => { tab = 'library'; section = 'summary'; mobileDetail = false; render(); },
                { navigation: true, ghost: true, className: 'dwm-link-button', key: 'rollback-summary' })));
            box.append(button('×', () => { rollbackDismissed = back.id; render(); }, { key: 'rollback-dismiss', ghost: true, navigation: true, className: 'dwm-link-button dwm-banner-close', title: '不再显示这条提示' }));
            feedback.append(box);
        }
        const changes = view.sourceChanges;
        if (changes?.unavailable?.length) feedback.append(h('p','dwm-muted',`来源世界书不可用：${changes.unavailable.join('、')}。已加入的条目照常使用；该书恢复后可同步更新。`));
        if (migrationResult && migrationResult.chatId === view.chatId) {
            const box = h('div', 'dwm-banner dwm-migration-result'); box.setAttribute('role', 'status');
            box.append(h('p', '', migrationResult.text),
                button('×', () => { migrationResult = null; render(); }, { key: 'migration-result-dismiss', ghost: true, navigation: true, className: 'dwm-link-button dwm-banner-close', title: '不再显示这条提示' }));
            feedback.append(box);
        }
        if (changes?.held?.length) {
            const box = h('div', 'dwm-banner'), line = h('p', '', `原书有 ${changes.held.length} 条更新无法自动合并，需要选择处理方式：`);
            changes.held.slice(0, 6).forEach((item, index) => { if (index) line.append('、'); line.append(button(item.title || '未命名条目', () => openEntry(item.id), { navigation: true, ghost: true, className: 'dwm-link-button', key: `held-link-${item.id}` })); });
            if (changes.held.length > 6) line.append(` 等 ${changes.held.length} 条`);
            box.append(line, h('p', 'dwm-muted', '选择之前，这些条目按当前版本使用，不影响其他条目。')); box.setAttribute('role', 'status'); feedback.append(box);
        }
        if (changes?.rebound) {
            // A new binding is not a list of edits to the old book: compare the two books (D10), or rescan the whole save.
            const box = h('div', 'dwm-banner dwm-banner-warn');
            const books = `主世界书已从《${changes.previousBook ?? '原世界书'}》更换为《${changes.currentBook ?? '新世界书'}》。`;
            if (canMigrate) {
                const migrating = (view.activities?.length ? view.activities : [view.activity]).some(a => a?.kind === 'migration');
                box.append(h('p', '', `${books}同步之前，鱼忆暂停整理和挑选资料，按原世界书发送，旧记忆保留。`));
                if (migrating) box.append(h('p', 'dwm-muted', `${progressText(view.progress?.stage === 'migration' ? view.progress : '正在迁移到新世界书')}。完成前旧记忆保持不变。`));
                box.append(row(button('对照新旧世界书', () => openMigration(), { primary: true, key: 'migration-open', disabled: Boolean(view.activity) || migrating || !view.save?.initialized }),
                    button('整本重新扫描…', () => { settingsNav = 'advanced'; navigate('settings'); }, { navigation: true, ghost: true, key: 'rebound-rescan' })));
            } else {
                box.append(h('p', '', `${books}重新扫描之前，鱼忆暂停整理和挑选资料，按原世界书发送，旧记忆保留。`),
                    h('p', 'dwm-muted', '请先在酒馆导出本聊天的 JSONL 备份，再重新扫描整个存档。扫描会多次调用模型，成功后替换动态资料，失败时保留旧资料。'),
                    row(button('备份后重新扫描…', () => { settingsNav = 'advanced'; navigate('settings'); }, { primary: true, navigation: true, key: 'rebound-rescan' })));
            }
            box.setAttribute('role', 'status'); feedback.append(box);
        } else if (changes?.changed) {
            const box = h('div', 'dwm-banner dwm-banner-warn');
            box.append(h('p', '', `角色卡的世界书更新了：新增 ${changes.added.length} 条、修改 ${changes.updated.length} 条、删除 ${changes.removed.length} 条。同步前，相关的整理先暂停。`),
                row(button('只同步变化的条目', () => call(() => controller.syncSourceChanges(), '原书变化已同步'), { primary: true, disabled: Boolean(view.activity) || !view.save?.initialized }),
                    button('整本重新扫描…', () => { settingsNav = 'advanced'; navigate('settings'); }, { navigation: true, ghost: true })));
            box.setAttribute('role', 'status'); feedback.append(box);
        } else if (changes?.pendingScan?.length) {
            const box = h('div', 'dwm-banner');
            box.append(h('p', '', `原世界书里新打开了 ${changes.pendingScan.length} 条扫描时关闭的条目，暂按原世界书方式发送。`),
                button('扫描它们', () => call(() => controller.syncSourceChanges(), '原书变化已同步'), { disabled: Boolean(view.activity) || !view.save?.initialized }));
            feedback.append(box);
        }
        return feedback;
    }

    let refusedNoticeHidden = '';
    function rescanRefused() {
        background(async () => {
            let result;
            try { result = await controller.rescanRefusedEntries(); } catch (error) { throw refusedFailure(error); }
            if (!destroyed) { notice = refusedRescanSummary(result); render(); }
            return result;
        });
    }
    /** D40: entries the auxiliary model refused to scan; sent as the original book until rescanned. */
    function renderRefusedNotice(view, lazy = false) {
        const rows = view.refusedScanEntries ?? [], count = rows.length;
        if (!count || typeof controller.rescanRefusedEntries !== 'function' || refusedNoticeHidden === `${view.chatId ?? ''}:${count}`) return null;
        const box = h(lazy ? 'section' : 'div', lazy ? 'dwm-lazy-card' : 'dwm-banner dwm-banner-warn');
        box.append(h('p', '', `有 ${count} 条条目被辅助模型拒绝扫描。鱼忆未接管这些条目，酒馆仍按原世界书的设置发送。可更换辅助模型或预设后重新扫描。`));
        const list = details(`查看这 ${count} 条`, 'refused-candidates', 'dwm-disclosure');
        const items = h('ul', 'dwm-plain-list');
        for (const item of rows.slice(0, 50)) items.append(h('li', '', item.title || String(item.uid)));
        if (count > 50) items.append(h('li', 'dwm-muted', `另有 ${count - 50} 条`));
        list.append(items); box.append(list);
        box.append(row(button(`重新扫描这 ${count} 条`, rescanRefused, { primary: true, key: 'refused-rescan', disabled: Boolean(view.activity) }),
            button('暂不处理', () => { refusedNoticeHidden = `${view.chatId ?? ''}:${count}`; render(); }, { ghost: true, navigation: true, key: 'refused-hide' })));
        box.append(h('p', lazy ? 'dwm-lazy-fine' : 'dwm-muted dwm-hint', '重新扫描使用当前的辅助连接与预设，只处理这些条目，不改动原世界书。'));
        return box;
    }
    function retryLazy() {
        retryAsked = true; pendingFocusKey = 'lazy-hero';
        background(() => controller.lazyRetry());
    }
    /** D32: rows exported by database plugins (TavernDB-ACU-…) found in the main worldbook. */
    function renderDatabaseNotice(view, lazy = false) {
        const info = view.databaseExports, count = info?.candidates?.length ?? 0;
        if (!count || info.excluded || databaseNoticeDismissed || typeof controller.setDatabaseExportExclusion !== 'function') return null;
        const box = h(lazy ? 'section' : 'div', lazy ? 'dwm-lazy-card' : 'dwm-banner');
        box.append(h('p', '', `主世界书中有 ${count} 条数据库插件导出的条目。这类条目由数据库插件自行维护，再交给鱼忆会被重复扫描和发送，延长辅助请求的耗时并增加花费。`));
        const list = details(`查看这 ${count} 条`, 'database-candidates', 'dwm-disclosure');
        const items = h('ul', 'dwm-plain-list');
        for (const row of info.candidates.slice(0, 50)) items.append(h('li', '', row.title));
        if (count > 50) items.append(h('li', 'dwm-muted', `另有 ${count - 50} 条`));
        list.append(items); box.append(list);
        box.append(row(button('排除这些条目', () => call(() => controller.setDatabaseExportExclusion(true), lazy ? '已排除。如需撤回，可切换到高级模式，在“设置 → 常用”中关闭“排除数据库插件导出的条目”。' : '已排除。如需撤回，可在“设置 → 常用”中关闭“排除数据库插件导出的条目”。'), { primary: true, key: 'database-exclude', disabled: Boolean(view.activity) }),
            button('不再提示', () => { dismissDatabaseNotice(); render(); }, { ghost: true, navigation: true, key: 'database-dismiss' })));
        box.append(h('p', lazy ? 'dwm-lazy-fine' : 'dwm-muted dwm-hint', '排除后不再扫描和发送这些条目，原世界书不变，可随时撤回。'));
        return box;
    }

    /* ---------- 超级懒人模式 ---------- */
    // One question only: is 鱼忆 fine right now. Everything else lives in 高级模式.
    function renderLazy(view) {
        const page = h('div', 'dwm-lazy'); page.dataset.scroll = 'lazy';
        const head = lazyHeadline(view), status = view.lazy.status ?? {};
        const context = { connectionMode: view.connectionMode, capacityPercent: view.lazy.capacityPercent, migration: canMigrate, hostIssue: hostProfileText };
        const attention = lazyAttention(view.lazy.attention, context);
        // D42: a connection issue behind a higher-priority attention (换书) still gets its own card.
        const issue = view.lazy.connectionIssue, issueCard = issue && view.lazy.attention?.reason !== 'host-profile' ? lazyAttention(issue, context) : null;
        const hostIssue = issue ?? (view.lazy.attention?.reason === 'host-profile' ? view.lazy.attention : null);
        const hero = h('section', 'dwm-lazy-hero'); hero.dataset.tone = head.tone;
        const icon = h('span', 'dwm-lazy-icon'); icon.setAttribute('aria-hidden', 'true');
        const copy = h('div', 'dwm-lazy-copy'), title = focusKey(h('h3', '', head.title), 'lazy-hero'); title.tabIndex = -1;
        copy.append(title, h('p', '', head.sub));
        if (head.action === 'enable') copy.append(button('打开鱼忆', () => call(() => controller.updateSettings({ enabled: true }), '鱼忆已打开'), { key: 'lazy-enable-plugin' }));
        if (head.action === 'save-enable') copy.append(button('启用', () => call(() => controller.setSaveEnabled(true)), { key: 'lazy-enable-save' }));
        if (head.action === 'resume') copy.append(button('继续', retryLazy, { primary: true, key: 'lazy-resume', disabled: Boolean(view.activity) }));
        if (head.action === 'retry-now') copy.append(button('立即重试', retryLazy, { key: 'lazy-retry-now', disabled: Boolean(view.activity) || view.lazy.retry?.state === 'checking' }));
        const retryNote = retryAsked ? lazyRetryNote(view.lazy.retry) : null;
        if (retryNote) { const note = h('p', `dwm-lazy-retry dwm-lazy-retry-${retryNote.tone}`, retryNote.text); note.setAttribute('role', 'status'); copy.append(note); }
        hero.append(icon, copy); page.append(hero);
        if (Number.isFinite(head.progress)) {
            const percent = Math.round(head.progress * 100), bar = h('div', 'dwm-lazy-bar'), fill = h('i');
            bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '建立记忆进度'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', String(percent));
            fill.style.width = `${percent}%`; bar.append(fill); page.append(bar);
            const history = status.stage?.label === 'history' && status.batch?.total > 1;
            page.append(h('p', 'dwm-lazy-note', `${history ? '本存档已有剧情，首次建立记忆需要多次调用模型。' : ''}建立完成前按原世界书发送，剧情不受影响。`));
        }
        if (status.deferredTurn) { const now = h('p', 'dwm-lazy-note dwm-lazy-now', '本轮按原世界书发送，扫描将在回复结束后继续。'); now.setAttribute('role', 'status'); page.append(now); }
        if (localError) { const error = h('p', 'dwm-error', localError); error.setAttribute('role', 'alert'); page.append(error); }
        const renderCard = (copy, withDownload) => {
            const card = h('section', 'dwm-lazy-card'); card.setAttribute('aria-label', '需要处理');
            for (const text of copy.body.filter(Boolean)) card.append(h('p', '', text));
            const actions = { retry: () => button(copy.retryLabel, retryLazy, { primary: true, key: 'lazy-retry', disabled: Boolean(view.activity) || view.lazy.retry?.state === 'checking' }),
                export: () => typeof exportProblem === 'function' && button('导出本次问题', () => call(async () => {
                    const data = await exportProblem(); clearLazyDownload();
                    const api = doc.defaultView?.URL ?? globalThis.URL, BlobType = doc.defaultView?.Blob ?? globalThis.Blob;
                    lazyDownload = { api, url: api.createObjectURL(new BlobType([JSON.stringify(data, null, 2)], { type: 'application/json' })) };
                }, '文件已生成，请点击“下载问题文件”保存'), { key: 'lazy-export' }),
                ignore: () => button('忽略', () => { pendingFocusKey = 'lazy-hero'; background(() => controller.lazyIgnore()); }, { key: 'lazy-ignore', disabled: Boolean(view.activity) }),
                'confirm-host': () => button(copy.confirmLabel, () => {
                    const name = hostIssue?.comparison?.after?.name || hostIssue?.comparison?.before?.name || '';
                    call(() => confirmHostChange({ selectedId: view.hostConnections?.selectedId ?? null, comparison: hostIssue?.comparison ?? null }), `已确认，继续使用酒馆连接${name ? `“${name}”` : ''}`);
                }, { primary: true, key: 'lazy-host-confirm', disabled: busy || Boolean(view.activity) }),
                'to-manual': () => button('切换到高级模式', () => { dialog = 'lazy-to-manual'; render(); }, { primary: true, navigation: true, key: copy === attention ? 'lazy-to-manual-card' : 'lazy-to-manual-issue' }) };
            card.append(row(...copy.actions.map(action => actions[action]())));
            if (withDownload && lazyDownload) {
                const link = h('a', 'dwm-button', '下载问题文件'); link.href = lazyDownload.url; link.download = '鱼忆-本次问题.json';
                card.append(row(link), h('p', 'dwm-lazy-fine', '文件包含相关剧情和提示词，发送给作者前请先核对。'));
            }
            if (copy.fine) card.append(h('p', 'dwm-lazy-fine', copy.fine));
            return card;
        };
        if (attention) page.append(renderCard(attention, true));
        if (issueCard) page.append(renderCard(issueCard, false));
        const refusedCard = renderRefusedNotice(view, true);
        if (refusedCard) page.append(refusedCard);
        const databaseCard = renderDatabaseNotice(view, true);
        if (databaseCard) page.append(databaseCard);
        const recent = view.lazy.recent ?? [], section = h('section', 'dwm-lazy-section');
        section.append(h('h4', '', '最近自动处理'));
        if (recent.length) {
            const list = h('ol', 'dwm-lazy-log');
            for (const record of recent) {
                const item = h('li'), line = lazyRecord(record), time = h('time', '', lazyClock(record.at));
                if (record.at) time.setAttribute('datetime', record.at);
                item.append(time, h('span', '', line.text)); if (line.note) item.append(h('small', '', line.note)); list.append(item);
            }
            section.append(list);
        } else section.append(h('p', 'dwm-lazy-empty', '暂无自动处理记录。'));
        page.append(section);
        const foot = h('footer', 'dwm-lazy-foot');
        const economyLabel = h('span', 'dwm-lazy-label', '省钱模式'); economyLabel.title = economyCopy(view.settings ?? {});
        economyLabel.append(economySwitch(view.settings ?? {}, 'lazy-economy')); foot.append(economyLabel);
        if (view.settings?.economyMode === true) page.append(h('p', 'dwm-lazy-note', `省钱模式已开启：挑选资料只参考最近 ${view.settings.selectionRecentTurns ?? 12} 轮，每 ${view.settings.maintenanceEvery ?? DEFAULT_SETTINGS.maintenanceEvery} 次 AI 回复整理一次，偶尔会漏掉较早的细节。`));
        if (appearance) { const label = h('span', 'dwm-lazy-label', '悬浮气泡'); label.append(bubbleSegments()); foot.append(label); }
        if (![attention, issueCard].some(card => card?.actions.includes('to-manual'))) foot.append(button('高级模式', () => { dialog = 'lazy-to-manual'; render(); }, { navigation: true, key: 'lazy-to-manual' }));
        page.append(foot);
        return page;
    }
    /** The three bubble styles, shared by 超级懒人模式 and “设置 → 常用”. */
    function bubbleSegments() {
        const dock = appearance.dock();
        return segments([['compact', '小图标'], ['full', '带文字'], ['hidden', '隐藏']], dock.visible === false ? 'hidden' : dock.size, value => {
            appearance.setDock(value === 'hidden' ? { visible: false } : { visible: true, size: value });
            if (value === 'hidden') notice = '悬浮气泡已隐藏，可从顶部工具栏或扩展设置打开';
            render();
        }, { key: 'bubble-size', small: true, label: '悬浮气泡' });
    }

    /* ---------- first run ---------- */
    function renderWorldbookCheck(parent, view) {
        const status = view.worldbook;
        if (status?.primaryName) parent.append(h('p', 'dwm-muted', `当前角色主世界书：${status.primaryName}`));
        if (status?.message) {
            const text = h('p', ['ready', 'bound', 'empty'].includes(status.state) ? 'dwm-muted' : 'dwm-warning', status.message);
            text.setAttribute('role', 'status'); parent.append(text);
        }
        if (status && typeof controller.checkWorldbook === 'function') {
            parent.append(button(view.worldbookChecking ? '正在检查世界书…' : '重新检查世界书', () => call(() => controller.checkWorldbook()), {
                disabled: view.readiness?.chat === false || view.readiness?.single === false || Boolean(view.worldbookChecking || view.progress || view.activity),
            }), h('p', 'dwm-muted dwm-hint', '检查角色主绑定和文件读取，不调用辅助模型。'));
        }
    }
    function loadReuseBooks() {
        call(async () => {
            const result = await controller.reuseWorldbookPreview().catch(error => { throw reuseFailure(error); });
            if (reuseDraft) reuseDraft.books = result.books ?? [];
            return { executed: false };
        }).catch(() => {});
        render();
    }
    function renderFirstRun(parent, view) {
        const panel = h('section', 'dwm-welcome');
        const scanning = Boolean(view.progress) || view.activity?.kind === 'initialize';
        const reusing = view.progress?.stage === 'export-reuse';
        panel.append(h('h3', '', reusing ? '正在沿用旧聊天的记忆' : scanning ? '正在建立记忆' : '初始化本存档的记忆'));
        panel.append(h('p', '', reusing
            ? `正在读取并核对导出的世界书${view.progress.total ? `（${view.progress.done} / ${view.progress.total}）` : ''}，不调用模型。完成前正文暂按原世界书发送。`
            : scanning
            ? '先分类世界书，再补记已有剧情。扫描期间可继续聊天，正文暂按原世界书发送。'
            : '扫描当前世界书与历史剧情，建立随存档更新的动态副本，原世界书保持不变。新开场档自动初始化，已有剧情的存档需手动开始。'));
        const readiness = view.readiness ?? {};
        const checks = [['角色聊天', readiness.chat], ['角色绑定了世界书', readiness.book], ['单角色聊天', readiness.single], ['提示词模板已启用', readiness.template]];
        const conditions = h('ul', 'dwm-readiness');
        for (const [label, ready] of checks) conditions.append(h('li', ready ? 'dwm-ready' : 'dwm-warning', `${ready ? '✓' : '○'} ${label}`));
        panel.append(conditions);
        if (readiness.template === false) panel.append(h('p', 'dwm-warning', `${templateHint(readiness.templateStatus)}。`));
        renderWorldbookCheck(panel, view);
        if (view.scanStages) {
            const stages = h('div', 'dwm-group');
            for (const [key,label] of [['books','世界书分类'],['history','历史补记']]) {
                const phase = view.scanStages[key]; stages.append(h('p','',`${label}：${phase ? `${phase.done} / ${phase.total} 批` : '等待处理'}`));
            }
            if (view.scanStages.restartNote) stages.append(h('p','dwm-warning',view.scanStages.restartNote));
            panel.append(stages);
        }
        if (view.initialization?.message) panel.append(h('p', view.initialization.retry ? 'dwm-warning' : 'dwm-muted', view.initialization.message));
        if (view.initializationResume) panel.append(h('p', 'dwm-notice', `已有扫描进度：世界书 ${view.initializationResume.classifiedBatches}/${view.initializationResume.totalBatches} 批，历史 ${view.initializationResume.processedCount} 条。再次扫描会先核对资料，继续仍有效的进度。`));
        panel.append(row(button(view.initialization?.retry ? '手动扫描 / 重试初始化' : '开始初始化', () => initialize(view), { primary: true, disabled: !view.save || Boolean(view.progress) || Boolean(view.activity) || Object.values(readiness).some(value => value === false) }),
            button('设置辅助模型', () => { settingsNav = 'model'; navigate('settings'); }, { navigation: true, ghost: true })));
        panel.append(h('p', 'dwm-muted dwm-hint', '聊天越长，扫描越久、调用次数越多，建议先导出一份聊天备份。预设可在“设置 → 预设应用”中选择或扫描推荐，不影响建立记忆。'));
        if (typeof controller.reuseExportedWorldbook === 'function' && !scanning) {
            const reuse = h('div', 'dwm-group dwm-reuse');
            reuse.append(h('h4', '', '沿用旧聊天的记忆'),
                h('p', 'dwm-muted', '已用鱼忆“导出世界书”保存过旧聊天的记忆时，可直接沿用，无需重新扫描，也不调用模型。'),
                row(button('选择导出的世界书', () => { reuseDraft = { source: 'book' }; dialog = 'reuse-export'; loadReuseBooks(); }, {
                    key: 'reuse-open', disabled: !view.save || Boolean(view.activity) || readiness.chat === false || readiness.single === false })));
            panel.append(reuse);
        }
        if (view.connectionMode === 'test') panel.append(h('p', 'dwm-muted', '本页使用模拟模型，不会调用真实 API。'));
        parent.append(panel);
    }

    /* ---------- 资料 ---------- */
    function sectionSwitch(view) {
        const bar = h('div', 'dwm-library-top');
        bar.append(segments([['entries', '世界书'], ['summary', '故事脉络'], ['inventory', '物品']], section, id => { section = id; mobileDetail = false; moreMenu = false; render(); },
            { key: 'section', label: '资料类别', small: true }));
        if (typeof controller.exportMemory === 'function') bar.append(button('导出世界书', () => { clearTransferDownload(); moreMenu = false; dialog = 'export'; render(); },
            { ghost: true, key: 'export-book', className: 'dwm-export-button', disabled: Boolean(view.activity) || !view.save?.initialized, title: '将鱼忆维护后的世界书另存为酒馆世界书，供新聊天使用' }));
        const more = button('⋯', () => { moreMenu = !moreMenu; tierMenu = null; render(); }, { navigation: true, ghost: true, key: 'more-menu', className: 'dwm-icon-button', title: '导入、同步' });
        more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', String(moreMenu)); more.setAttribute('aria-label', '导入、同步');
        const anchor = h('div', 'dwm-menu-anchor'); anchor.append(more);
        if (moreMenu) {
            const menu = h('div', 'dwm-menu'); menu.setAttribute('role', 'menu');
            const item = (title, text, action, disabled = false) => {
                const b = focusKey(h('button', 'dwm-menu-item'), `more-${title}`); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.disabled = disabled;
                b.append(h('strong', '', title), h('span', '', text)); b.addEventListener('click', () => { moreMenu = false; action(); }); return b;
            };
            const unavailable = Boolean(view.activity);
            if (typeof controller.extraBookPreview === 'function') menu.append(item('从其他世界书加入条目', '选书和条目，扫描后并入当前存档', () => call(async () => {
                extraDraft = { ...(await controller.extraBookPreview()), chosen: new Set() }; extraSearch = ''; dialog = 'extra-book';
            }, '已读取世界书列表'), unavailable || !view.save?.initialized || Boolean(view.sourceChanges?.rebound)));
            if (typeof controller.exportMemory === 'function') menu.append(
                item('导入旧总结', '从附加世界书或文件导入', () => { transferDraft = null; dialog = 'import'; render(); }, unavailable));
            const rebound = Boolean(view.sourceChanges?.rebound);
            menu.append(item('同步原世界书的更新', rebound ? (canMigrate ? '主世界书已更换，请先对照新旧世界书' : '主世界书已更换，需要重新扫描') : '主世界书及已加入条目的来源世界书', () => call(() => controller.syncSourceChanges()),
                unavailable || rebound || !view.sourceChanges?.changed && !view.sourceChanges?.pendingScan?.length));
            anchor.append(menu);
        }
        bar.append(anchor); return bar;
    }
    function matchingEntries(entries) {
        const query = search.toLocaleLowerCase();
        return entries.filter(e => matchesOverview(e) && (!tierFilter || tierOf(e) === tierFilter) && (!kindFilter || e.kind === kindFilter)
            && (!changedOnly || origin(e) !== 'same') && (!query || `${e.title} ${e.intro} ${textOf(e)}`.toLocaleLowerCase().includes(query)));
    }
    function marks(entry) {
        const out = [];
        if (entry.needsReview) out.push(Object.assign(h('span', 'dwm-mark dwm-mark-review', '待核对'), { title: '后台改动需要核对' }));
        if (heldSources.has(entry.id)) out.push(Object.assign(h('span', 'dwm-mark dwm-mark-review', '待决定'), { title: '原书有新版本，需选择处理方式' }));
        else if (heldIds.has(entry.id)) out.push(badge('未同步'));
        if (entry.scanBlocked) out.push(Object.assign(h('span', 'dwm-mark dwm-mark-review', '未扫描'), { title: '辅助模型拒绝扫描该条目，暂按原世界书发送' }));
        const from = origin(entry);
        if (entry.source && entry.source.book !== currentBook) out.push(badge('外'));
        if (from === 'new') out.push(Object.assign(h('span', 'dwm-mark dwm-mark-new', '新'), { title: entry.origin === 'import' ? '导入的旧总结' : '鱼忆根据剧情新增' }));
        if (from === 'changed') out.push(Object.assign(h('span', 'dwm-mark dwm-mark-changed', '改'), { title: '正文相对原书存在改动' }));
        const locked = protection(entry);
        if (locked !== 'none') out.push(Object.assign(h('span', `dwm-lock ${locked === 'part' ? 'dwm-lock-part' : ''}`), { title: locked === 'all' ? '正文受保护，后台不会改' : '部分正文受保护' }));
        return out;
    }
    function renderLibrary(parent, view) {
        if (section !== 'entries') {
            const page = h('div', 'dwm-content-scroll'); page.dataset.scroll = `section-${section}`; page.append(sectionSwitch(view));
            if (section === 'summary') renderSummary(page, view); else renderInventory(page, view);
            parent.append(page); return;
        }
        const entries = Object.values(view.save.data?.entries ?? {});
        const matching = matchingEntries(entries);
        for (const id of picked) if (!entries.some(e => e.id === id)) picked.delete(id);
        if (!matching.some(e => e.id === selected)) { selected = matching[0]?.id ?? null; editing = false; }
        const layout = h('div', `dwm-browser ${mobileDetail ? 'dwm-show-detail' : ''}`);
        const sidebar = h('aside', 'dwm-sidebar'); sidebar.setAttribute('aria-label', '动态条目列表');
        const tools = h('div', 'dwm-list-tools');
        tools.append(sectionSwitch(view));
        const overview = details('分类概览', 'classification-overview');
        const counts = row();
        for (const [key, label] of Object.entries({book:'原书蓝灯',scan:'扫描判为重要',manual:'手动设定',rule:'作者规则',review:'待核对',protected:'受保护',external:'从其他书加入'})) {
            const count = entries.filter(e => key === 'review' ? e.needsReview : key === 'protected' ? protection(e) !== 'none' : key === 'external' ? e.source && e.source.book !== currentBook : sourceOf(e) === key).length;
            counts.append(button(`${label} ${count}`, () => { overviewFilter = key; render(); }, {navigation:true,ghost:true,key:`overview-${key}`}));
        }
        overview.append(counts, h('p','dwm-muted','常驻条目每轮发送。初始化后可核对档位与保护状态，必要时切换连接重新扫描或批量调整。'));
        tools.append(overview);
        if (overviewFilter) tools.append(row(h('span','dwm-muted',`筛选：${sourceNames[overviewFilter] ?? ({review:'待核对',protected:'受保护',external:'从其他书加入','recent-additions':'本次加入'})[overviewFilter]}`),button('清除筛选',()=>{overviewFilter='';render();},{navigation:true,ghost:true})));

        if (selectMode) {
            const head = h('div', 'dwm-select-head');
            head.append(h('strong', '', `已选 ${picked.size} 条`),
                button(`全选当前 ${Math.min(matching.length, 1000)} 条`, () => { matching.slice(0, 1000).forEach(e => picked.add(e.id)); render(); }, { navigation: true, ghost: true }),
                button('清空', () => { picked.clear(); render(); }, { navigation: true, ghost: true }),
                button('完成', () => { selectMode = false; picked.clear(); batchTier = null; render(); }, { navigation: true }));
            tools.append(head);
        } else {
            const search_ = field('搜索资料', search, value => { search = value; visibleCount = 120; mobileDetail = false; render(); }, { type: 'search', placeholder: '搜名称或正文', key: 'entry-search' });
            search_.wrap.classList.add('dwm-search');
            const kinds = selectField('类型', kindFilter, [['', '全部类型'], ...Object.entries(KIND_NAMES)], value => { kindFilter = value; visibleCount = 120; render(); }, 'kind-filter');
            kinds.wrap.classList.add('dwm-kind');
            tools.append(row(search_.wrap, kinds.wrap, button('多选', () => { selectMode = true; picked.clear(); tierMenu = null; render(); }, { navigation: true, title: '勾选多条，一次改档位，或合并、精简、删除' })));
        }
        const chips = h('div', 'dwm-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', '按档位筛选');
        const chip = (id, label, count, active, onClick, mark) => {
            const b = focusKey(h('button', 'dwm-chip'), `chip-${id}`); b.type = 'button'; b.setAttribute('aria-pressed', String(active));
            if (mark) b.append(mark);
            b.append(h('span', '', label), h('em', '', count)); b.addEventListener('click', onClick); return b;
        };
        chips.append(chip('all', '全部', entries.length, !tierFilter, () => { tierFilter = ''; render(); }));
        for (const [id, name] of TIERS) chips.append(chip(id, name, entries.filter(e => tierOf(e) === id).length, tierFilter === id, () => { tierFilter = tierFilter === id ? '' : id; render(); }, lamp(id)));
        chips.append(chip('changed', '存在改动', entries.filter(e => origin(e) !== 'same').length, changedOnly, () => { changedOnly = !changedOnly; render(); }, h('span', 'dwm-mark dwm-mark-changed', '改')));
        tools.append(chips); sidebar.append(tools);
        const undo = view.entryUndo;
        if (undo?.canUndo && undo.kind !== 'summary' && undoDismissed !== undo.id) {
            const banner = h('div', 'dwm-banner dwm-undo-banner'); banner.setAttribute('role', 'status');
            const names = undo.titles.slice(0, 2).map(t => `「${t}」`).join('、') + (undo.titles.length > 2 ? ` 等 ${undo.titles.length} 条` : '');
            banner.append(h('span', '', undo.automatic ? `整理记忆时自动合并了${names}` : { delete: `已删除${names}`, merge: `已合并为「${undo.titles[0]}」`, condense: `已精简${names}`, dialog: '已保存对话修改中的改动' }[undo.kind] ?? '已修改资料'),
                button('撤销', () => call(() => controller.manual({ type: 'entry-change-undo', undoId: undo.id, confirmed: true, expectedSaveId: undo.saveId, expectedRevision: undo.revision }), '已撤销'), { key: 'entry-undo', ghost: true, className: 'dwm-link-button', disabled: Boolean(view.activity) }),
                button('×', () => { undoDismissed = undo.id; render(); }, { key: 'entry-undo-dismiss', ghost: true, navigation: true, className: 'dwm-link-button', title: '不再显示这条提示' }));
            tools.append(banner);
        }
        const column = h('div', 'dwm-library-scroll'); column.dataset.scroll = 'library-list';
        const list = h('div', 'dwm-list');
        list.setAttribute('role', 'listbox'); list.setAttribute('aria-multiselectable', String(selectMode)); list.setAttribute('aria-label', `资料 · ${matching.length} 条`);
        const ids = matching.map(e => e.id);
        for (const entry of matching.slice(0, visibleCount)) list.append(entryRow(entry, ids));
        if (matching.length > visibleCount) list.append(button(`再显示 ${Math.min(120, matching.length - visibleCount)} 条`, () => { visibleCount += 120; render(); }, { navigation: true, ghost: true }));
        if (!matching.length) list.append(h('p', 'dwm-empty', '没有符合条件的资料。'));
        column.append(tools, list); sidebar.append(column);
        sidebar.append(selectMode ? batchBar(view, entries) : legend());
        if (listWidth) layout.style?.setProperty?.('--dwm-list-width', `${listWidth}px`);
        layout.append(sidebar, splitter(layout));
        const detail = h('article', 'dwm-detail'); detail.dataset.scroll = 'entry-detail';
        const entry = matching.find(e => e.id === selected);
        if (entry) renderEntry(detail, entry, view);
        else detail.append(h('p', 'dwm-empty', '选一条资料查看。'));
        layout.append(detail); parent.append(layout);
    }
    /** Drag to widen the list; the width is a per-browser convenience. */
    function splitter(layout) {
        const bar = h('div', 'dwm-splitter'); bar.setAttribute('role', 'separator'); bar.setAttribute('aria-orientation', 'vertical'); bar.title = '拖动调整列表宽度';
        bar.addEventListener('pointerdown', event => {
            const win = doc.defaultView, left = layout.getBoundingClientRect?.().left ?? 0, total = layout.clientWidth ?? 0;
            if (!win || !total) return;
            event.preventDefault();
            const move = next => {
                listWidth = Math.round(Math.min(Math.max(next.clientX - left, 240), total - 320));
                layout.style?.setProperty?.('--dwm-list-width', `${listWidth}px`);
            };
            const up = () => {
                win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', up);
                try { storage?.setItem('dwm.list-width.v1', String(listWidth)); } catch { /* Width memory is optional. */ }
            };
            win.addEventListener('pointermove', move); win.addEventListener('pointerup', up);
        });
        return bar;
    }
    function entryRow(entry, ids) {
        const tier = tierOf(entry), isPicked = picked.has(entry.id);
        const wrap = h('div', `dwm-entry ${!selectMode && entry.id === selected ? 'dwm-selected' : ''} ${isPicked ? 'dwm-picked' : ''} ${tier === 'off' ? 'dwm-dim' : ''}`);
        wrap.setAttribute('role', 'option'); wrap.setAttribute('aria-selected', String(selectMode ? isPicked : entry.id === selected));
        if (selectMode) {
            const box = focusKey(h('input', 'dwm-check'), `pick-${entry.id}`); box.type = 'checkbox'; box.checked = isPicked; box.setAttribute('aria-label', `选择 ${entry.title}`);
            box.addEventListener('click', event => pick(entry.id, ids, event.shiftKey));
            wrap.append(box, lamp(tier));
        } else {
            const lampButton = focusKey(h('button', 'dwm-lamp-button'), `lamp-${entry.id}`); lampButton.type = 'button';
            lampButton.append(lamp(tier)); lampButton.title = `${TIER_NAMES[tier]}：点一下换档位`;
            lampButton.setAttribute('aria-label', `${entry.title}：${TIER_NAMES[tier]}，点击换档位`); lampButton.setAttribute('aria-haspopup', 'menu'); lampButton.setAttribute('aria-expanded', String(tierMenu === entry.id));
            lampButton.addEventListener('click', () => { tierMenu = tierMenu === entry.id ? null : entry.id; moreMenu = false; render(); });
            wrap.append(lampButton);
        }
        const open = button('', event => {
            if (selectMode) { pick(entry.id, ids, Boolean(event?.shiftKey)); return; }
            selected = entry.id; mobileDetail = true; editing = false; detailView = 'content'; tierMenu = null; render(); focusDetail();
        }, { navigation: true, key: `entry-${entry.id}`, className: 'dwm-entry-link' });
        open.setAttribute('aria-current', entry.id === selected ? 'true' : 'false');
        open.append(h('span', 'dwm-entry-title-text', entry.title || '未命名条目'), ...marks(entry), h('span', 'dwm-entry-kind', KIND_NAMES[entry.kind] ?? entry.kind));
        wrap.append(open);
        if (tierMenu === entry.id && !selectMode) wrap.append(tierMenuElement(entry));
        return wrap;
    }
    function pick(id, ids, range) {
        if (range && selectAnchor && ids.includes(selectAnchor)) {
            const [from, to] = [ids.indexOf(selectAnchor), ids.indexOf(id)].sort((a, b) => a - b);
            for (const item of ids.slice(from, to + 1)) if (picked.size < 1000) picked.add(item);
        } else {
            if (picked.has(id)) picked.delete(id); else if (picked.size < 1000) picked.add(id);
            selectAnchor = id;
        }
        render();
    }
    function tierMenuElement(entry) {
        const menu = h('div', 'dwm-menu dwm-tier-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', `${entry.title} 的档位`);
        const current = tierOf(entry);
        for (const [id, name, hint] of TIERS) {
            const b = focusKey(h('button', 'dwm-menu-item'), `tier-menu-${entry.id}-${id}`); b.type = 'button'; b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(id === current));
            const copy = h('span', 'dwm-menu-copy'); copy.append(h('strong', '', name), h('span', '', hint));
            b.append(lamp(id), copy); if (id === current) b.append(h('span', 'dwm-menu-check', '✓'));
            b.disabled = busy;
            b.addEventListener('click', () => { tierMenu = null; if (id === current) { render(); return; } setTier(entry, id); });
            menu.append(b);
        }
        return menu;
    }
    function setTier(entry, tier) {
        const unscanned = entry.status === 'deferred' && tier !== 'off';
        call(() => controller.manual({ type: 'tier', id: entry.id, tier }), `「${entry.title}」已设为${TIER_NAMES[tier]}${unscanned ? '，已先扫描这一条' : ''}`);
    }
    function legend() {
        const el = h('div', 'dwm-legend'); el.setAttribute('aria-hidden', 'true');
        for (const [id, name] of TIERS) { const item = h('span'); item.append(lamp(id), h('span', '', name)); el.append(item); }
        for (const [className, mark, text] of [['dwm-mark dwm-mark-changed', '改', '存在改动'], ['dwm-mark dwm-mark-new', '新', '鱼忆新增']]) { const item = h('span'); item.append(h('span', className, mark), h('span', '', text)); el.append(item); }
        const lock = h('span'); lock.append(h('span', 'dwm-lock'), h('span', '', '受保护')); el.append(lock);
        return el;
    }
    function batchBar(view, entries) {
        const bar = h('div', 'dwm-batchbar');
        const line = h('div', 'dwm-batch-line');
        line.append(h('span', '', `把选中的 ${picked.size} 条设为`), segments(TIERS, batchTier ?? '', tier => call(async () => {
            const result = await controller.setEntryTiers([...picked], tier); picked.clear(); selectMode = false; batchTier = null; return result;
        }), { key: 'batch', small: true, withLamps: true, disabled: !picked.size || Boolean(view.activity), label: '批量档位' }));
        bar.append(line);
        const unscanned = entries.filter(e => picked.has(e.id) && e.status === 'deferred').length;
        if (unscanned) bar.append(h('p', 'dwm-batch-note', `其中 ${unscanned} 条还没扫描过，设为常驻或按需时会先调用模型扫描。`));
        const deletable = new Set(view.entryEditing?.deleteIds ?? []), changeable = new Set(view.entryEditing?.changeIds ?? []);
        const chosen = entries.filter(e => picked.has(e.id)), own = chosen.filter(e => deletable.has(e.id)), workable = chosen.filter(e => changeable.has(e.id));
        const busyNow = Boolean(view.activity), propose = mode => call(async () => {
            proposal = await controller.proposeEntryChange({ mode, ids: workable.map(e => e.id) });
            proposalEdit = structuredClone(proposal.result); dialog = 'entry-proposal';
            return { executed: true, message: '方案已生成，确认后才会保存' };
        });
        const tidy = h('div', 'dwm-batch-line');
        tidy.append(h('span', '', '整理选中的条目'),
            button('合并为一条', () => propose('merge'), { key: 'batch-merge', disabled: workable.length < 2 || busyNow, title: '调用一次辅助模型，先给出方案' }),
            button('精简', () => propose('condense'), { key: 'batch-condense', disabled: !workable.length || busyNow, title: '调用一次辅助模型，先给出方案' }),
            button('删除', () => { deleteIds = own.map(e => e.id); dialog = 'delete-entry'; render(); }, { key: 'batch-delete', ghost: true, className: 'dwm-danger-text', disabled: !own.length || busyNow }));
        bar.append(tidy);
        const notes = [chosen.length > own.length ? `${chosen.length - own.length} 条原书条目不能合并、精简或删除，需要时可以设为关闭` : '',
            own.length > workable.length ? `${own.length - workable.length} 条受保护或被作者锁定，不参与合并和精简` : ''].filter(Boolean);
        if (notes.length) bar.append(h('p', 'dwm-batch-note', `${notes.join('；')}。`));
        else if (workable.length) bar.append(h('p', 'dwm-muted dwm-hint', '合并和精简会调用一次辅助模型，确认方案后才保存。'));
        return bar;
    }

    const SUMMARY_LENGTHS = { short: ['较短', 4000], standard: ['标准', 8000], long: ['较长', 16000] };
    const scopeSummaryText = (data, scopeId) => (scopeId === 'global' ? data.summary : data.scopeSummaries?.[scopeId]) ?? '';
    const countOfText = text => `${(text ?? '').length.toLocaleString('zh-CN')} 字`;
    // Older saves store the three named lengths; the box always shows the number of characters.
    const summaryLengthChars = settings => Number.isInteger(settings?.summaryLength) ? settings.summaryLength : SUMMARY_LENGTHS[settings?.summaryLength]?.[1] ?? 8000;
    const SUMMARY_LENGTH_MIN = 2000, SUMMARY_LENGTH_MAX = 50000;
    function summaryLengthBox(view) {
        const value = summaryLengthChars(view.settings), key = 'summary-length', draft = numberDrafts.get(key);
        const input = focusKey(h('input', 'dwm-number'), key); input.type = 'number'; input.min = String(SUMMARY_LENGTH_MIN); input.max = String(SUMMARY_LENGTH_MAX); input.step = '1';
        input.value = draft?.value ?? value; input.setAttribute('aria-label', '脉络长度（字）');
        const commit = () => call(async () => {
            const number = Number(numberDrafts.get(key)?.value ?? input.value);
            if (!Number.isInteger(number) || number < SUMMARY_LENGTH_MIN || number > SUMMARY_LENGTH_MAX) throw new Error(`脉络长度请填写 ${SUMMARY_LENGTH_MIN}–${SUMMARY_LENGTH_MAX} 的整数。`);
            await controller.updateSettings({ summaryLength: number }); numberDrafts.delete(key);
            return { message: `脉络长度已改为 ${number.toLocaleString('zh-CN')} 字，从下一次整理起生效` };
        });
        const save = button('保存', commit, { key: `${key}-save`, disabled: !draft });
        input.addEventListener('input', () => { numberDrafts.set(key, { value: input.value }); save.disabled = busy || Number(input.value) === value; });
        input.addEventListener('keydown', event => { if (event.key === 'Enter') commit(); });
        return group(setting('脉络长度', [input, h('span', 'dwm-muted dwm-hint', '字'), save],
            { description: `达到 ${value.toLocaleString('zh-CN')} 字时自动整理，整理后约为六成。不会截断，整理失败时保留原文。`, helpKey: 'summary-length',
                helpText: `可填 ${SUMMARY_LENGTH_MIN.toLocaleString('zh-CN')}–${SUMMARY_LENGTH_MAX.toLocaleString('zh-CN')} 字，默认 8,000 字。脉络越长，保留的细节越多，每轮发送的内容也越多。只决定什么时候整理；不属于省钱模式。` }));
    }
    function renderSummary(parent, view) {
        const page = h('div', 'dwm-page'), data = view.save.data;
        page.append(heading('故事脉络', h('span', 'dwm-muted', '每轮常驻发送')));
        if (view.settings?.memoryMode !== 'worldbook') page.append(summaryLengthBox(view));
        const undo = view.entryUndo;
        if (undo?.kind === 'summary' && undo.canUndo && undoDismissed !== undo.id) {
            const banner = h('div', 'dwm-banner dwm-undo-banner'); banner.setAttribute('role', 'status');
            banner.append(h('span', '', undo.scopeId && undo.scopeId !== 'global' ? `已修改独立范围「${undo.scopeId}」的故事脉络` : '已修改故事脉络'),
                button('撤销', () => {
                    if (!doc.defaultView?.confirm?.('撤销后，故事脉络恢复为这次修改之前的版本。确定撤销吗？')) return;
                    call(() => controller.manual({ type: 'entry-change-undo', undoId: undo.id, confirmed: true, expectedSaveId: undo.saveId, expectedRevision: undo.revision })
                        .catch(error => { throw summaryFailure(error); }), '已撤销对故事脉络的修改');
                }, { key: 'summary-undo', ghost: true, className: 'dwm-link-button', disabled: Boolean(view.activity) }),
                button('×', () => { undoDismissed = undo.id; render(); }, { key: 'summary-undo-dismiss', ghost: true, navigation: true, className: 'dwm-link-button', title: '不再显示这条提示' }));
            page.append(banner);
        }
        let editable = false;
        for (const scopeId of ['global', ...Object.keys(data.scopeSummaries ?? {})]) {
            const text = scopeSummaryText(data, scopeId), box = scopeId === 'global' ? page : details(`独立范围 · ${scopeId}`, `summary-${scopeId}`);
            const state = controller.summaryEditState?.(scopeId) ?? null;
            if (state) { editable = true; renderSummaryEditor(box, scopeId, state, text); }
            else box.append(prose(text, scopeId === 'global' ? '还没有故事脉络，下一次整理后会显示在这里。' : '这个范围还没有故事脉络。'));
            if (box !== page) page.append(box);
        }
        if (editable) page.append(h('p', 'dwm-muted dwm-hint', '可以直接修改。保存后，下一轮起按新版本发送；之后的整理在你的版本上继续，你删掉的内容不会被加回来。保存后可以撤销。'));
        page.append(row(button('补记新剧情', () => call(() => controller.maintain(), '补记完成'), { disabled: Boolean(view.activity) }),
            h('span', 'dwm-muted dwm-hint', `写法：${(view.settings?.summaryMode ?? DEFAULT_SETTINGS.summaryMode) === 'rewrite' ? '整段重写' : '追加'}，可在设置里改。`)));
        parent.append(page);
    }
    async function saveSummary(scopeId, force) {
        const draft = summaryDrafts.get(scopeId), state = controller.summaryEditState?.(scopeId);
        if (!draft) return { message: '' };
        if (!state) throw new Error(SUMMARY_ISSUES.unavailable);
        if (state.saveId !== draft.saveId) throw new Error('已切换到其他存档，这份修改没有保存。');
        // Other memory may move the revision meanwhile; only a change to this summary needs the player's confirmation.
        if (!force && state.text !== draft.base) throw new Error(SUMMARY_ISSUES.changed);
        await controller.manual({ type: 'summary-edit', scopeId, text: draft.text, expectedSaveId: state.saveId, expectedRevision: state.revision })
            .catch(error => { throw summaryFailure(error); });
        summaryDrafts.delete(scopeId);
        return { message: '故事脉络已保存，下一轮起按新版本发送' };
    }
    // The text box is always live. Until the player types, it follows the saved summary; from the first change it holds a draft.
    function renderSummaryEditor(box, scopeId, state, current) {
        let draft = summaryDrafts.get(scopeId);
        if (draft && draft.saveId !== state.saveId) { summaryDrafts.delete(scopeId); draft = null; }
        if (draft && current !== draft.base) {
            const warning = h('div', 'dwm-banner dwm-banner-warn');
            warning.append(h('strong', '', '后台刚更新了故事脉络，你的修改已保留。'), h('p', '', '可以用你的版本替换这次更新，也可以载入最新的脉络后重新修改。'));
            warning.append(row(button('保存我的版本', () => call(() => saveSummary(scopeId, true)), { key: `summary-${scopeId}-force` }),
                button('载入最新脉络', () => {
                    if (!doc.defaultView?.confirm?.('载入最新的脉络会放弃当前的修改。确定继续吗？')) return;
                    summaryDrafts.delete(scopeId); render();
                }, { navigation: true, ghost: true, key: `summary-${scopeId}-reload` })));
            box.append(warning);
        }
        const count = h('span', 'dwm-muted dwm-hint', countOfText(draft ? draft.text : current));
        const discard = button('放弃修改', () => {
            if (!doc.defaultView?.confirm?.('放弃对故事脉络的修改吗？')) return;
            summaryDrafts.delete(scopeId); render();
        }, { ghost: true, navigation: true, key: `summary-${scopeId}-cancel`, disabled: !draft });
        const save = button('保存修改', () => call(() => saveSummary(scopeId, false)), { primary: true, key: `summary-${scopeId}-save`, disabled: !draft });
        // Typing does not re-render the panel; keep the counter and buttons in step here.
        const input = field(scopeId === 'global' ? '故事脉络' : `故事脉络 · ${scopeId}`, draft ? draft.text : current, value => {
            const next = summaryDrafts.get(scopeId) ?? { saveId: state.saveId, base: current, text: current };
            next.text = value;
            if (next.text === next.base) summaryDrafts.delete(scopeId); else summaryDrafts.set(scopeId, next);
            count.textContent = countOfText(value);
            save.disabled = busy || !summaryDrafts.has(scopeId); discard.disabled = !summaryDrafts.has(scopeId);
        }, { area: true, key: `summary-${scopeId}-text`, placeholder: '还没有故事脉络。可以直接填写，保存后每轮常驻发送。' });
        input.wrap.classList.add('dwm-summary-editor');
        const actions = row(count, discard, save); actions.classList.add('dwm-edit-actions');
        box.append(input.wrap, actions);
    }
    /* ---------- 对话修改（1.2.0） ---------- */
    // Whole-book requests, plus requests that add new material; single-entry edits are faster on the 资料 page.
    const CHAT_EXAMPLES = ['统一同一人物的称呼', '合并重复的事件', '按目前的剧情生成几个可能发生的事件'];
    const CHANGE_GROUPS = [['update', '修改条目'], ['create', '新增条目'], ['delete', '删除条目'], ['summary', '故事脉络'], ['inventory', '物品']];
    const FIELD_NAMES = { title: '标题', intro: '简介', retrieveWhen: '发送条件', segment: '正文' };
    const CHAT_ESTIMATE_MS = 400, CHAT_LARGE_READ = 300000;
    const readSize = chars => chars >= 10000 ? `${(chars / 10000).toFixed(1).replace(/\.0$/, '')} 万字` : `${countOf(chars)} 字`;
    const chatActivity = view => (view.activities ?? [view.activity]).find(a => a?.kind === 'memory-dialog') ?? null;
    function typeChat(value) {
        chatDraft = value;
        // Estimating reads the whole book; wait until typing pauses.
        clearTimeout(chatEstimateTimer);
        chatEstimateTimer = setTimeout(() => { chatEstimateTimer = null; chatEstimateText = chatDraft.trim(); render(); }, CHAT_ESTIMATE_MS);
    }
    /** How much one send reads, from the backend; the same book, conversation and text are estimated once. */
    function estimateChat(view, chat, pending) {
        if (typeof controller.memoryChatEstimate !== 'function') return null;
        const key = [view.save?.id, view.save?.revision, chat.messages.length, Boolean(view.sourceChanges?.rebound)].join(':');
        // Refusals are cheap (checked before the book is read) and may lift without a view change, e.g. when a reply finishes.
        const fresh = chatEstimate && chatEstimate.key === key && chatEstimate.text === chatEstimateText && !chatEstimate.error;
        if (pending || fresh || (chatEstimate?.key === key && chatEstimateTimer)) return chatEstimate;
        try { chatEstimate = { key, text: chatEstimateText, result: controller.memoryChatEstimate(chatEstimateText) }; }
        catch (error) { chatEstimate = { key, text: chatEstimateText, error, result: chatEstimate?.key === key ? chatEstimate.result : null }; }
        return chatEstimate;
    }
    /** Sends and regenerations run in the background; the page stays usable and offers 停止. */
    function runChat(operation, sending) {
        if (destroyed) return;
        localError = ''; notice = ''; chatFailure = null; chatSending = sending;
        Promise.resolve().then(operation)
            .catch(error => {
                if (destroyed) return;
                const count = controller.view().memoryChat?.messages?.length ?? 0;
                chatFailure = error?.dwmCancelled || error?.dwmYielded ? { text: '已停止，这次回复未采用。', count, stopped: true } : { text: chatFailureText(error), count };
            })
            .finally(() => { chatSending = null; if (!destroyed) render(); });
        render();
    }
    function renderChat(parent, view) {
        const chat = view.memoryChat ?? { messages: [], pending: false };
        // Saving a proposal runs as the same activity kind; only a send or a regeneration marks the conversation pending.
        const activity = chatActivity(view), pending = Boolean(chat.pending || chatSending);
        const estimate = estimateChat(view, chat, pending);
        const code = /^dialog:(.+)$/.exec(estimate?.error?.message ?? '')?.[1];
        // Input stays closed while the book cannot be edited; a busy backend only holds the send button.
        // The backend states availability and its reason (D9 补充); older backends leave it to the estimate and the source state.
        const otherWork = (view.activities ?? [view.activity]).some(a => a && a.kind !== 'memory-dialog');
        let blocked, waiting;
        if (chat.availability) {
            const reason = chat.availability.available ? null : chat.availability.reason;
            blocked = reason === 'source-rebound' ? reboundChat : DIALOG_BLOCKED[reason] ?? '';
            // Saving a proposal is itself a memory-dialog activity; the disabled button says enough then.
            waiting = blocked || pending || !reason || (reason === 'busy' && !otherWork && activity) ? '' : DIALOG_WAITING[reason] ?? '当前暂时无法发送，请稍后再试。';
        } else {
            blocked = view.sourceChanges?.rebound || estimate?.error?.dwmSourceRebound ? reboundChat
                : view.sourceChanges?.changed ? DIALOG_BLOCKED['source-changed'] : code === 'unavailable' ? DIALOG_ISSUES.unavailable : '';
            waiting = !blocked && !pending && (otherWork || code === 'busy') ? '其他任务正在进行，或酒馆正在生成回复。完成后才能发送。' : '';
        }
        const page = h('div', 'dwm-chat-page');
        const reset = chat.messages.length ? button('清空对话', () => call(async () => {
            const result = await controller.memoryChat({ type: 'reset' }).catch(error => { throw new Error(chatFailureText(error)); });
            chatFailure = null; chatExcluded.clear(); chatShown.clear(); return result;
        }, '对话已清空'), { ghost: true, navigation: true, key: 'chat-reset', disabled: pending }) : null;
        if (blocked) page.append(h('p', 'dwm-warning', blocked));
        const log = h('div', 'dwm-chat-log'); log.setAttribute('role', 'log'); log.setAttribute('aria-live', 'polite');
        // The conversation is cleared on reload; the backend keeps a receipt of each save and undo on this story path.
        const receipt = latestReceipt(chat);
        if (receipt) log.append(receiptCard(receipt, view));
        if (!chat.messages.length && !chatSending?.text) {
            const empty = h('div', 'dwm-chat-empty');
            empty.append(h('p', 'dwm-muted', '通过对话指挥AI进行全局修改。'));
            const examples = h('div', 'dwm-chat-examples');
            CHAT_EXAMPLES.forEach((text, index) => examples.append(button(text, () => { chatDraft = text; chatEstimateText = text; pendingFocusKey = 'chat-input'; render(); },
                { navigation: true, ghost: true, className: 'dwm-chip', key: `chat-example-${index}`, disabled: Boolean(blocked) })));
            empty.append(examples);
            log.append(empty);
        }
        for (const message of chat.messages) log.append(chatMessage(message, view));
        // The backend records the player's line once the book is checked; show it from the first moment.
        if (chatSending?.text && chat.messages.length <= chatSending.count) log.append(chatMessage({ role: 'user', text: chatSending.text }, view));
        if (pending) {
            const typing = h('div', 'dwm-chat-msg dwm-chat-assistant dwm-chat-typing'); typing.append(h('p', '', '辅助模型正在读取世界书并思考…'));
            // Live progress from the backend; the total grows when a batch is paged, split or corrected. Before it starts, the estimate.
            const live = chat.pending && chat.requestProgress?.state === 'running' ? chat.requestProgress : null;
            const done = Number(live?.completedRequests), total = Number(live?.totalRequests), failed = Number(live?.failedRequests) || 0, batches = estimate?.result?.batches;
            if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
                typing.append(h('p', 'dwm-muted dwm-chat-progress', `已完成 ${countOf(done)} / ${countOf(total)} 次请求${failed ? `，其中 ${countOf(failed)} 次未成功，已重新请求` : ''}`));
            } else if (batches > 1) typing.append(h('p', 'dwm-muted', `本次约分 ${countOf(batches)} 次请求辅助模型，世界书较大时需要较长时间。`));
            log.append(typing);
        } else if (chatFailure && chatFailure.count === chat.messages.length) {
            const failed = h('div', 'dwm-chat-msg dwm-chat-assistant'); failed.append(h('p', chatFailure.stopped ? 'dwm-muted' : 'dwm-error', chatFailure.text)); log.append(failed);
        }
        page.append(log);
        // New messages scroll into view; re-renders for other reasons keep the reader's place.
        const count = chat.messages.length * 2 + (pending ? 1 : 0) + (chatFailure ? 1 : 0);
        if (count !== chatSeen) { chatSeen = count; queueMicrotask(() => { log.scrollTop = log.scrollHeight; }); } else queueMicrotask(() => { log.scrollTop = chatScrollTop; });
        log.addEventListener('scroll', () => { chatScrollTop = log.scrollTop; });
        const composer = h('div', 'dwm-chat-composer');
        const input = focusKey(h('textarea', 'dwm-chat-input'), 'chat-input'); input.value = chatDraft; input.rows = 2; input.disabled = Boolean(blocked);
        input.placeholder = chat.messages.some(m => m.proposal?.state === 'open') ? '想调整方案，直接说明哪里需要修改' : '说明要如何修改或补充这本世界书';
        input.setAttribute('aria-label', '对话内容');
        const send = () => {
            const text = chatDraft.trim(); if (!text || pending || blocked || waiting || activity) return;
            clearTimeout(chatEstimateTimer); chatEstimateTimer = null;
            chatDraft = ''; chatEstimateText = ''; pendingFocusKey = 'chat-input';
            runChat(() => controller.memoryChat({ type: 'send', text, autoApply: chatAutoApply }), { text, count: chat.messages.length });
        };
        input.addEventListener('input', () => typeChat(input.value));
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } });
        composer.append(input, pending ? button('停止', () => cancelTask(activity?.id), { key: 'chat-send', navigation: true, disabled: !activity })
            : button('发送', send, { primary: true, key: 'chat-send', navigation: true, disabled: Boolean(blocked || waiting || activity) }));
        // One quiet line under the input: estimate, save mode, notes on demand.
        const meta = h('div', 'dwm-chat-meta');
        const read = estimate?.result, chars = Number(read?.inputChars), batches = Number(read?.batches);
        if (Number.isFinite(chars) && chars > 0 && Number.isFinite(batches) && batches > 0) {
            // Books run to thousands of entries and one send can take dozens of requests; say so before the player sends.
            const large = chars >= CHAT_LARGE_READ;
            meta.append(h('span', `dwm-chat-estimate${large ? ' dwm-warning' : ' dwm-muted'}`,
                `约读取 ${readSize(chars)} · ${batches > 1 ? `分 ${countOf(batches)} 次请求` : '1 次请求'}${large ? '，读取量较大，耗时和费用相应增加' : ''}`));
        } else if (estimate?.error && !blocked && !waiting && code !== 'busy') meta.append(h('span', 'dwm-muted', '暂时无法估算读取量'));
        const direct = h('label', 'dwm-chat-direct'), box = focusKey(h('input'), 'chat-mode');
        box.type = 'checkbox'; box.checked = chatAutoApply;
        box.addEventListener('change', () => {
            chatAutoApply = box.checked;
            try { storage?.setItem('dwm.chat-auto-apply.v1', chatAutoApply ? '1' : '0'); } catch { /* Only a convenience. */ }
            render();
        });
        direct.append(box, h('span', '', '直接保存'));
        meta.append(direct);
        if (reset) meta.append(reset);
        const notes = details('说明', 'chat-notes', 'dwm-disclosure dwm-chat-notes'), list = h('ul', 'dwm-plain-list');
        for (const text of [
            '辅助模型读取整本动态世界书（全部条目、故事脉络和物品），先给出方案，勾选确认后才保存；勾选“直接保存”时改动直接保存。两种方式都可以撤销最近一次，中途未完成的方案仍需手动确认。',
            '只修改鱼忆的动态资料，不改原世界书；作者锁定和受保护的正文不会被修改。只改一两条时，直接在“资料”页编辑更快。',
            '世界书较大时，一次发送会分成多次请求读取；分页、重试或模型思考可能使实际请求略多于估算。',
            '对话内容只在本次打开期间保留，刷新后清空；已保存的修改不受影响。',
        ]) list.append(h('li', '', text));
        notes.append(list);
        const foot = h('div', 'dwm-chat-foot');
        if (waiting) foot.append(h('p', 'dwm-muted dwm-hint', waiting));
        foot.append(meta, notes);
        page.append(composer, foot);
        parent.append(page);
    }
    /** The newest save or undo receipt whose proposal is no longer in the conversation (e.g. after a reload). */
    function latestReceipt(chat) {
        const shown = new Set(chat.messages.map(m => m.proposal?.id).filter(Boolean));
        return (chat.receipts ?? []).filter(r => r?.proposalId && !shown.has(r.proposalId))
            .reduce((last, r) => !last || String(r.at ?? '') >= String(last.at ?? '') ? r : last, null);
    }
    function receiptCard(receipt, view) {
        const box = h('div', `dwm-chat-receipt dwm-proposal-${receipt.state === 'undone' ? 'undone' : 'saved'}`), undo = view.entryUndo;
        const when = lazyClock(receipt.at), count = Number(receipt.count) || 0;
        box.append(h('p', '', `上一次对话修改${when ? `（${when}）` : ''}保存了 ${countOf(count)} 处改动${receipt.state === 'undone' ? '，之后已撤销' : ''}。`));
        if (receipt.state !== 'undone' && undo?.kind === 'dialog' && undo.id === receipt.undoId) {
            if (undo.canUndo) box.append(row(button('撤销这次修改', () => call(() => controller.manual({ type: 'entry-change-undo', undoId: undo.id, confirmed: true, expectedSaveId: undo.saveId, expectedRevision: undo.revision })
                .catch(error => { throw new Error(chatFailureText(error)); }), '已撤销这次修改'), { ghost: true, key: `receipt-undo-${receipt.proposalId}`, disabled: Boolean(view.activity) })));
            else box.append(h('p', 'dwm-muted dwm-hint', '相关资料之后又有变化，这次修改已经不能撤销。'));
        }
        return box;
    }
    function chatMessage(message, view) {
        const el = h('div', `dwm-chat-msg dwm-chat-${message.role === 'user' ? 'user' : 'assistant'}`);
        if (message.text) el.append(h('p', '', message.text));
        else if (message.role !== 'user' && !message.proposal) el.append(h('p', 'dwm-muted', '辅助模型没有给出回复或改动。'));
        if (message.proposal) el.append(proposalCard(message.proposal, view));
        return el;
    }
    const inventoryItem = (view, change) => change.op === 'addItem' ? change.after : change.op === 'dropItem' ? change.before
        : scopeItems(view.save?.data ?? {}, change.scopeId ?? 'global')[change.index];
    /** Changes name their place; summary and inventory changes carry no title of their own. */
    function changeTitle(change, view) {
        const scope = change.scopeId && change.scopeId !== 'global' ? `（独立范围 · ${change.scopeId}）` : '';
        if (change.kind === 'summary') return `故事脉络${scope}`;
        if (change.kind === 'inventory') {
            const name = inventoryItem(view, change)?.name || change.title || '未命名物品';
            return (change.op === 'addItem' ? `新增物品「${name}」` : change.op === 'dropItem' ? `删除物品「${name}」` : `物品「${name}」的${change.part === 'name' ? '名称' : '说明'}`) + scope;
        }
        return change.title || view.save?.data?.entries?.[change.target]?.title
            || ({ create: '新增条目', addItem: '新增物品', dropItem: '删除物品', delete: '删除条目' })[change.kind] || '一处修改';
    }
    function proposalCard(data, view) {
        const card = h('section', `dwm-chat-proposal dwm-proposal-${data.state}`);
        const excluded = chatExcluded.get(data.id) ?? new Set(); chatExcluded.set(data.id, excluded);
        // Undo state comes from the backend (proposal.state, or a receipt); page memory only stands in for an older backend.
        const receipts = view.memoryChat?.receipts;
        const undone = data.state === 'undone' || (Array.isArray(receipts) ? receipts.some(r => r.proposalId === data.id && r.state === 'undone') : chatUndone.has(data.id));
        const changes = data.changes ?? [], open = data.state === 'open', saved = data.state === 'saved' || data.state === 'undone';
        const usable = changes.filter(c => !c.refused), refused = changes.filter(c => c.refused);
        const applied = new Set(data.appliedIds ?? usable.map(c => c.id));
        const chosen = open ? usable.filter(c => !excluded.has(c.id)) : usable.filter(c => applied.has(c.id));
        const title = saved ? undone ? '已撤销这次修改' : `已保存 ${chosen.length} 处修改` : data.state === 'dropped' ? '已放弃这个方案'
            : data.state === 'stale' ? '方案已过期' : usable.length ? `修改方案：共 ${usable.length} 处` : '没有可以保存的改动';
        card.append(h('h4', '', title));
        if (data.partial) {
            // D9 补充: the request counts and why it stopped. Without them, the share of 段资料 read.
            const progress = data.requestProgress, reason = data.partialReason ?? progress?.reason;
            const requests = Number(progress?.totalRequests) > 0 ? progress : null;
            let part;
            if (requests) {
                const failed = Number(requests.failedRequests) || 0;
                part = `辅助模型中途未能完成${reason ? `（${dialogStopText(reason)}）` : ''}，只处理了整本世界书的一部分：已完成 ${countOf(Number(requests.completedRequests) || 0)} / ${countOf(requests.totalRequests)} 次请求${failed ? `，其中 ${countOf(failed)} 次未成功` : ''}。`;
            } else {
                const total = Number(data.total) || 0, done = Math.min(Number(data.completed) || 0, total), percent = total ? Math.floor(done / total * 100) : 0;
                part = `辅助模型中途未能完成${reason ? `（${dialogStopText(reason)}）` : ''}，只处理了整本世界书的一部分（已读取约 ${percent}%，${countOf(done)} / ${countOf(total)} 段资料）。`;
            }
            card.append(h('p', open ? 'dwm-warning' : 'dwm-muted', open ? `${part}下面的改动只涉及已读取的部分，需要核对后手动保存；“直接保存”不适用于未完成的方案。` : part));
        }
        if (data.state === 'stale') card.append(h('p', 'dwm-warning', '生成方案之后，相关资料又被修改过。可以按最新资料重新生成。'));
        for (const [kind, name] of CHANGE_GROUPS) {
            const items = usable.filter(c => c.kind === kind); if (!items.length) continue;
            const group = h('div', 'dwm-change-group'), groupHead = h('div', 'dwm-change-group-head');
            groupHead.append(h('strong', '', `${name} · ${items.length}`));
            if (open && items.length > 1) {
                const all = items.every(c => !excluded.has(c.id));
                groupHead.append(button(all ? '全不选' : '全选', () => { for (const c of items) { if (all) excluded.add(c.id); else excluded.delete(c.id); } render(); }, { navigation: true, ghost: true, className: 'dwm-link-button', key: `group-${data.id}-${kind}` }));
            }
            group.append(groupHead);
            const key = `${data.id}-${kind}`, limit = chatShown.has(key) ? items.length : 6;
            const list = h('ul', 'dwm-change-list');
            for (const change of items.slice(0, limit)) list.append(changeRow(data, change, excluded, undone ? null : applied, view));
            group.append(list);
            if (items.length > limit) group.append(button(`再显示 ${items.length - limit} 处`, () => { chatShown.add(key); render(); }, { navigation: true, ghost: true, className: 'dwm-link-button', key: `more-${key}` }));
            card.append(group);
        }
        if (refused.length) {
            const group = details(`未采用 · ${refused.length}`, `refused-${data.id}`, 'dwm-disclosure dwm-inline-disclosure');
            const list = h('ul', 'dwm-change-list');
            for (const change of refused) { const li = h('li', 'dwm-change dwm-change-refused'); li.append(h('strong', '', changeTitle(change, view)), h('span', 'dwm-muted', `：${refusalText(change.reason)}`)); list.append(li); }
            group.append(list); card.append(group);
        }
        const undo = view.entryUndo;
        if (open) {
            card.append(row(button('放弃这个方案', () => call(() => controller.memoryChat({ type: 'drop', proposalId: data.id }).catch(error => { throw new Error(chatFailureText(error)); }), '已放弃这个方案'), { ghost: true, key: `drop-${data.id}` }),
                button(chosen.length === usable.length ? `确认保存 ${usable.length} 处` : `保存选中的 ${chosen.length} 处`, () => call(() => controller.memoryChat({ type: 'apply', proposalId: data.id, changeIds: chosen.map(c => c.id) })
                    .catch(error => { throw new Error(chatFailureText(error)); }), '已保存，可以撤销'), { primary: true, key: `apply-${data.id}`, disabled: !chosen.length || Boolean(view.activity) })));
        } else if (data.state === 'stale') {
            card.append(row(button('按最新资料重新生成', () => runChat(() => controller.memoryChat({ type: 'regenerate', proposalId: data.id }), { text: null, count: 0 }),
                { key: `regen-${data.id}`, disabled: Boolean(view.activity) || Boolean(view.sourceChanges?.rebound || view.sourceChanges?.changed) })));
        } else if (data.state === 'saved' && !undone && undo?.kind === 'dialog' && undo.id === data.undoId) {
            if (undo.canUndo) card.append(row(button('撤销这次修改', () => call(async () => {
                const result = await controller.manual({ type: 'entry-change-undo', undoId: undo.id, confirmed: true, expectedSaveId: undo.saveId, expectedRevision: undo.revision })
                    .catch(error => { throw new Error(chatFailureText(error)); });
                chatUndone.add(data.id); return result;
            }, '已撤销这次修改'), { ghost: true, key: `undo-${data.id}`, disabled: Boolean(view.activity) })));
            else card.append(h('p', 'dwm-muted dwm-hint', '相关资料之后又有变化，这次修改已经不能撤销。'));
        } else if (data.state === 'saved' && !undone) card.append(h('p', 'dwm-muted dwm-hint', '之后又有新的修改，只能撤销最近一次。'));
        return card;
    }
    const OCCURRENCE_CONTEXT = 16;
    /** The text a replacement's offset points into, when the panel can read it. */
    function replacedText(view, change) {
        const data = view.save?.data ?? {}, entry = data.entries?.[change.target];
        if (change.kind === 'update' && entry) return change.field === 'segment' ? entry.segments?.find(s => s.id === change.segmentId)?.text : entry[change.field];
        if (change.kind === 'summary') return !change.scopeId || change.scopeId === 'global' ? data.summary : data.scopeSummaries?.[change.scopeId];
        if (change.kind === 'inventory' && change.part) return scopeItems(data, change.scopeId ?? 'global')[change.index]?.[change.part];
        return null;
    }
    /** Among replacements of the same text in the same field, which one this is, with a little of the text around it. */
    function occurrenceOf(data, change, view) {
        if (change.op !== 'replace' || !Number.isFinite(change.offset)) return null;
        const key = c => JSON.stringify([c.kind, c.target, c.scopeId, c.field, c.segmentId, c.index, c.part, c.before]), own = key(change);
        const same = (data.changes ?? []).filter(c => !c.refused && c.op === 'replace' && Number.isFinite(c.offset) && key(c) === own).sort((a, b) => a.offset - b.offset);
        if (same.length < 2) return null;
        const text = replacedText(view, change), before = change.before ?? '', start = change.offset, end = start + before.length;
        let context = null;
        if (typeof text === 'string' && text.slice(start, end) === before) {
            const lead = `${start > OCCURRENCE_CONTEXT ? '…' : ''}${text.slice(Math.max(0, start - OCCURRENCE_CONTEXT), start)}`;
            const tail = `${text.slice(end, end + OCCURRENCE_CONTEXT)}${end + OCCURRENCE_CONTEXT < text.length ? '…' : ''}`;
            context = { before: lead + before + tail, after: lead + (change.after ?? '') + tail };
        }
        return { index: same.indexOf(change) + 1, count: same.length, context };
    }
    function changeRow(data, change, excluded, applied, view) {
        // One line per change: tick box + title; the title opens the diff, with 在资料中查看 inside it.
        const open = data.state === 'open', skipped = !open && Boolean(applied) && !applied.has(change.id), name = changeTitle(change, view);
        const li = h('li', `dwm-change ${skipped ? 'dwm-change-refused' : ''}`);
        if (open) {
            const check = focusKey(h('input'), `change-${data.id}-${change.id}`); check.type = 'checkbox'; check.checked = !excluded.has(change.id);
            check.setAttribute('aria-label', `采用：${name}`);
            check.addEventListener('change', () => { if (check.checked) excluded.delete(change.id); else excluded.add(change.id); render(); });
            li.append(check);
        }
        const body = details(skipped ? `没有保存：${name}` : name, `change-${data.id}-${change.id}`, 'dwm-disclosure dwm-change-body');
        const summary = body.children[0];
        if (change.kind === 'update' && FIELD_NAMES[change.field]) summary.append(h('span', 'dwm-muted', FIELD_NAMES[change.field]));
        // One “全部替换” is split into one change per occurrence (ee5af55); number them so each can be ticked on its own.
        const place = occurrenceOf(data, change, view);
        if (place) summary.append(h('span', 'dwm-muted', `第 ${place.index} 处（共 ${place.count} 处）`));
        const item = change.kind === 'inventory' && change.op !== 'replace' ? inventoryItem(view, change) : null;
        // A replacement carries only the sentence it changes; the diff shows that sentence.
        if (item) body.append(prose(item.description, '（没有说明）'));
        else if (place?.context) body.append(inlineDiff(diffText(place.context.before, place.context.after), ['删除', '新增']));
        else if (['update', 'summary', 'inventory'].includes(change.kind)) body.append(change.before ? inlineDiff(diffText(change.before, change.after ?? ''), ['删除', '新增']) : prose(change.after, '（清空）'));
        else body.append(prose(change.kind === 'delete' ? change.before : change.after));
        if (change.target && view.save?.data?.entries?.[change.target]) body.append(button('在资料中查看', () => openEntry(change.target), { navigation: true, ghost: true, className: 'dwm-link-button', key: `goto-${data.id}-${change.id}` }));
        li.append(body);
        return li;
    }

    const INVENTORY_REASONS = { disabled: '物品记录已关闭，打开后才能编辑。', 'catch-up': '物品正在恢复补记，完成后才能编辑。', busy: '后台正在处理，完成后再保存。',
        uninitialized: '存档还没有建立记忆。', 'no-undo': '没有可以撤销的物品编辑。', changed: '物品清单在你编辑时已有变化，请核对后再保存。' };
    const inventoryState = scopeId => controller.inventoryEditState?.(scopeId) ?? { scopeId, canEdit: false, canUndo: false, reason: 'uninitialized', saveId: null, revision: null, undoCommitId: null };
    const inventoryFailure = error => error?.dwmInventoryEdit ? new Error(INVENTORY_REASONS[error.dwmInventoryEdit] ?? '物品未能保存，请稍后重试。') : error;
    const scopeItems = (data, scopeId) => (scopeId === 'global' ? data.inventory : data.scopeInventories?.[scopeId]) ?? [];
    const plainList = items => JSON.stringify((items ?? []).map(({ name, description }) => ({ name: name ?? '', description: description ?? '' })));
    /* ---------- 换书迁移（1.2.0） ---------- */
    /** Read-only comparison of the old and new book; no model call. */
    function openMigration() {
        call(async () => {
            const view = controller.view();
            const plan = await controller.previewBookMigration().catch(error => { throw new Error(migrationFailure(error)); });
            migration = { ...plan, chatId: view.chatId, saveId: view.save?.id }; migrationChoices = new Map(); migrationResult = null; migrationIssue = ''; dialog = 'migration';
            return { executed: true, message: '已读取两本世界书' };
        });
    }
    function applyMigration(plan, decisions) {
        // The dialog closes at once; progress shows in the state bar and the banner, and the window stays readable meanwhile.
        const choices = migrationChoices;
        migration = null; migrationChoices = new Map(); dialog = null; migrationIssue = '';
        call(async () => {
            const result = await controller.applyBookMigration({ planId: plan.planId, decisions })
                .catch(error => {
                    if (error?.dwmCancelled || error?.dwmYielded) throw error;
                    // Nothing started: reopen the same comparison with the player's choices so 确认同步 can simply be pressed again.
                    if (migrationCode(error) === 'busy' && !dialog) {
                        migration = plan; migrationChoices = choices; migrationIssue = MIGRATION_BUSY_KEPT; dialog = 'migration';
                        return { executed: false, reason: '' };
                    }
                    throw new Error(migrationFailure(error));
                });
            if (result?.executed === false) return result;
            migrationResult = { chatId: plan.chatId, text: migrationSummary(result, plan.newBook) };
            return { executed: true, message: `已迁移到《${plan.newBook}》` };
        });
    }
    function renderMigration(box, view, close) {
        const data = migration, changes = view.sourceChanges ?? {};
        const oldBook = data.oldBook ?? changes.previousBook ?? '原世界书', newBook = data.newBook ?? changes.currentBook ?? '新世界书';
        // Each choice rerenders the dialog; keep its scroll position.
        box.classList.add('dwm-modal-wide'); box.setAttribute('aria-label', '对照新旧世界书'); box.dataset.scroll = 'migration-dialog';
        box.append(h('h3', '', '对照新旧世界书'),
            h('p', 'dwm-muted', `《${oldBook}》→《${newBook}》。按条目编号和标题对照，这一步不调用模型。确认后只同步有变化的条目，已有的剧情记忆保留；也可以改为备份后整本重新扫描。`));
        // The plan belongs to one chat and one binding; once either moves on, only a new comparison is valid.
        const stale = !changes.rebound || (changes.currentBook && changes.currentBook !== data.newBook) || view.chatId !== data.chatId || view.save?.id !== data.saveId;
        const removedDefault = item => item.storyChanged ? 'keep' : 'delete';
        const unsureDefault = item => item.suggested ?? 'different';
        const choice = (item, fallback) => migrationChoices.get(item.key) ?? fallback;
        const same = data.unsure.filter(item => choice(item, unsureDefault(item)) === 'same'), different = data.unsure.filter(item => !same.includes(item));
        // Counted as the backend applies them: an unsure row taken as different is a new entry, and its old entry is dropped or, if the story changed it, kept.
        const updated = data.changed.length + same.length, added = data.added.length + different.length;
        const dropped = data.removed.filter(item => choice(item, removedDefault(item)) === 'delete');
        const removed = dropped.length + different.filter(item => !item.storyChanged).length;
        const kept = data.removed.length - dropped.length + different.filter(item => item.storyChanged).length;
        const stats = h('div', 'dwm-migration-stats');
        for (const [label, count, warn] of [['内容相同', data.same.length], ['有改动', data.changed.length], ['新书新增', data.added.length], ['新书已删除', data.removed.length], ['需要确认', data.unsure.length, data.unsure.length > 0]]) {
            const cell = h('div', `dwm-migration-stat ${warn ? 'dwm-stat-warn' : ''}`); cell.append(h('strong', '', String(count)), h('span', '', label)); stats.append(cell);
        }
        box.append(stats);
        const LIST_LIMIT = 200;
        const section = (title, key, items, renderItem, { open = false, limit = Infinity } = {}) => {
            if (!items.length) return;
            const block = details(`${title}（${items.length}）`, `migration-${key}`);
            if (open && !expanded.has(`migration-${key}-seen`)) { block.open = true; expanded.add(`migration-${key}`); expanded.add(`migration-${key}-seen`); }
            const list = h('ul', 'dwm-migration-list'); for (const item of items.slice(0, limit)) list.append(renderItem(item));
            if (items.length > limit) list.append(h('li', 'dwm-migration-item dwm-muted', `另有 ${items.length - limit} 条未列出`));
            block.append(list); box.append(block);
        };
        const plain = item => { const li = h('li', 'dwm-migration-item'); li.append(h('span', '', item.title)); return li; };
        section('需要确认：编号相同、标题不同', 'unsure', data.unsure, item => {
            const li = h('li', 'dwm-migration-item'), picked = choice(item, unsureDefault(item));
            li.append(h('span', '', `「${item.oldTitle}」→「${item.newTitle}」`),
                segments([['same', '同一条'], ['different', '当作不同条目']], picked, value => { migrationChoices.set(item.key, value); render(); }, { key: `migrate-${item.key}`, small: true, label: `「${item.oldTitle}」的处理方式`, disabled: stale }),
                h('span', 'dwm-muted', Number.isFinite(item.similarity) ? `正文相似度 ${Math.round(item.similarity * 100)}%，默认${item.suggested === 'same' ? '按同一条处理' : '当作不同条目'}，请核对` : '无法比较正文，默认当作不同条目，请核对'));
            if (picked === 'different') li.append(h('span', 'dwm-muted', item.storyChanged ? '当作不同条目时，新条目按新增处理；旧条目剧情中改过，保留为独立资料' : '当作不同条目时，新条目按新增处理，旧条目随之删除'));
            return li;
        }, { open: true });
        section('有改动', 'changed', data.changed, item => {
            const li = plain(item);
            if (item.storyChanged) li.append(h('span', 'dwm-muted', '剧情中改过，会与新原文合并；合并不了的标为“待决定”'));
            return li;
        }, { limit: LIST_LIMIT });
        section('新书新增', 'added', data.added, plain, { limit: LIST_LIMIT });
        section('新书已删除', 'removed', data.removed, item => {
            const li = plain(item);
            li.append(segments([['delete', '随新书删除'], ['keep', '保留']], choice(item, removedDefault(item)), value => { migrationChoices.set(item.key, value); render(); }, { key: `migrate-${item.key}`, small: true, label: `「${item.title}」的处理方式`, disabled: stale }));
            if (item.storyChanged) li.append(h('span', 'dwm-muted', '剧情中改过，默认保留为独立资料'));
            return li;
        }, { open: data.removed.some(item => item.storyChanged) });
        section('内容相同', 'same', data.same, plain, { limit: LIST_LIMIT });
        if (stale) { const warn = h('p', 'dwm-warning', '对照之后，世界书或聊天已有变化，这次对照已失效。请重新对照。'); warn.setAttribute('role', 'alert'); box.append(warn); }
        else if (migrationIssue) { const warn = h('p', 'dwm-warning', migrationIssue); warn.setAttribute('role', 'alert'); box.append(warn); }
        else box.append(h('p', 'dwm-notice', `确认后：更新 ${updated} 条、新增 ${added} 条、删除 ${removed} 条${kept ? `、保留 ${kept} 条` : ''}。只有新增和正文有改动的条目会调用辅助模型（至多 ${updated + added} 条）；故事脉络、事件、物品和你的手动修改都保留。`));
        const foot = h('div', 'dwm-modal-foot');
        foot.append(button('取消', () => { migration = null; migrationChoices = new Map(); migrationIssue = ''; close(); }, { navigation: true, ghost: true, key: 'migration-cancel' }),
            button('改为整本重新扫描…', () => { migration = null; migrationChoices = new Map(); migrationIssue = ''; dialog = null; settingsNav = 'advanced'; navigate('settings'); }, { navigation: true, ghost: true, key: 'migration-rescan' }),
            stale ? button('重新对照', () => openMigration(), { primary: true, key: 'migration-reopen', disabled: Boolean(view.activity) || !changes.rebound })
                : button('确认同步', () => applyMigration(data, Object.fromEntries([...data.unsure.map(item => [item.key, choice(item, unsureDefault(item))]), ...data.removed.map(item => [item.key, choice(item, removedDefault(item))])])),
                    { primary: true, key: 'migration-apply', disabled: Boolean(view.activity) }));
        box.append(foot);
    }

    function renderInventory(parent, view) {
        const page = h('div', 'dwm-page');
        const enabled = view.save.data.inventoryEnabled, catchUp = Boolean(view.save.inventoryNeedsCatchUp);
        const scopes = [['global', view.save.data.inventory ?? []], ...Object.entries(view.save.data.scopeInventories ?? {})];
        const global = inventoryState('global'), editApi = typeof controller.inventoryEditState === 'function';
        // Busy only delays saving; the other reasons keep the pencils hidden.
        const blocked = global.reason && global.reason !== 'busy' ? INVENTORY_REASONS[global.reason] ?? '' : '';
        if (inventoryDraft && (inventoryDraft.saveId !== global.saveId || blocked)) inventoryDraft = null;
        const canEdit = editApi && !blocked;
        page.append(heading('我的物品'), toggle('记录物品', enabled, '角色卡已有背包系统时可关闭，已有记录会保留。', value => call(() => controller.manual({ type: 'inventory-toggle', enabled: value }))));
        if (!enabled) page.append(h('p', 'dwm-warning', '物品清单已暂停，下面是保留的记录。'));
        if (catchUp) page.append(h('p', 'dwm-warning', '物品待补记，暂不发送。下面的旧清单不能当作当前持有物。'));
        if (editApi && blocked && global.reason !== 'disabled') page.append(h('p', 'dwm-muted dwm-hint', blocked));
        for (const [scopeId, items] of scopes) {
            if (scopeId !== 'global') page.append(h('h4', '', `独立范围 · ${scopeId}`));
            const list = h('ul', 'dwm-inventory');
            items.forEach((item, index) => list.append(inventoryDraft?.scopeId === scopeId && inventoryDraft.index === index
                ? inventoryEditorRow(view) : inventoryRow(item, scopeId, index, items, canEdit)));
            if (inventoryDraft?.scopeId === scopeId && inventoryDraft.index === null) list.append(inventoryEditorRow(view));
            if (list.children.length) page.append(list);
            else if (scopeId === 'global') page.append(h('p', 'dwm-empty', '还没有记录物品。'));
            const state = scopeId === 'global' ? global : inventoryState(scopeId);
            page.append(row(canEdit ? button('新增物品', () => openInventoryItem(scopeId, null, items), { navigation: true, ghost: true, key: `inventory-${scopeId}-add`,
                disabled: items.length >= 200 || Boolean(inventoryDraft), title: items.length >= 200 ? '每个范围最多 200 项' : '' }) : null,
            state.canUndo ? button('撤销上次物品编辑', () => {
                if (!doc.defaultView?.confirm?.('撤销后恢复为上次编辑之前的清单，无法重做。确定撤销吗？')) return;
                call(async () => {
                    const fresh = inventoryState(scopeId);
                    await controller.manual({ type: 'inventory-edit-undo', scopeId, commitId: fresh.undoCommitId, expectedSaveId: fresh.saveId, expectedRevision: fresh.revision }).catch(error => { throw inventoryFailure(error); });
                }, '已撤销上次物品编辑');
            }, { ghost: true, key: `inventory-${scopeId}-undo` }) : null));
        }
        parent.append(page);
    }
    function inventoryRow(item, scopeId, index, items, canEdit) {
        const li = h('li'), text = h('div', 'dwm-inventory-text');
        text.append(h('strong', '', item.name || '未命名物品'), h('span', 'dwm-muted', item.description || '暂无说明'));
        li.append(text);
        if (canEdit) {
            const pencil = button('✎', () => openInventoryItem(scopeId, index, items), { ghost: true, navigation: true, className: 'dwm-inventory-pencil', key: `inventory-${scopeId}-${index}-edit`,
                disabled: Boolean(inventoryDraft), title: `编辑“${item.name || '未命名物品'}”` });
            pencil.setAttribute('aria-label', `编辑“${item.name || '未命名物品'}”`);
            li.append(pencil);
        }
        return li;
    }
    function openInventoryItem(scopeId, index, items) {
        const item = index === null ? { name: '', description: '' } : items[index];
        inventoryDraft = { scopeId, index, saveId: inventoryState(scopeId).saveId, origName: item.name ?? '', origDescription: item.description ?? '',
            name: item.name ?? '', description: item.description ?? '' };
        pendingFocusKey = 'inventory-edit-name'; render();
    }
    function inventoryEditorRow(view) {
        const draft = inventoryDraft, li = h('li', 'dwm-inventory-editing');
        const name = field('名称', draft.name, value => { draft.name = value; }, { key: 'inventory-edit-name', placeholder: '物品名称' });
        const description = field('说明', draft.description, value => { draft.description = value; }, { area: true, key: 'inventory-edit-description', placeholder: '来历、用途或当前状态' });
        name.input.maxLength = 300; description.input.maxLength = 3000;
        const working = inventoryState(draft.scopeId).reason === 'busy';
        const actions = row(draft.index === null ? null : button('删除这件物品', () => {
            if (!doc.defaultView?.confirm?.(`删除“${draft.origName || '未命名物品'}”吗？之后可以撤销。`)) return;
            call(() => saveInventoryItem(true));
        }, { ghost: true, key: 'inventory-edit-remove', className: 'dwm-inventory-remove', disabled: working }),
        button('取消', () => { inventoryDraft = null; render(); }, { ghost: true, navigation: true, key: 'inventory-edit-cancel' }),
        button('保存', () => call(() => saveInventoryItem(false)), { primary: true, key: 'inventory-edit-save', disabled: working }));
        actions.classList.add('dwm-edit-actions');
        li.append(name.wrap, description.wrap, actions);
        if (working) li.append(h('p', 'dwm-muted dwm-hint', INVENTORY_REASONS.busy));
        return li;
    }
    async function saveInventoryItem(remove) {
        const draft = inventoryDraft, scopeId = draft.scopeId;
        const name = draft.name.trim(), description = draft.description.trim();
        if (!remove && !name) { pendingFocusKey = 'inventory-edit-name'; throw new Error('物品名称不能为空。'); }
        const state = inventoryState(scopeId), data = controller.view().save?.data ?? {};
        if (!state.canEdit) throw new Error(INVENTORY_REASONS[state.reason] ?? '物品未能保存，请稍后重试。');
        if (state.saveId !== draft.saveId) throw new Error('已切换到其他存档，这份修改没有保存。');
        const items = scopeItems(data, scopeId).map(item => ({ name: item.name ?? '', description: item.description ?? '' }));
        let at = draft.index;
        // The list may have changed meanwhile; apply the edit to the same item in the latest list.
        if (at !== null && (items[at]?.name !== draft.origName || items[at]?.description !== draft.origDescription)) {
            at = items.findIndex(item => item.name === draft.origName && item.description === draft.origDescription);
            if (at < 0) throw new Error('这件物品刚被后台更新，请取消后重新编辑。');
        }
        if (remove) items.splice(at, 1); else if (at === null) items.push({ name, description }); else items[at] = { name, description };
        await controller.manual({ type: 'inventory-edit', scopeId, items, expectedSaveId: state.saveId, expectedRevision: state.revision }).catch(error => { throw inventoryFailure(error); });
        inventoryDraft = null;
        return { message: remove ? '已删除这件物品，需要时可以撤销' : '物品已保存，需要时可以撤销' };
    }
    function newDraft(entry) {
        return { version: entry.version, title: entry.title, intro: entry.intro, retrieveWhen: entry.retrieveWhen, segments: (entry.segments ?? []).map(s => ({ ...s })) };
    }
    function renderEntry(parent, entry, view) {
        const tier = tierOf(entry), gatedImportant = tier !== entryTier(entry), from = origin(entry), locked = protection(entry);
        const head = h('div', 'dwm-detail-head');
        const titleRow = h('div', 'dwm-detail-title');
        titleRow.append(button('列表', () => { mobileDetail = false; editing = false; render(); container.querySelector('[data-focus="entry-search"]')?.focus({ preventScroll: true }); }, { navigation: true, ghost: true, className: 'dwm-mobile-back' }));
        const title = focusKey(h('h3', 'dwm-entry-title', entry.title || '未命名条目'), `detail-heading-${entry.id}`); title.tabIndex = -1; title.dataset.detailHeading = 'true'; titleRow.append(title);
        if (entry.source && entry.status !== 'deferred') {
            // Adding from another book sets the baseline; that record alone is not a change.
            const records = (view.save.audit ?? []).filter(item => item.entryId === entry.id && !rejected(item) && !['tier', 'tiers', 'tier-reset', 'extra-book'].includes(item.reason));
            const changed = view.save.restoreChanges?.[entry.id] ?? (textOf(entry) !== (entry.source.original ?? '') || records.length > 0
                || (view.save.scannedTiers?.[entry.id] && entryTier(entry) !== view.save.scannedTiers[entry.id]));
            titleRow.append(button('复原', () => { restoreId = entry.id; restoreTier = true; dialog = 'restore'; render(); },
                { key: `restore-${entry.id}`, ghost: true, disabled: !changed || Boolean(view.activity), title: changed ? '恢复为扫描或同步时的版本，并清除该条目的改动记录' : '当前与初始版本一致' }));
        }
        // Only entries 鱼忆 wrote itself can be deleted; an original-book entry would come back on the next sync.
        if (view.entryEditing?.deleteIds?.includes(entry.id)) titleRow.append(button('删除', () => { deleteIds = [entry.id]; dialog = 'delete-entry'; render(); },
            { key: `delete-${entry.id}`, ghost: true, className: 'dwm-danger-text', disabled: Boolean(view.activity), title: '删除这条鱼忆新增的资料，可以撤销' }));
        head.append(titleRow, h('p', 'dwm-muted', `来源：${sourceNames[sourceOf(entry)]}`));
        if (entry.source?.book && entry.source.book !== view.sourceBook) head.append(h('p', 'dwm-muted', `来自「${entry.source.book}」· UID ${entry.source.uid}`));
        const meta = [KIND_NAMES[entry.kind] ?? entry.kind, from === 'new' ? (entry.origin === 'import' ? '导入的旧总结' : '鱼忆新增') : from === 'changed' ? '存在改动' : '无改动',
            entry.scanBlocked ? '辅助模型拒绝扫描' : entry.status === 'deferred' ? '还没扫描过' : '', entry.needsReview ? '待核对' : '', `${textOf(entry).length.toLocaleString('zh-CN')} 字`,
            entry.scopeId && entry.scopeId !== 'global' ? `范围 ${entry.scopeId}` : ''].filter(Boolean);
        head.append(h('p', 'dwm-detail-meta', meta.join(' · ')));
        let scanned = view.save?.scannedTiers?.[entry.id];
        if (gateIds.has(entry.id) && scanned === 'constant' && !entry.constant) scanned = 'onDemand';
        const controls = h('div', 'dwm-detail-controls');
        controls.append(h('span', 'dwm-control-label', '发送'), segments(TIERS, tier, id => setTier(entry, id), { key: `tier-${entry.id}`, label: '档位', withLamps: true }));
        if (entry.tier || (scanned && scanned !== tier)) {
            const note = h('span', 'dwm-scan-note', scanned && scanned !== tier ? `扫描时为${TIER_NAMES[scanned]}` : '已手动调整');
            note.append(button('恢复', () => call(() => controller.manual({ type: 'tier-reset', id: entry.id }), '已恢复扫描时的档位'), { ghost: true, className: 'dwm-link-button', key: `tier-reset-${entry.id}` }));
            controls.append(note);
        }
        const protect = h('span', 'dwm-protect');
        const sw = focusKey(h('button', 'dwm-switch'), `protect-${entry.id}`); sw.type = 'button'; sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(locked === 'all')); sw.setAttribute('aria-label', '保护正文');
        sw.disabled = busy || entry.kind === 'rule';
        if (entry.kind === 'rule') sw.title = '作者规则固定受保护';
        sw.addEventListener('click', () => {
            const writable = locked === 'all';
            call(() => controller.manual({ type: 'classify', id: entry.id, expectedVersion: entry.version, segments: entry.segments.map(s => ({ ...s, writable })) }),
                writable ? '已取消保护，后台可以更新该条目' : '已保护正文，后台不再修改该条目');
        });
        protect.append(sw, h('span', '', locked === 'part' ? '保护正文（部分）' : '保护正文'), helpButton('protect'));
        controls.append(protect);
        head.append(controls);
        if (help.has('protect')) head.append(h('p', 'dwm-helptext', '开启后，后台整理不会修改该条目的正文，你仍可手动编辑。保护只决定是否修改，不影响是否发送；如需每轮发送，请同时设为常驻。'));
        const held = heldSources.get(entry.id);
        if (held) {
            const box = h('div', 'dwm-banner dwm-banner-warn');
            const choose = choice => { heldChoice = { id: entry.id, choice, expectedVersion: entry.version, expectedResolutionId: held.resolutionId }; dialog = 'held-resolve'; render(); };
            box.append(h('strong', '', '原书有新版本，需要选择处理方式'), h('p', '', '这一条已被剧情改写，新版原文无法自动合并。选择之前，鱼忆按当前版本使用这一条。'),
                row(button('采用新原文', () => choose('adopt-source'), { key: `held-adopt-${entry.id}`, disabled: Boolean(view.activity) }),
                    button('保留当前版本', () => choose('keep-current'), { key: `held-keep-${entry.id}`, disabled: Boolean(view.activity) }),
                    detailView === 'held' ? null : button('对比新原文', () => { detailView = 'held'; editing = false; render(); }, { navigation: true, ghost: true, key: `held-diff-${entry.id}` })));
            head.append(box);
        }
        if (entry.scanBlocked) head.append(h('p', 'dwm-hint dwm-muted', '扫描时，辅助模型拒绝处理该条目。鱼忆未接管该条目，酒馆仍按原世界书的设置发送。可更换辅助模型或预设后，在面板顶部的提示中重新扫描。'));
        else if (gatedImportant) head.append(h('p', 'dwm-hint dwm-muted', '扫描时鱼忆把该条目判为重要，但作者规则要求它的关键词出现后才可选，因此按按需处理。如需每轮发送，请手动设为常驻。'));
        else if (tier !== 'off' && entry.status === 'deferred') head.append(h('p', 'dwm-hint dwm-muted', '该条目在扫描时处于关闭状态，尚未扫描。'));
        parent.append(head);
        const tabs = h('div', 'dwm-detail-tabs'); tabs.setAttribute('role', 'tablist');
        const records = [...(view.save.audit ?? [])].reverse().filter(record => record.entryId === entry.id && !['tier','tiers','tier-reset'].includes(record.reason));
        for (const [id, label] of [['content', '内容'], ['diff', '对比原书'], ['history', `改动记录${records.length ? ` ${records.length}` : ''}`]]) {
            const b = button(label, () => { detailView = id; editing = false; render(); }, { navigation: true, key: `detail-${id}`, className: `dwm-detail-tab ${detailView === id && !editing ? 'dwm-active-tab' : ''}` });
            b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(detailView === id && !editing)); tabs.append(b);
        }
        if (!editing) tabs.append(button('编辑', () => { editing = true; if (!entryDrafts.has(entry.id)) entryDrafts.set(entry.id, newDraft(entry)); render(); }, { navigation: true, ghost: true, className: 'dwm-detail-edit', key: `edit-${entry.id}` }));
        parent.append(tabs);
        const body = h('div', 'dwm-detail-body');
        if (editing) renderEdit(body, entry);
        else if (detailView === 'diff') renderDiff(body, entry);
        else if (detailView === 'held' && held) renderHeldDiff(body, entry, view);
        else if (detailView === 'history') renderHistory(body, entry, records, view);
        else {
            if (entry.needsReview) body.append(h('p', 'dwm-banner dwm-banner-warn', '后台本次改动可能与原文冲突，请核对是否需要改回。'));
            if (entry.intro) body.append(h('p', 'dwm-entry-description', entry.intro));
            body.append(prose(textOf(entry), '该条目暂时没有正文。'));
            const usage = details('发送条件', `guidance-${entry.id}`); usage.append(prose(entry.retrieveWhen, '扫描时未给出。')); body.append(usage);
            if (entry.kind === 'npc' && !entry.important) body.append(row(button('晋升为重要人物', () => call(() => controller.manual({ type: 'promote', id: entry.id }), '已晋升为重要人物'), { ghost: true, title: '重要人物会单独维护；是否常驻仍按上面的档位设置' })));
            if (entry.kind === 'npc_pool') renderPool(body, entry);
        }
        parent.append(body);
    }
    function renderHistory(parent, entry, records, view) {
        if (entry.source) parent.append(h('p', 'dwm-muted dwm-hint', `原世界书：${entry.source.book ?? view.sourceBook} · 条目 ${entry.source.uid ?? '—'}`));
        records = records.filter(item => !['tier', 'tiers', 'tier-reset'].includes(item.reason));
        if (!entry.source && records.length) parent.append(button('清除记录', () => { restoreId = entry.id; dialog = 'audit-clear'; render(); }, { ghost: true, key: `clear-records-${entry.id}` }));
        if (!records.length) parent.append(h('p', 'dwm-empty', '暂无改动记录。'));
        for (const record of records.slice(0, 20)) parent.append(auditRecord(record, view, false));
        if (entry.evidence?.length) {
            const source = details('依据的消息', `evidence-${entry.id}`);
            source.append(h('p', 'dwm-muted', (entry.evidence ?? []).join('、')));
            if (entry.evidenceTrimmed) source.append(h('p', 'dwm-muted', '来源较多，只保留早期与近期引用。'));
            parent.append(source);
        }
        parent.append(h('p', 'dwm-muted dwm-hint', '改动记录仅供查看，不发送给模型。'));
    }
    // Long unchanged stretches keep a little context on each side; the full text is one click away.
    function inlineDiff(parts, [removed, added]) {
        const inline = h('div', 'dwm-prose dwm-inline-diff'), context = 160;
        parts.forEach((part, index) => {
            if (part.type === 'equal' && part.text.length > context * 3) {
                const chars = Array.from(part.text), keepHead = index > 0, keepTail = index < parts.length - 1;
                if (keepHead) inline.append(h('span', '', chars.slice(0, context).join('')));
                inline.append(h('span', 'dwm-muted', `……（未改动 ${countOf(chars.length - (keepHead ? context : 0) - (keepTail ? context : 0))} 字）……`));
                if (keepTail) inline.append(h('span', '', chars.slice(-context).join('')));
                return;
            }
            const node = h(part.type === 'remove' ? 'del' : part.type === 'add' ? 'ins' : 'span', '', part.text);
            if (part.type !== 'equal') node.setAttribute('aria-label', `${part.type === 'remove' ? removed : added}：${part.text}`);
            inline.append(node);
        });
        return inline;
    }
    function renderHeldDiff(parent, entry, view) {
        const next = view.save.sourceHeld?.[entry.id]?.text ?? '', current = textOf(entry);
        parent.append(row(h('p', 'dwm-muted', '对比当前版本与原书的新版本。'), button('返回内容', () => { detailView = 'content'; render(); }, { navigation: true, ghost: true, key: `held-back-${entry.id}` })));
        if (next === current) { parent.append(h('p', 'dwm-empty', '当前版本与新原文一致。')); return; }
        const legendRow = h('div', 'dwm-diff-legend'); legendRow.append(h('span', 'dwm-diff-delete', '仅当前版本有'), h('span', 'dwm-diff-add', '仅新原文有')); parent.append(legendRow);
        parent.append(inlineDiff(diffText(current, next), ['仅当前版本有', '仅新原文有']));
        const full = details('完整新原文', `held-full-${entry.id}`); full.append(prose(next)); parent.append(full);
    }
    function renderDiff(parent, entry) {
        if (!entry.source) { parent.append(h('p', 'dwm-empty', entry.origin === 'import' ? '该条目是导入的旧总结，原世界书里没有。' : '该条目是鱼忆根据剧情新增的，原世界书里没有。')); return; }
        const before = entry.source.original ?? '', after = textOf(entry);
        if (before === after) { parent.append(h('p', 'dwm-empty', '和原世界书一致。')); return; }
        const legendRow = h('div', 'dwm-diff-legend'); legendRow.append(h('span', 'dwm-diff-delete', '删去'), h('span', 'dwm-diff-add', '新增')); parent.append(legendRow);
        parent.append(inlineDiff(diffText(before, after), ['删除', '新增']));
        const original = details('完整原书内容', `original-${entry.id}`); original.append(prose(before)); parent.append(original);
    }
    function renderEdit(parent, entry) {
        const draft = entryDrafts.get(entry.id) ?? newDraft(entry); entryDrafts.set(entry.id, draft);
        const conflict = draft.version !== entry.version;
        if (conflict) {
            const warning = h('div', 'dwm-banner dwm-banner-warn'); warning.append(h('strong', '', '后台已有新版本，你的草稿已保留。'), h('p', '', `草稿基于版本 ${draft.version}，当前为版本 ${entry.version}。先复制草稿，再载入新版合并。`));
            warning.append(row(button('复制草稿', () => call(async () => {
                if (!doc.defaultView?.navigator?.clipboard?.writeText) throw new Error('当前环境无法复制，请手动复制编辑框里的草稿。');
                await doc.defaultView.navigator.clipboard.writeText(`${draft.title}\n${draft.intro}\n何时提取：${draft.retrieveWhen}\n\n${textOf(draft)}`);
            }, '草稿已复制')), button('载入最新版本', () => {
                if (!doc.defaultView?.confirm?.('载入新版会替换当前编辑框中的草稿。请先复制要保留的文字。确定继续吗？')) return;
                entryDrafts.set(entry.id, newDraft(entry)); render();
            })));
            parent.append(warning);
        }
        parent.append(field('名称', draft.title, value => { draft.title = value; }, { key: `title-${entry.id}` }).wrap,
            field('一句话介绍', draft.intro, value => { draft.intro = value; }, { area: true, key: `intro-${entry.id}` }).wrap,
            field('发送条件', draft.retrieveWhen, value => { draft.retrieveWhen = value; }, { area: true, key: `guidance-${entry.id}` }).wrap);
        for (const segment of draft.segments) {
            const label = draft.segments.length > 1 ? `正文 · ${segment.id}${segment.writable ? '' : '（受保护）'}` : '正文';
            const f = field(label, segment.text, value => { segment.text = value; }, { area: true, key: `segment-${entry.id}-${segment.id}` });
            f.input.classList.add('dwm-body-editor'); parent.append(f.wrap);
        }
        const actions = row(button('取消', () => { editing = false; render(); }, { navigation: true, ghost: true }), button('保存修改', () => call(async () => {
            await controller.manual({ type: 'edit', id: entry.id, expectedVersion: draft.version, title: draft.title, intro: draft.intro, retrieveWhen: draft.retrieveWhen, segments: draft.segments });
            entryDrafts.delete(entry.id); editing = false;
        }, '动态资料已保存'), { primary: true, disabled: conflict }));
        actions.classList.add('dwm-edit-actions'); parent.append(actions);
    }

    function renderPool(parent, entry) {
        let person = poolDrafts.get(entry.id);
        if (!person) { person = { title: '', intro: '', text: '', retrieveWhen: '' }; poolDrafts.set(entry.id, person); }
        const form = details('从路人里单独建档', `pool-${entry.id}`);
        form.append(h('p', 'dwm-muted', '原路人合集保持不变，之后可以手动编辑去掉重复的部分。'));
        for (const [key, label] of [['title', '人物名称'], ['intro', '一句话介绍'], ['text', '人物正文'], ['retrieveWhen', '发送条件']]) form.append(field(label, person[key], value => { person[key] = value; }, { area: key !== 'title', key: `pool-${entry.id}-${key}` }).wrap);
        form.append(button('单独建档', () => call(async () => { await controller.manual({ type: 'promote-from-pool', id: entry.id, ...person }); poolDrafts.delete(entry.id); }, '人物已独立建档'))); parent.append(form);
    }

    /* ---------- dialogs ---------- */
    function renderDialog(view) {
        const back = h('div', 'dwm-modal-back');
        const box = h('div', 'dwm-modal'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
        const close = () => { dialog = null; transferDraft = null; reuseDraft = null; render(); };
        const unavailable = !view.save?.initialized || Boolean(view.activity);
        if (dialog === 'reuse-export') {
            const draft = reuseDraft ?? (reuseDraft = { source: 'book' }), working = view.activity?.kind === 'initialize';
            box.setAttribute('aria-label', '沿用旧聊天的记忆');
            box.append(h('h3', '', '沿用旧聊天的记忆'), h('p', 'dwm-muted', '选择用鱼忆“导出世界书”保存的世界书，直接作为本聊天的记忆，旧聊天的故事脉络与物品一并沿用。不调用模型，原世界书和旧聊天均保持不变。'));
            box.append(segments([['book', '酒馆世界书'], ['file', '本地文件']], draft.source, id => { reuseDraft = { source: id, books: draft.books }; render(); }, { key: 'reuse-source', small: true, disabled: working }));
            if (draft.source === 'book') {
                if (!draft.books) box.append(h('p', 'dwm-muted', '正在读取世界书列表…'));
                else if (!draft.books.length) box.append(h('p', 'dwm-empty', '暂无可读取的世界书。'));
                else {
                    box.append(field('搜索', draft.search ?? '', value => { draft.search = value; render(); }, { key: 'reuse-search' }).wrap);
                    const list = h('div', 'dwm-import-list dwm-book-list');
                    for (const book of draft.books) {
                        if (draft.search && !book.name.includes(draft.search)) continue;
                        const item = button(book.name, () => call(async () => {
                            const result = await controller.reuseWorldbookPreview(book.name).catch(error => { throw reuseFailure(error); });
                            if (reuseDraft === draft) draft.preview = result;
                            return { executed: false };
                        }), { ghost: true, className: 'dwm-book-item', key: `reuse-book-${book.name}`, disabled: working });
                        item.setAttribute('aria-pressed', String(draft.preview?.bookName === book.name));
                        list.append(item);
                    }
                    box.append(list.childElementCount ? list : h('p', 'dwm-empty', '没有匹配的世界书。'));
                }
                if (draft.preview) box.append(h('p', draft.preview.reusable ? 'dwm-notice' : 'dwm-warning', draft.preview.reusable
                    ? `《${draft.preview.bookName}》共 ${draft.preview.count} 条，可以直接沿用。`
                    : `《${draft.preview.bookName}》不是鱼忆导出的世界书，无法直接沿用。可点击“开始初始化”扫描建立记忆。`));
            } else {
                const input = field('选择鱼忆导出的世界书 JSON 文件', '', () => {}, { type: 'file', key: 'reuse-file' });
                input.input.accept = '.json'; input.input.disabled = working;
                input.input.addEventListener('change', () => {
                    const file = input.input.files?.[0]; if (!file) return;
                    call(async () => { const text = await file.text(); if (reuseDraft === draft) Object.assign(draft, { text, fileName: file.name }); return { executed: false }; });
                });
                box.append(input.wrap);
                if (draft.fileName) box.append(h('p', 'dwm-muted', `已选择：${draft.fileName}。确认后读取并核对文件内容。`));
            }
            if (working && view.progress?.stage === 'export-reuse') box.append(h('p', 'dwm-muted', `正在读取并核对（${view.progress.done} / ${view.progress.total}）`));
            const ready = draft.source === 'book' ? Boolean(draft.preview?.reusable) : Boolean(draft.text);
            const foot = h('div', 'dwm-modal-foot');
            foot.append(button('取消', close, { navigation: true, ghost: true, disabled: working }), button(draft.source === 'book' && draft.preview?.reusable ? `沿用 ${draft.preview.count} 条` : '沿用', () => call(async () => {
                const source = draft.source === 'book' ? { bookName: draft.preview.bookName } : { text: draft.text };
                const result = await controller.reuseExportedWorldbook(source).catch(error => { throw reuseFailure(error); });
                reuseDraft = null; dialog = null; tab = 'library';
                return { message: `已沿用 ${result.count} 条资料。${result.preservedNative ? `主世界书另有 ${result.preservedNative} 条未包含在导出文件中，继续按原世界书使用。` : ''}` };
            }), { primary: true, key: 'reuse-confirm', disabled: !ready || working || Boolean(view.activity) }));
            box.append(foot);
        } else if (dialog === 'extra-book') {
            box.setAttribute('aria-label', '从其他世界书加入条目');
            box.append(h('h3', '', '从其他世界书加入条目'));
            const scanning = view.activity?.kind === 'extra-book';
            box.append(field('搜索', extraSearch, value => { extraSearch = value; render(); }, {key:'extra-search'}).wrap);
            const foot = h('div', 'dwm-modal-foot');
            if (!extraDraft?.name) {
                const bookList = h('div', 'dwm-import-list dwm-book-list');
                for (const book of extraDraft?.books ?? []) {
                    if (extraSearch && !book.name.includes(extraSearch)) continue;
                    const meta = [Number.isInteger(book.entryCount) ? `${book.entryCount} 条` : '', book.primary ? '已在管理' : book.bound ? '已绑定' : '',
                        book.addedCount && !book.primary ? `已加入 ${book.addedCount} 条` : ''].filter(Boolean).join(' · ');
                    const item = button(book.name, () => call(async () => {
                        const books = extraDraft.books; const next = await controller.extraBookPreview(book.name);
                        extraDraft = {...next,books,chosen:new Set(next.entries.filter(e=>!['script','toolong','added','dup'].includes(e.flag)).map(e=>String(e.uid)))}; extraSearch='';
                    }, '已读取来源条目'), {disabled:book.primary || scanning,ghost:true,className:'dwm-book-item',key:`extra-book-${book.name}`});
                    if (meta) item.append(h('span', 'dwm-muted', meta));
                    bookList.append(item);
                }
                if (bookList.childElementCount) box.append(bookList);
                else box.append(h('p','dwm-empty',extraDraft?.books?.length ? '没有匹配的世界书。' : '暂无可读取的世界书。'));
            } else {
                box.append(row(h('p','dwm-muted',`来源：${extraDraft.name}`),button('返回选书',()=>{extraDraft={books:extraDraft.books,chosen:new Set()};extraSearch='';render();},{navigation:true,ghost:true,disabled:scanning})));
                if(extraDraft.added?.length) box.append(button(`查看已加入的 ${extraDraft.added.length} 条`,()=>{recentlyAdded=new Set(extraDraft.added);overviewFilter='recent-additions';section='entries';tab='library';expanded.add('classification-overview');close();},{navigation:true,ghost:true}));
                const rows=extraDraft.entries.filter(e=>!extraSearch || e.title.includes(extraSearch));
                const selectable=rows.filter(e=>!['script','toolong','added'].includes(e.flag));
                if(selectable.length) box.append(row(
                    button(`全选可加入的 ${selectable.length} 条`,()=>{selectable.forEach(e=>extraDraft.chosen.add(String(e.uid)));render();},{disabled:scanning||selectable.every(e=>extraDraft.chosen.has(String(e.uid))),ghost:true}),
                    button('全不选',()=>{selectable.forEach(e=>extraDraft.chosen.delete(String(e.uid)));render();},{disabled:scanning||!selectable.some(e=>extraDraft.chosen.has(String(e.uid))),ghost:true})));
                const list=h('div','dwm-import-list');
                for(const entry of rows) {
                    const row=h('label','dwm-import-item'), check=focusKey(h('input'),`extra-${entry.uid}`);check.type='checkbox';
                    check.checked=extraDraft.chosen.has(String(entry.uid));check.disabled=scanning||['script','toolong','added'].includes(entry.flag);
                    check.addEventListener('change',()=>{if(check.checked)extraDraft.chosen.add(String(entry.uid));else extraDraft.chosen.delete(String(entry.uid));render();});
                    const label=h('span');label.append(h('strong','',entry.title),h('span','dwm-muted',`UID ${entry.uid} · ${countOf(entry.chars)} 字符${({script:' · 脚本或规则，不加入',toolong:' · 超出当前处理范围',added:' · 已加入过',dup:' · 同名，将作为另一条加入',off:' · 扫描后关闭'})[entry.flag]??''}`));
                    row.append(check,label);list.append(row);
                }
                box.append(list);
                const selected=extraDraft.entries.filter(e=>extraDraft.chosen.has(String(e.uid))), chars=selected.reduce((n,e)=>n+e.chars,0);
                let batches=0,size=0,items=0;
                const chunkSize = Math.max(1000,Math.min(100000,view.settings.batchChars??18000));
                const sizes = selected.flatMap(e=>e.chars>100000?Array.from({length:Math.ceil(e.chars/chunkSize)},(_,i)=>Math.min(chunkSize,e.chars-i*chunkSize)):[e.chars]);
                for(const chars of sizes){if(!items || items>=24 || size+chars>(view.settings.batchChars??18000)){batches++;size=0;items=0;}size+=chars;items++;}
                if(selected.length) box.append(h('p','dwm-muted',`已选 ${selected.length} 条 · ${countOf(chars)} 字符 · 预计约 ${batches} 次分类调用（长条目按段计）`));
                box.append(h('p','dwm-muted','条目以副本形式加入本存档，来源书更新时可同步，来源书删除也不受影响。分批扫描，中途停止时已完成的部分保留。若来源书也绑定在当前聊天，酒馆仍会发送其内容，可能重复。'));
                if(scanning) foot.append(button('停止',()=>controller.requestStop(view.activity.id),{navigation:true}));
                else foot.append(button('扫描并加入',()=>call(async()=>{
                    const name=extraDraft.name, books=extraDraft.books, chosen=new Set(extraDraft.chosen);
                    try {
                        const result=await controller.addFromBook(name,[...chosen],extraDraft.snapshot);
                        extraDraft={...await controller.extraBookPreview(name),books,chosen:new Set(),added:result.added};return result;
                    } catch(error) {
                        try { const updated=await controller.extraBookPreview(name); extraDraft={...updated,books,chosen:new Set(),added:updated.entries.filter(e=>chosen.has(String(e.uid))&&e.flag==='added').map(e=>e.id)}; } catch { /* Keep the draft when the source became unavailable. */ }
                        throw error;
                    }
                }),{primary:true,disabled:!selected.length||unavailable}));
            }
            foot.prepend(button('关闭',close,{navigation:true,ghost:true,disabled:scanning}));
            box.append(foot);
            box.addEventListener('keydown',event=>{if(event.key==='Escape'&&scanning){event.preventDefault();event.stopPropagation();}});
        } else if (dialog === 'held-resolve' && heldChoice) {
            const entry = view.save?.data.entries[heldChoice.id], adopt = heldChoice.choice === 'adopt-source';
            box.setAttribute('aria-label', adopt ? '采用新原文' : '保留当前版本');
            box.append(h('h3', '', adopt ? '采用新原文' : '保留当前版本'), h('p', '', entry?.title ?? '条目已不存在'),
                h('p', 'dwm-muted', adopt ? '这一条的标题、类型和正文改用原书的新版本，剧情对这一条的改动不再保留。档位设置不变，改动记录保留这次操作。'
                    : '这一条保持当前内容，原书的这一版记为已处理，不再提示。之后点“复原”，会恢复到这一版原书。原书再次更新时会重新比较。'));
            box.append(row(button('取消', () => { heldChoice = null; close(); }, { navigation: true, ghost: true }), button(adopt ? '确认采用' : '确认保留', () => call(async () => {
                const { id, choice, expectedVersion, expectedResolutionId } = heldChoice;
                const result = await controller.manual({ type: 'source-held-resolve', id, choice, confirmed: true, expectedVersion, expectedResolutionId });
                heldChoice = null; if (detailView === 'held') detailView = 'content'; entryDrafts.delete(id); close(); return result;
            }), { danger: adopt, primary: !adopt, disabled: unavailable || !entry })));
        } else if (dialog === 'lazy-to-manual') {
            box.setAttribute('aria-label', '切换到高级模式');
            box.append(h('h3', '', '切换到高级模式？'), h('p', '', '已记录的记忆不受影响，可随时切换回超级懒人模式。'));
            const foot = h('div', 'dwm-modal-foot');
            foot.append(button('取消', close, { navigation: true, ghost: true }), button('确认', () => call(async () => {
                const result = await controller.setLazyMode(false);
                dismissLazyIntro(); dialog = null; tab = 'library'; dialogReturnKey = 'tab-library'; return result;
            }, '已切换到高级模式，可在“设置 → 常用”中切换回超级懒人模式。'), { primary: true }));
            box.append(foot);
        } else if (dialog === 'lazy-enable') {
            const held = view.sourceChanges?.held ?? [];
            box.setAttribute('aria-label', '开启超级懒人模式');
            box.append(h('h3', '', '开启超级懒人模式？'), h('p', '', '鱼忆将自动扫描、同步原世界书并整理记忆，仅在无法继续时于入口处提示。'));
            if (held.length) {
                const list = h('ul', 'dwm-lazy-held');
                for (const item of held) list.append(h('li', '', `「${item.title || '未命名条目'}」`));
                box.append(h('p', '', `现有 ${held.length} 条原书更新待处理。开启后将保留当前版本，原书的这一版本记为已处理：`), list);
            }
            const foot = h('div', 'dwm-modal-foot');
            foot.append(button('取消', close, { navigation: true, ghost: true }), button('确认', () => {
                dialog = null; dismissLazyIntro(); pendingFocusKey = 'lazy-hero';
                // Enabling may start a long background scan; the window stays usable meanwhile.
                background(() => controller.setLazyMode(true));
            }, { primary: true }));
            box.append(foot);
        } else if (dialog === 'migration' && migration) {
            renderMigration(box, view, close);
        } else if (dialog === 'delete-entry') {
            const targets = deleteIds.map(id => view.save?.data.entries[id]).filter(Boolean);
            box.setAttribute('aria-label', '删除资料');
            box.append(h('h3', '', targets.length > 1 ? `删除 ${targets.length} 条资料？` : '删除这条资料？'));
            const list = h('ul', 'dwm-delete-list');
            for (const entry of targets.slice(0, 8)) list.append(h('li', '', entry.title || '未命名条目'));
            if (targets.length > 8) list.append(h('li', 'dwm-muted', `等 ${targets.length} 条`));
            box.append(list, h('p', 'dwm-muted', '删除后，这些资料不再发送，后台整理也不会重新建立。可在资料页撤销本次删除。'));
            box.append(row(button('取消', () => { deleteIds = []; close(); }, { navigation: true, ghost: true }), button('删除', () => call(async () => {
                await controller.manual({ type: 'delete-entries', ids: targets.map(e => e.id), confirmed: true, expectedSaveId: view.entryEditing?.saveId, expectedRevision: view.entryEditing?.revision });
                for (const id of deleteIds) picked.delete(id);
                deleteIds = []; if (!picked.size) selectMode = false; close();
            }, targets.length > 1 ? `已删除 ${targets.length} 条资料` : '已删除'), { danger: true, disabled: unavailable || !targets.length })));
        } else if (dialog === 'entry-proposal' && proposal) {
            const merging = proposal.mode === 'merge', current = view.save?.data.entries ?? {};
            const stale = (view.entryProposal?.id === proposal.id && view.entryProposal.stale) || proposal.sources.some(source => current[source.id]?.version !== source.version);
            const textOfItem = item => (item.segments ?? []).map(segment => segment.text).join('');
            const discard = () => { if (proposal) controller.discardEntryProposal?.(proposal.id); proposal = null; proposalEdit = null; close(); };
            // Protected text stays read-only; only writable segments are editable, never one whole-body box.
            const segmentFields = (item, key) => {
                const wrap = h('div', 'dwm-proposal-segments'), multiple = (item.segments ?? []).length > 1;
                (item.segments ?? []).forEach((segment, index) => {
                    if (!segment.writable) { const ro = h('div', 'dwm-proposal-locked'); ro.append(h('span', 'dwm-muted', '受保护，不会改动'), prose(segment.text)); wrap.append(ro); return; }
                    const f = field(multiple ? `正文 · 第 ${index + 1} 段` : '正文', segment.text, value => { segment.text = value; }, { area: true, key: `${key}-segment-${index}` });
                    f.input.classList.add('dwm-body-editor'); wrap.append(f.wrap);
                });
                return wrap;
            };
            box.classList.add('dwm-modal-wide'); box.setAttribute('aria-label', merging ? '合并方案' : '精简方案');
            box.append(h('h3', '', merging ? `把 ${proposal.sources.length} 条合并为一条` : `精简 ${proposal.sources.length} 条资料`),
                h('p', 'dwm-muted', '以下是辅助模型生成的方案，确认后才会保存，保存后可以撤销。下方文字可直接修改，受保护的部分不会改动。'));
            if (stale) box.append(h('p', 'dwm-warning', '方案生成后，其中部分条目已被修改。请重新生成方案或放弃。'));
            if (proposal.note) box.append(h('p', 'dwm-notice', proposal.note));
            const body = h('div', 'dwm-proposal');
            if (merging) {
                const sources = details(`原来的 ${proposal.sources.length} 条`, 'proposal-sources');
                for (const source of proposal.sources) { const one = details(source.title || '未命名条目', `proposal-source-${source.id}`, 'dwm-disclosure dwm-inline-disclosure'); one.append(prose(source.text)); sources.append(one); }
                sources.open = true; expanded.add('proposal-sources');
                const result = proposalEdit[0];
                body.append(sources, h('h4', '', '合并后'),
                    field('名称', result.title, value => { result.title = value; }, { key: 'proposal-title' }).wrap,
                    field('一句话介绍', result.intro ?? '', value => { result.intro = value; }, { area: true, key: 'proposal-intro' }).wrap,
                    segmentFields(result, 'proposal-merged'),
                    h('p', 'dwm-muted', `${proposal.sources.reduce((n, s) => n + s.text.length, 0).toLocaleString('zh-CN')} 字 → ${textOfItem(result).length.toLocaleString('zh-CN')} 字 · 档位：${TIER_NAMES[result.tier] ?? '按需'}（取原条目中最高的一档）。保存后原来的条目合为这一条，改动记录保留来源。`));
            } else {
                proposal.sources.forEach((source, index) => {
                    const result = proposalEdit[index], card = h('section', 'dwm-proposal-item');
                    card.append(h('h4', '', `${source.title || '未命名条目'} · ${source.text.length.toLocaleString('zh-CN')} → ${textOfItem(result).length.toLocaleString('zh-CN')} 字`));
                    card.append(inlineDiff(diffText(source.text, textOfItem(result)), ['删除', '新增']));
                    const edit = details('直接修改', `proposal-edit-${source.id}`, 'dwm-disclosure dwm-inline-disclosure');
                    edit.append(segmentFields(result, `proposal-${source.id}`), h('p', 'dwm-muted', '修改后点“更新对比”查看差异。'), button('更新对比', () => render(), { ghost: true, navigation: true, key: `proposal-refresh-${source.id}` }));
                    card.append(edit); body.append(card);
                });
            }
            box.append(body);
            const foot = h('div', 'dwm-modal-foot');
            foot.append(button('放弃', discard, { navigation: true, ghost: true }),
                button('重新生成', () => call(async () => {
                    const ids = proposal.ids ?? proposal.sources.map(s => s.id), mode = proposal.mode;
                    controller.discardEntryProposal?.(proposal.id);
                    proposal = await controller.proposeEntryChange({ mode, ids });
                    proposalEdit = structuredClone(proposal.result);
                    return { executed: true, message: '已重新生成方案' };
                }), { ghost: true, disabled: unavailable, title: '会再调用一次辅助模型' }),
                button(merging ? '确认合并' : '确认精简', () => call(async () => {
                    if (proposalEdit.some(item => !textOfItem(item).trim())) throw new Error('正文不能为空。');
                    if (merging && !String(proposalEdit[0].title ?? '').trim()) throw new Error('名称不能为空。');
                    await controller.manual({ type: 'entry-change-apply', proposalId: proposal.id, result: proposalEdit, confirmed: true });
                    picked.clear(); selectMode = false; proposal = null; proposalEdit = null; close();
                }, merging ? '已合并，可在资料页撤销' : '已精简，可在资料页撤销'), { primary: true, disabled: unavailable || stale }));
            box.append(foot);
        } else if (dialog === 'restore' || dialog === 'audit-clear') {
            const entry = view.save?.data.entries[restoreId], clearing = dialog === 'audit-clear';
            box.setAttribute('aria-label', clearing ? '清除记录' : '复原');
            box.append(h('h3', '', clearing ? '清除记录' : '复原'), h('p', '', entry?.title ?? '条目已不存在'),
                h('p', 'dwm-muted', clearing ? '仅清除该条目的改动记录，资料内容保持不变。' : '标题、类型、正文、简介、发送条件与保护状态恢复为最近一次扫描或同步时的版本，并清除该条目的改动记录。'));
            if (!clearing) {
                const label = h('label', 'dwm-row'), check = focusKey(h('input'), 'restore-tier'); check.type = 'checkbox'; check.checked = restoreTier;
                check.addEventListener('change', () => { restoreTier = check.checked; }); label.append(check, h('span', '', '档位一并恢复为扫描时的设置')); box.append(label);
            }
            box.append(row(button('取消', close, { navigation: true, ghost: true }), button(clearing ? '清除记录' : '确认复原', () => call(async () => {
                await controller.manual({ type: clearing ? 'audit-clear' : 'restore-entry', id: restoreId, withTier: restoreTier, confirmed: true });
                entryDrafts.delete(restoreId); close();
            }, clearing ? '记录已清除' : '条目已复原'), { danger: true, disabled: unavailable || !entry })));
        } else if (dialog === 'export') {
            box.setAttribute('aria-label', '导出世界书');
            box.append(h('h3', '', '导出世界书'), h('p', 'dwm-muted', '将鱼忆维护后的世界书另存为一本酒馆世界书，其中包含故事脉络与物品。在新聊天的初始化页点击“选择导出的世界书”，即可直接沿用，无需重新扫描。'));
            const foot = h('div', 'dwm-modal-foot');
            if (transferDownload) {
                const link = h('a', 'dwm-button dwm-primary', '下载世界书文件'); link.href = transferDownload.url; link.download = `${view.sourceBook || '鱼忆'} · 鱼忆.json`;
                foot.append(button('关闭', close, { navigation: true, ghost: true }), link);
            } else foot.append(button('取消', close, { navigation: true, ghost: true }), button('生成文件', () => call(() => {
                const book = controller.exportMemory(); clearTransferDownload();
                const api = doc.defaultView?.URL ?? globalThis.URL, BlobType = doc.defaultView?.Blob ?? globalThis.Blob;
                transferDownload = { api, url: api.createObjectURL(new BlobType([JSON.stringify(book, null, 2)], { type: 'application/json' })) };
            }, '文件已生成，点“下载世界书文件”保存'), { primary: true, disabled: unavailable }));
            box.append(foot);
        } else {
            box.setAttribute('aria-label', '导入旧总结');
            box.append(h('h3', '', '导入旧总结'), h('p', 'dwm-muted', '将以往撰写的总结导入本存档，作为常驻资料。此操作不更换世界书，也不调用模型。'));
            const names = controller.supplementaryBooks?.() ?? [];
            if (!names.length) transferSource = 'file';
            if (names.length) box.append(segments([['book', '附加世界书'], ['file', '本地文件']], transferSource, id => { transferSource = id; transferDraft = null; render(); }, { key: 'import-source', small: true }));
            const saveId = view.save?.id, scopeId = view.save?.data?.scopeContext?.activeScopeId ?? 'global';
            if (transferSource === 'book' && names.length) {
                if (!names.includes(transferBook)) transferBook = names[0];
                box.append(row(selectField('附加世界书', transferBook, names.map(name => [name, name]), value => { transferBook = value; transferDraft = null; }).wrap,
                    button('读取', () => call(async () => {
                        const name = transferBook, result = await controller.readSupplementaryBook(name);
                        if (controller.view().save?.id !== saveId) throw new Error('存档已切换，请重新选择');
                        transferDraft = { ...result, saveId, scopeId, name, chosen: new Set(result.entries.map((_, i) => i)) };
                    }, '已读取，勾选要导入的条目'), { disabled: unavailable })));
                box.append(h('p', 'dwm-muted dwm-hint', '导入后，酒馆仍会照常发送这本附加世界书。如需避免重复，请在酒馆中解除其绑定。'));
            } else {
                const input = field('选择世界书 JSON 或 TXT 文件', '', () => {}, { type: 'file', key: 'supplement-file' });
                input.input.accept = '.json,.txt'; input.input.disabled = unavailable;
                input.input.addEventListener('change', () => {
                    const file = input.input.files?.[0]; if (!file) return;
                    call(async () => {
                        if (file.size > 10000000) throw new Error('文件过大，请选择小于 10 MB 的总结文件');
                        const result = parseSupplementaryMemory(await file.text(), { name: file.name.replace(/\.(json|txt)$/i, ''), json: /\.json$/i.test(file.name) });
                        if (controller.view().save?.id !== saveId) throw new Error('存档已切换，请重新选择文件');
                        transferDraft = { ...result, saveId, scopeId, name: file.name, chosen: new Set(result.entries.map((_, i) => i)) };
                    }, '已读取，勾选要导入的条目');
                });
                box.append(input.wrap);
            }
            if (transferDraft) {
                const draft = transferDraft, list = h('div', 'dwm-import-list');
                draft.entries.forEach((entry, index) => {
                    const item = h('label', 'dwm-import-item'), check = focusKey(h('input'), `import-${index}`); check.type = 'checkbox'; check.checked = draft.chosen.has(index);
                    check.addEventListener('change', () => { if (check.checked) draft.chosen.add(index); else draft.chosen.delete(index); render(); });
                    const copy = h('span'); copy.append(h('strong', '', entry.title), h('span', 'dwm-muted', `${entry.content.length.toLocaleString('zh-CN')} 字 · ${entry.content.slice(0, 40)}`));
                    item.append(check, copy); list.append(item);
                });
                for (const entry of draft.skipped) { const item = h('div', 'dwm-import-item dwm-dim'); item.append(h('span', '', `跳过：${entry.title}（${entry.reason}）`)); list.append(item); }
                box.append(list);
            }
            const chosen = transferDraft ? transferDraft.entries.filter((_, i) => transferDraft.chosen.has(i)) : [];
            const foot = h('div', 'dwm-modal-foot');
            foot.append(button('取消', close, { navigation: true, ghost: true }), button(chosen.length ? `导入 ${chosen.length} 条` : '导入', () => call(async () => {
                const draft = transferDraft;
                await controller.importSupplementaryMemory(chosen, draft.saveId, draft.scopeId); transferDraft = null; dialog = null;
            }, '已导入，并设为常驻、受保护。名称与正文均相同的条目已跳过。'), { primary: true, disabled: unavailable || !chosen.length }));
            box.append(foot);
        }
        const cancel = [...box.querySelectorAll('button')].find(b => ['取消','关闭'].includes(b.textContent));
        if (cancel) cancel.dataset.modalCancel = 'true';
        box.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault(); event.stopPropagation();
            if (!busy && !view.activity) close();
        });
        back.append(box); return back;
    }

    /* ---------- 本轮 ---------- */
    function renderRound(parent, view) {
        const page = h('div', 'dwm-page');
        const plan = view.diagnostics?.lastPlan, reuse = view.selectionReuse;
        // The flag lives in page memory and applies to the next native send preparation only.
        const canQueue = reuse && reuse.mode === 'reuse' && typeof controller.setNextSelectionRefresh === 'function' && view.save?.initialized;
        const queue = canQueue && (reuse.forceNext
            ? button('取消重新挑选', () => call(() => controller.setNextSelectionRefresh(false), '已取消，下一次按默认处理'), { ghost: true, key: 'reselect-cancel' })
            : button('下次重新挑选', () => call(() => controller.setNextSelectionRefresh(true), '下一次发送时将重新挑选资料'), { key: 'reselect-next', title: '下一次发送或重新生成时重新调用模型挑选资料，只生效一次' }));
        page.append(heading(plan ? '上一次发送用了哪些资料' : '本轮', row(button('试选一次', () => call(async () => {
            const result = await controller.previewPlan(); localPreview = { ...result, at: new Date().toISOString(), mode: 'preview' };
        }, '试选已完成'), { title: '会调用一次模型，只看结果，不发送正文', disabled: Boolean(view.activity) }), queue)));
        if (canQueue && reuse.forceNext) { const queued = h('p', 'dwm-banner', '已安排：下一次发送或重新生成时重新挑选资料，只生效一次。刷新页面或切换聊天后取消。'); queued.setAttribute('role', 'status'); page.append(queued); }
        if (!plan) page.append(h('p', 'dwm-empty', '还没有发送记录。发一条消息后，这里会列出鱼忆这一轮挑了哪些资料。'));
        else renderPlan(page, plan, view, false);
        const preview = view.diagnostics?.lastPreview ?? localPreview;
        if (preview) { const result = details(`试选结果 · ${timeOf(preview.at)}`, 'last-preview'); renderPlan(result, preview, view, true); page.append(result); }
        parent.append(page);
    }
    function renderPlan(parent, plan, view, preview) {
        const entries = view.save?.data?.entries ?? {};
        const facts = [timeOf(plan.at), `${(plan.selectedIds ?? []).length} 条资料`];
        if (plan.entryChars !== undefined) facts.push(`${countOf(plan.entryChars)} 字`);
        const source = !preview && ({ reused: '沿用上次挑选', fresh: '重新挑选' })[plan.selectionSource];
        if (source) facts.push(source);
        parent.append(h('p', 'dwm-muted', `${preview ? '试选，没有发送 · ' : ''}${facts.join(' · ')}`));
        if (source && plan.selectionSource === 'reused') parent.append(h('p', 'dwm-muted', '同一轮重新发送，输入和资料都没有变化，沿用了上次挑选的结果，没有再调用模型挑选。挑得不合适时，可点“下次重新挑选”。'));
        if (Number(plan.pendingCount) > 0) parent.append(h('p', 'dwm-warning', `当时有 ${plan.pendingCount} 条消息待整理，它们的原文照常发送。`));
        const mandatory = new Set(plan.mandatoryIds ?? (plan.entries ?? []).filter(e => e.constant || e.important).map(e => e.id));
        const triggered = new Set((plan.triggeredIds ?? []).filter(id => !mandatory.has(id)));
        const groups = [['常驻', '每轮都发', id => mandatory.has(id)], ['关键词触发', '卡作者规则：出现关键词必发', id => triggered.has(id)], ['这一轮选入', '鱼忆按剧情挑的', id => !mandatory.has(id) && !triggered.has(id)]];
        for (const [name, why, test] of groups) {
            const ids = (plan.selectedIds ?? []).filter(test);
            if (!ids.length) continue;
            parent.append(h('h4', 'dwm-group-title', `${name} · ${ids.length} — ${why}`));
            const list = h('div', 'dwm-group dwm-plan-list');
            for (const id of ids) {
                const entry = entries[id] ?? plan.entries?.find(e => e.id === id);
                const item = entries[id] ? button('', () => openEntry(id), { navigation: true, key: `plan-${preview ? 'preview' : 'send'}-${id}`, className: 'dwm-plan-item' }) : h('div', 'dwm-plan-item');
                item.append(lamp(entries[id] ? tierOf(entries[id]) : 'off'), h('span', 'dwm-entry-title-text', entry?.title || id));
                if (entries[id]) item.append(...marks(entries[id])); else item.append(h('span', 'dwm-muted', '当前已无此条'));
                list.append(item);
            }
            parent.append(list);
        }
        if (!(plan.selectedIds ?? []).length) parent.append(h('p', 'dwm-muted', '这次没有选入动态条目。'));
        if ((plan.gatedIds ?? []).length) {
            const gated = details(`关键词没出现 · ${plan.gatedIds.length} 条没进目录`, `${preview ? 'preview' : 'plan'}-gated`);
            gated.append(h('p', 'dwm-muted', '卡作者规则：这些条目要等关键词出现，才允许选入。'),
                h('p', '', plan.gatedIds.map(id => (entries[id] ?? plan.entries?.find(e => e.id === id))?.title || id).join('、')));
            parent.append(gated);
        }
        const extras = [['故事脉络', plan.summary, 'summary'], ['我的物品', plan.inventory, 'inventory'], ['补充资料', plan.details, 'details']].filter(([, value]) => value);
        if (extras.length) {
            parent.append(h('h4', 'dwm-group-title', '一起发送'));
            for (const [name, value, key] of extras) { const item = details(`${name} · ${countOf(display(value).length)} 字`, `${preview ? 'preview' : 'plan'}-${key}`); item.append(prose(display(value))); parent.append(item); }
        }
        if (plan.mvu) { const item = details('参考的 MVU 信息', `${preview ? 'preview' : 'plan'}-mvu`); renderMvuState(item, plan.mvu); parent.append(item); }
        if (!preview) parent.append(h('p', 'dwm-muted dwm-hint', Array.isArray(plan.observedIds)
            ? `酒馆这一轮记录到 ${plan.observedIds.length} 条世界书激活。完整请求可在“记录 → 收发”里看。`
            : '这是鱼忆交给酒馆的资料；模型实际收到的完整请求可在“记录 → 收发”里看。'));
    }

    /* ---------- 记录 ---------- */
    function renderLog(parent, view) {
        const page = h('div', 'dwm-page');
        page.append(heading('记录', segments([['memory', '记忆改动'], ['traces', '收发']], logView, id => { logView = id; render(); }, { key: 'log-view', small: true })));
        if (logView === 'traces') {
            page.append(segments([['actual', '实际记录'], ['preview', '发送前预览']], diagnosticsMode, id => { diagnosticsMode = id; render(); }, { key: 'diagnostics-mode', small: true }));
            page.append(diagnosticsMode === 'preview' ? promptPreview.element : traceViewer.element);
            const requests = details('辅助请求概况', 'requests');
            requests.append(h('p', 'dwm-muted', '本次打开页面后的请求。字数用来比较规模，不是计费 token。'));
            const recent = [...(view.diagnostics?.requests ?? [])].reverse().slice(0, 30);
            for (const request of recent) {
                const item = h('div', 'dwm-request');
                item.append(row(h('strong', '', TASK_NAMES[request.task ?? request.purpose] ?? request.task ?? request.purpose ?? '辅助任务'), badge(request.ok ? '完成' : request.outcome === 'yielded' ? '已让出' : request.outcome === 'stopped' ? '已停止' : '未完成', request.ok ? '' : 'dwm-review-badge')),
                    h('p', 'dwm-muted', `${timeOf(request.at)} · ${Number.isFinite(request.durationMs) ? `${(request.durationMs / 1000).toFixed(1)} 秒` : '耗时未知'} · 输入 ${countOf(request.inputChars)} 字 · 输出 ${countOf(request.outputChars)} 字`));
                if (request.error) item.append(h('p', 'dwm-error', request.error)); requests.append(item);
            }
            if (!recent.length) requests.append(h('p', 'dwm-muted', '还没有请求。')); page.append(requests);
            parent.append(page); return;
        }
        if (!view.save?.initialized) { page.append(h('p', 'dwm-empty', '建立记忆后，此处将列出每次改动。收发记录现在即可查看。')); parent.append(page); return; }
        page.append(row(button('补记新剧情', () => call(() => controller.maintain(), '补记完成'), { disabled: Boolean(view.activity) }),
            button('整理记忆', () => call(() => controller.compact()), { ghost: true, disabled: Boolean(view.activity) || view.settings?.memoryMode === 'worldbook' || Boolean(view.compactable && !view.compactable.entries && !view.compactable.summaryChars) }),
            h('span', 'dwm-muted dwm-hint', '改动记录仅供查看，不发送给模型')));
        if (view.compactable) page.append(h('p', 'dwm-muted', view.settings?.memoryMode === 'worldbook' ? '仅世界书模式不整理新增资料与脉络。' : !view.compactable.entries && !view.compactable.summaryChars ? '暂无可整理的内容。整理范围为鱼忆新增资料与故事脉络。' : `可整理 ${view.compactable.entries} 条鱼忆新增资料（其中事件 ${view.compactable.events} 条），约 ${countOf(view.compactable.entryChars)} 字符；故事脉络 ${countOf(view.compactable.summaryChars)} 字符。重复的资料会自动合并；与原书条目重复时，只把新信息追加到原书条目末尾，原文不变。受保护条目不参与合并。`));
        if (view.compactable?.lastAt) page.append(h('p','dwm-muted',`上次整理：${timeOf(view.compactable.lastAt)}`));
        const records = [...(view.save?.audit ?? [])].filter(item => !['tier', 'tiers', 'tier-reset'].includes(item.reason)).reverse();
        if (!records.length) page.append(h('p', 'dwm-empty', '暂无改动记录。'));
        // One line per batch: same time and same cause.
        const batches = [];
        for (const record of records) {
            const last = batches.at(-1);
            const reason = rejected(record) ? 'rejected' : record.reason;
            if (last && last.at === record.at && last.reason === reason) last.items.push(record);
            else batches.push({ at: record.at, reason, items: [record] });
        }
        const list = h('ol', 'dwm-timeline');
        for (const batch of batches.slice(0, 50)) {
            const item = h('li'), body = h('div');
            body.append(h('span', 'dwm-muted dwm-timeline-who', reasonOf(batch.items[0])));
            const verb = batch.reason === 'rejected' ? `${batch.items.length} 项改动未采用，原有内容保留：`
                : `${({ 'extra-book': '加入', 'entry-delete': '删除', 'rollback-remove': '移除', 'automatic-merge': '合并', 'entry-merge': '合并', 'entry-condense': '精简' })[batch.reason] ?? '修改'} ${batch.items.length} 条：`;
            const line = h('p', '', verb);
            const link = record => {
                if (record.kind === 'summary') return button(record.scopeId && record.scopeId !== 'global' ? `故事脉络（独立范围 · ${record.scopeId}）` : '故事脉络',
                    () => { tab = 'library'; section = 'summary'; mobileDetail = false; render(); }, { navigation: true, ghost: true, className: 'dwm-link-button', key: `audit-link-${record.id}` });
                const name = view.save?.data?.entries?.[record.entryId]?.title;
                return name ? button(name, () => openEntry(record.entryId), { navigation: true, ghost: true, className: 'dwm-link-button', key: `audit-link-${record.id}` })
                    : h('span', 'dwm-muted', record.title ? `「${record.title}」${['entry-delete', 'rollback-remove'].includes(batch.reason) ? '' : '（已移除）'}` : '已移除的条目');
            };
            if (batch.reason === 'automatic-merge') {
                // One clause per merge group: which entries went into which.
                const groups = new Map();
                for (const record of batch.items) if (record.merge) groups.set(record.merge.targetId, [...(groups.get(record.merge.targetId) ?? []), record]);
                line.replaceChildren();
                [...groups.values()].forEach((records, index) => {
                    const merge = records[0].merge, target = records.find(r => r.entryId === merge.targetId);
                    if (index) line.append('；');
                    records.filter(r => r !== target).forEach(r => line.append(h('span', '', `「${r.title ?? '未命名条目'}」`)));
                    line.append(merge.intoSource ? '并入原书条目' : '并入');
                    if (target) line.append(link(target));
                });
                line.append('。');
            } else if (batch.items.every(record => record.kind === 'summary')) {
                line.replaceChildren(); batch.items.slice(0, 6).forEach((record, index) => { if (index) line.append('、'); line.append(link(record)); });
            } else {
                batch.items.slice(0, 6).forEach((record, index) => { if (index) line.append('、'); line.append(link(record)); });
                if (batch.items.length > 6) line.append(`等 ${batch.items.length} 条`);
            }
            body.append(line);
            // Tier and protection changes leave the text as it was; there is nothing to compare.
            const changed = batch.items.filter(record => rejected(record) || record.merge || display(record.before) !== display(record.after));
            if (changed.length) {
                const diffs = details(batch.reason === 'rejected' ? '查看原因' : batch.reason === 'extra-book' ? '查看加入内容' : '查看改动内容', `audit-${batch.items[0].id ?? `${batch.at}-${batch.reason}`}`);
                for (const record of changed.slice(0, 6)) diffs.append(auditRecord(record, view, true));
                body.append(diffs);
            }
            item.append(h('time', 'dwm-muted', timeOf(batch.at)), body); list.append(item);
        }
        page.append(list);
        if (batches.length > 50) page.append(h('p', 'dwm-muted', `显示最近 50 次，共 ${batches.length} 次。`));
        if (view.warnings?.length) {
            const warnings = details('兼容提示', 'compatibility-warnings');
            for (const warning of view.warnings) warnings.append(h('p', 'dwm-muted', warning.message ?? String(warning)));
            page.append(warnings);
        }
        parent.append(page);
    }
    function auditRecord(record, view, withName) {
        const wrap = h('div', 'dwm-audit');
        const name = record.kind === 'summary' ? (record.scopeId && record.scopeId !== 'global' ? `故事脉络（独立范围 · ${record.scopeId}）` : '故事脉络') : view.save?.data?.entries?.[record.entryId]?.title;
        if (withName && name) wrap.append(h('strong', '', name));
        else if (withName && record.title) wrap.append(h('strong', '', `${record.title}（${record.merge ? '已并入' : '已移除'}）`));
        else if (!withName) wrap.append(h('span', 'dwm-muted dwm-hint', `${timeOf(record.at)} · ${reasonOf(record)}`));
        if (rejected(record)) {
            wrap.append(h('p', '', record.reason === 'duplicate-character' ? '后台试图再建一条同名的人物，已拒绝，原条目保持不变。'
                : record.reason === 'summary-edited-content' ? '后台整理试图把你从故事脉络中删掉的内容加回来，已拒绝，脉络保持你的版本。'
                : `${REJECTED[record.reason] ?? '这处修改不符合要求'}。这处修改没有采用，正文保持原样。`));
            return wrap;
        }
        if (record.merge?.identityReason) wrap.append(h('p', 'dwm-muted dwm-hint', `合并依据：${record.merge.identityReason}`));
        if (record.merge?.intoSource && record.entryId === record.merge.targetId) {
            wrap.append(h('p', 'dwm-muted dwm-hint', '并入原书条目，原文不变，以下内容追加在末尾：'));
            const added = h('div', 'dwm-prose dwm-inline-diff'); added.append(h('ins', '', record.merge.appended ?? ''));
            wrap.append(added);
            if ((record.merge.appendChars ?? 0) > (record.merge.appended ?? '').length) wrap.append(h('p', 'dwm-muted dwm-hint', `只显示前 ${(record.merge.appended ?? '').length.toLocaleString('zh-CN')} 字，共 ${record.merge.appendChars.toLocaleString('zh-CN')} 字。`));
            return wrap;
        }
        const diff = h('div', 'dwm-prose dwm-inline-diff');
        for (const part of diffText(display(record.before), display(record.after))) diff.append(h(part.type === 'remove' ? 'del' : part.type === 'add' ? 'ins' : 'span', '', part.text));
        wrap.append(diff);
        if (record.evidence?.length) wrap.append(h('p', 'dwm-muted dwm-hint', `依据：${record.evidence.join('、')}`));
        return wrap;
    }

    /* ---------- 设置 ---------- */
    function renderSettings(parent, view) {
        const layout = h('div', 'dwm-settings');
        const nav = h('nav', 'dwm-settings-nav'); nav.setAttribute('aria-label', '设置分组');
        for (const [id, name] of [['basic', '常用'], ['model', '辅助模型'], ['preset', '预设应用'], ['advanced', '高级']]) {
            const b = button(name, () => { settingsNav = id; render(); }, { navigation: true, key: `settings-${id}`, className: settingsNav === id ? 'dwm-active-tab' : '' });
            b.setAttribute('aria-current', String(settingsNav === id)); nav.append(b);
        }
        const page = h('div', 'dwm-page'); page.dataset.scroll = `settings-${settingsNav}`;
        if (settingsNav === 'basic') renderBasicSettings(page, view);
        else if (settingsNav === 'model') renderConnection(page, view);
        else if (settingsNav === 'preset') renderPresetApplication(page, view);
        else renderAdvanced(page, view);
        layout.append(nav, page); parent.append(layout);
    }
    function renderBasicSettings(page, view) {
        const current = view.settings ?? {};
        page.append(group(
            typeof controller.setLazyMode === 'function' ? toggle('超级懒人模式', Boolean(view.lazy?.enabled), '开启后自动扫描、同步原世界书并整理记忆，仅在无法继续时提示。',
                value => { dialog = value ? 'lazy-enable' : 'lazy-to-manual'; render(); }) : null,
            toggle('鱼忆总开关', Boolean(current.enabled), '关闭后所有存档暂停，已有资料保留', value => call(() => controller.updateSettings({ enabled: value }))),
            view.save ? toggle('本存档启用记忆', view.saveEnabled !== false, '只影响当前存档', value => call(() => controller.setSaveEnabled(value))) : null));
        const worldbookOnly = current.memoryMode === 'worldbook';
        const economy = current.economyMode === true;
        const savedEvery = current.maintenanceEvery ?? DEFAULT_SETTINGS.maintenanceEvery;
        const savedKeep = current.maintenanceKeepRecent ?? 1, recentTurns = current.recentTurns ?? 12;
        const cadenceControls = presetNumber({ key: 'cadence', value: savedEvery, presets: [['1', '1'], ['3', '3'], ['5', '5'], ['10', '10']], min: 1, max: MAINTENANCE_EVERY_MAX,
            label: '整理间隔', unit: '（按 AI 回复计数）', save: every => saveBundled({ maintenanceEvery: every }, `已改为每 ${every} 次 AI 回复整理一次`) });
        const keepControls = presetNumber({ key: 'keep', value: savedKeep, presets: [['0', '不暂缓'], ['1', '1 条'], ['2', '2 条']], min: 0, max: 20,
            label: '暂缓条数', unit: '（按 AI 回复计数）', save: async count => { await controller.updateSettings({ maintenanceKeepRecent: count }); return { message: count ? `已改为暂缓最新 ${count} 条回复` : '已改为不暂缓，积累够条数即全部整理' }; } });
        const overflow = current.windowEnabled !== false && !worldbookOnly && savedEvery + savedKeep > recentTurns;
        const keep = focusKey(h('input', 'dwm-number'), 'recent-turns'); keep.type = 'number'; keep.min = '1'; keep.max = '1000'; keep.value = recentTurnsDraft ?? current.recentTurns ?? 12;
        keep.setAttribute('aria-label', '保留最近几轮'); keep.addEventListener('input', () => { recentTurnsDraft = keep.value; });
        keep.addEventListener('change', () => call(async () => { await controller.updateSettings({ recentTurns: Number(keep.value) }); recentTurnsDraft = null; }, `已改为保留最近 ${keep.value} 轮`));
        const windowSwitch = toggle('省略已记忆的原文', Boolean(current.windowEnabled), '', value => call(() => controller.updateSettings({ windowEnabled: value }))).switchControl;
        page.append(group(
            economySetting(view),
            setting('记忆范围', segments([['full', '完整记忆'], ['worldbook', '仅世界书']], worldbookOnly ? 'worldbook' : 'full',
                value => call(() => controller.updateSettings({ memoryMode: value }), value === 'worldbook' ? '已切换为仅动态世界书' : '已切换为完整记忆'), { key: 'memory-mode', small: true }),
            { helpKey: 'scope', helpText: '“仅世界书”只更新已有条目并按需挑选，不写故事脉络、事件和物品，也不省略旧原文。已有资料保留，随时可以切回。' }),
            setting('整理间隔', cadenceControls, { description: `${economy ? '由省钱模式设定 · ' : ''}每 ${savedEvery} 次 AI 回复`, helpKey: 'every',
                helpText: `按 AI 回复计数，你的发言不算。间隔越大，调用越少，记忆更新越晚。${economy ? '开启省钱模式时修改此项，会关闭省钱模式，其他设置保持不变。' : ''}` }),
            setting('暂缓最新回复', keepControls, { description: savedKeep ? `最新 ${savedKeep} 条回复先不写入记忆` : '不暂缓，积累够条数即全部整理', helpKey: 'keep',
                helpText: '暂缓的回复照常发送给正文模型，下次整理时再写入记忆。这样重新生成最新回复时，不会为它重复整理。“立即整理”会连同暂缓的部分一起处理。' }),
            overflow ? h('p', 'dwm-warning', `整理间隔与暂缓条数合计超过“保留最近 ${recentTurns} 轮”，较早的未整理原文会继续发送给正文模型，输入会变多。`) : null,
            view.selectionReuse ? setting('重新生成时的资料', segments([['reuse', '沿用上次'], ['refresh', '每次重选'], ['ask', '每次询问']], ['refresh', 'ask'].includes(current.rerollSelection) ? current.rerollSelection : 'reuse',
                value => call(() => controller.updateSettings({ rerollSelection: value }), { refresh: '已改为每次重新挑选资料', ask: '已改为每次重新生成前询问', reuse: '已改为沿用上次挑选的资料' }[value]), { key: 'reroll-selection', small: true }),
                { helpKey: 'reroll', helpText: '同一轮重新生成或生成新回复时，如果输入、资料和连接都没有变化，“沿用上次”不再调用模型挑选资料；“每次询问”会先问你沿用还是重新挑选，资料已有变化时不询问，直接重新挑选。上次挑得不合适时，也可以在“本轮”页点“下次重新挑选”，只生效一次。' }) : null,
            worldbookOnly ? null : setting('故事脉络写法', segments([['append', '追加'], ['rewrite', '整段重写']], (current.summaryMode ?? DEFAULT_SETTINGS.summaryMode) === 'rewrite' ? 'rewrite' : 'append',
                value => call(() => controller.updateSettings({ summaryMode: value }), value === 'rewrite' ? '已改为整段重写，从下一次整理生效' : '已改为追加，从下一次整理生效'), { key: 'summary-mode', small: true }),
            { helpKey: 'summary', helpText: '追加：每次只写新增的一小段，更快更省，达到故事脉络页顶部设定的长度时自动整理成连贯概述。整段重写：读起来始终连贯，但长聊天会明显变慢、更费 token。' }),
            setting('省略已记忆的原文', [keep, h('span', 'dwm-muted dwm-hint', '轮'), windowSwitch],
                { description: `保留最近 ${current.recentTurns ?? 12} 轮完整对话${Number.isInteger(view.window?.omittedCount) ? ` · 上一轮省略了 ${view.window.omittedCount} 条` : ''}`, helpKey: 'window',
                    helpText: '只在发送时省掉已经整理进记忆的旧原文，聊天记录不删。和其他自动隐藏楼层的工具只开一个。' }),
            view.save?.initialized ? toggle('记录我的物品', view.save.data.inventoryEnabled, '角色卡已有背包系统时可关闭', value => call(() => controller.manual({ type: 'inventory-toggle', enabled: value }))) : null,
            typeof controller.setDatabaseExportExclusion === 'function' && (view.databaseExports?.candidates?.length || view.databaseExports?.excluded)
                ? toggle('排除数据库插件导出的条目', Boolean(view.databaseExports.excluded), `主世界书中识别到 ${view.databaseExports.candidates?.length ?? 0} 条（条目名以 TavernDB-ACU- 开头）。排除后不再扫描和发送，原世界书不变，可随时撤回。`,
                    value => call(() => controller.setDatabaseExportExclusion(value), value ? '已排除数据库插件导出的条目' : '已恢复数据库插件导出的条目')) : null));
        if (appearance) {
            const dock = appearance.dock();
            page.append(group(
                appearance.setToolbarIcon ? toggle('在顶栏显示鱼忆图标', appearance.toolbarIcon(), '关闭后，可从输入框旁的魔法棒菜单打开鱼忆',
                    value => { appearance.setToolbarIcon(value); render(); }) : null,
                setting('悬浮气泡', bubbleSegments()),
                // A dragged bubble sits between presets; light the nearest one.
                setting('气泡位置', [segments([['left', '靠左'], ['right', '靠右']], dock.edge, value => { appearance.setDock({ edge: value }); render(); }, { key: 'bubble-edge', small: true, disabled: dock.visible === false }),
                    segments([['0.14', '上'], ['0.5', '中'], ['0.86', '下']], String(dock.fraction < 0.33 ? 0.14 : dock.fraction < 0.67 ? 0.5 : 0.86), value => { appearance.setDock({ fraction: Number(value) }); render(); }, { key: 'bubble-height', small: true, disabled: dock.visible === false })])));

        }
    }
    /* ---------- 省钱模式 ---------- */
    // The bundle lives in the backend; the panel only shows it and notices when a manual edit switched it off.
    async function saveBundled(patch, message) {
        const result = await controller.updateSettings(patch);
        return { message: result?.economyModeChange === 'manual-override' ? `${message}。省钱模式已关闭，其他设置保持不变。` : message };
    }
    function economyCopy(current) {
        return current.economyMode === true
            ? `已开启 · 挑选资料参考最近 ${current.selectionRecentTurns ?? 12} 轮，每 ${current.maintenanceEvery ?? DEFAULT_SETTINGS.maintenanceEvery} 次 AI 回复整理一次`
            : '减少鱼忆辅助模型的输入和调用，资料挑选略粗';
    }
    function economySwitch(current, key) {
        const on = current.economyMode === true;
        const control = toggle('省钱模式', on, '', value => call(() => controller.setEconomyMode ? controller.setEconomyMode(value) : controller.updateSettings({ economyMode: value }),
            value ? '已开启省钱模式。挑选资料只参考最近几轮，偶尔会漏掉较早的细节。' : '已关闭省钱模式，恢复开启前的设置')).switchControl;
        control.dataset.focus = key; return control;
    }
    function economySetting(view) {
        const current = view.settings ?? {};
        return setting('省钱模式', economySwitch(current, 'economy-switch'), { description: economyCopy(current), helpKey: 'economy',
            helpText: '开启后，挑选资料只参考最近几轮原文，更早的剧情靠故事脉络和资料目录了解；整理间隔变长，每次整理读得更多；每轮注入的资料略少。正文模型读到的剧情原文不变，偶尔会漏掉较早提到的细节，记忆也会晚几轮更新。具体数值在“高级”里，修改其中任何一项都会关闭省钱模式。关闭时恢复开启前的设置。' });
    }
    /** Presets plus 自定义 for one integer setting; `save` returns the notice. */
    function presetNumber({ key, value, presets, min, max, label, unit = '', save }) {
        const draft = numberDrafts.get(key);
        const mode = draft?.mode ?? (presets.some(([id]) => Number(id) === Number(value)) ? String(value) : 'custom');
        const commit = raw => call(async () => {
            const number = Number(raw);
            if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label}请填写 ${min}–${max} 的整数${unit}。`);
            const result = await save(number); numberDrafts.delete(key); return result;
        });
        const controls = [segments([...presets, ['custom', '自定义']], mode, id => {
            if (id === 'custom') { numberDrafts.set(key, { mode: 'custom', value }); render(); } else commit(id);
        }, { key, small: true, label })];
        if (mode === 'custom') {
            const input = focusKey(h('input', 'dwm-number'), `${key}-custom`); input.type = 'number'; input.min = String(min); input.max = String(max); input.value = draft?.value ?? value;
            input.setAttribute('aria-label', `自定义${label}`); input.addEventListener('input', () => { numberDrafts.set(key, { mode: 'custom', value: input.value }); });
            controls.push(input, button('保存', () => commit(numberDrafts.get(key)?.value ?? input.value), { key: `${key}-save` }));
        }
        return controls;
    }
    function usageGroup(view) {
        const current = view.settings ?? {}, economy = current.economyMode === true;
        const turns = current.selectionRecentTurns ?? 12, limit = current.selectionLimit ?? DEFAULT_SETTINGS.selectionLimit, chars = current.selectionChars ?? DEFAULT_SETTINGS.selectionChars;
        const batch = current.batchChars ?? DEFAULT_SETTINGS.batchChars, wan = n => `${Number((n / 10000).toFixed(1))} 万字`;
        const injectPresets = [[12, 16000], [16, 24000], [24, 36000]], injectValue = `${limit}/${chars}`;
        const injectKnown = injectPresets.some(([l, c]) => `${l}/${c}` === injectValue);
        return group(
            economy ? h('p', 'dwm-banner', '以下数值当前由省钱模式设定。修改任意一项会关闭省钱模式，其他数值保持不变。') : null,
            setting('挑选资料参考最近几轮', presetNumber({ key: 'sel-turns', value: turns, presets: [['4', '4 轮'], ['8', '8 轮'], ['12', '12 轮']], min: 1, max: 1000, label: '参考轮数',
                save: n => saveBundled({ selectionRecentTurns: n }, `已改为挑选资料时参考最近 ${n} 轮`) }), { description: `每次发送前读最近 ${turns} 轮原文`, helpKey: 'sel-turns',
                helpText: '挑选资料时读取的剧情原文轮数，与“保留最近几轮”分开设置。轮数越少，挑选越快、越省，更早的剧情靠故事脉络和资料目录了解。尚未整理进记忆的剧情不受此限，总会读到。' }),
            setting('每轮最多注入的资料', segments(injectPresets.map(([l, c]) => [`${l}/${c}`, `${l} 条 · ${wan(c)}`]), injectValue, id => {
                const [l, c] = id.split('/').map(Number); call(() => saveBundled({ selectionLimit: l, selectionChars: c }, `已改为每轮最多 ${l} 条、${wan(c)}`));
            }, { key: 'inject', small: true, label: '注入上限' }), { description: injectKnown ? '按需挑选的资料，常驻资料不占名额' : `当前：${limit} 条 · ${wan(chars)}`, helpKey: 'inject',
                helpText: '每轮按需挑选的资料最多几条、合计多少字。常驻资料不占名额。上限越低，正文模型每轮读到的资料越少。' }),
            setting('每次整理最多读多少字', segments([['18000', '1.8 万字'], ['40000', '4 万字']], String(batch), value => call(() => saveBundled({ batchChars: Number(value) }, `已改为每次整理最多读 ${wan(Number(value))}`)),
                { key: 'batch', small: true, label: '整理批大小' }), { description: [18000, 40000].includes(batch) ? '超过时分成几次请求' : `当前：${wan(batch)}`, helpKey: 'batch',
                helpText: '待整理的剧情超过这个字数时，分成几次请求。数值越大，请求次数越少，单次耗时越长。' }));
    }
    function renderAdvanced(page, view) {
        const current = view.settings ?? {};
        page.append(usageGroup(view));
        page.append(group(
            setting('扫描并发数', segments([['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['6', '6']], String(current.scanConcurrency ?? DEFAULT_SETTINGS.scanConcurrency),
                value => call(() => controller.updateSettings({ scanConcurrency: Number(value) }), '扫描速度已保存'), { key: 'concurrency', small: true }), { description: '出现限流或超时时设为 1' }),
            setting('辅助任务推理强度', segments([['low', '低'], ['medium', '中'], ['high', '高'], ['auto', '自动'], ['inherit', '跟随酒馆']], current.auxReasoningEffort ?? DEFAULT_SETTINGS.auxReasoningEffort,
                value => call(() => controller.updateSettings({ auxReasoningEffort: value }), '思考强度已保存'), { key: 'effort', small: true }),
            { description: '只影响鱼忆的请求，思考越多越慢、越贵', helpKey: 'effort', helpText: '扫描、挑资料和整理用不着深度思考。模型不支持调节时此项不起作用。' }),
            timeoutSetting(current)));
        page.append(group(renderMvu(view), ruleTool(), worldbookTool(view)));
        const rescan = setting('重新扫描整个存档', button(view.save?.initialized ? '重新扫描…' : '初始化存档', () => initialize(view), { danger: true, disabled: !view.save || Boolean(view.activity) }),
            { description: '以当前世界书重建全部动态资料，现有改动不保留。建议先备份。' });
        page.append(group(rescan));
    }
    function timeoutSetting(current) {
        const values = timeoutDraft ?? Object.fromEntries(['initializationTimeoutMs', 'timeoutMs'].map(key => [key, current[key] ?? DEFAULT_SETTINGS[key]]));
        const controls = [];
        for (const [key, label] of [['initializationTimeoutMs', '扫描与整理'], ['timeoutMs', '发送前挑资料']]) {
            const options = [1, 3, 5, 10, 15, 30, 60, 120, 360, 1440].map(minutes => [String(minutes * 60000), `${label} · ${minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}`]);
            options.push(['0', `${label} · 不限时`]);
            if (!options.some(([value]) => Number(value) === values[key])) options.unshift([String(values[key]), `${label} · ${values[key] / 1000} 秒`]);
            const control = selectField(label, String(values[key]), options, value => { timeoutDraft = { ...values, ...timeoutDraft, [key]: Number(value) }; }, key);
            control.input.disabled = busy; control.wrap.classList.add('dwm-compact-field'); controls.push(control.wrap);
        }
        controls.push(button('保存', () => call(async () => { await controller.updateSettings(timeoutDraft ?? values); timeoutDraft = null; }, '超时时间已保存，从下一次辅助请求生效'), { ghost: true }));
        return setting('超时时间', controls, { helpKey: 'timeout', helpText: '每次请求单独计时，长聊天会分批处理。选不限时只关闭鱼忆自己的计时，酒馆、代理或模型服务仍可能提前结束请求。' });
    }
    function renderPresetApplication(page, view) {
        const preset = view.presetApplication ?? { entries: [] };
        const draft = preset.draft?.fingerprint === preset.fingerprint ? preset.draft : null;
        const key = `${view.chatId ?? ''}:${view.save?.id ?? ''}:${preset.fingerprint}:${draft?.id ?? 'saved'}`;
        if (applicationKey !== key) {
            applicationKey = key;
            applicationSelection = new Set(draft?.selectedIds ?? (preset.stale ? [] : preset.saved?.selectedIds) ?? []);
            applicationPositions = { ...(preset.stale ? {} : preset.saved?.positions ?? {}) };
        }
        const disabled = !view.save || Boolean(view.activity);
        page.append(heading('预设应用', h('span', 'dwm-muted', `${preset.name || '当前预设不可读取'} · 已应用 ${preset.stale ? 0 : preset.saved?.selectedIds?.length ?? 0} 条`)));
        page.append(h('p', 'dwm-muted', '挑几条预设内容，一起交给鱼忆的辅助请求，比如文风、术语。只影响本存档里鱼忆的请求，不改酒馆正文的预设。'), helpButton('preset'));
        const choices = view.presetChoices ?? [];
        if (choices.length) {
            const currentName = choices.find(c => c.current)?.name ?? '';
            const fixed = preset.followsCurrent ? '' : preset.sourceName ?? preset.name ?? '';
            const options = [['', `正文当前使用的预设${currentName ? `（${currentName}）` : ''}`], ...choices.filter(c => !c.current || !preset.followsCurrent).map(c => [c.name, c.name])];
            if (fixed && !options.some(([id]) => id === fixed)) options.push([fixed, `${fixed}（已不存在）`]);
            const picker = selectField('读取的预设', fixed, options,
                value => call(() => controller.setPresetSource(value || null), value ? `已改为读取「${value}」` : '已改为读取正文当前使用的预设'), 'preset-source');
            picker.input.disabled = disabled;
            if (preset.sourceMissing) page.append(h('p', 'dwm-warning', `固定读取的预设「${fixed}」已不存在或被改名，鱼忆的请求暂时不带预设条目。请重新选择一套。`));
            page.append(group(setting('读取的预设', picker.input, { description: preset.followsCurrent ? '跟随正文当前使用的预设' : '只读取这套预设，不会切换正文正在用的预设', helpKey: 'preset-source',
                helpText: '正文和鱼忆用的不是同一个模型时，可以给鱼忆选另一套预设，例如适合辅助模型的破限预设。换一套预设后，需要重新挑选并应用条目。' })));
        }
        if (help.has('preset')) page.append(h('p', 'dwm-helptext', '“放前面”在鱼忆的任务之前，“放最后”在任务输入之后、整个请求的最后，默认沿用预设本身的位置。放最后的条目离输出最近，若要求写正文或改变输出格式，可能让辅助任务失败。条目越多，每次辅助请求越贵。'));
        if (preset.stale) page.append(h('p', 'dwm-warning', '原预设已变化，旧选择暂停应用。请重新检查并应用。'));
        if (!preset.saved && view.preset?.saved?.selected?.length) page.append(h('p', 'dwm-muted', '旧版已确认的语言偏好仍生效；应用这里的选择后会替换旧偏好。'));
        if (!preset.entries.length) { page.append(h('p', 'dwm-empty', '当前没有可读取的聊天补全预设文本条目。不影响使用鱼忆。')); return; }
        if (draft) page.append(h('p', 'dwm-notice', '已生成推荐，可以继续调整，点“应用”后生效。'));
        const pickedChars = preset.entries.filter(e => applicationSelection.has(e.id)).reduce((n, e) => n + (e.content?.length ?? 0), 0);
        page.append(h('p', pickedChars > 5000 ? 'dwm-warning' : 'dwm-muted', applicationSelection.size
            ? `已选 ${applicationSelection.size} 条，约 ${countOf(pickedChars)} 字，每次辅助请求都会附带。${pickedChars > 5000 ? '内容较多，会延长辅助请求的耗时并增加花费；文风、词库、写作范例等正文写作条目通常无需交给鱼忆。' : ''}`
            : '未选择条目，鱼忆的辅助请求不附带预设内容。'));
        const actions = row(button('沿用原预设开关', () => { applicationSelection = new Set(preset.entries.filter(e => e.enabled).map(e => e.id)); render(); }, { disabled, ghost: true }),
            button('全部关闭', () => { applicationSelection = new Set(); render(); }, { disabled, ghost: true }),
            button('让模型推荐', () => call(() => controller.scanPresetApplication()), { disabled, title: '会调用一次模型' }),
            button('应用', () => call(async () => {
                await controller.savePresetApplication([...applicationSelection], preset.fingerprint,
                    Object.fromEntries(Object.entries(applicationPositions).filter(([id]) => applicationSelection.has(id))));
                applicationKey = null;
            }, '已应用，可在“记录 → 收发”核对实际请求'), { primary: true, disabled }));
        actions.classList.add('dwm-preset-actions'); page.append(actions);
        const list = h('div', 'dwm-group');
        for (const entry of preset.entries) {
            const on = applicationSelection.has(entry.id);
            const recommended = draft ? (draft.selectedIds.includes(entry.id) ? ' · 推荐开' : ' · 推荐关') : '';
            const position = applicationPositions[entry.id] ?? entry.position ?? 'head';
            const sw = toggle(entry.title, on, `原预设：${entry.enabled ? '开' : '关'}${recommended}`, value => { if (value) applicationSelection.add(entry.id); else applicationSelection.delete(entry.id); render(); }, disabled);
            const controlArea = h('div', 'dwm-setting-control');
            if (on) controlArea.append(segments([['head', '放前面'], ['tail', '放最后']], position, value => {
                if (value === entry.position) delete applicationPositions[entry.id]; else applicationPositions[entry.id] = value; render();
            }, { key: `preset-position-${entry.id}`, small: true }));
            controlArea.append(sw.switchControl); sw.append(controlArea);
            const source = details('原文', `preset-entry-${entry.id}`, 'dwm-disclosure dwm-inline-disclosure'); source.append(h('pre', 'dwm-preset-source', entry.content));
            sw.labelBox.append(source); list.append(sw);
        }
        page.append(list);
    }
    /**
     * D42: where the selected SillyTavern connection stands. `selected` comes from the backend's own check;
     * the list tells a changed profile (same native id, new reference) from a deleted one. The backend's
     * `comparison` keeps the last confirmed values across reloads; only an older backend without it falls
     * back to what this page itself saw.
     */
    function hostSelection(host) {
        const ref = host?.selectedId ?? null, nativeId = hostNativeId(ref), rows = host?.available ? host.profiles ?? [] : [];
        const current = rows.find(r => r.available && r.profileId === ref), same = rows.find(r => r.id === nativeId) ?? null;
        const backend = Boolean(host) && host.comparison !== undefined;
        const comparison = backend ? host.comparison ?? null : null;
        const checked = host?.selected ?? null, before = backend ? comparison?.before ?? null : hostSeen.get(ref) ?? null;
        if (checked?.available || (!checked && current)) return { state: 'ok', ref, row: checked?.available ? { ...current, ...checked } : current, before, comparison, backend };
        const reason = checked?.reason ?? comparison?.reason ?? (!host || host.reason === 'not-loaded' ? 'not-loaded' : !host.available ? host.reason
            : same ? (same.available ? 'changed' : same.reason ?? 'invalid-profile') : 'deleted');
        const state = reason === 'not-loaded' ? 'loading' : reason === 'changed' ? 'changed' : reason === 'deleted' ? 'deleted' : 'unavailable';
        return { state, reason, ref, row: same, before, comparison, backend, name: same?.name ?? comparison?.after?.name ?? before?.name ?? '' };
    }
    /** The backend confirm path (D42 follow-up); an older backend re-selects the new reference directly. */
    function confirmHostChange(host, fallbackProfileId) {
        const target = host?.comparison?.confirmProfileId ?? fallbackProfileId;
        const run = host?.comparison !== undefined && typeof controller.confirmHostConnectionChange === 'function'
            ? controller.confirmHostConnectionChange({ selectedId: host.selectedId, profileId: target })
            : controller.updateConnection({ mode: 'host-profile', profileId: target });
        return Promise.resolve(run).catch(error => { if (hostProfileCode(error) === 'changed') throw new Error(HOST_CONFIRM_STALE); throw error; });
    }
    function renderHostConnection(selection, running, host) {
        const box = h('div', 'dwm-group dwm-host-connection');
        const { state, row: current, before } = selection, after = selection.comparison?.after ?? null;
        const name = current?.name ?? after?.name ?? before?.name ?? '';
        if (state === 'loading') { box.append(h('p', 'dwm-muted', '正在读取酒馆里保存的连接…')); return box; }
        if (state === 'deleted') {
            const warn = h('div', 'dwm-banner dwm-banner-warn');
            warn.append(h('p', '', `所选的酒馆连接${name ? `“${name}”` : ''}已在酒馆中删除。鱼忆的辅助任务已暂停，请重新选择连接。`));
            box.append(warn); return box;
        }
        if (state === 'changed') {
            const warn = h('div', 'dwm-banner dwm-banner-warn');
            // Old and new values come from the backend; a page-local guess is used only without its comparison.
            const changes = selection.backend ? hostChanges(selection.comparison)
                : hostChanges(before && current ? { before, after: current, changedFields: ['provider', 'model', 'destinationHost', 'address'].filter(key => before[key] !== current[key]) } : null);
            warn.append(h('p', '', `酒馆连接“${name}”的设置已在酒馆中修改${changes?.length ? `：${hostChangeText(changes)}` : ''}。确认前，鱼忆暂停使用这套连接。`));
            if (changes && !changes.length) warn.append(h('p', 'dwm-muted', HOST_HIDDEN_CHANGE));
            if (!changes) warn.append(h('p', 'dwm-muted', '修改前的设置无法读取，请核对下方的当前设置后再确认。'));
            const target = selection.backend ? selection.comparison?.confirmProfileId : current?.available ? current.profileId : null;
            if (selection.backend && !target) warn.append(h('p', 'dwm-muted', '当前设置暂时无法确认，请稍后重试，或重新选择连接。'));
            warn.append(row(button('确认继续使用', () => call(() => confirmHostChange(host, target), `已确认，继续使用酒馆连接“${name}”`),
                { primary: true, disabled: running || !target, key: 'host-confirm' })));
            box.append(warn);
        }
        if (state === 'unavailable') {
            const warn = h('div', 'dwm-banner dwm-banner-warn');
            warn.append(h('p', '', `酒馆连接${name ? `“${name}”` : ''}暂时无法使用，鱼忆的辅助任务已暂停。`), h('p', 'dwm-muted', hostProfileText(selection.reason)));
            box.append(warn);
        }
        const shown = state === 'changed' && after ? { ...current, ...after } : current ?? after ?? before;
        if (!shown) return box;
        const facts = h('dl', 'dwm-facts');
        for (const [label, value] of [['名称', shown.name], ['服务商', hostProvider(shown.provider)], ['模型', shown.model], ['地址', hostAddress(shown)]]) facts.append(h('dt', '', label), h('dd', '', value || '未提供'));
        box.append(facts,
            h('p', 'dwm-muted', '鱼忆固定使用这套连接，不随正文切换连接而改变。请求经酒馆后台发出，密钥保留在酒馆中，鱼忆不读取也不保存。'),
            h('p', 'dwm-muted', '如需修改地址、模型或密钥，请在酒馆的连接管理中编辑这套连接。'));
        return box;
    }
    function renderConnection(page, view) {
        if (view.connectionMode === 'test') { page.append(h('p', 'dwm-notice', '演示模式：当前使用模拟模型，没有真实 API 请求。')); return; }
        const profiles = view.connectionProfiles ?? [], active = profiles.find(p => p.active);
        // D42: SillyTavern's saved connections, listed after 沿用酒馆连接. Only with a backend that offers them.
        const hostApi = typeof controller.refreshHostConnections === 'function';
        if (hostApi && !hostRefreshed) { hostRefreshed = true; Promise.resolve().then(() => controller.refreshHostConnections()).catch(() => { /* The view keeps the reason. */ }); }
        const host = hostApi ? view.hostConnections ?? null : null, hostMode = view.connectionMode === 'host-profile';
        const hostRows = host?.available ? host.profiles ?? [] : [];
        // Page-local memory only for a backend without `comparison` (before the D42 follow-up).
        if (host && host.comparison === undefined) for (const r of [...hostRows, host?.selected]) if (r?.available && r.profileId) hostSeen.set(r.profileId, r);
        const selection = hostMode ? hostSelection(host) : null;
        const live = hostMode ? `host:${selection.ref ?? ''}` : view.connectionMode === 'compatible' ? (active ? `profile:${active.name}` : 'current') : 'raw';
        const choice = connectionChoice ?? live;
        const running = Boolean(view.activity);
        const selectedNative = hostMode ? hostNativeId(selection.ref) : null;
        const hostOptions = hostRows.map(r => {
            if (hostMode && selection.state !== 'ok' && r.id === selectedNative) return [live, `酒馆连接：${r.name}（${selection.state === 'changed' ? '设置已变化，待确认' : '不可用'}）`];
            return r.available ? [`host:${r.profileId}`, `酒馆连接：${r.name}`] : [`host-unavailable:${r.id}`, `酒馆连接：${r.name}（不可用）`, true];
        });
        if (hostMode && !hostOptions.some(([value]) => value === live)) hostOptions.unshift([live, `酒馆连接：${selection.name || selection.row?.name || '已删除的连接'}${selection.state === 'ok' ? '' : selection.state === 'loading' ? '（读取中）' : '（不可用）'}`]);
        const options = [['raw', '沿用酒馆连接'], ...hostOptions, ...(live === 'current' ? [['current', `单独接口 · ${view.connectionPersist?.pendingName ?? view.connection?.model ?? '未命名'}${view.connectionPersist?.state === 'failed' ? '（未保存）' : ''}`]] : []),
            ...profiles.map(p => [`profile:${p.name}`, `${p.name} · ${p.model}`]), ['new', '＋ 新建单独接口…']];
        const picker = selectField('当前连接', choice, options, value => {
            profileNameDraft = '';
            if (value === 'raw') { connectionChoice = null; call(() => controller.updateConnection({ mode: 'raw' }), '已改为沿用酒馆连接'); return; }
            if (value.startsWith('profile:')) { connectionChoice = null; call(() => controller.useConnectionProfile(value.slice(8))); return; }
            if (value.startsWith('host-unavailable:')) { render(); return; }
            if (value.startsWith('host:') && value !== live) {
                const target = hostRows.find(r => `host:${r.profileId}` === value);
                connectionChoice = null; call(() => controller.updateConnection({ mode: 'host-profile', profileId: value.slice(5) }), `已改为使用酒馆连接“${target?.name ?? ''}”`); return;
            }
            connectionChoice = value === live ? null : value; render();
        }, 'connection-choice');
        picker.input.disabled = busy || running; picker.input.setAttribute('aria-label', '当前连接');
        page.append(group(setting('当前连接', picker.input, { description: '用于扫描、选材与整理' })));
        if (host && !host.available && !(hostMode && selection.reason === host.reason)) page.append(h('p', 'dwm-muted', host.reason === 'not-loaded' ? '正在读取酒馆里保存的连接…'
            : hostProfileText(host.reason ?? 'unsupported-host')));
        const unusable = hostRows.filter(r => !r.available && r.id !== selectedNative);
        if (unusable.length) {
            const list = details(`有 ${unusable.length} 套酒馆连接无法使用`, 'host-unusable', 'dwm-disclosure dwm-inline-disclosure'), items = h('ul', 'dwm-change-list');
            for (const r of unusable) { const li = h('li', 'dwm-change'); li.append(h('strong', '', r.name || '未命名连接'), h('span', 'dwm-muted', `：${hostProfileText(r.reason ?? 'invalid-profile')}`)); items.append(li); }
            list.append(items); page.append(list);
        }
        if (running) page.append(h('p', 'dwm-muted', '任务正在运行，切换连接前请先停止或等它完成。'));
        page.append(group(toggle('流式响应', Boolean(view.settings?.auxiliaryStream), '对所有辅助连接生效；完整接收并校验后才提交结果。',
            value => call(() => controller.updateSettings({ auxiliaryStream: value })), running)));
        const persistence = view.connectionPersist;
        const status = h('div', 'dwm-group dwm-group-text');
        const using = hostMode ? `酒馆连接：${selection.row?.name ?? selection.before?.name ?? '已删除的连接'}${['ok', 'loading'].includes(selection.state) ? '' : '（已暂停）'}`
            : view.connectionMode === 'compatible' ? active?.name ?? persistence?.pendingName ?? view.connection?.model ?? '单独接口' : '沿用酒馆连接';
        status.append(h('p', '', `正在使用：${using}`),
            h('p', '', `保存：${persistence?.state === 'failed' ? '本机保存未完成' : '已保存到本机'}`),
            h('p', 'dwm-muted', `最近一次：${view.connectionLastRequest ? view.connectionLastRequest.ok ? '辅助任务完成' : '辅助任务未完成' : '尚无辅助任务记录'}`));
        if (persistence?.state === 'failed') {
            const failure = h('div', 'dwm-banner dwm-banner-warn');
            failure.append(h('p', '', `当前会话连接已切换；刷新或重开后使用：${persistence.lastSaved}。`));
            for (const issue of persistence.failures ?? []) failure.append(h('p', 'dwm-muted', `${issue.stage === 'profiles' ? '命名配置' : '当前连接'}：${({SecurityError:'网站存储禁止写入',QuotaExceededError:'本地存储空间不足',Error:'保存原因无法判断'})[issue.name] ?? '保存未完成'}`));
            failure.append(row(button('重试保存', () => call(() => controller.retryConnectionSave()), { disabled: running }),
                button('导出诊断', () => {
                    const api = doc.defaultView?.URL ?? globalThis.URL, BlobType = doc.defaultView?.Blob ?? globalThis.Blob;
                    if (connectionDownload) connectionDownload.api.revokeObjectURL(connectionDownload.url);
                    connectionDownload = { api, url: api.createObjectURL(new BlobType([JSON.stringify(controller.connectionDiagnostics(), null, 2)], {type:'application/json'})) };
                    render();
                }, { ghost: true })));
            if (connectionDownload) { const link = h('a', 'dwm-button', '下载诊断'); link.href = connectionDownload.url; link.download = '鱼忆-连接保存诊断.json'; failure.append(link); }
            status.append(failure);
        }
        page.append(status);
        if (choice === 'raw') {
            page.append(h('p', 'dwm-muted', host?.available ? '沿用酒馆当前连接，随正文一起切换。希望鱼忆固定使用另一套连接时，可在酒馆的连接管理中保存后在此选择，或选择“新建单独接口”。'
                : '沿用酒馆当前连接。需要独立配置时，选择“新建单独接口”。'));
            return;
        }
        if (choice.startsWith('host:')) { page.append(renderHostConnection(selection ?? { state: 'loading' }, running, host)); return; }
        const editingName = choice.startsWith('profile:') ? choice.slice(8) : '';
        const creating = choice === 'new';
        // Refill the form whenever the connection it shows changes, never while typing
        // or on a background refresh. The profile name tells apart two profiles
        // with the same address and model, so one's unsaved key never reaches the other.
        const draftKey = creating ? 'new' : JSON.stringify([live, view.connection?.endpoint, view.connection?.model, view.connection?.maxOutputTokens]);
        if (draftKey !== connectionDraftKey) {
            connectionDraftKey = draftKey;
            Object.assign(connectionDraft, creating ? { endpoint: '', model: '', apiKey: '', maxOutputTokens: '', headers: [] }
                : { endpoint: view.connection?.endpoint ?? '', model: view.connection?.model ?? '', apiKey: '', maxOutputTokens: view.connection?.maxOutputTokens ?? '',
                    headers: (view.connection?.headers ?? []).map(header => ({ name: header.name, value: '', saved: true })) });
        }
        const form = h('div', 'dwm-group dwm-form');
        if (creating || choice === 'current') form.append(field('配置名称', profileNameDraft, value => { profileNameDraft = value; }, { placeholder: '例如：DS 便宜档', key: 'profile-name', hint: creating ? '保存名称后可直接切换。' : '填写名称以保存为配置，留空仅应用当前连接。' }).wrap);
        form.append(field('接口地址', connectionDraft.endpoint, value => { connectionDraft.endpoint = value; }, { placeholder: 'https://…/v1', hint: '请求路径自动追加 /chat/completions。' }).wrap,
            field('密钥', connectionDraft.apiKey, value => { connectionDraft.apiKey = value; }, { type: 'password', hint: !creating && view.connection?.hasApiKey ? '当前连接已配置密钥；同地址留空时沿用，更换地址需重新填写。' : '仅保存在当前浏览器。' }).wrap);
        const listed = view.modelList?.endpoint === connectionDraft.endpoint.trim().replace(/\/$/, '') ? view.modelList.models : [];
        // A saved value is kept by name; a new header without a value is reported by the backend.
        const draftHeaders = () => connectionDraft.headers.filter(header => header.name.trim()).map(header => header.value ? { name: header.name.trim(), value: header.value } : header.saved ? { name: header.name.trim(), keep: true } : { name: header.name.trim(), value: '' });
        form.append(row(button('连接并获取模型', () => call(() => controller.fetchModels({ endpoint: connectionDraft.endpoint, apiKey: connectionDraft.apiKey, headers: draftHeaders() })),
            { ghost: true, key: 'fetch-models', disabled: running }),
            h('span', 'dwm-muted dwm-hint', '先填地址和密钥，再连接；只获取模型列表，不生成内容。')));
        const modelPicker = selectField('选择模型', listed.includes(connectionDraft.model) ? connectionDraft.model : '',
            [['', listed.length ? `已获取 ${listed.length} 个模型，请选择` : '连接后在这里选择模型'], ...listed.map(id => [id, id])],
            value => { if (value) { connectionDraft.model = value; render(); } }, 'model-list');
        modelPicker.input.disabled = !listed.length || busy || running;
        form.append(modelPicker.wrap);
        const model = field('模型 ID（也可手动填写）', connectionDraft.model, value => { connectionDraft.model = value; },
            { key: 'model-name', hint: '下拉选择后自动填入；接口不提供列表或模型未列出时，可直接手动填写。选好后保存才生效。' });
        // Keep the dropdown in sync when a model ID is entered manually.
        model.input.addEventListener('input', () => { modelPicker.input.value = listed.includes(connectionDraft.model) ? connectionDraft.model : ''; });
        form.append(model.wrap);
        form.append(field('输出上限（可留空）', connectionDraft.maxOutputTokens, value => { connectionDraft.maxOutputTokens = value; }, { type: 'number', placeholder: '留空 = 服务商默认', hint: '思考型模型被截断时可以调大，比如 32768。更大的额度可能更贵。' }).wrap);
        const headerBox = details(`自定义请求头${connectionDraft.headers?.length ? `（${connectionDraft.headers.length}）` : ''}`, 'connection-headers', 'dwm-disclosure dwm-inline-disclosure');
        headerBox.append(h('p', 'dwm-muted', '部分渠道（例如 opencode）要求额外的请求头。请求头和密钥一样只保存在这个浏览器，不进存档、问题报告和收发记录。已保存的值不会显示，留空即沿用。'));
        (connectionDraft.headers ??= []).forEach((header, index) => {
            const line = h('div', 'dwm-header-row');
            const name = field('名称', header.name, value => { header.name = value; }, { key: `header-name-${index}`, placeholder: '例如 X-Api-Key' });
            const value = field('值', header.value, value => { header.value = value; }, { type: 'password', key: `header-value-${index}`, placeholder: header.saved ? '已保存，留空沿用' : '' });
            line.append(name.wrap, value.wrap, button('移除', () => { connectionDraft.headers.splice(index, 1); render(); }, { ghost: true, navigation: true, key: `header-remove-${index}` }));
            headerBox.append(line);
        });
        headerBox.append(button('添加请求头', () => { connectionDraft.headers.push({ name: '', value: '', saved: false }); headerBox.open = true; expanded.add('connection-headers'); pendingFocusKey = `header-name-${connectionDraft.headers.length - 1}`; render(); },
            { ghost: true, navigation: true, key: 'header-add', disabled: connectionDraft.headers.length >= 20 }));
        form.append(headerBox);
        const savedHeaders = JSON.stringify((view.connection?.headers ?? []).map(header => header.name));
        const dirty = h('span', 'dwm-muted');
        const updateDirty = () => {
            const changed = connectionDraft.apiKey || connectionDraft.endpoint !== (view.connection?.endpoint ?? '') || connectionDraft.model !== (view.connection?.model ?? '')
                || String(connectionDraft.maxOutputTokens ?? '') !== String(view.connection?.maxOutputTokens ?? '')
                || connectionDraft.headers.some(header => header.value) || JSON.stringify(connectionDraft.headers.map(header => header.name)) !== savedHeaders;
            dirty.textContent = changed ? '有未保存的修改' : '';
        };
        form.addEventListener('input', updateDirty); updateDirty(); form.append(dirty);
        const actions = h('div', 'dwm-row dwm-form-actions');
        if (editingName) actions.append(button('删除这套', () => {
            if (doc.defaultView?.confirm && !doc.defaultView.confirm(`删除配置「${editingName}」？当前生效的连接不受影响，密钥需重新填写才能再用。`)) return;
            call(() => controller.deleteConnectionProfile(editingName));
        }, { danger: true, ghost: true, key: `profile-delete-${editingName}` }));
        actions.append(button(creating ? '保存并使用' : '应用连接', () => call(async () => {
            const name = (editingName || profileNameDraft).trim();
            const headers = draftHeaders();
            await controller.updateConnection({ mode: 'compatible', endpoint: connectionDraft.endpoint.trim(), model: connectionDraft.model.trim(), apiKey: connectionDraft.apiKey, maxOutputTokens: connectionDraft.maxOutputTokens, headers });
            for (const header of connectionDraft.headers) header.value = '';
            connectionChoice = null; profileNameDraft = name;
            if (name) await controller.saveConnectionProfile(name);
            connectionDraft.apiKey = ''; connectionChoice = null; profileNameDraft = '';
            return { executed: true, message: controller.view().connectionPersist?.state === 'failed' ? '当前会话连接已应用，本机保存未完成' : name ? `已保存并使用「${name}」` : '连接已应用；下一次辅助任务将使用此连接' };
        }), { primary: true, disabled: running }));
        form.append(actions); page.append(form);
        page.append(h('p', 'dwm-muted dwm-hint', '连接和密钥只存在这个浏览器，不进存档、不进问题报告。点“应用”不代表已经测通。'));
    }
    function renderMvuState(parent, state = {}) {
        parent.append(h('p', 'dwm-muted', state.reason || state.status || (state.available ? '已检测到可用接口' : '尚未检测到可用 MVU 信息')));
        if (state.messageId !== undefined && state.messageId !== null) parent.append(h('p', 'dwm-muted', `来源楼层 ${state.messageId} · 回复 ${state.swipeId ?? '—'}`));
        if (state.fields?.length) {
            const list = h('dl', 'dwm-variable-list');
            for (const item of state.fields) { list.append(h('dt', '', item.label || item.path), h('dd', '', display(item.value))); }
            parent.append(list);
        }
    }
    function renderMvu(view) {
        const current = view.settings ?? {}, state = view.mvu ?? {};
        const wrap = h('div', 'dwm-setting dwm-setting-stack');
        const line = toggle('MVU 变量', Boolean(current.mvuEnabled), '读取卡里的几个变量帮助挑资料，只读不改', value => call(() => controller.updateSettings({ mvuEnabled: value })));
        wrap.append(line);
        const fieldsPanel = details('选择读取的字段', 'mvu-fields');
        renderMvuState(fieldsPanel, state);
        fieldsPanel.append(h('p', 'dwm-muted', `路径从 stat_data 内部开始，用点号分隔，最多 16 个。保存后绑定到当前世界书「${view.sourceBook || '尚未选择'}」。`));
        const fields = mvuDraft ?? (current.mvuFields ?? []).map(item => ({ ...item }));
        const rows = h('div', 'dwm-mvu-fields');
        fields.forEach((item, index) => {
            const fieldRow = h('div', 'dwm-mvu-field');
            fieldRow.append(field(`字段 ${index + 1} · 含义`, item.label, value => { mvuDraft = fields; item.label = value; }, { key: `mvu-label-${index}`, placeholder: '例如：当前地点' }).wrap,
                field(`字段 ${index + 1} · 路径`, item.path, value => { mvuDraft = fields; item.path = value; }, { key: `mvu-path-${index}`, placeholder: '世界.当前地点' }).wrap,
                button('移除', () => { mvuDraft = fields.filter((_, i) => i !== index); render(); }, { navigation: true, ghost: true, key: `mvu-remove-${index}` })); rows.append(fieldRow);
        }); fieldsPanel.append(rows);
        fieldsPanel.append(row(button('添加字段', () => { mvuDraft = [...fields, { label: '', path: '' }]; render(); }, { navigation: true, ghost: true, disabled: fields.length >= 16 }), button('保存字段', () => call(async () => {
            await controller.updateSettings({ mvuFields: fields.map(item => ({ label: item.label.trim(), path: item.path.trim() })) }); mvuDraft = null;
        })), typeof controller.refreshMvu === 'function' ? button('重新读取', () => call(() => controller.refreshMvu(), '已重新检查 MVU 信息'), { ghost: true }) : null));
        wrap.append(fieldsPanel); return wrap;
    }
    function worldbookTool(view) {
        const wrap = h('div', 'dwm-setting dwm-setting-stack');
        const box = details('世界书检查', 'worldbook-check'); renderWorldbookCheck(box, view); wrap.append(box); return wrap;
    }
    function ruleTool() {
        const wrap = h('div', 'dwm-setting dwm-setting-stack');
        const parent = details('作者规则工具', 'author-tools');
        parent.append(h('p', 'dwm-muted', '给卡作者用：生成后复制到角色主世界书里标题为 [DWM Rules] 的条目。本工具不会改写原书。'));
        parent.append(field('自然语言要求', ruleNL, value => { ruleNL = value; }, { area: true, key: 'rule-nl' }).wrap,
            field('规则脚本', ruleScript, value => { ruleScript = value; }, { area: true, key: 'rule-script', placeholder: 'when title contains "变量" => lock;' }).wrap);
        const form = h('div', 'dwm-rule-form');
        form.append(selectField('匹配字段', ruleMatch.field, [['title', '条目名称'], ['id', '条目身份'], ['kind', '条目类型'], ['constant', '是否蓝灯'], ['sourceUID', '原书条目编号']], value => { ruleMatch.field = value; }).wrap,
            selectField('条件', ruleMatch.op, [['contains', '包含'], ['==', '等于'], ['!=', '不等于']], value => { ruleMatch.op = value; }).wrap,
            field('匹配值', ruleMatch.value, value => { ruleMatch.value = value; }, { key: 'rule-value' }).wrap,
            selectField('执行动作', ruleMatch.action, [['lock', '锁定维护'], ['maxChars', '限制长度'], ['always', '始终选入'], ['trigger', '关键词出现时必发'], ['gate', '关键词出现才可选']], value => { ruleMatch.action = value; render(); }).wrap);
        if (ruleMatch.action === 'maxChars') form.append(field('长度上限', ruleMatch.limit, value => { ruleMatch.limit = value; }, { type: 'number', key: 'rule-limit' }).wrap);
        parent.append(form, button('加入脚本', () => {
            try {
                if (ruleMatch.field === 'constant' && !['true', 'false'].includes(ruleMatch.value)) throw new Error('是否蓝灯请填写 true 或 false');
                const value = ruleMatch.field === 'constant' ? ruleMatch.value === 'true' : ruleMatch.value;
                ruleScript = [ruleScript.trim(), formToScript({ field: ruleMatch.field, operator: ruleMatch.op, value, action: ruleMatch.action, maxChars: Number(ruleMatch.limit) })].filter(Boolean).join('\n');
                localError = ''; notice = '已加入规则'; render();
            } catch (error) { localError = error.message; render(); }
        }, { ghost: true }));
        parent.append(row(button('校验并生成条目', () => {
            try { compileRules(ruleScript); ruleOutput = buildRuleDocument({ naturalLanguage: ruleNL, script: ruleScript }); localError = ''; notice = '规则格式有效'; render(); }
            catch (error) { localError = error.message; render(); }
        }), button('复制规则条目', () => call(async () => {
            compileRules(ruleScript);
            ruleOutput = buildRuleDocument({ naturalLanguage: ruleNL, script: ruleScript });
            if (!doc.defaultView?.navigator?.clipboard?.writeText) throw new Error('当前环境不能自动复制，请从下方手动复制。');
            await doc.defaultView.navigator.clipboard.writeText(ruleOutput);
        }, '规则已复制'), { ghost: true })));
        if (ruleOutput) { const output = field('生成的世界书规则条目', ruleOutput, () => {}, { area: true, key: 'rule-output' }); output.input.readOnly = true; parent.append(output.wrap); }
        wrap.append(parent); return wrap;
    }

    const onCompositionStart = () => { composing = true; };
    const onCompositionEnd = () => { composing = false; if (queuedRender) { queuedRender = false; render(); } };
    const onKeydown = event => {
        if (event.key !== 'Escape' || !(tierMenu || moreMenu || dialog)) return;
        event.preventDefault(); event.stopPropagation(); tierMenu = null; moreMenu = false; dialog = null; transferDraft = null; render();
    };
    container.addEventListener('compositionstart', onCompositionStart);
    container.addEventListener('compositionend', onCompositionEnd);
    container.addEventListener('keydown', onKeydown);
    const unsubscribe = controller.subscribe?.(() => render(), {signalOnly:true}) ?? (() => {});
    render();
    return { render, destroy() {
        if (destroyed) return;
        destroyed = true; clearTimeout(chatEstimateTimer); if (connectionDownload) connectionDownload.api.revokeObjectURL(connectionDownload.url); clearTransferDownload(); clearLazyDownload(); unsubscribe(); traceViewer.destroy(); promptPreview.destroy(); activityIndicator.destroy();
        container.removeEventListener('compositionstart', onCompositionStart); container.removeEventListener('compositionend', onCompositionEnd); container.removeEventListener('keydown', onKeydown);
        container.replaceChildren(); statusSlot?.replaceChildren(); if (titleSlot) titleSlot.textContent = '';
    } };
}
