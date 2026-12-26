import { listTargets, type Target } from '../targets.js';
import { listSessionSnapshot } from '../tmux/sessions.js';
import type { NativeObserver } from '../nativeObservers.js';
import { sshTargetConnected, sshConnectionGeneration } from '../sshManagement.js';
import { isExistingSessionName } from '../validate.js';
import { listWslDistros } from '../wsl.js';
import { commandArgv } from '../tmux/builder.js';
import { runTargetCommand } from '../targetCommand.js';
import { hash, sessionProjects, type Project } from './projects.js';
import type { BriefMember } from './types.js';

export { hash };
export type Observation = Omit<BriefMember, 'status'> & Partial<Project> & { key?: string };
export type Page = {
  after?: string; stamp?: string; reset: boolean; messages: { role: 'assistant' | 'user'; markdown: string }[];
};
export function connected(target: Target): boolean {
  return target.kind !== 'ssh' || sshTargetConnected(target);
}

// A launcher, a tty, or an old tmux option alone cannot establish work.
// A confirmed outcome also catches turns shorter than one inventory interval.
export function hasWork(kind: Observation['agentKind'], state: Observation['state'], reason?: Observation['reason'] | '') {
  if (!kind || !['codex', 'claude', 'opencode', 'hermes'].includes(kind)) return false;
  return state === 'running' || state === 'background' || state === 'settling'
    || (state === 'waiting' && reason === 'decision')
    || (state === 'idle' && (reason === 'done' || reason === 'error'));
}

async function inventory(target: Target): Promise<Observation[]> {
  if (target.kind === 'winlocal') return [];
  const snapshot = await listSessionSnapshot(target);
  const rows = snapshotRows(target, snapshot);
  if (!rows.length) return [];
  const projects = await sessionProjects(target, snapshot.sessions);
  return rows.map(row => ({ ...row, ...projects.get(row.session) }));
}

// Shared with the existing session list. Mapping an already returned snapshot
// must not fetch the project tree, read messages or open a connection.
export function snapshotRows(target: Target, { sessions, observers }: Awaited<ReturnType<typeof listSessionSnapshot>>): Observation[] {
  const bySession = new Map<string, NativeObserver[]>();
  for (const o of observers) {
    if (!o.session || !o.pane || !/^%\d+$/.test(o.pane) || !/^[a-f0-9]{64}$/.test(o.key)
        || !hasWork(o.kind, o.state, o.reason)) continue;
    if (!bySession.has(o.session)) bySession.set(o.session, []);
    bySession.get(o.session)!.push(o);
  }
  const rows: Observation[] = [];
  for (const s of sessions) {
    const live = bySession.get(s.name);
    if (!live) continue;
    const base = {
      targetId: target.id, session: s.name, identity: s.identity, canSwitch: s.canSwitch,
      jumpDisabled: !isExistingSessionName(s.name),
    };
    const scope = [target.id, target.host, target.port, target.user, target.distro, s.identity ?? s.name, s.created];
    for (const o of live) {
      const pane = o.pane!;
      // Status-only observers may have real work even without transcript support.
      const key = !base.jumpDisabled && ['codex', 'claude'].includes(o.kind) ? o.key : undefined;
      rows.push({ ...base, id: hash(scope, pane, o.key), key, pane, window: o.window ?? undefined,
        activePane: o.activePane, agentKind: o.kind, state: o.state, reason: o.reason || undefined,
        updated: Math.floor(o.updated * 1000) });
    }
  }
  return rows;
}

// This is a private server-side read. No public API accepts a transcript, pane, or cursor.
// A pre-briefing collector leaves stdin untouched and returns no result. Fail closed.
async function read(target: Target, row: Observation, cursor: string | undefined): Promise<Page | null> {
  if (row.targetId !== target.id || !row.key || !row.pane || !connected(target) || target.kind === 'winlocal') return null;
  const command = 'exec python3 -B "$HOME/.local/share/tmuxes/observer/native.py" brief "$1" "$2" "$3" "$4" </dev/null';
  const r = await runTargetCommand(target, opts => commandArgv(target,
    ['sh', '-c', command, 'tmuxes-brief', row.session, row.pane!, row.key!, cursor ?? ''], opts),
    { timeoutMs: 12_000, memoryOnly: true, maxBytes: 96 * 1024, priority: 'bulk' });
  if (r.code !== 0 || !r.stdout.trim() || r.stdout.length > 96 * 1024) return null;
  let page;
  try { page = JSON.parse(r.stdout); } catch { return null; }
  if (page?.availability !== 'ready' || page.key !== row.key ||
      !Array.isArray(page.messages) || page.messages.length > 12 ||
      (page.after != null && (typeof page.after !== 'string' || !/^[a-zA-Z0-9_-]{1,2048}$/.test(page.after)))) return null;
  const messages: Page['messages'] = [];
  for (const m of page.messages) {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.markdown !== 'string') return null;
    messages.push({ role: m.role, markdown: m.markdown });
  }
  const stamp = typeof page.stamp === 'string' && /^[a-f0-9]{64}$/.test(page.stamp) ? page.stamp : undefined;
  return { messages, after: page.after || undefined, stamp, reset: page.reset === true };
}

export const sources = {
  targets: listTargets, inventory, read, connected,
  runningWSL: () => listWslDistros(true),
  generation: (t: Target) => t.kind === 'ssh' ? sshConnectionGeneration(t) : undefined,
};
