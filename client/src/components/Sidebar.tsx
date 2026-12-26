import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { OpenFile, OpenTextPreview, Selection, Target } from '../types';
import { useSettings } from '../settings';
import { useI18n } from '../i18n';
import { TargetGroup } from './TargetGroup';
import { FileExplorer } from './FileExplorer';
import { GitPanel } from './GitPanel';
import { SettingsButton } from './SettingsButton';
import { useOffscreenAttention } from '../hooks/useOffscreenAttention';
import { taskSection, type BriefBoard, type BriefMember, type useBriefing } from '../briefing';
import { FocusToggle } from './TaskActions';
import { TaskNavigation } from './TaskNavigation';
import '../taskNavigation.css';

interface Props {
  board: BriefBoard | null;
  briefing: ReturnType<typeof useBriefing>;
  overview: boolean;
  globalOverview?: boolean;
  showOverview: () => void;
  showAll: () => void;
  onSelect: (member: BriefMember) => void;
  targets: Target[];
  selection: Selection | null;
  nowMs: number;
  loadError: string | null;
  openFile: OpenFile | null;
  select: (sel: Selection | null) => void;
  onRefreshTargets: () => void;
  onOpenFile: (file: OpenFile) => void;
  onOpenText: (preview: OpenTextPreview) => void;
}

const MIN_BOTTOM = 120;

// Separate scroll positions and alert arrows stay with each pane. Switching
// navigation never remounts a target, opens a session or initiates a refresh.
function NavPanel({ name, visible, children }: {
  name: 'tasks' | 'sessions'; visible: boolean; children: ReactNode;
}) {
  const { t } = useI18n();
  const viewportRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null);
  const hiddenAttention = useOffscreenAttention(viewportRef, contentRef);
  return (
    <div className="sidebar-sessions" role="tabpanel" id={'nav-panel-' + name}
      aria-labelledby={'nav-' + name} hidden={!visible}>
      <div className="sidebar-top" ref={viewportRef}>
        <div ref={contentRef}>{children}</div>
      </div>
      {(['above', 'below'] as const).map(direction => {
        const hint = hiddenAttention[direction];
        if (!visible || !hint.count) return null;
        const label = direction === 'above' ? t.alertsAbove(hint.count) : t.alertsBelow(hint.count);
        return <button key={direction} className={`sidebar-alert-arrow ${direction} ${hint.reason}`}
          title={`${label} · ${hint.labels}`} aria-label={label} onClick={() => hiddenAttention.reveal(direction)}>
          {direction === 'above' ? '↑' : '↓'} <span>{hint.count}</span>
        </button>;
      })}
    </div>
  );
}

