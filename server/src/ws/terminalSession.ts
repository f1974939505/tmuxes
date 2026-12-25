import { randomUUID } from 'node:crypto';
import { ClientSwitchError, controlClient } from '../tmux/client.js';
import { isExistingSessionName } from '../validate.js';
import { rawInput } from './rawInput.js';
import { spawnPty, type PtyProcess } from '../ptyProcess.js';
import { homedir } from 'node:os';
import type { WebSocket } from 'ws';
import type { Target } from '../targets.js';
import { attachArgv } from '../tmux/builder.js';
import { resolveExecutable } from '../exe.js';
import { classifySsh } from './sshState.js';
import type { ClientControl, ServerControl, SshState } from './protocol.js';
import { log } from '../logger.js';
import { TerminalScreen } from '../terminalScreen.js';
import { blockSshTarget, sshConnectionGeneration } from '../sshManagement.js';

const HEARTBEAT_MS = 30_000;
const HIGH_WATER = 1 << 20; // slow viewers never pause the PTY
const KILL_GRACE_MS = 2_000;

interface SwitchRequest { session: string; seq: number; identity?: string }
const MAX_BACKLOG = 4 * HIGH_WATER;

/** A verified view reuses the same tmux client across sessions. Legacy clients
 * and targets without process identity support retain session-based reuse. */
export class TerminalSession {
  private readonly token?: string;
  private initialized = false;
  private owned?: { clientPid: number; serverPid: number };
  private version = 0;
  private firstDataTimer?: NodeJS.Timeout;
  private readonly diagnosticId = randomUUID().slice(0, 8);
  get starting(): boolean { return !this.disposed && !this.initialized && !!this.view; }
  /** Bind poll results to this exact attachment and switch generation. */
  movementWatcher() {
    const owned = this.owned, version = this.version;
    if (!owned || this.blocked || this.disposed || !this.clients.size) return undefined;
    return (pid: number, server: number, session: string, identity: string) => {
      if (pid !== owned.clientPid || server !== owned.serverPid || this.version !== version ||
          this.blocked || this.disposed || this.session === session || !isExistingSessionName(session)) return;
      this.rename(session);
      this.version++;
      this.sendControl({ type: 'moved', session, identity });
    };
  }
  private switching = false;
  private wanted?: SwitchRequest;
  private pendingControl?: AbortController;
  private blocked = false;
  private readonly viewers = new Map<WebSocket, { outstanding: number; skipped: boolean; restoring: boolean }>();
  get idle(): boolean { return !this.disposed && !this.clients.size && !this.pendingClients.size && !this.switching; }
  get targetId(): string { return this.target.id; }

  private readonly ptyProc: PtyProcess;
  private disposed = false;
  private clients = new Map<WebSocket, boolean>();
  private pendingClients = new Set<WebSocket>();
  private readonly screen: TerminalScreen;
  private sizeOwner?: WebSocket;
  private sizes = new Map<WebSocket, { cols: number; rows: number }>();
  key: string;
  private heartbeat?: NodeJS.Timeout;
  private killTimer?: NodeJS.Timeout;
  /** Scan ssh output for failure/prompt states until the link looks healthy. */
  private sshScanBudget: number;
  private sshFailure?: SshState;
  private readonly sshGeneration?: number;

  constructor(
    ws: WebSocket,
    private readonly target: Target,
    private session: string,
    cols: number,
    rows: number,
    public view?: string,
    identity?: string,
  ) {
    this.key = `${target.id}/${session}`;
    this.sshGeneration = sshConnectionGeneration(target);
    this.screen = new TerminalScreen(cols, rows, paused => {
      if (paused) this.ptyProc.pause?.(); else this.ptyProc.resume?.();
    });
    this.sshScanBudget = target.kind === 'ssh' ? 8192 : 0;

    this.token = view ? randomUUID() : undefined;
    const { file, args } = attachArgv(target, session, this.token);
    // node-pty on Windows needs a full exe path (no PATH/.exe resolution).
    this.ptyProc = spawnPty(resolveExecutable(file), args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: homedir(),
      env: { ...process.env, TERM: 'xterm-256color' },
    });

