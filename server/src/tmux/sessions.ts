import { commandArgv, managementArgv, newSessionArgv, sshQuote } from './builder.js';
import type { Target } from '../targets.js';
import { runTargetCommand } from '../targetCommand.js';
import {
  AGENT_OPTION,
  agentInitialValue,
} from '../agentState.js';
import { prepareAgentCommand } from '../agentHooks.js';
import {
  SESSION_FORMAT,
  WINDOW_FORMAT,
  parseSessions,
  parseWindows,
  isEmptySessionsError,
  type SessionInfo,
  type WindowInfo,
} from './formats.js';
import { isValidSessionName } from '../validate.js';
import { applyNativeObservers, type NativeObserver } from '../nativeObservers.js';
import { sshConnectionGeneration, sshTargetConnected, sshTargetStatus } from '../sshManagement.js';
import { existingTerminal, registry, retirementCandidates } from '../ws/terminalSession.js';

export type LaunchAgent = 'claude' | 'codex' | 'opencode' | 'hermes';

/** A management error carrying the HTTP status the router should return. */
export class TmuxError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'TmuxError';
  }
}

// Hard ceiling so a wedged ssh can never hang a request (ssh also has ConnectTimeout).
const REMOTE_TIMEOUT_MS = 15_000;

function timeoutFor(target: Target): number | undefined {
  // Bound ssh (network) and wsl (possible cold start) so a request can't hang.
  return target.kind === 'local' ? undefined : REMOTE_TIMEOUT_MS;
}

async function run(target: Target, sub: string[]) {
  return runTargetCommand(target, (opts) => managementArgv(target, sub, opts), {
    timeoutMs: timeoutFor(target),
  });
}

function firstStderrLine(stderr: string): string {
  return stderr.trim().split('\n')[0] || 'command failed';
}

export async function listSessions(target: Target): Promise<SessionInfo[]> {
  return (await listSessionSnapshot(target)).sessions;
}

type Snapshot = { sessions: SessionInfo[]; observers: NativeObserver[] };
const snapshots = new Map<string, { at: number; generation?: number; value: Promise<Snapshot> }>();
export function invalidateSessionSnapshot(id: string): void { snapshots.delete(id); }

export async function listSessionSnapshot(target: Target): Promise<Snapshot> {
  if (target.kind === 'ssh' && !sshTargetConnected(target)) {
    throw new TmuxError(503, sshTargetStatus(target) === 'connecting'
      ? 'SSH connection in progress.'
      : 'SSH offline. Click Connect / Reconnect.');
  }
  const generation = target.kind === 'ssh' ? sshConnectionGeneration(target) : undefined;
  const cached = snapshots.get(target.id);
  if (cached && cached.generation === generation && (cached.at === Infinity || Date.now() - cached.at < 5000)) return cached.value;
  const started = Date.now();
  const entry = { at: Infinity, generation, value: readSessionSnapshot(target) };
  snapshots.set(target.id, entry);
  try {
    const result = await entry.value;
    entry.at = started;
    return result;
  } catch (error) {
    if (snapshots.get(target.id) === entry) snapshots.delete(target.id);
    throw error;
  }
}

