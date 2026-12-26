import { useState } from 'react';
import { taskSection, type BriefTask, type useBriefing } from '../briefing';
import { useI18n } from '../i18n';
import { ProjectNote, projectLabel, summaryLabel } from './Briefing';
import { TaskActions } from './TaskActions';

const collapsedKey = 'tmuxes.taskBarCollapsed';

export function TaskBar({ task, briefing }: { task: BriefTask; briefing: ReturnType<typeof useBriefing> }) {
  const { language } = useI18n();
  const l = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(collapsedKey) === '1'; } catch { return false; }
  });
  const toggle = () => {
    setCollapsed(!collapsed);
    try { localStorage.setItem(collapsedKey, collapsed ? '0' : '1'); } catch { /* optional UI preference */ }
  };
  const hint = collapsed ? l('展开任务栏', 'Expand task bar') : l('折叠任务栏', 'Collapse task bar');
  const state = projectLabel(task, l);
  const progress = task.history[0]?.digest.progress;
  const status = briefing.error ? l('更新已暂停', 'Updates paused') : summaryLabel(task, l);
  const details = [progress, status].filter(Boolean).join(' · ') || l('暂无进展', 'No progress yet');
  return <section className="terminal-task-bar" data-project={task.id} data-collapsed={collapsed}
    aria-label={l('当前项目', 'Current project')}>
    <div className="task-bar-grid">
      <button className="task-bar-toggle" title={task.projectName + '\n' + hint}
        aria-label={hint + ' · ' + task.projectName} aria-expanded={!collapsed} onClick={toggle}>
        <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        <strong>{task.projectName}</strong>
        {!collapsed && <small data-tone={task.reason === 'error' ? 'error' : taskSection(task)}>{state}</small>}
      </button>
      <div className="task-bar-body" hidden={collapsed}>
        <ProjectNote task={task} briefing={briefing} key={task.id} />
        <div className="task-bar-progress" title={details}>
          <span>{l('进展', 'Progress')}</span>
          <span>{details}</span>
        </div>
      </div>
      {collapsed && <strong className="task-bar-title" title={task.note || details}>{task.note || state}</strong>}
      <TaskActions task={task} briefing={briefing} key={task.id} compact />
    </div>
  </section>;
}