    log.info(`terminal open id=${this.diagnosticId} kind=${target.kind} mode=${view ? 'view' : 'session'}`);
    this.ptyProc.onData((data) => this.onPtyData(data));
    this.ptyProc.onExit(({ exitCode }) => this.onPtyExit(exitCode));

    this.heartbeat = setInterval(() => this.tick(), HEARTBEAT_MS);
    this.attach(ws, cols, rows, session, identity);
  }

  /** Browser remounts and tab switches reuse the PTY instead of reopening SSH. */
  attach(ws: WebSocket, cols: number, rows: number, session = this.session, identity?: string): void {
    if (this.disposed) { ws.close(); return; }
    ws.on('message', (data, isBinary) => { if (this.clients.has(ws)) this.onClientMessage(ws, data, isBinary); });
    this.pendingClients.add(ws);
    if (this.view) {
      this.blocked = true;
      this.version++;
      this.wanted = { session, identity, seq: 0 };
      this.viewers.set(ws, { outstanding: 0, skipped: false, restoring: false });
    }
    this.sizes.set(ws, { cols, rows });
    const detach = () => this.detach(ws);
    ws.on('close', detach);
    ws.on('error', detach);
    ws.on('pong', () => { if (this.clients.has(ws)) this.clients.set(ws, true); });
    if (!this.sizeOwner) this.claimSize(ws);
    this.screen.snapshot(screen => {
      if (this.disposed) return;
      if (!this.pendingClients.delete(ws) || ws.readyState !== ws.OPEN) return;
      if (!screen) { this.detach(ws); ws.close(1011, 'Terminal snapshot unavailable'); return; }
      ws.send(JSON.stringify({ type: 'restore', ...screen }));
      this.clients.set(ws, true);
      if (this.view) void this.switchView();
      else ws.send(JSON.stringify({ type: 'ready', target: this.target.id, session: this.session }));
    });
  }

  private detach(ws: WebSocket): void {
    this.clients.delete(ws);
    this.viewers.delete(ws);
    this.pendingClients.delete(ws);
    this.sizes.delete(ws);
    if (this.sizeOwner === ws) this.sizeOwner = undefined;
  }

  private async switchView(): Promise<void> {
    if (!this.token || this.switching || this.disposed || !this.initialized || !this.clients.size) return;
    this.switching = true;
    try {
      while (this.wanted && this.clients.size && !this.disposed) {
        const request = this.wanted;
        this.wanted = undefined;
        const controller = this.pendingControl = new AbortController();
        try {
          const info = await controlClient(this.target, this.token, request.session, request.identity ?? '',
            request.session === this.session && !request.seq ? 'verify' : 'switch', controller.signal, this.owned?.clientPid);
          if (this.disposed) return;
          this.owned = info;
          this.sshScanBudget = 0;
          this.sshFailure = undefined;
          this.rename(request.session);
          if (this.wanted || !this.clients.size) continue;
          this.blocked = false;
          this.sendControl({ type: 'ready', target: this.target.id, session: this.session, seq: request.seq, ...info });
        } catch (error) {
          if (!this.wanted && !this.disposed) {
            this.sendControl({ type: 'switchFailed', seq: request.seq,
              reason: error instanceof ClientSwitchError ? error.reason : 'unavailable',
              message: error instanceof ClientSwitchError ? error.message : 'Terminal control unavailable.' });
          }
        } finally { this.pendingControl = undefined; }
      }
    } finally { this.switching = false; }
  }

  rename(session: string): void {
    this.session = session;
    this.key = `${this.target.id}/${session}`;
  }

  private onPtyData(data: string): void {
    if (this.disposed) return;
    if (this.view && !this.initialized) {
      const ready = () => {
        if (this.disposed || this.initialized) return;
        this.initialized = true;
        clearTimeout(this.firstDataTimer);
        void this.switchView();
      };
      // OpenSSH and ConPTY may emit a banner before the remote client exists.
      if (/\x1b\[\?(?:1049|100[0236])h/.test(data)) ready();
      else this.firstDataTimer ??= setTimeout(ready, 1500);
    }
    if (data.includes('\x1b[?1049h')) this.sshScanBudget = 0;
    if (this.sshScanBudget > 0) {
      this.sshScanBudget -= data.length;
      const ssh = classifySsh(data);
      if (ssh) {
        if (ssh.state === 'authfail' || ssh.state === 'hostkey') this.sshFailure = ssh.state;
        this.sendControl({ type: 'ssh', state: ssh.state, message: ssh.message });
      }
    }
    if (!this.screen.write(data, () => this.sendBinary(Buffer.from(data, 'utf8')))) {
      log.warn(`Terminal parser overloaded id=${this.diagnosticId}; no automatic reconnect`);
      this.dispose();
    }
  }

  private onPtyExit(exitCode: number | null): void {
    // The management channel observes its own transport loss. A tmux exit
    // or a separate terminal's network failure must not kill that channel
    // before it can report the disconnect and arrange its single recovery.
    if (!this.disposed && this.sshFailure && exitCode === 255) blockSshTarget(this.target, this.sshGeneration);
    if (!this.disposed) log.info(`terminal exit id=${this.diagnosticId} kind=${this.target.kind} code=${exitCode} viewers=${this.clients.size} switching=${this.switching}`);
    this.sendControl({ type: 'exit', code: exitCode });
    this.closeWs(1000, 'pty exited');
    this.dispose();
  }

  private onClientMessage(ws: WebSocket, data: unknown, isBinary: boolean): void {
    if (this.disposed) return;
    if (isBinary) {
      // Raw keystrokes → straight into the PTY.
      if (this.blocked) return;
      const bytes = rawInput(data);
      const ack = () => {
        if (ws.readyState === ws.OPEN && this.clients.has(ws)) ws.send(JSON.stringify({ type: 'inputAck', bytes: bytes.length }));
      };
      if (this.ptyProc.writeConfirmed) this.ptyProc.writeConfirmed(bytes, ack);
      else { this.ptyProc.write(bytes); ack(); }
      return;
    }
    let msg: ClientControl;
    try {
      msg = JSON.parse(toBufferString(data)) as ClientControl;
    } catch {
      return; // ignore malformed control frames
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (msg.type === 'switch' && this.view && Number.isSafeInteger(msg.seq) && msg.seq > 0) {
      this.blocked = true;
      this.version++;
      // Reply to every sequenced switch. An ignored frame would leave the
      // viewer waiting forever and prevent even subsequent valid switches.
      if (!isExistingSessionName(msg.session) || (msg.identity !== undefined &&
          (typeof msg.identity !== 'string' || !/^\d+:\$\d+$/.test(msg.identity)))) {
        this.sendControl({ type: 'switchFailed', seq: msg.seq, reason: 'invalid', message: 'Unsupported session or identity.' });
        return;
      }
      this.wanted = msg;
      void this.switchView();
    } else if (msg.type === 'redraw' && this.token && !this.blocked && !this.pendingControl) {
      const abort = this.pendingControl = new AbortController();
      void controlClient(this.target, this.token, this.session, '', 'redraw', abort.signal)
        .catch(() => log.warn('Cannot refresh tmux client'))
        .finally(() => { if (this.pendingControl === abort) this.pendingControl = undefined; });
    } else if (msg.type === 'parsed' && Number.isSafeInteger(msg.bytes) && msg.bytes > 0) {
      const state = this.viewers.get(ws);
      if (state) {
        state.outstanding = Math.max(0, state.outstanding - msg.bytes);
        if (state.skipped && !state.restoring && state.outstanding < HIGH_WATER) {
          state.restoring = true;
          this.screen.snapshot(screen => {
            if (!this.clients.has(ws) || ws.readyState !== ws.OPEN) return;
            if (!screen) { ws.close(1011, 'Terminal snapshot unavailable'); return; }
            ws.send(JSON.stringify({ type: 'restore', ...screen }));
            state.restoring = state.skipped = false;
          });
        }
      }
    } else if (msg.type === 'resize') {
      const cols = clampDim(msg.cols);
      const rows = clampDim(msg.rows);
      if (cols && rows) {
        this.sizes.set(ws, { cols, rows });
        if (msg.claim === true || !this.sizeOwner || this.sizeOwner === ws) this.claimSize(ws);
      }
    } else if (msg.type === 'ping') {
      this.sendControl({ type: 'pong' });
    }
  }

  private claimSize(ws: WebSocket): void {
    const size = this.sizes.get(ws);
    if (!size) return;
    this.sizeOwner = ws;
    const { cols, rows } = size;
    this.screen.resizePty(this.ptyProc, cols, rows, () => {
      this.sendControl({ type: 'geometry', cols, rows });
    });
  }

  private sendBinary(buf: Buffer): void {
    if (this.disposed) return;
    for (const ws of this.clients.keys()) {
      if (ws.readyState !== ws.OPEN) { this.detach(ws); continue; }
      const state = this.viewers.get(ws);
      if (state) {
        if (state.skipped || state.outstanding >= 2 * HIGH_WATER) { state.skipped = true; continue; }
        state.outstanding += buf.length;
      }
      if (ws.bufferedAmount + buf.length > MAX_BACKLOG) {
        log.warn(`Slow terminal viewer detached id=${this.diagnosticId}; PTY kept alive`);
        this.detach(ws);
        ws.terminate();
        continue;
      }
      ws.send(buf, { binary: true }, error => { if (error) this.detach(ws); });
    }
  }

  private sendControl(msg: ServerControl): void {
    if (this.disposed) return;
    for (const ws of this.clients.keys()) if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg), { binary: false });
  }

  private tick(): void {
    for (const [ws, alive] of this.clients) {
      if (!alive) {
        log.warn(`terminal viewer missed heartbeat id=${this.diagnosticId}`);
        this.detach(ws);
        ws.terminate();
        continue;
      }
      this.clients.set(ws, false);
      try { ws.ping(); } catch { this.detach(ws); }
    }
  }

  private closeWs(code: number, reason: string): void {
    try {
      for (const ws of [...this.clients.keys(), ...this.pendingClients]) if (ws.readyState === ws.OPEN) ws.close(code, reason);
      this.pendingClients.clear();
      this.clients.clear();
      this.sizes.clear();
      this.sizeOwner = undefined;
    } catch {
      /* ignore */
    }
  }

  /** Idempotent teardown — called from PTY exit and server shutdown. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingControl?.abort();
    clearTimeout(this.firstDataTimer);
    this.viewers.clear();
    this.screen.dispose();

    if (this.heartbeat) clearInterval(this.heartbeat);

    try {
      this.ptyProc.kill(); // SIGHUP → tmux client detaches; session keeps running
    } catch {
      /* already gone */
    }
    // Force-kill if it lingers.
    this.killTimer = setTimeout(() => {
      try {
        if (process.platform !== 'win32') this.ptyProc.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, KILL_GRACE_MS);
    this.killTimer.unref?.();

    this.closeWs(1000, 'disposed');
    registry.delete(this);
  }
}

function toBufferString(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data);
}

function clampDim(n: unknown): number | null {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1000) return null;
  return n;
}

/** All live sessions, so the process can tear them down on shutdown. */
export const registry = new Set<TerminalSession>();

export function track(s: TerminalSession): void {
  registry.add(s);
}

export function existingTerminal(targetId: string, session: string): TerminalSession | undefined {
  return [...registry].find(item => !item.view && item.key === `${targetId}/${session}`);
}

export function disposeAll(): void {
  for (const s of [...registry]) s.dispose();
}

export function parkedTerminal(targetId: string, view: string, session: string): TerminalSession | undefined {
  const pool = [...registry].filter(item => item.view && item.targetId === targetId && item.idle);
  const match = pool.find(item => item.view === view) ?? pool.find(item => item.key === targetId + '/' + session) ?? pool[0];
  if (match) match.view = view;
  return match;
}
