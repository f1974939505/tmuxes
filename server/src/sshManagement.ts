import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { CommandResult, RunOptions } from './exec.js';
import { config } from './config.js';
import { sshDestination, type Target } from './targets.js';
import { sshClientArgs } from './tmux/builder.js';
import { classifySsh } from './ws/sshState.js';
import { log } from './logger.js';

interface RemoteCommand {
  command: string;
  input?: string;
}

interface PendingCommand {
  id: string;
  resolve: (result: CommandResult) => void;
  timer?: NodeJS.Timeout;
  encoded?: boolean;
}

const SENSITIVE_SSH_OPTIONS = new Set([
  '-B',
  '-b',
  '-c',
  '-D',
  '-E',
  '-e',
  '-F',
  '-I',
  '-i',
  '-J',
  '-L',
  '-l',
  '-m',
  '-O',
  '-o',
  '-p',
  '-Q',
  '-R',
  '-S',
  '-W',
  '-w',
]);

const sessions = new Map<string, SshManagementSession>();
const connecting = new Map<string, Promise<CommandResult>>();
const recoveryTimers = new Map<string, NodeJS.Timeout>();
const RECOVERY_DELAY_MS = 5_000;
let nextGeneration = 0;
let stopping = false;

function targetKey(target: Target): string {
  return `${sshDestination(target)}:${target.port ?? 22}`;
}

function splitSshArgs(args: string[]): { connectArgs: string[]; remoteArgs: string[] } {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (SENSITIVE_SSH_OPTIONS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return { connectArgs: args.slice(0, i + 1), remoteArgs: args.slice(i + 1) };
  }
  return { connectArgs: args, remoteArgs: [] };
}

function commandFromSshArgv(file: string, args: string[], input?: string): RemoteCommand {
  if (file !== 'ssh') return { command: '', input };
  const { remoteArgs } = splitSshArgs(args);
  return { command: remoteArgs.join(' '), input };
}

function connectArgsFor(target: Target): string[] {
  const argv = sshClientArgs(target, {
    batchMode: true,
    connectTimeout: config.ssh.connectTimeoutMgmt,
    multiplex: true,
  });
  const { connectArgs } = splitSshArgs(argv.slice(1));
  return ['-T', ...connectArgs, 'sh'];
}

function encodeInput(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64').replace(/(.{76})/g, '$1\n');
}

function decodePayload(payload: string): string {
  return Buffer.from(payload.replace(/\s+/g, ''), 'base64').toString('utf8');
}

function scriptFor(id: string, command: string, input?: string, memoryOnly = false, encoded = false, maxBytes = 10 * 1024 * 1024): string {
  const inputMarker = `__TMUXES_INPUT_${id}__`;
  const begin = `__TMUXES_BEGIN_${id}__`;
  const stderr = `__TMUXES_STDERR_${id}__`;
  const end = `__TMUXES_END_${id}__`;
  const run = input === undefined
    ? `( ${command} ) < /dev/null`
    : `base64 -d <<'${inputMarker}' | ( ${command} )\n${encodeInput(input)}\n${inputMarker}`;

  if (memoryOnly && input === undefined) {
    // New message/media reads have bounded, NUL-free JSON/base64 stdout.
    // Keep that content in memory even on the remote side. No scratch files
    // survive a disconnect; shared-channel framing and exit status stay intact.
    return [
      `__tmuxes_memory=$( ${run} 2>&1 )`,
      `__tmuxes_code=$?`,
      `printf '\\n${begin}\\n%s\\n' "$__tmuxes_code"`,
      encoded ? `printf '%s' "$__tmuxes_memory"` : `printf '%s' "$__tmuxes_memory" | base64`,
      `printf '\\n${stderr}\\n\\n${end}\\n'`,
      `unset __tmuxes_memory`,
    ].join('\n') + '\n';
  }

  return [
    `__tmuxes_out=$(mktemp "\${TMPDIR:-/tmp}/tmuxes-out.XXXXXX") || exit 125`,
    `__tmuxes_err=$(mktemp "\${TMPDIR:-/tmp}/tmuxes-err.XXXXXX") || { rm -f "$__tmuxes_out"; exit 125; }`,
    `{ ${run}\n} > "$__tmuxes_out" 2> "$__tmuxes_err"`,
    `__tmuxes_code=$?`,
    `if [ "$(wc -c < "$__tmuxes_out")" -gt ${Math.min(10 * 1024 * 1024, maxBytes)} ] || [ "$(wc -c < "$__tmuxes_err")" -gt 524288 ]; then`,
    `  : > "$__tmuxes_out"; printf '%s' 'Output too large to display' > "$__tmuxes_err"; __tmuxes_code=1`,
    'fi',
    `printf '\\n${begin}\\n'`,
    `printf '%s\\n' "$__tmuxes_code"`,
    `base64 < "$__tmuxes_out"`,
    `printf '\\n${stderr}\\n'`,
    `base64 < "$__tmuxes_err"`,
    `printf '\\n${end}\\n'`,
    `rm -f "$__tmuxes_out" "$__tmuxes_err"`,
  ].join('\n') + '\n';
}