async function readSessionSnapshot(target: Target): Promise<Snapshot> {
  const retire = retirementCandidates(target.id);
  const watchers = [...registry].filter(t => t.targetId === target.id).map(t => t.movementWatcher()).filter(Boolean);
  const clients = (retire.length
    ? "if [ \"$(tmux show-options -sv exit-unattached 2>/dev/null)\" = off ]; then printf 'TMUXES_RELEASE_OK\\n'; fi; " : "") +
    (watchers.length
      ? "tmux list-clients -F 'TMUXES_CLIENT|#{client_pid}|#{pid}|#{session_id}|#{session_name}' 2>/dev/null || :; " : "");
  const fallback = `tmux list-sessions -F ${sshQuote(SESSION_FORMAT)}`;
  const script = clients + `if [ -r /proc/self/environ ] && command -v grep >/dev/null; then printf 'TMUXES_VIEW_V1\\n'; fi; if [ -f "$HOME/.local/share/tmuxes/observer/native.py" ]; then python3 "$HOME/.local/share/tmuxes/observer/native.py" snapshot 2>/dev/null || { printf 'TMUXES_NATIVE_FAILED\\n'; ${fallback}; }; else ${fallback}; fi`;
  // One existing management request; observation happens locally on the target.
  const r = await runTargetCommand(target, (opts) => commandArgv(target, ['sh', '-c', script], opts),
    { timeoutMs: timeoutFor(target) });
  if (r.code === 0) {
    const release = retire.length > 0 && r.stdout.startsWith('TMUXES_RELEASE_OK\n');
    if (release) r.stdout = r.stdout.slice('TMUXES_RELEASE_OK\n'.length);
    if (watchers.length) {
      r.stdout = r.stdout.replace(/^TMUXES_CLIENT\|(\d+)\|(\d+)\|(\$\d+)\|([^\n]*)\n/gm,
        (_line, client, server, id, name) => {
          for (const watch of watchers) watch?.(Number(client), Number(server), name, server + ':' + id);
          return '';
        });
    }
    const canSwitch = r.stdout.startsWith('TMUXES_VIEW_V1\n') && process.env.TMUXES_TERMINAL_MODE !== 'session';
    r.stdout = r.stdout.replace(/^TMUXES_VIEW_V1\n/, '');
    const parse = (raw: string) => {
      const rows = parseSessions(raw);
      // A parked client could have moved within tmux. Require a current,
      // unambiguous server and safe detach policy for every session.
      const server = rows[0]?.identity?.split(':')[0];
      if (release && server && rows.every(s => s.identity?.split(':')[0] === server && s.protectedSession === false)) {
        for (const close of retire) close(server);
      }
      const dedicated = new Set([...registry].filter(t => !t.view && t.currentGeneration && t.targetId === target.id)
        .map(t => t.key + '\0' + (t.identity ?? '')));
      return rows.map(s => ({ ...s, canSwitch: canSwitch && !s.protectedSession &&
        !dedicated.has(target.id + '/' + s.name + '\0' + (s.identity ?? '')) }));
    };
    if (r.stdout.startsWith('TMUXES_NATIVE_FAILED\n')) {
      return { sessions: applyNativeObservers(parse(r.stdout.slice('TMUXES_NATIVE_FAILED\n'.length)), []), observers: [] };
    }
    if (r.stdout.startsWith('TMUXES_NATIVE_V1=')) {
      const data = JSON.parse(r.stdout.slice('TMUXES_NATIVE_V1='.length)) as { raw: string; observers: NativeObserver[] };
      return { sessions: applyNativeObservers(parse(data.raw), data.observers), observers: data.observers };
    }
    return { sessions: parse(r.stdout), observers: [] };
  }
  // "no server running" / "no sessions" is the normal empty case.
  if (isEmptySessionsError(r.stderr)) return { sessions: [], observers: [] };
  throw new TmuxError(502, firstStderrLine(r.stderr));
}