export function Sidebar({
  board, briefing, overview, globalOverview, showOverview, showAll, onSelect,
  targets,
  selection,
  nowMs,
  loadError,
  openFile,
  select,
  onRefreshTargets,
  onOpenFile,
  onOpenText,
}: Props) {
  const { settings } = useSettings();
  const { t, language } = useI18n();
  const zh = language === 'zh';
  const needs = board?.tasks.filter(task => taskSection(task) === 'attention').length ?? 0;
  const { sidebarTab, setSidebarTab } = briefing;
  const [bottomHeight, setBottomHeight] = useState<number | null>(null);
  const [bottomTab, setBottomTab] = useState<'files' | 'git'>('files');
  const dragState = useRef<{ startY: number; startH: number } | null>(null);
  const mainRef = useRef<HTMLDivElement>(null), bottomRef = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  const onDividerDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragCleanup.current?.();
      dragState.current = { startY: e.clientY, startH: bottomRef.current?.getBoundingClientRect().height ?? MIN_BOTTOM };
      const onMove = (ev: MouseEvent) => {
        if (!dragState.current) return;
        const delta = dragState.current.startY - ev.clientY;
        const max = Math.max(MIN_BOTTOM, (mainRef.current?.clientHeight ?? window.innerHeight) - 86);
        setBottomHeight(Math.max(MIN_BOTTOM, Math.min(max, dragState.current.startH + delta)));
      };
      const onUp = () => {
        dragState.current = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        dragCleanup.current = null;
      };
      dragCleanup.current = onUp;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [],
  );

  const scope = JSON.stringify([selection?.targetId, selection?.session, selection?.identity]);
  const selectedTarget = selection ? targets.find((t) => t.id === selection.targetId) : undefined;
  const fileBrowsingEnabled = !selectedTarget || selectedTarget.kind !== 'winlocal';

  return (
    <div className="tmuxes-sidebar" style={{ fontSize: settings.sidebarFontSize }}>
      <div className="sidebar-header">
        <h1><button className="home-link" onClick={showOverview}>tmuxes</button></h1>
        <FocusToggle briefing={briefing} />
        <button onClick={onRefreshTargets} title={t.reloadTargets}>
          ⟳
        </button>
      </div>

      <div className="sidebar-pages">
        <button className="sidebar-overview" aria-pressed={overview && !globalOverview} onClick={showOverview}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M1.5 7 8 1.5 14.5 7v7h-5V9h-3v5h-5Z" strokeLinejoin="round" />
          </svg>
          {zh ? '个人工作台' : 'Workbench'}
          {needs > 0 && <span className="nav-needs" title={zh ? '需要处理' : 'Needs attention'}>{needs}</span>}
        </button>
        <button id="nav-all" aria-pressed={overview && !!globalOverview} onClick={showAll}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M2 2h5v5H2zm7 0h5v5H9zM2 9h5v5H2zm7 0h5v5H9z" />
          </svg>
          {zh ? '全局总览' : 'Overview'}
        </button>
      </div>
      <div className="nav-tabs" role="tablist" aria-label={zh ? '侧栏导航' : 'Sidebar navigation'}
        onKeyDown={event => {
          if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
          event.preventDefault();
          const tab = event.key === 'Home' ? 'tasks' : event.key === 'End' ? 'sessions'
            : sidebarTab === 'tasks' ? 'sessions' : 'tasks';
          setSidebarTab(tab);
          document.getElementById('nav-' + tab)?.focus();
        }}>
        {(['tasks', 'sessions'] as const).map(tab =>
          <button key={tab} id={'nav-' + tab} role="tab" tabIndex={sidebarTab === tab ? 0 : -1}
            aria-controls={'nav-panel-' + tab} aria-selected={sidebarTab === tab} onClick={() => setSidebarTab(tab)}>
            {tab === 'tasks' ? zh ? '任务' : 'Tasks' : zh ? '会话' : 'Sessions'}
          </button>
        )}
      </div>

      <div className="sidebar-main" ref={mainRef}>
        <NavPanel name="tasks" visible={sidebarTab === 'tasks'}>
          <TaskNavigation briefing={briefing} selection={selection} onSelect={onSelect} showAll={showAll} />
        </NavPanel>
        <NavPanel name="sessions" visible={sidebarTab === 'sessions'}>
          {loadError && <div className="error-line">{loadError}</div>}
          {targets.map((t) => (
            <TargetGroup key={t.id} target={t} selection={selection} nowMs={nowMs} select={select} />
          ))}
          {!loadError && targets.length === 0 && <div className="empty">{t.noTargets}</div>}
        </NavPanel>

        <div className="sidebar-vdivider" onMouseDown={onDividerDown} title={t.dragResize} />

        <div className="sidebar-bottom" ref={bottomRef} style={bottomHeight === null ? undefined : { height: bottomHeight, flex: 'none' }}>
          <div className="sidebar-tabs" role="tablist" aria-label={t.workingDirectory}>
            <button
              className={bottomTab === 'files' ? 'active' : ''}
              role="tab"
              aria-selected={bottomTab === 'files'}
              onClick={() => setBottomTab('files')}
            >
              {t.filesTab}
            </button>
            <button
              className={bottomTab === 'git' ? 'active' : ''}
              role="tab"
              aria-selected={bottomTab === 'git'}
              onClick={() => setBottomTab('git')}
            >
              {t.gitTab}
            </button>
          </div>
          {bottomTab === 'files' ? (
            <FileExplorer key={scope}
              selection={selection}
              openFile={openFile}
              enabled={fileBrowsingEnabled}
              pauseOnError={selectedTarget?.kind === 'ssh'}
              onOpenFile={onOpenFile}
            />
          ) : (
            <GitPanel key={scope} selection={selection} enabled={fileBrowsingEnabled} onOpenText={onOpenText} />
          )}
        </div>
      </div>

      <div className="sidebar-footer">
        <SettingsButton />
      </div>
    </div>
  );
}
