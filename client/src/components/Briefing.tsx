import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import {
  canOpen, chargeLabel, dailyOverview, matchingTasks, sectionOf, sections, taskSection, usd,
  type BriefBoard, type BriefMember, type BriefSettings, type BriefTarget, type BriefTask, type Charge, type Filter, type useBriefing,
} from '../briefing';
import { useI18n } from '../i18n';
import { BriefProvider } from './BriefProvider';
import { TaskActions } from './TaskActions';
import {
  errorLabel, initialDraft, providerBody, sameEndpoint, validateDraft, type ProviderErrorCode,
} from '../briefProvider';
import '../briefing.css';

type Controller = ReturnType<typeof useBriefing>;
type Props = {
  briefing: Controller;
  onSelect: (member: BriefMember) => void;
  onClose?: () => void;
};
type Localize = (zh: string, en: string) => string;

function useLabels() {
  const { language } = useI18n();
  const l: Localize = (zh, en) => language === 'zh' ? zh : en;
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';
  const stamp = (ms: number) => new Date(ms).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return { l, locale, stamp, language };
}

function targetStatus(target: BriefTarget, l: Localize) {
  return {
    online: l('在线', 'Online'), offline: l('离线', 'Offline'),
    pending: l('正在读取', 'Loading'), unavailable: l('暂不可用', 'Unavailable'),
  }[target.status];
}

function stateLabel(task: BriefTask | BriefMember, l: Localize) {
  if (task.status === 'archived') return l('已归档', 'Archived');
  if (task.status === 'offline') return l('离线', 'Offline');
  const section = sectionOf(task);
  if (section === 'attention') return task.reason === 'error' ? l('异常', 'Error') : l('等待决策', 'Decision');
  if (section === 'done') return l('本轮完成', 'Turn done');
  return {
    waiting: l('等待输入', 'Waiting'), idle: l('空闲', 'Idle'),
    running: l('运行中', 'Running'), background: l('后台工作', 'Background'),
    settling: l('确认结束', 'Settling'), unknown: l('未知', 'Unknown'),
  }[task.state];
}

export function projectLabel(task: BriefTask, l: Localize) {
  switch (taskSection(task)) {
    case 'review': return l('等待验收', 'Ready for review');
    case 'paused': return l('已搁置', 'On hold');
    case 'done': return l('已完成', 'Completed');
    case 'active': return task.state === 'idle' ? l('待继续', 'To continue') : stateLabel(task, l);
    default: return stateLabel(task, l);
  }
}

export function summaryLabel(task: BriefTask | BriefMember, l: Localize) {
  return {
    ready: '', off: l('摘要未开启', 'Summaries off'), unsupported: l('仅显示状态', 'Status only'),
    waiting: l('等待本轮结束或转入后台', 'Waiting for turn completion or background work'),
    pending: l('等待摘要', 'Summary pending'), limited: l('已达调用上限', 'Call limit reached'),
    failed: l('摘要生成失败', 'Summary failed'), offline: l('更新已暂停', 'Updates paused'),
    archived: l('仅保留历史', 'History only'), unavailable: l('对话不可用，可尝试安装 / 更新接入', 'No conversation · Try Install / Update'),
  }[task.status];
}

function basis(charge: Charge, l: Localize) {
  return {
    reported: l('服务商返回', 'Provider reported'), custom: l('自定义单价估算', 'Custom estimate'),
    official: l('内置单价估算', 'Built-in estimate'), unknown: l('缺少单价或用量', 'Missing rates or usage'),
  }[charge.basis];
}

function Fee({ charge }: { charge: Charge }) {
  const { l, language } = useLabels();
  return <span className="brief-cost" title={charge.model + ' · ' + basis(charge, l)}>{chargeLabel(charge, language)}</span>;
}

