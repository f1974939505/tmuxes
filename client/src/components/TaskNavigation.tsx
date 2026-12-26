import { useState } from 'react';
import { canOpen, taskSection, type BriefMember, type BriefTarget, type BriefTask, type useBriefing } from '../briefing';
import { useI18n } from '../i18n';
import { isSelectedMember, navigationGroups, navSections } from '../taskNavigation';
import type { Selection } from '../types';

type Props = {
  briefing: ReturnType<typeof useBriefing>;
  selection: Selection | null;
  onSelect: (member: BriefMember) => void;
  showAll: () => void;
};

function TaskLink({ task, target, selection, onSelect, stale }: Pick<Props, 'selection' | 'onSelect'> & {
  task: BriefTask; target?: BriefTarget; stale: boolean;
}) {
  const { language } = useI18n();
  const zh = language === 'zh';
  const [expanded, setExpanded] = useState(false);
  const multiple = task.members.length > 1;
  const single = !multiple ? task.members[0] : undefined;
  const selected = task.members.some(m => isSelectedMember(m, selection));
  const section = taskSection(task);
  const attention = section === 'attention' ? task.reason === 'error' ? 'error' : 'decision'
    : section === 'review' ? 'done' : undefined;
  const flag = attention === 'error' ? zh ? '异常' : 'Error'
    : attention === 'decision' ? zh ? '待决策' : 'Decision'
      : task.focused && section === 'review' ? zh ? '待验收' : 'Review' : '';
  const disabled = stale || (!!single && !canOpen(single, target));
  const label = task.note || task.projectName;
  const source = [target?.label, task.projectName].filter(Boolean).join(' / ');
  const hint = disabled ? zh ? '没有可打开的活动窗格' : 'No active pane available'
    : multiple ? zh ? '选择会话' : 'Choose session' : zh ? '打开会话' : 'Open session';
  return <div className="nav-task" data-focused={!!task.focused}
    data-section={section} data-selected={selected} data-project={task.id}>
    <button className="task-link" disabled={disabled} aria-current={selected ? 'true' : undefined}
      data-attention={attention} data-attention-label={label}
      title={[source, task.note, task.history[0]?.digest.progress, hint].filter(Boolean).join('\n')}
      aria-expanded={multiple ? expanded : undefined}
      onClick={() => {
        if (single) onSelect(single);
        else setExpanded(value => !value);
      }}>
      <span className="nav-task-dot" data-tone={attention ?? section} aria-hidden="true" />
      <span className="nav-task-label">
        <strong>{label}</strong>
        <small>{task.note ? source : target?.label ?? task.targetId}</small>
      </span>
      {flag && <span className="nav-task-flag" data-tone={attention}>{flag}</span>}
      {multiple && <span className="nav-task-count">{task.members.length} {expanded ? '▾' : '▸'}</span>}
    </button>
    {multiple && expanded && <div className="nav-member-list">
      {task.members.map(member => {
        const open = !stale && canOpen(member, target);
        const name = [member.session, member.agentKind, member.pane].filter(Boolean).join(' · ');
        const status = !open ? zh ? '不可打开' : 'Unavailable'
          : member.reason === 'error' ? zh ? '异常' : 'Error'
          : member.reason === 'decision' ? zh ? '待决策' : 'Decision'
          : member.reason === 'done' ? zh ? '本轮完成' : 'Turn done' : '';
        return <button className="task-member-link" key={member.id} title={name}
          aria-current={isSelectedMember(member, selection) ? 'true' : undefined}
          disabled={!open} onClick={() => onSelect(member)}>
          <span>{name}</span>{status && <small data-tone={member.reason}>{status}</small>}
        </button>;
      })}
    </div>}
  </div>;
}

export function TaskNavigation({ briefing, selection, onSelect, showAll }: Props) {
  const { board, error, focusMode } = briefing;
  const { language } = useI18n();
  const zh = language === 'zh';
  const groups = navigationGroups(board?.tasks ?? [], focusMode);
  const targets = new Map(board?.targets.map(t => [t.id, t]));
  const labels = {
    focused: zh ? '当前关注' : 'In focus',
    attention: zh ? '需要处理' : 'Needs attention',
    review: zh ? '等待验收' : 'Ready for review',
    active: zh ? '自主推进' : 'In progress',
    paused: zh ? '已搁置' : 'Paused',
    done: zh ? '已完成' : 'Completed',
  };
  return <nav className="task-navigation" aria-label={zh ? '项目任务' : 'Project tasks'}>
    {error && <p className="error-line">{zh ? '任务更新失败，已暂停跳转。' : 'Updates unavailable. Navigation paused.'}</p>}
    {navSections.map(section => {
      const tasks = groups.get(section);
      if (!tasks?.length) return null;
      const name = <>{labels[section]} <span>{tasks.length}</span></>;
      const rows = tasks.map(task => <TaskLink key={task.id} task={task} target={targets.get(task.targetId)}
        stale={error} selection={selection} onSelect={onSelect} />);
      if (section === 'paused' || section === 'done') {
        return <details key={section} className="nav-task-group" data-group={section}>
          <summary>{name}</summary>{rows}
        </details>;
      }
      return <section key={section} className="nav-task-group" data-group={section}>
        <h2>{name}</h2>{rows}
      </section>;
    })}
    {!groups.size && !error && <div className="task-nav-empty">
      {!board || board.targets.some(t => t.status === 'pending')
        ? zh ? '正在读取任务…' : 'Loading tasks…'
        : focusMode
          ? zh ? '当前没有关注或待处理的项目。' : 'No focused or urgent projects.'
          : zh ? '检测到 Agent 工作后，项目会出现在这里。' : 'Projects appear when agent activity is detected.'}
    </div>}
    {focusMode ? <button className="nav-more" onClick={showAll}>{zh ? '查看全部项目' : 'See all projects'} →</button>
      : !groups.size && <button className="nav-more" onClick={briefing.showSessions}>{zh ? '前往会话' : 'Browse sessions'} →</button>}
  </nav>;
}
