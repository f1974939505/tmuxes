import { useId, useRef, useState } from 'react';
import { taskSection, type BriefTask, type TaskAction, type useBriefing } from '../briefing';
import { useI18n } from '../i18n';
import '../taskActions.css';

type Controller = ReturnType<typeof useBriefing>;

export function FocusToggle({ briefing }: { briefing: Controller }) {
  const zh = useI18n().language === 'zh';
  const {focusMode, focusedCount, deferred} = briefing;
  const hint = !focusedCount ? (zh ? '先点星标关注 1 至 3 个项目' : 'Star one to three projects first')
    : (zh ? '其他项目的完成提醒静默保留，决策和错误仍会提示' : 'Hold other completion alerts. Decisions and errors still come through.');
  return <button type="button" className="focus-mode-toggle" aria-pressed={focusMode}
    disabled={!focusedCount && !focusMode} title={hint} onClick={() => briefing.setFocusMode(!focusMode)}>
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4" /><circle cx="8" cy="8" r="2.3" />
    </svg>
    {focusMode ? (zh ? '退出专注' : 'Exit focus') : (zh ? '专注模式' : 'Focus mode')}
    {focusMode && deferred > 0 && <span className="deferred-count" title={zh ? '其他项目待验收' : 'Other projects awaiting review'}>{deferred}</span>}
  </button>;
}

export function TaskActions({ task, briefing, compact = false }: {
  task: BriefTask; briefing: Controller; compact?: boolean;
}) {
  const zh = useI18n().language === 'zh';
  const l = (cn:string, en:string) => zh ? cn : en;
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [failed, setFailed] = useState(false);
  const review = taskSection(task) === 'review';
  const history = taskSection(task) === 'history';
  const done = task.phase === 'done';
  const paused = task.phase === 'paused';
  const limit = !task.focused && briefing.focusedCount >= 3;
  const disabled = briefing.busy || briefing.error;
  const label = task.focused ? l('取消关注', 'Unstar project') : limit
    ? l('最多关注 3 个项目，请先取消一个星标', 'Three projects starred. Unstar one first.')
    : l('加入当前关注', 'Star project');
  const run = async (action:TaskAction) => {
    menu.current?.hidePopover();
    const reviewId = action === 'continue' || action === 'complete' ? task.reviewId : undefined;
    const ok = await briefing.request({path:'task', body:{id:task.id, action, reviewId}});
    setFailed(!ok);
    if (!ok) void briefing.request();
  };
  const action = (name:TaskAction, text:string, hint?:string) =>
    <button type="button" className={'task-action-' + name} disabled={disabled}
      onClick={()=>void run(name)} title={hint}>{text}</button>;
  if (history && !task.focused) return null;
  const star = (!done && !paused || task.focused) && <button type="button" className="task-focus-action" disabled={disabled || limit}
    aria-pressed={!!task.focused} title={label} aria-label={label + ' · ' + task.projectName}
    onClick={() => void run(task.focused ? 'unfocus' : 'focus')}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill={task.focused ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 2 3.1 6.4 7 .95-5.1 4.93 1.24 6.98L12 18l-6.24 3.26L7 14.28 1.9 9.35l7-.95z"/>
    </svg>
  </button>;
  const reviewAction = review && action('complete',l('验收完成','Accept'),l('确认整个项目任务已完成','Mark the whole task complete'));
  const localOnly = l('只更新任务状态，Agent 继续照常运行','Only updates the task. Agents keep running.');
  const rest = done ? action('reopen',l('重新打开','Reopen')) : paused ? action('resume',l('恢复推进','Resume task')) : <>
    {review && action('continue',l('继续跟进','Keep open'),l('本轮已查看，保留任务，不发送指令','Acknowledge this turn without sending instructions'))}
    {action('pause',l('搁置','Set aside'),localOnly)}
    {!review && action('complete',l('标记完成','Mark complete'),localOnly)}
  </>;
  return <div className={'task-actions' + (compact ? ' compact' : '')}>
    {star}
    {!history && <>
      {reviewAction}
      {compact && !(done || paused) ? <>
        <button type="button" className="task-more" popoverTarget={menuId} aria-label={l('更多任务操作','More task actions')}
          disabled={disabled} onClick={event=>{
            const rect = event.currentTarget.getBoundingClientRect();
            if (!menu.current) return;
            menu.current.style.left = Math.max(6, Math.min(window.innerWidth - 168, rect.right - 160)) + 'px';
            menu.current.style.top = (rect.bottom + 112 > window.innerHeight ? rect.top - 97 : rect.bottom + 4) + 'px';
          }}>•••</button>
        <div className="task-action-menu" id={menuId} popover="auto" ref={menu}>{rest}</div>
      </> : rest}
    </>}
    {failed && <small role="alert">{l('状态已变化，请重试','State changed. Retry.')}</small>}
  </div>;
}