class SshManagementSession {
  readonly generation = ++nextGeneration;
  private readonly child: ChildProcessWithoutNullStreams;
  private queue: { command: string; input?: string; opts: RunOptions; at: number;
    resolve: (result: CommandResult) => void }[] = [];
  private running = false;
  private stdout = '';
  private sshStderr = '';
  private recoverySuppressed = false;
  closed = false;
  ready = false;
  private pending?: PendingCommand;

  private closedBy?: 'pipe' | 'timeout' | 'overflow' | 'process';

  constructor(target: Target, private readonly canRecover: boolean) {
    log.info(`ssh management starting generation=${this.generation} trigger=${canRecover ? 'manual' : 'recovery'}`);
    this.child = spawn('ssh', connectArgsFor(target), { shell: false, windowsHide: true });
    this.child.stdin.on('error', () => { this.closedBy ??= 'pipe'; this.dispose(false); });
    this.child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk.toString('utf8')));
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.sshStderr = (this.sshStderr + chunk.toString('utf8')).slice(-65536);
    });
    this.child.on('error', (err) => {
      this.closedBy ??= 'process';
      this.finishPending(null, null, err.message);
      this.dispose();
    });
    this.child.once('close', (code, signal) => {
      const failure = classifySsh(this.sshStderr)?.state;
      const recover = !this.recoverySuppressed && this.ready && this.canRecover && code === 255
        && failure !== 'authfail' && failure !== 'hostkey';
      const reason = this.closedBy ?? failure ?? (code === 255 ? 'ssh-error' : 'closed');
      log.info(`ssh management exit generation=${this.generation} code=${code} reason=${reason} ready=${this.ready} recoveryEligible=${recover}`);
      this.closed = true;
      this.finishPending(code, signal, this.sshStderr || 'ssh connection closed');
      if (recover) scheduleRecovery(target, this);
    });
  }

  dispose(suppressRecovery = true): void {
    // EPIPE can precede the child's transport exit. It suspends reads but
    // leaves the exit handler to decide whether the one retry is appropriate.
    if (suppressRecovery) this.recoverySuppressed = true;
    if (this.closed) return;
    this.closed = true;
    this.finishPending(255, null, 'ssh management channel closed');
    try {
      this.child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }

  run(command: string, input: string | undefined, opts: RunOptions): Promise<CommandResult> {
    if (this.closed) return Promise.resolve(offline());
    if (this.queue.length >= (opts.priority === 'control' ? 128 : 120))
      return Promise.resolve({ code: 1, signal: null, stdout: '', stderr: 'Target busy. Retry after pending work finishes.' });
    return new Promise(resolve => {
      this.queue.push({ command, input, opts, at: Date.now(), resolve });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const weight = { control: 0, interactive: 1, normal: 2, bulk: 3 };
      while (this.queue.length) {
        const score = (item: typeof this.queue[number]) => item.at + 1000 * weight[item.opts.priority ?? 'normal'];
        this.queue.sort((a, b) => score(a) - score(b));
        const item = this.queue.shift()!;
        const { command, input, opts } = item;
        if (this.closed) { item.resolve(offline()); continue; }
        if (opts.signal?.aborted || Date.now() - item.at > (opts.timeoutMs ?? 15000)) {
          item.resolve({ code: 1, signal: null, stdout: '', stderr: 'Request cancelled or expired before execution' });
          continue;
        }
        try { item.resolve(await this.runNow(command, input, opts)); }
        catch { item.resolve(offline()); this.dispose(); }
      }
    } finally { this.running = false; }
  }

  private runNow(command: string, input: string | undefined, opts: RunOptions): Promise<CommandResult> {
    if (this.closed) return Promise.resolve({ code: 255, signal: null, stdout: '', stderr: 'ssh connection closed' });
    if (!command) return Promise.resolve({ code: 255, signal: null, stdout: '', stderr: 'missing remote command' });

    const id = randomUUID().replace(/-/g, '');
    return new Promise((resolve) => {
      const pending: PendingCommand = { id, resolve, encoded: opts.encoded };
      this.pending = pending;
      if (opts.timeoutMs) {
        pending.timer = setTimeout(() => {
          this.closedBy = 'timeout';
          log.warn(`ssh management timeout generation=${this.generation} priority=${opts.priority ?? 'normal'} ms=${opts.timeoutMs}`);
          this.resolvePending({ code: null, signal: 'SIGKILL', stdout: '', stderr: 'ssh command timed out' });
          this.dispose();
        }, opts.timeoutMs);
      }

      this.child.stdin.write(scriptFor(id, command, input, opts.memoryOnly, opts.encoded, opts.maxBytes), (err) => {
        if (err) { this.closedBy ??= 'pipe'; this.finishPending(null, null, err.message); this.dispose(false); }
      });
    });
  }

  private onStdout(chunk: string): void {
    this.stdout += chunk;
    const pending = this.pending;
    if (!pending) { this.stdout = this.stdout.slice(-65536); return; }
    if (this.stdout.length > 16 * 1024 * 1024) {
      this.closedBy = 'overflow';
      this.finishPending(255, null, 'ssh response exceeded size limit');
      this.dispose(); return;
    }

    const begin = `__TMUXES_BEGIN_${pending.id}__\n`;
    const stderr = `\n__TMUXES_STDERR_${pending.id}__\n`;
    const end = `\n__TMUXES_END_${pending.id}__`;
    const beginIndex = this.stdout.indexOf(begin);
    if (beginIndex < 0) return;
    const stderrIndex = this.stdout.indexOf(stderr, beginIndex + begin.length);
    if (stderrIndex < 0) return;
    const endIndex = this.stdout.indexOf(end, stderrIndex + stderr.length);
    if (endIndex < 0) return;

    const stdoutStart = beginIndex + begin.length;
    const codeLineEnd = this.stdout.indexOf('\n', stdoutStart);
    if (codeLineEnd < 0 || codeLineEnd > stderrIndex) return;

    const code = Number(this.stdout.slice(stdoutStart, codeLineEnd)) || 0;
    const payload = this.stdout.slice(codeLineEnd + 1, stderrIndex);
    const out = pending.encoded ? payload : decodePayload(payload);
    const err = decodePayload(this.stdout.slice(stderrIndex + stderr.length, endIndex));
    this.stdout = this.stdout.slice(endIndex + end.length);
    this.resolvePending({ code, signal: null, stdout: out, stderr: err });
  }

  private resolvePending(result: CommandResult): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(result);
  }

  private finishPending(code: number | null, signal: NodeJS.Signals | null, stderr: string): void {
    this.resolvePending({ code, signal, stdout: '', stderr });
  }
}

