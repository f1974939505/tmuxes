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
import { DisplayTickets, TerminalViewer } from './viewer.js';
import { config } from '../config.js';

const KILL_GRACE_MS = 2_000;

interface SwitchRequest { session: string; seq: number; identity?: string }

/** A verified view reuses the same tmux client across sessions. Legacy clients
 * and targets without process identity support retain session-based reuse. */
export class TerminalSession {
  private readonly token?: string;
  private initialized = false;
  private owned?: { clientPid: number; serverPid: number };
  private version = 0;
  private firstDataTimer?: NodeJS.Timeout;
  private waitingForScreen = false;
  private readonly diagnosticId = randomUUID().slice(0, 8);
  private readonly tickets = new DisplayTickets();
  get currentGeneration(): boolean {
    return this.target.kind !== 'ssh' || this.sshGeneration === sshConnectionGeneration(this.target);
  }
  startingFor(target: Target): boolean {
    if (this.disposed || this.initialized || this.target.kind !== 'ssh' || !this.currentGeneration) return false;
    return this.target.id === target.id || (this.sshGeneration !== undefined &&
      this.sshGeneration === sshConnectionGeneration(target));
  }
  /** Bind poll results to this exact attachment and switch generation. */
  movementWatcher() {
    const owned = this.owned, version = this.version;
    if (!owned || this.blocked || this.disposed || !this.currentGeneration ||
        (!this.clients.size && !this.tickets.available)) return undefined;
    return (pid: number, server: number, session: string, identity: string) => {
      if (pid !== owned.clientPid || server !== owned.serverPid || this.version !== version ||
          this.blocked || this.disposed || !this.currentGeneration || !isExistingSessionName(session) ||
          (this.session === session && this.sessionIdentity === identity)) return;
      // An already scheduled inventory may notice an external switch while
      // the browser is asleep. Never hand the previous display to a new session.
      this.tickets.clear();
      this.rename(session);
      this.sessionIdentity = identity;
      this.version++;
      this.sendControl({ type: 'moved', session, identity });
    };
  }
  private switching = false;
  private wanted?: SwitchRequest;
  private pendingControl?: AbortController;
  private blocked = false;
  private unusedSince?: number;
  private sessionIdentity?: string;
  private verificationFailed = false;
  private readonly viewers = new Map<WebSocket, TerminalViewer>();
  get idle(): boolean { return !this.disposed && !this.clients.size && !this.pendingClients.size && !this.switching; }
  get targetId(): string { return this.target.id; }
  get identity(): string | undefined { return this.sessionIdentity; }
  get parkedSince() { return this.idle && !this.pendingControl ? this.unusedSince : undefined; }
  get failedView() { return this.verificationFailed; }

  private readonly ptyProc: PtyProcess;
  private disposed = false;
  private clients = new Set<WebSocket>();
  private pendingClients = new Set<WebSocket>();
  private readonly screen: TerminalScreen;
  private sizeOwner?: WebSocket;
  private sizes = new Map<WebSocket, { cols: number; rows: number }>();
  key: string;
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
    this.sessionIdentity = identity;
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

    log.info(`terminal open id=${this.diagnosticId} kind=${target.kind} mode=${view ? 'view' : 'session'} generation=${this.sshGeneration ?? 0}`);
    this.ptyProc.onData((data) => this.onPtyData(data));
    this.ptyProc.onExit(({ exitCode }) => this.onPtyExit(exitCode));