export async function createSession(
  target: Target,
  opts: { name?: string; command?: string },
): Promise<{ name: string }> {
  let name = opts.name;

  // New sessions always start in the user's home directory (newSessionArgv).
  if (name) {
    if (!isValidSessionName(name)) throw new TmuxError(400, 'invalid session name');
    const sessionName = name;
    const r = await runTargetCommand(
      target,
      (opts) => newSessionArgv(target, ['new-session', '-d', '-s', sessionName], opts),
      { timeoutMs: timeoutFor(target) },
    );
    if (r.code !== 0) {
      if (/duplicate session/i.test(r.stderr)) {
        throw new TmuxError(409, `session "${name}" already exists`);
      }
      throw new TmuxError(502, firstStderrLine(r.stderr));
    }
  } else {
    // Let tmux assign a numeric name and report it back.
    const r = await runTargetCommand(
      target,
      (opts) => newSessionArgv(target, ['new-session', '-d', '-P', '-F', '#{session_name}'], opts),
      { timeoutMs: timeoutFor(target) },
    );
    if (r.code !== 0) throw new TmuxError(502, firstStderrLine(r.stderr));
    name = r.stdout.trim();
  }

  if (opts.command && opts.command.length > 0) {
    const augmented = await prepareAgentCommand(target, opts.command);
    if (augmented.kind) {
      const marked = await run(target, [
        'set-option',
        '-t',
        '=' + name + ':',
        '-q',
        AGENT_OPTION,
        agentInitialValue(augmented.kind),
      ]);
      if (marked.code !== 0) throw new TmuxError(502, firstStderrLine(marked.stderr));
    }
    // Type the command literally, then press Enter. Two send-keys calls so the
    // command text can never be misparsed as a key name.
    const sent = await run(target, ['send-keys', '-t', '=' + name + ':', '-l', augmented.command]);
    if (sent.code !== 0) throw new TmuxError(502, firstStderrLine(sent.stderr));
    const entered = await run(target, ['send-keys', '-t', '=' + name + ':', 'Enter']);
    if (entered.code !== 0) throw new TmuxError(502, firstStderrLine(entered.stderr));
  }

  return { name };
}

export async function launchAgentInSession(
  target: Target,
  name: string,
  agent: LaunchAgent,
): Promise<void> {
  const augmented = await prepareAgentCommand(target, agent);

  const set = await run(target, [
    'set-option',
    '-t',
    '=' + name + ':',
    '-q',
    AGENT_OPTION,
    agentInitialValue(agent),
  ]);
  if (set.code !== 0) {
    if (/can't find session|session not found|no server running/i.test(set.stderr)) {
      throw new TmuxError(404, `session "${name}" not found`);
    }
    throw new TmuxError(502, firstStderrLine(set.stderr));
  }

  const send = await run(target, ['send-keys', '-t', '=' + name + ':', '-l', augmented.command]);
  if (send.code !== 0) throw new TmuxError(502, firstStderrLine(send.stderr));
  const enter = await run(target, ['send-keys', '-t', '=' + name + ':', 'Enter']);
  if (enter.code !== 0) throw new TmuxError(502, firstStderrLine(enter.stderr));
}

export async function renameSession(
  target: Target,
  name: string,
  newName: string,
): Promise<void> {
  if (!isValidSessionName(newName)) throw new TmuxError(400, 'invalid new session name');
  const r = await run(target, ['rename-session', '-t', '=' + name, newName]);
  if (r.code === 0) {
    existingTerminal(target.id, name)?.rename(newName);
    return;
  }
  if (/can't find session|session not found/i.test(r.stderr)) {
    throw new TmuxError(404, `session "${name}" not found`);
  }
  if (/duplicate session/i.test(r.stderr)) {
    throw new TmuxError(409, `session "${newName}" already exists`);
  }
  throw new TmuxError(502, firstStderrLine(r.stderr));
}

export async function killSession(target: Target, name: string): Promise<void> {
  const r = await run(target, ['kill-session', '-t', '=' + name]);
  if (r.code === 0) return;
  if (/can't find session|session not found|no server running/i.test(r.stderr)) {
    throw new TmuxError(404, `session "${name}" not found`);
  }
  throw new TmuxError(502, firstStderrLine(r.stderr));
}

export async function listWindows(target: Target, name: string): Promise<WindowInfo[]> {
  const r = await run(target, ['list-windows', '-t', '=' + name, '-F', WINDOW_FORMAT]);
  if (r.code === 0) return parseWindows(r.stdout);
  if (/can't find session|session not found|no server running/i.test(r.stderr)) {
    throw new TmuxError(404, `session "${name}" not found`);
  }
  throw new TmuxError(502, firstStderrLine(r.stderr));
}