function cancelRecovery(key: string): void {
  const timer = recoveryTimers.get(key);
  if (timer) clearTimeout(timer);
  recoveryTimers.delete(key);
}

/** The established channel's exit is the sole trigger for automatic recovery. */
function scheduleRecovery(target: Target, lost: SshManagementSession): void {
  const key = targetKey(target);
  if (stopping || sessions.get(key) !== lost || recoveryTimers.has(key)) return;
  log.info(`ssh management recovery scheduled generation=${lost.generation} delayMs=${RECOVERY_DELAY_MS}`);
  const timer = setTimeout(() => {
    recoveryTimers.delete(key);
    if (!stopping && sessions.get(key) === lost) {
      void startConnection(target, false).catch(() => {});
    }
  }, RECOVERY_DELAY_MS);
  timer.unref();
  recoveryTimers.set(key, timer);
}

/** Called only by the explicit Connect/Reconnect endpoint. */
export function connectSshTarget(target: Target): Promise<CommandResult> {
  cancelRecovery(targetKey(target));
  return startConnection(target, true);
}

function startConnection(target: Target, canRecover: boolean): Promise<CommandResult> {
  const key = targetKey(target);
  if (stopping) return Promise.resolve(offline());
  const pending = connecting.get(key);
  if (pending) return pending;
  const existing = sessions.get(key);
  if (existing && !existing.closed && existing.ready) return Promise.resolve({ code: 0, signal: null, stdout: '', stderr: '' });
  if (existing && !existing.closed) return Promise.resolve(offline('SSH connection is already being established; no new connection attempted.'));
  // Both sources share one attempt across all browsers and target IDs.
  const attempt = Promise.resolve().then(async () => {
    if (stopping) return offline();
    const session = new SshManagementSession(target, canRecover);
    sessions.set(key, session);
    const result = await session.run('true', undefined, { timeoutMs: 10_000 });
    session.ready = result.code === 0 && !session.closed;
    log.info(`ssh management result generation=${session.generation} ready=${session.ready} trigger=${canRecover ? 'manual' : 'recovery'}`);
    if (!session.ready) session.dispose();
    return session.ready || result.code !== 0 ? result : offline();
  }).finally(() => { if (connecting.get(key) === attempt) connecting.delete(key); });
  connecting.set(key, attempt);
  return attempt;
}