    this.attach(ws, cols, rows, session, identity);
  }

  /** Browser remounts and tab switches reuse the PTY instead of reopening SSH. */
  attach(ws: WebSocket, cols: number, rows: number, session = this.session, identity?: string): void {
    if (this.disposed) { ws.close(); return; }
    if (!this.currentGeneration) { ws.close(4003, 'SSH generation changed'); return; }
    if (this.unusedSince !== undefined) log.info(`terminal reuse id=${this.diagnosticId} parkedMs=${Date.now() - this.unusedSince}`);
    if (this.view) this.tickets.clear();
    this.bindViewer(ws, cols, rows, session, identity, false);
  }

  // This path only streams the local emulator of the original, already
  // attached PTY. No attach/switch/verify, login, new PTY or PTY resize.
  resumeDisplay(ws: WebSocket, ticket: string, session: string, identity: string | undefined, view: string | undefined): boolean {
    if (this.disposed || this.view !== view || this.session !== session || this.sessionIdentity !== identity ||
        !this.currentGeneration || this.blocked || this.switching || this.wanted ||
        (this.view && (!this.idle || !this.owned)) || !this.tickets.consume(ticket)) return false;
    this.bindViewer(ws, 0, 0, session, identity, true);
    return true;
  }

  private bindViewer(ws: WebSocket, cols: number, rows: number, session: string, identity: string | undefined, resume: boolean) {
    this.unusedSince = undefined;
    this.version++;
    const viewer = new TerminalViewer(ws, `id=${this.diagnosticId} kind=${this.target.kind}`,
      receive => this.screen.snapshot(receive), ticket => this.detach(ws, ticket));
    this.viewers.set(ws, viewer);
    ws.on('message', (data, isBinary) => this.onClientMessage(ws, data, isBinary));
    this.pendingClients.add(ws);
    if (this.view && !resume) {
      this.blocked = true;
      this.wanted = { session, identity, seq: 0 };
    }
    if (!resume) {
      this.sizes.set(ws, { cols, rows });
      if (!this.sizeOwner) this.claimSize(ws);
    }
    this.screen.snapshot(screen => {
      if (this.disposed) return;
      if (!this.pendingClients.delete(ws)) return;
      if (ws.readyState !== ws.OPEN) { this.detach(ws); return; }
      if (!screen) { this.detach(ws); ws.close(1011, 'Terminal snapshot unavailable'); return; }
      if (!this.currentGeneration || (resume && (this.session !== session || this.sessionIdentity !== identity))) {
        this.detach(ws); ws.close(4004, 'Display changed'); return;
      }
      ws.send(JSON.stringify({ type: 'restore', ...screen }));
      this.clients.add(ws);
      if (this.view && !resume) void this.switchView();
      else {
        if (resume) log.info(`viewer resumed id=${this.diagnosticId} kind=${this.target.kind} generation=${this.sshGeneration ?? 0}`);
        ws.send(JSON.stringify({ type: 'ready', target:this.target.id, session:this.session,
          identity:this.sessionIdentity, displayTicket:viewer.issueTicket() }));
      }
    });
  }

  private detach(ws: WebSocket, ticket?: string): void {
    if (!this.disposed && !this.blocked && !this.switching && this.currentGeneration) this.tickets.park(ticket);
    this.clients.delete(ws);
    this.viewers.get(ws)?.dispose();
    this.viewers.delete(ws);
    this.pendingClients.delete(ws);
    this.sizes.delete(ws);
    if (this.sizeOwner === ws) this.sizeOwner = undefined;
    if (!this.disposed && !this.clients.size && !this.pendingClients.size) {
      this.unusedSince = Date.now();
      log.info(`terminal parked id=${this.diagnosticId} mode=${this.view ? 'view' : 'session'}`);
    }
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
          if (!this.currentGeneration) throw new ClientSwitchError('unavailable', 'SSH generation changed');
          const info = await controlClient(this.target, this.token, request.session, request.identity ?? '',
            request.session === this.session && !request.seq ? 'verify' : 'switch', controller.signal, this.owned?.clientPid);
          if (this.disposed) return;
          if (!this.currentGeneration) throw new ClientSwitchError('unavailable', 'SSH generation changed');
          this.owned = info;
          this.verificationFailed = false;
          this.sessionIdentity = request.identity ?? info.identity;
          this.sshScanBudget = 0;
          this.sshFailure = undefined;
          this.rename(request.session);
          if (this.wanted || !this.clients.size) continue;
          this.blocked = false;
          this.sendControl({ type: 'ready', target: this.target.id, session: this.session, seq: request.seq, ...info });
        } catch (error) {
          if (!this.wanted && !this.disposed) {
            const reason = error instanceof ClientSwitchError ? error.reason : 'unavailable';
            if (!this.owned && reason === 'dedicated') this.verificationFailed = true;
            log.warn(`terminal control failed id=${this.diagnosticId} kind=${this.target.kind} reason=${reason} initial=${!request.seq}`);
            this.sendControl({ type: 'switchFailed', seq: request.seq,
              reason,
              message: error instanceof ClientSwitchError ? error.message : 'Terminal control unavailable.' });
          }
        } finally { this.pendingControl = undefined; }
      }
    } finally { this.switching = false; }
  }

  rename(session: string): void {
    if (session !== this.session) this.tickets.clear();
    this.session = session;
    this.key = `${this.target.id}/${session}`;
  }

  private onPtyData(data: string): void {
    if (this.disposed) return;
    if (!this.view) this.initialized = true;
    if (this.view && !this.initialized) {
      const ready = () => {
        if (this.disposed || this.initialized) return;
        this.initialized = true;
        clearTimeout(this.firstDataTimer);
        void this.switchView();
      };
      // OpenSSH and ConPTY may emit a banner before the remote client exists.
      if (/\x1b\[\?(?:1049|100[0236])h/.test(data)) ready();
      else if (!this.firstDataTimer || (this.waitingForScreen && /\x1b\[[\d;]*[HJr]/.test(data))) {
        // A login banner alone is not evidence that tmux is ready. Avoid
        // misclassifying a slow login as a client that needs a second PTY.
        clearTimeout(this.firstDataTimer);
        this.waitingForScreen = this.target.kind === 'ssh' && !/\x1b\[[\d;]*[HJr]/.test(data);
        this.firstDataTimer = setTimeout(ready, this.waitingForScreen ? config.ssh.connectTimeoutTty * 1000 : 1500);
      }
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
    if (!this.disposed) log.info(`terminal exit id=${this.diagnosticId} kind=${this.target.kind} code=${exitCode} viewers=${this.clients.size} switching=${this.switching} generation=${this.sshGeneration ?? 0} failure=${this.sshFailure ?? 'unknown'}`);
    this.sendControl({ type: 'exit', code: exitCode });
    this.closeWs(1000, 'pty exited');
    this.dispose();
  }

  private onClientMessage(ws: WebSocket, data: unknown, isBinary: boolean): void {
    const viewer = this.viewers.get(ws);
    if (!viewer || this.disposed) return;
    if (isBinary) {
      if (!this.clients.has(ws)) return;
      viewer.heard();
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
    viewer.control(msg);
    if (!this.clients.has(ws)) return;
    if (msg.type === 'switch' && this.view && Number.isSafeInteger(msg.seq) && msg.seq > 0) {
      viewer.heard();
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
    } else if (msg.type === 'redraw' && this.token && !this.blocked && !this.pendingControl && this.currentGeneration) {
      const abort = this.pendingControl = new AbortController();
      void controlClient(this.target, this.token, this.session, '', 'redraw', abort.signal)
        .catch(() => log.warn('Cannot refresh tmux client'))
        .finally(() => { if (this.pendingControl === abort) this.pendingControl = undefined; });
    } else if (msg.type === 'resize') {
      const cols = clampDim(msg.cols);
      const rows = clampDim(msg.rows);
      if (cols && rows) {
        viewer.heard();
        this.sizes.set(ws, { cols, rows });
        if (msg.claim === true || !this.sizeOwner || this.sizeOwner === ws) this.claimSize(ws);
      }
    } else if (msg.type === 'ping') {
      viewer.heard();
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
    for (const ws of this.clients) this.viewers.get(ws)?.output(buf);
  }

  private sendControl(msg: ServerControl): void {
    if (this.disposed) return;
    for (const ws of this.clients) if (ws.readyState === ws.OPEN) {
      const frame = msg.type === 'ready' ? { ...msg, displayTicket:this.viewers.get(ws)?.issueTicket() } : msg;
      ws.send(JSON.stringify(frame), { binary: false });
    }
  }

  private closeWs(code: number, reason: string): void {
    try {
      for (const ws of [...this.clients, ...this.pendingClients]) if (ws.readyState === ws.OPEN) ws.close(code, reason);
      this.pendingClients.clear();
      this.clients.clear();
      this.sizes.clear();
      this.sizeOwner = undefined;
    } catch {
      /* ignore */
    }
  }

  // Capture the attachment generation, not just its name. A stale policy
  // response must never retire a terminal that has been used again.
  retirement() {
    const version = this.version;
    const server = this.sessionIdentity?.split(':')[0];
    return (safeServer: string) => {
      if (!server || safeServer !== server || this.version !== version || this.parkedSince === undefined) return;
      log.info(`terminal retired id=${this.diagnosticId} reason=idle parkedMs=${Date.now() - this.parkedSince}`);
      this.dispose();
    };
  }

  /** Idempotent teardown — called from PTY exit and server shutdown. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingControl?.abort();
    clearTimeout(this.firstDataTimer);
    for (const viewer of this.viewers.values()) viewer.dispose();
    this.viewers.clear();
    this.tickets.clear();
    this.screen.dispose();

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

export function existingTerminal(targetId: string, session: string, identity?: string): TerminalSession | undefined {
  return [...registry].find(item => !item.view && item.currentGeneration && item.key === `${targetId}/${session}` &&
    (identity === undefined || item.identity === identity));
}

export function disposeAll(): void {
  for (const s of [...registry]) s.dispose();
}

export function parkedTerminal(targetId: string, view: string, session: string): TerminalSession | undefined {
  const pool = [...registry].filter(item => item.view && item.targetId === targetId && item.idle && item.currentGeneration);
  const match = pool.find(item => item.view === view) ?? pool.find(item => item.key === targetId + '/' + session) ?? pool[0];
  if (match) match.view = view;
  return match;
}

// Piggyback on normal inventory refreshes. No timer, connection, probe or
// login is started here. Keep recently parked clients for rapid navigation.
export function retirementCandidates(targetId: string, now = Date.now()) {
  const parked = [...registry].filter(t => t.targetId === targetId && t.parkedSince !== undefined && t.identity)
    .sort((a,b) => b.parkedSince! - a.parkedSince!);
  return parked.filter((t,index) => {
    const age = now - t.parkedSince!;
    const duplicate = t.failedView && [...registry].some(other =>
      !other.view && other.key === t.key && other.identity === t.identity);
    return !t.currentGeneration || duplicate || age >= 30 * 60_000 || (index >= 3 && age >= 60_000);
  }).map(t => t.retirement());
}
