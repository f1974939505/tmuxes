import { useCallback, useEffect, useRef, useState } from 'react';
import type { BriefBoard, BriefMember, BriefSettings, BriefTarget, BriefTask, CallCharge, Charge, TaskAction } from '../../server/src/briefing/types';
import type { Selection } from './types';
import { errorCode, type ProviderDraft, type ProviderErrorCode } from './briefProvider';

export type { BriefBoard, BriefMember, BriefSettings, BriefTarget, BriefTask, CallCharge, Charge, TaskAction };

export function usd(cost?: number | null) {
  if (cost == null || !Number.isFinite(cost) || cost < 0) return '—';
  if (cost > 0 && cost < 0.000001) return '<$0.000001';
  return '$' + cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

export function chargeLabel(charge: Charge | undefined, language: 'zh' | 'en') {
  if (charge?.cost == null || charge.basis === 'unknown') return language === 'zh' ? '费用未知' : 'Cost unknown';
  return (charge.basis === 'reported' ? '' : '≈') + usd(charge.cost);
}

export const sections = ['attention', 'review', 'active', 'paused', 'done', 'other', 'history'] as const;
export type Section = typeof sections[number];
export type Filter = 'all' | Section;

/** Group by observed project state, independent of generated progress. */
export function sectionOf(task: BriefTask | BriefMember): Section {
  if (task.status === 'archived' || task.status === 'offline') return 'history';
  if (task.reason === 'error' || task.reason === 'decision' || task.state === 'waiting') return 'attention';
  if (task.state === 'running' || task.state === 'background' || task.state === 'settling') return 'active';
  if (task.state === 'idle' && task.reason === 'done') return 'done';
  return 'other';
}

/** A completed agent turn asks for review. Only the user's acceptance closes a task. */
export function taskSection(task: BriefTask): Section {
  const agent = sectionOf(task);
  if (agent === 'history' || agent === 'other' || agent === 'attention') return agent;
  if (task.phase === 'paused' || task.phase === 'done') return task.phase;
  if (agent === 'done' && task.reviewPending !== false) return 'review';
  return 'active';
}

export function isSelectedMember(member: BriefMember, selection: Selection | null) {
  return member.activePane !== false && !member.jumpDisabled && member.status !== 'offline'
    && member.status !== 'archived' && selection?.targetId === member.targetId
    && selection.session === member.session && selection.identity === member.identity;
}

export function selectedTask(tasks: BriefTask[], selection: Selection | null) {
  if (!selection) return;
  const matches = tasks.filter(t => t.targetId === selection.targetId && !['history', 'other'].includes(sectionOf(t))
    && t.members.some(m => isSelectedMember(m, selection)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function canOpen(task: BriefMember, target?: BriefTarget): boolean {
  return !task.jumpDisabled && task.activePane !== false && target?.id === task.targetId && target.status === 'online'
    && task.status !== 'archived' && task.status !== 'offline';
}

export function compareTasks(a: BriefTask, b: BriefTask): number {
  return Number(b.pinned) - Number(a.pinned)
    || sections.indexOf(taskSection(a)) - sections.indexOf(taskSection(b))
    || b.updated - a.updated || a.id.localeCompare(b.id);
}

/** Keep archived rows separate, including when a tmux session name is reused. */
export function matchingTasks(tasks: BriefTask[], targetId: string, query: string) {
  const needle = query.trim().toLowerCase();
  const counts = { all: 0, attention: 0, review: 0, active: 0, paused: 0, done: 0, other: 0, history: 0 };
  const rows = tasks.filter(task => {
    if (targetId && task.targetId !== targetId) return false;
    const section = taskSection(task);
    if (section === 'other') return false;
    if (needle && ![task.projectName, task.note, ...task.members.flatMap(member => [member.session, member.agentKind]),
      ...task.history.map(h => h.digest.progress)]
      .some(value => value?.toLowerCase().includes(needle))) return false;
    counts[section]++;
    if (section !== 'history') counts.all++;
    return true;
  });
  return { rows: rows.sort(compareTasks), counts };
}

/** Count projects with saved summaries today, not presumed finished tasks. */
export function dailyOverview(tasks: BriefTask[], now: number) {
  const start = new Date(now).setHours(0, 0, 0, 0);
  let updated = 0, errors = 0, waiting = 0;
  let latest: BriefTask | undefined;
  for (const task of tasks) {
    if (sectionOf(task) === 'other') continue;
    if (sectionOf(task) === 'attention') {
      if (task.reason === 'error') errors++; else waiting++;
    }
    const time = task.history[0]?.at;
    if (time >= start && time <= now) {
      updated++;
      if (!latest || time > latest.history[0].at) latest = task;
    }
  }
  return { updated, errors, waiting, latest };
}

type Change =
  | { path: 'task'; body: { id: string; action: TaskAction; reviewId?: string } }
  | { path: 'settings'; body: BriefSettings & { provider: ProviderDraft }; onFailure: (error: ProviderErrorCode) => void }
  | { path: 'note'; body: { id: string; note: string; expectedNote: string } }
  | { path: 'billing/reset'; body: Record<string, never> }
  | { path: 'pin'; body: { id: string; pinned: boolean } }
  | { path: 'history'; body: { id?: string } };

// This hook only fetches the server's overview. No per-target reads, terminal
// attachments or target connection requests are made by the overview page.
export function useBriefing() {
  const [board, setBoard] = useState<BriefBoard | null>(null);
  const [page, setPage] = useState<'workbench' | 'overview'>('workbench');
  const [sidebarTab, setSidebarTab] = useState<'tasks' | 'sessions'>('tasks');
  const showSessions = useCallback(() => setSidebarTab('sessions'), []);
  const [focusRequested, setFocusMode] = useState(() => {
    try { return sessionStorage.getItem('tmuxes.focus') === '1'; } catch { return false; }
  });
  const focusedCount = board?.tasks.filter(t => t.focused).length ?? 0;
  const focusMode = focusRequested && focusedCount > 0;
  const deferred = board?.tasks.filter(t => !t.focused && taskSection(t) === 'review').length ?? 0;
  useEffect(() => {
    if (!board) return;
    if (!focusedCount && focusRequested) setFocusMode(false);
    try { sessionStorage.setItem('tmuxes.focus', focusMode ? '1' : '0'); } catch { /* optional tab preference */ }
  }, [board, focusRequested, focusedCount, focusMode]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changeFailed, setChangeFailed] = useState(false);
  const pending = useRef<{ controller: AbortController; writing: boolean } | null>(null);
  const earlyReads = useRef(0);
  const etag = useRef<string | null>(null);

  const request = useCallback(async (change?: Change) => {
    // Never let a slow poll overwrite a preference saved after that poll.
    if (pending.current) {
      if (!change || pending.current.writing) return false;
      pending.current.controller.abort();
    }
    const controller = new AbortController();
    pending.current = { controller, writing: !!change };
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    if (change) { setBusy(true); setChangeFailed(false); }
    try {
      const response = await fetch('/api/briefing' + (change ? '/' + change.path : ''), {
        cache: 'no-store', redirect: 'error', signal: controller.signal,
        ...(change ? {
          method: change.path === 'history' ? 'DELETE' : change.path === 'billing/reset' ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change.body),
        } : etag.current ? { headers: { 'If-None-Match': etag.current } } : {}),
      });
      if (!change && response.status === 304) { setError(false); return true; }
      if (!response.ok && change?.path === 'settings') {
        change.onFailure(await errorCode(response, 'invalid_settings'));
        return false;
      }
      if (!response.ok) throw new Error();
      const next: BriefBoard = await response.json();
      if (pending.current?.controller !== controller) return false;
      etag.current = change ? null : response.headers.get('ETag');
      setBoard(next);
      setError(false);
      return true;
    } catch {
      if (pending.current?.controller === controller) {
        etag.current = null;
        if (change) setChangeFailed(true); else setError(true);
      }
      return false;
    } finally {
      window.clearTimeout(timeout);
      if (pending.current?.controller === controller) {
        pending.current = null;
        if (change) setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const read = () => { if (!document.hidden) void request(); };
    read();
    const timer = window.setInterval(read, 12_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [request]);

  // Give the first local inventory a chance to arrive without a full poll delay.
  const starting = board?.targets.some(t => t.status === 'pending');
  useEffect(() => {
    if (earlyReads.current >= 4 || !starting) return;
    const timer = window.setInterval(() => {
      earlyReads.current++;
      if (earlyReads.current >= 4) window.clearInterval(timer);
      if (!document.hidden) void request();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [starting, request]);

  return { board, error, busy, changeFailed, request, page, setPage, sidebarTab, setSidebarTab, showSessions,
    focusMode, setFocusMode, focusedCount, deferred };
}