function offline(message = 'SSH offline. Use Connect / Reconnect.'): CommandResult {
  return { code: 255, signal: null, stdout: '', stderr: message };
}

export function sshTargetConnected(target: Target): boolean {
  const session = sessions.get(targetKey(target));
  return !!session && !session.closed && session.ready;
}

export function sshTargetStatus(target: Target): 'connected' | 'connecting' | 'offline' {
  if (sshTargetConnected(target)) return 'connected';
  const key = targetKey(target);
  return connecting.has(key) || recoveryTimers.has(key) ? 'connecting' : 'offline';
}

export function sshConnectionGeneration(target: Target): number | undefined {
  return sessions.get(targetKey(target))?.generation;
}

export function blockSshTarget(target: Target, generation?: number): void {
  const key = targetKey(target);
  const session = sessions.get(key);
  // A delayed exit from an old terminal must not take a manual retry offline.
  if (generation !== undefined && session?.generation !== generation) return;
  cancelRecovery(key);
  session?.dispose();
}

export function disposeSshTargets(): void {
  stopping = true;
  for (const key of recoveryTimers.keys()) cancelRecovery(key);
  for (const session of sessions.values()) session.dispose();
}

export async function runSshManagementCommand(
  target: Target,
  file: string,
  args: string[],
  opts: RunOptions = {},
): Promise<CommandResult> {
  const { command, input } = commandFromSshArgv(file, args, opts.input);
  const session = sessions.get(targetKey(target));
  if (!session || session.closed || !session.ready) return offline();
  return session.run(command, input, opts);
}