function BillingPanel({ board, briefing }: { board: BriefBoard; briefing: Controller }) {
  const { l, stamp, locale } = useLabels();
  const { total, calls, unknown, entries, resetAt } = board.billing;
  const tokens = (n: number | null) => n == null ? '—' : n.toLocaleString(locale);
  const allUnknown = calls > 0 && calls === unknown;
  return <details id="brief-billing">
    <summary>
      <span>{l('累计费用', 'Running cost')}</span>
      <strong>{allUnknown ? '—' : usd(total)}</strong>
      <span>{calls} {l('次调用', 'calls')}</span>
      {!!unknown && <span className="brief-warning">{unknown} {l('次费用未知', 'unpriced')}</span>}
      <span className="brief-bill-link">{l('费用明细', 'Call details')}</span>
    </summary>
    <div className="brief-ledger">
      <div className="brief-ledger-head">
        <p>{resetAt && <>{l('上次重置', 'Last reset')} {stamp(resetAt)} · </>}
          {l('美元合计含估算费用，不含未知金额。缓存输入已计入输入总数。', 'USD total includes estimates and excludes unpriced calls. Input includes cached tokens.')}
          {calls > entries.length && ' ' + l('仅列出最近 ' + entries.length + ' 次调用。', 'Showing the latest ' + entries.length + ' calls.')}
        </p>
        <button id="brief-reset-billing" className="danger" disabled={briefing.busy || briefing.error || !calls}
          onClick={() => {
            if (window.confirm(l('重置本机累计费用并清空计费明细？项目进展和每日、每月调用额度保持不变。此操作不会更改服务商账单。',
              'Reset local cost totals and delete billing details? Project progress, daily and monthly limits and your provider bill will be unchanged.')))
              void briefing.request({ path: 'billing/reset', body: {} });
          }}>{l('重置计费', 'Reset billing')}</button>
      </div>
      {entries.length > 0 && <div className="brief-ledger-scroll" tabIndex={0} role="region" aria-label={l('费用明细', 'Call details')}>
        <table>
          <thead><tr>
            <th>{l('时间', 'Time')}</th><th>{l('项目与模型', 'Project and model')}</th>
            <th>{l('输入', 'Input')}</th><th>{l('其中缓存', 'Cached')}</th>
            <th>{l('输出', 'Output')}</th><th>{l('费用', 'Cost')}</th>
          </tr></thead>
          <tbody>{entries.map(entry => <tr key={entry.id} className="brief-charge">
            <td><time>{stamp(entry.at)}</time></td>
            <td>{entry.kind === 'test' ? l('测试连接', 'Connection test') : entry.projectName || l('项目简报', 'Project summary')}<small>{entry.model}</small></td>
            <td>{tokens(entry.input)}</td><td>{tokens(entry.cached)}</td><td>{tokens(entry.output)}</td>
            <td><Fee charge={entry} /><small>{basis(entry, l)}</small></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </div>
  </details>;
}

// A poll can move a card from suggestions to review or attention mid-keystroke.
// Keep only unsaved edits, in this dashboard's memory, keyed by project identity.
type NoteDraft = { text: string; original: string };
const NoteDrafts = createContext<Map<string, NoteDraft> | null>(null);

export function ProjectNote({ task, briefing }: { task: BriefTask; briefing: Controller }) {
  const { l } = useLabels();
  const drafts = useContext(NoteDrafts);
  const [localEdit, updateEdit] = useState(() => drafts?.get(task.id));
  const edit = drafts ? drafts.get(task.id) : localEdit;
  const setEdit = (next?: NoteDraft) => {
    if (next) drafts?.set(task.id, next);
    else if (drafts?.get(task.id) === edit) drafts?.delete(task.id);
    updateEdit(next);
  };
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const cancel = useRef(false);
  const latest = task.note;
  const conflict = edit && latest !== edit.original && latest !== edit.text.trim();
  const canSend = briefing.board?.settings.enabled && briefing.board.settings.targetIds.includes(task.targetId);
  const hint = canSend
    ? l('保存后将用于此项目的模型摘要。回车保存，Esc 取消。', 'Used for this project’s model summaries. Enter to save, Esc to cancel.')
    : l('回车保存，Esc 取消。启用此目标的摘要后，任务说明将发送给模型。', 'Enter to save, Esc to cancel. Sent to the model if summaries are enabled for this target.');
  const save = async () => {
    if (!edit || saving || conflict) return;
    const note = edit.text.trim();
    if (note === latest) { setEdit(undefined); setFailed(false); return; }
    setSaving(true);
    const ok = await briefing.request({ path: 'note', body: {id: task.id, note, expectedNote: edit.original} });
    setSaving(false);
    if (ok) setEdit(undefined);
    setFailed(!ok);
    if (!ok) void briefing.request();
  };
  return <div className="brief-editor">
    <label>
      <span title={l('点击编辑任务', 'Click to edit task')}>{l('任务', 'Task')}
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="m15 5 4 4M3 21l5-1L21 7l-4-4L4 16Z" />
        </svg>
      </span>
      <input className="brief-note" type="text" autoComplete="off" value={edit?.text ?? latest}
        maxLength={320} readOnly={saving} aria-label={l('当前任务', 'Current task') + ' · ' + task.projectName}
        title={latest ? latest + '\n' + hint : hint} placeholder={l('用一句话写下当前任务…', 'Describe the current task in one sentence…')}
        onChange={event => {
          const text = Array.from(event.target.value).slice(0,160).join('');
          setEdit({ text, original: edit?.original ?? latest });
          setFailed(false);
        }}
        onFocus={() => { cancel.current = false; }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') { cancel.current = true; setEdit(undefined); setFailed(false); }
          else if (event.key !== 'Enter') return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        onBlur={() => { if (!cancel.current) void save(); }} />
    </label>
    {saving && <small>{l('保存中…', 'Saving…')}</small>}
    {edit && !saving && !conflict && !failed && <small>{hint}</small>}
    {conflict && <span className="brief-warning" role="alert">
      {l('其他窗口已更新任务。', 'Task changed in another window.')}
      <button onClick={() => { setEdit(undefined); setFailed(false); }}>{l('加载最新内容', 'Load latest')}</button>
    </span>}
    {failed && !conflict && <span className="brief-warning" role="alert">
      {l('任务未保存。', 'Task not saved.')}<button disabled={briefing.busy} onClick={() => void save()}>{l('重试', 'Retry')}</button>
    </span>}
  </div>;
}

type Display = 'focus' | 'queue' | 'overview';

function TaskRow({ task, target, briefing, onSelect, display }: Props & {
  task: BriefTask; target?: BriefTarget; display: Display;
}) {
  const { l, stamp } = useLabels();
  const [expanded, setExpanded] = useState(false);
  const [current, ...past] = task.history;
  const group = taskSection(task);
  const archived = task.status === 'archived' || task.status === 'offline';
  const tone = task.reason === 'error' && group !== 'history' ? 'error' : group;
  const eligible = task.members.filter(member => canOpen(member, target));
  const urgent = group === 'attention' ? eligible.filter(m => sectionOf(m) === 'attention') : [];
  const direct = urgent.length === 1 ? urgent[0] : eligible.length === 1 && group !== 'attention' ? eligible[0] : undefined;
  const pinLabel = task.pinned ? l('取消置顶', 'Unpin') : l('置顶', 'Pin');
  const sessions = new Set(task.members.map(m => m.session)).size;
  const label = summaryLabel(task, l);
  const origin = { folder:l('左栏文件夹','Sidebar folder'), directory:l('工作目录','Working directory'),
    session:l('会话','Session') }[task.projectKind];
  return <article className="brief-item" data-expanded={expanded} data-display={display} data-tone={tone}
    data-focused={!!task.focused} data-project={task.id}>
    <div className="brief-row">
      <div className="brief-project-head">
        <button className="brief-expand" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}
          title={l('查看会话与历史', 'View sessions and history')}>
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <strong title={origin}>{task.projectName}</strong>
          <span className="brief-source">{target?.label ?? task.targetId}
            {!!sessions && ' · ' + sessions + l(' 个会话', sessions === 1 ? ' session' : ' sessions')}
          </span>
        </button>
        <span className="brief-state" data-tone={tone}>{projectLabel(task, l)}</span>
        {display === 'overview' && (!archived || task.pinned) && <button className="brief-pin" title={pinLabel} aria-label={pinLabel + ' ' + task.projectName}
          aria-pressed={task.pinned} disabled={briefing.busy || briefing.error}
          onClick={() => void briefing.request({ path: 'pin', body: { id: task.id, pinned: !task.pinned } })}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke="currentColor"
            strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" fill={task.pinned ? 'currentColor' : 'none'}>
            <path d="M16 3l5 5-3 1-4 5v4l-8-8h4l5-4zM10 14l-7 7" />
          </svg>
        </button>}
      </div>
      {archived || !task.members.length ? task.note && <div className="brief-archive-note">{task.note}</div>
        : <ProjectNote task={task} briefing={briefing} />}
      <div className="brief-progress">
        <span>{l('进展', 'Progress')}</span>
        <p>{current?.digest.progress || label || l('暂无进展', 'No progress yet')}
          {current && label && !archived && <small className={task.status === 'failed' ? 'brief-error' : ''}>{label}</small>}
        </p>
      </div>
      <div className="brief-task-footer">
        <div className="brief-meta">
          {current && <time className="brief-stamp" title={l('最近摘要', 'Latest summary')}
            dateTime={new Date(current.at).toISOString()}>{stamp(current.at)}</time>}
          {current?.charge && display === 'overview' && <Fee charge={current.charge} />}
        </div>
        {!archived && task.members.length > 0 && (direct
          ? <button className="brief-jump" disabled={briefing.error} title={direct.session}
              onClick={() => onSelect(direct)}>{l('进入会话', 'Open session')} ↗</button>
          : <button className="brief-jump" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
              {expanded ? l('收起会话', 'Hide sessions') : l('查看会话', 'Sessions')}</button>)}
        <TaskActions task={task} briefing={briefing} compact={display === 'queue'} />
      </div>
    </div>
    {expanded && <div className="brief-details">
      {task.members.map(member => {
        const open = !briefing.error && canOpen(member,target);
        const descriptor = [member.session, member.agentKind, [member.window, member.pane].filter(Boolean).join(' · '),
          member.activePane === false && l('非活动窗格', 'Inactive pane')].filter(Boolean).join(' / ');
        return <div key={member.id} className="brief-member">
          <span className="brief-state" data-tone={member.reason === 'error' ? 'error' : sectionOf(member)}>{stateLabel(member,l)}</span>
          <span>{descriptor}</span>
          <span className="brief-member-status">{summaryLabel(member,l)}</span>
          <button className="brief-open" disabled={!open} onClick={() => onSelect(member)}
            title={open ? descriptor : l('会话当前不可打开', 'Session unavailable')}>
            {l('打开', 'Open')} <span aria-hidden="true">↗</span>
          </button>
        </div>;
      })}
      {past.length > 0 && <details className="brief-timeline">
        <summary>{l('进展历史', 'Previous summaries')} · {past.length}</summary>
        {past.map(({ at, digest, charge }) => <div key={at}>
          <time>{stamp(at)}</time>{charge && <Fee charge={charge} />}<p>{digest.progress}</p>
        </div>)}
      </details>}
      {current && <button className="brief-clear danger" disabled={briefing.busy || briefing.error} onClick={() => {
        if (window.confirm(l('删除此项目保存在本机的摘要与进展历史？', 'Delete all local summaries and history for this project?')))
          void briefing.request({ path: 'history', body: { id: task.id } });
      }}>{l('删除本地摘要', 'Delete local summaries')}</button>}
    </div>}
  </article>;
}

function Preferences({ board, briefing, close }: { board: BriefBoard; briefing: Controller; close: () => void }) {
  const { l, language } = useLabels();
  const [draft, setDraft] = useState<BriefSettings>(board.settings);
  // Keep edits bound to the provider the user saw, even when a poll observes
  // a settings change from another tab while this form is open.
  const [saved] = useState(board.provider);
  const [provider, setProvider] = useState(() => initialDraft(saved));
  const [probing, setProbing] = useState(false);
  const [saveError, setSaveError] = useState<ProviderErrorCode>();
  const { usage } = board;
  const targets = board.targets.filter(t => t.kind !== 'winlocal');
  const ids = draft.targetIds.filter(id => targets.some(t => t.id === id));
  const needsTarget = draft.enabled && !ids.length;
  const changed = board.provider.revision !== saved.revision;
  const issue = changed ? 'changed' : validateDraft(provider, saved, draft.enabled ? 'test' : 'disabled');
  const warning = saveError ?? issue;
  const incomplete = needsTarget || !!issue || probing;
  const busy = briefing.busy || briefing.error;
  return <form className="brief-form" autoComplete="off" onChange={() => setSaveError(undefined)} onSubmit={async event => {
    event.preventDefault();
    if (busy || incomplete) return;
    if (await briefing.request({ path: 'settings', body: { ...draft, targetIds: ids, provider: providerBody(provider) },
      onFailure: setSaveError })) close();
  }}>
    <h3>{l('简报设置', 'Briefing settings')}</h3>
    <BriefProvider saved={saved} draft={provider} disabled={busy || changed} setProbing={setProbing}
      onTest={() => void briefing.request()}
      edit={next => {
        if ((next.clearKey || !sameEndpoint(provider, next)) && draft.enabled) {
          setDraft({ ...draft, enabled: false });
        }
        setProvider(next);
      }} />
    {warning && <p className="brief-error" role="alert">{errorLabel(warning, language)}</p>}
    <label className="brief-toggle">
      <input type="checkbox" checked={draft.enabled} disabled={busy || changed}
        onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
      {l('自动生成 AI 摘要', 'Generate AI summaries automatically')}
    </label>
    <p>{l('仅在确认本轮结束或转入后台时更新。持续运行和后台工作不会重复生成摘要，决策与异常只提醒。',
      'Summaries run when a turn finishes or moves into the background. Ongoing work, decisions and errors do not trigger a summary.')}</p>
    <p>{l('启用后，所选目标按左栏文件夹合并会话，未分组的按工作目录合并。模型会收到项目任务说明、上次进展和各会话近期及新增的 Codex、Claude Code 对话片段，可能产生费用。tmuxes 仅保存摘要和任务说明，不保存原始对话。模型无法控制终端。',
      'On selected targets, sessions are grouped by sidebar folder or, if ungrouped, working directory. The model receives your task note, previous progress and recent and new Codex or Claude Code excerpts from those sessions. Provider charges may apply. tmuxes retains summaries and task notes locally, excluding raw conversations. The model cannot control terminals.')}</p>
    <fieldset>
      <legend>{l('允许发送对话的目标', 'Targets allowed to share excerpts')}</legend>
      <div className="brief-choices">
        {targets.map(target => <label key={target.id}>
          <input type="checkbox" checked={ids.includes(target.id)} onChange={e => setDraft({ ...draft, targetIds: e.target.checked
            ? [...ids, target.id] : ids.filter(id => id !== target.id) })} />
          <span>{target.label}</span><small>{target.kind} · {targetStatus(target, l)}</small>
        </label>)}
      </div>
      {needsTarget && <p className="brief-warning">{l('请至少选择一个目标。', 'Select at least one target.')}</p>}
      <p>{l('目标离线时暂停更新。普通终端只在左栏显示。', 'Offline targets pause updates. Ordinary terminals stay in the sidebar.')}</p>
    </fieldset>
    <div className="brief-budgets">
      <label>{l('摘要语言', 'Language')}
        <select value={draft.language} onChange={e => setDraft({ ...draft, language: e.target.value === 'en' ? 'en' : 'zh' })}>
          <option value="zh">中文</option><option value="en">English</option>
        </select>
      </label>
      {(['dailyLimit', 'monthlyLimit'] as const).map(key => {
        const day = key === 'dailyLimit';
        return <label key={key}>{day ? l('每日调用上限', 'Daily call limit') : l('每月调用上限', 'Monthly call limit')}
          <input type="number" required min="1" max={day ? 5000 : 100000} step="1"
            value={draft[key] || ''} onChange={e => setDraft({ ...draft, [key]: Number(e.target.value) })} />
          <small>{l('已用', 'Used')} {day ? usage.today : usage.month}</small>
        </label>;
      })}
    </div>
    <div className="brief-controls">
      <button type="button" className="danger" disabled={busy || !board.tasks.some(t => t.history.length)} onClick={() => {
        if (window.confirm(l('永久删除所有任务的本地摘要与进展历史？如需停止生成新摘要，请同时关闭 AI 摘要并保存。',
          'Permanently delete all local summaries and progress history? To stop future summaries, also turn off AI and save.')))
          void briefing.request({ path: 'history', body: {} });
      }}>{l('清空全部摘要', 'Clear all summaries')}</button>
      <button type="button" disabled={briefing.busy} onClick={close}>{l('取消', 'Cancel')}</button>
      <button type="submit" className="primary" disabled={busy || incomplete}>{l('保存', 'Save')}</button>
    </div>
  </form>;
}

type WorkbenchProps = Props & ReturnType<typeof matchingTasks> & {
  board: BriefBoard;
  targets: Map<string, BriefTarget>;
  browse: (filter?: Filter) => void;
};

function Workbench({ briefing, board, rows, counts, targets, onSelect, browse }: WorkbenchProps) {
  const { l } = useLabels();
  // Hold the user's focus list steady as updates arrive. Urgent and review
  // states stay visible on a focused project instead of making a second card.
  const focused = rows.filter(task => task.focused)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.projectName.localeCompare(b.projectName) || a.id.localeCompare(b.id));
  const others = rows.filter(task => !task.focused);
  const waiting = others.filter(task => taskSection(task) === 'attention');
  const reviews = others.filter(task => taskSection(task) === 'review');
  const active = others.filter(task => taskSection(task) === 'active');
  const pending = board.targets.some(t => t.status === 'pending');
  const cards = (tasks: BriefTask[], display: Display) => tasks.map(task =>
    <TaskRow key={task.id} task={task} briefing={briefing} onSelect={onSelect}
      target={targets.get(task.targetId)} display={display} />);
  const empty = !focused.length && !active.length && !waiting.length && !reviews.length;
  if (empty) return <div className="desk-start">
    <h3>{pending ? l('正在读取项目…', 'Loading projects…')
      : counts.all ? l('当前没有进行中的任务', 'Nothing in progress')
        : l('还没有检测到 Agent 工作', 'No agent activity yet')}</h3>
    {!pending && <>
      <p>{counts.all
        ? l('在全局总览里恢复已搁置的任务，或从会话启动新工作。', 'Resume a project in All projects or start a new task in a session.')
        : l('打开一个会话，给已接入的 Agent 发一条任务。项目出现后，点星标即可关注。', 'Open a session and give a connected agent a task. Star the project when it appears.')}</p>
      <div>
        <button className="primary" onClick={briefing.showSessions}>{l('查看会话', 'Show sessions')}</button>
        {!!(counts.all || counts.history) && <button onClick={() => browse(counts.all ? 'all' : 'history')}>
          {counts.all ? l('查看全部项目', 'All projects') : l('历史项目', 'Archived projects')}
        </button>}
      </div>
    </>}
  </div>;

  return <div className="brief-desk">
    <section id="brief-focus" aria-labelledby="brief-focus-title">
      <div className="desk-section-head">
        <h3 id="brief-focus-title">{l('当前关注', 'My focus')}</h3>
        <span>{focused.length} / 3</span>
        <button className="desk-link" onClick={() => browse()}>
          {focused.length ? l('调整关注', 'Manage focus') : l('从全部项目中选择', 'Choose projects')} →
        </button>
      </div>
      {focused.length > 0
        ? <div className="brief-projects">{cards(focused, 'focus')}</div>
        : <div className="desk-intro">
          <h4>{l('今天最想推进哪件事？', 'What will you work on today?')}</h4>
          <p>{l('点击项目的星标，选出 1–3 个当前关注的项目。', 'Star up to three projects to keep them here.')}</p>
        </div>}
      {!focused.length && active.length > 0 && <section id="brief-suggestions">
        <div className="desk-section-head">
          <h3>{l('自主推进', 'In progress')}</h3><span>{active.length}</span>
          {active.length > 3 && <button className="desk-link" onClick={() => browse('active')}>{l('查看全部', 'View all')} →</button>}
        </div>
        <div className="brief-projects">{cards(active.slice(0,3), 'focus')}</div>
      </section>}
      {focused.length > 0 && active.length > 0 && !briefing.focusMode && <button className="desk-rest"
        onClick={() => browse('active')}>{l('另有 ' + active.length + ' 个项目自主推进', active.length + ' more in progress')} →</button>}
    </section>
    <div className="desk-queue">
      <section id="brief-attention" aria-labelledby="brief-urgent-title">
        <div className="desk-section-head">
          <h3 id="brief-urgent-title">{l('需要处理', 'Needs attention')}</h3>
          <span>{waiting.length}</span>
        </div>
        {waiting.length ? <div className="brief-projects">{cards(waiting, 'queue')}</div>
          : <p className="desk-quiet">{l('其他项目暂无异常或待决策事项。', 'No other errors or decisions.')}</p>}
      </section>
      <section id="brief-review" aria-labelledby="brief-review-title">
        <div className="desk-section-head">
          <h3 id="brief-review-title">{l('等待验收', 'Ready for review')}</h3>
          {!briefing.focusMode && <span>{reviews.length}</span>}
        </div>
        {briefing.focusMode
          ? <div className="desk-quiet">
            {briefing.deferred > 0
              ? l('已静默收取 ' + briefing.deferred + ' 条完成提醒。',
                briefing.deferred === 1 ? '1 completion notification held.' : briefing.deferred + ' completion notifications held.')
              : l('专注期间，其他项目的完成提醒会静默收取。', 'Other completions are held while you focus.')}
            <button className="desk-link" onClick={() => briefing.setFocusMode(false)}>
              {l('退出专注并查看', 'End focus and review')} →
            </button>
          </div>
          : reviews.length ? <div className="brief-projects">{cards(reviews, 'queue')}</div>
            : <p className="desk-quiet">{l('其他项目暂无待验收的结果。', 'No other results to review.')}</p>}
      </section>
    </div>
  </div>;
}

export function Briefing({ briefing, onSelect, onClose }: Props) {
  const { l, locale, language } = useLabels();
  const [editing, setEditing] = useState(false);
  const [drafts] = useState(() => new Map<string, NoteDraft>());
  const [targetId, setTargetId] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const { board, error, changeFailed } = briefing;
  const now = Date.now();
  const targets = new Map(board?.targets.map(t => [t.id, t]));
  const container = useRef<HTMLElement>(null);
  const desk = briefing.page === 'workbench';
  const title = desk ? l('个人工作台', 'Workbench') : l('全局总览', 'All projects');
  useLayoutEffect(() => { if (container.current) container.current.scrollTop = 0; }, [briefing.page]);
  const focus = targets.has(targetId) ? targetId : '';
  const tasks = board?.tasks ?? [];
  const { rows, counts } = matchingTasks(tasks, desk ? '' : focus, desk ? '' : query);
  const { updated } = dailyOverview(tasks, now);
  const names = {
    all: l('全部', 'All'), attention: l('需要处理', 'Needs attention'), active: l('自主推进', 'In progress'),
    review: l('等待验收','Review'), paused: l('已搁置', 'On hold'), done: l('已完成', 'Completed'),
    other: l('其他项目', 'Other'), history: l('历史项目', 'Archived'),
  };
  const visible = desk ? [] : rows.filter(task => filter === 'all' ? taskSection(task) !== 'history' : taskSection(task) === filter);
  const notLive = board?.targets.filter(target => target.status !== 'online') ?? [];
  const modelReady = board?.provider.configured && board.settings.enabled;
  const date = new Date(now).toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'short' });
  const browse = (selection: Filter = 'all') => {
    setFilter(selection); setQuery(''); setTargetId('');
    briefing.setPage('overview');
  };
  return <section ref={container} className="briefing" lang={language} aria-label={title}>
    <div className="brief-page">
      <header className="brief-heading">
        <h2 id={desk ? 'brief-workbench' : 'brief-overview'}>{title}</h2>
        <span className="brief-date">{date}{board && ' · ' + l('今日更新 ' + updated + ' 个项目', updated + ' updated today')}</span>
        {board && <BillingPanel board={board} briefing={briefing} />}
        <button id="brief-settings" aria-expanded={editing} disabled={!board || briefing.busy}
          onClick={() => setEditing(!editing)}>{l('简报设置', 'Briefing settings')}</button>
        {onClose && <button onClick={onClose}>{l('返回终端', 'Back to terminal')}</button>}
      </header>
      {error && <p role="alert" className="brief-warning">{l('暂时无法更新总览，已暂停会话跳转。', 'Updates unavailable. Opening sessions is paused.')}
        <button onClick={() => void briefing.request()}>{l('重试', 'Retry')}</button></p>}
      {board?.storageError && <p role="alert" className="brief-error">{l('本地存储异常，摘要或设置可能未保存。', 'Local storage error. Summaries or settings may not be saved.')}</p>}
      {board?.provider.keyStorage === 'session' && !editing && <p role="status" className="brief-warning">
        {l('本机未能持久保存密钥，本次运行可正常使用。重启 tmuxes 后请在简报设置中重新输入。', 'The key is in memory for this run only. Enter it again in Briefing settings after restarting tmuxes.')}
      </p>}
      {board?.provider.keyStorage === 'unavailable' && !editing && <p role="alert" className="brief-warning">
        {l('无法读取模型密钥，请在简报设置中重新输入。', 'The model key is unavailable. Enter it again in Briefing settings.')}
      </p>}
      {changeFailed && <p role="alert" className="brief-error">{l('未能保存更改，请重试。', 'Could not save changes. Try again.')}</p>}
      {!board && !error && <p role="status">{l('正在读取任务…', 'Loading tasks…')}</p>}
      {board && <NoteDrafts.Provider value={drafts}>
        {editing && <Preferences board={board} briefing={briefing} close={() => setEditing(false)} />}
        {desk && <Workbench board={board} briefing={briefing} rows={rows} counts={counts}
          targets={targets} onSelect={onSelect} browse={browse} />}
        {!desk && <>
        {!modelReady && !editing && <p className="brief-off">
          {l('检测到 Agent 工作后即可填写任务。需要自动总结时，在「简报设置」中选择模型和目标。',
            'Edit the task once agent activity is detected. Choose a model and targets in Briefing settings for automatic summaries.')}
        </p>}
        {notLive.length > 0 && <div className="brief-paused">
          {notLive.map(target => <span key={target.id}>{target.label} · {targetStatus(target, l)}</span>)}
          {notLive.some(t => t.kind === 'ssh' && t.status === 'offline') &&
            <span>{l('请从左栏手动连接 SSH', 'Connect SSH manually in the sidebar')}</span>}
        </div>}
        <div className="brief-toolbar">
          <div className="brief-filters">
            {(['all', ...sections] as const).filter(key => key !== 'other').map(key => <button key={key} data-tone={key}
              aria-pressed={filter === key} onClick={() => setFilter(key)}>{names[key]} <b>{counts[key]}</b></button>)}
          </div>
          <div className="brief-search">
            <select aria-label={l('目标筛选', 'Filter by target')} value={focus} onChange={e => setTargetId(e.target.value)}>
              <option value="">{l('全部目标', 'All targets')}</option>
              {board.targets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}
            </select>
            <input type="search" aria-label={l('搜索项目、会话和任务', 'Search projects, tasks and sessions')}
              value={query} onChange={e => setQuery(e.target.value)} placeholder={l('搜索项目或会话', 'Search projects')} />
          </div>
        </div>
        <div className="brief-projects">{visible.map(task =>
          <TaskRow key={task.id} task={task} target={targets.get(task.targetId)} briefing={briefing} onSelect={onSelect} display="overview" />)}
        </div>
        {!visible.length && <div className="brief-empty">
          {query || focus || filter !== 'all' ? l('没有符合条件的任务。', 'No matching tasks.')
            : board.targets.some(t => t.status === 'pending') ? l('正在读取会话…', 'Loading sessions…')
            : l('尚未检测到 Agent 工作。在左栏打开会话，给已接入的 Agent 发一条任务。', 'No agent activity detected yet. Open a session in the sidebar and give a connected agent a task.')}
        </div>}
        </>}
      </NoteDrafts.Provider>}
    </div>
  </section>;
}
