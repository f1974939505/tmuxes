import type { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { log } from '../logger.js';
import type { ScreenSnapshot } from '../terminalScreen.js';
import type { ClientControl } from './protocol.js';

// These pings stay on the loopback WebSocket. They never touch a PTY or SSH.
const HEARTBEAT_MS = 30_000;
const VISIBLE_MISSES = 3;
const BACKGROUND_MISSES = 120;
const MiB = 1024 * 1024;

type Snapshot = (receive: (frame: ScreenSnapshot | null) => void) => void;

// Single-use, runtime-only handles to lost displays on one PTY. Neither a
// session name nor a view ID authorizes a reconnect on the display channel.
export class DisplayTickets {
  private readonly parked = new Map<string, number>();
  get available() {
    for (const expiry of this.parked.values()) if (Date.now() < expiry) return true;
    return false;
  }
  park(ticket?: string) {
    if (!ticket) return;
    if (this.parked.size >= 16) this.parked.delete(this.parked.keys().next().value!);
    this.parked.set(ticket, Date.now() + 30 * 60_000);
  }
  consume(ticket: string) {
    const expiry = this.parked.get(ticket);
    this.parked.delete(ticket);
    return expiry !== undefined && Date.now() < expiry;
  }
  clear() { this.parked.clear(); }
}

/** Per-browser liveness and output budget. One stalled renderer must never
 * pause the PTY, another viewer or a management channel. */
export class TerminalViewer {
  private readonly heartbeat: NodeJS.Timeout;
  private missed = 0;
  private hidden = false;
  private focused = true;
  private outstanding = 0;
  private skipped = false;
  private restoring = false;
  private closed = false;
  private visibilityReported = false;
  private awaitingSnapshot = false;
  private ticket?: string;

  constructor(private readonly ws: WebSocket, private readonly label: string,
              private readonly snapshot: Snapshot, private readonly detach: (ticket?: string) => void) {
    ws.on('pong', this.heard);
    ws.on('close', this.onClose);
    ws.on('error', this.onError);
    this.heartbeat = setInterval(() => this.tick(), HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  readonly heard = () => { this.missed = 0; };
  issueTicket() { return this.ticket = randomUUID(); }

  private readonly onError = () => this.drop('socket-error');
  private readonly onClose = (code?: number, reason?: Buffer) => {
    if (this.closed) return;
    // Never log a browser-supplied reason, URL or display ticket.
    const navigation = code === 1000 && reason?.toString() === 'client navigated';
    log.info(`viewer close ${this.label} code=${code ?? 0} cause=${navigation ? 'navigation' : 'peer'} hidden=${this.hidden} focused=${this.focused}`);
    this.dispose();
    this.detach(navigation ? undefined : this.ticket);
  };

  dispose() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.ws.off('pong', this.heard);
    this.ws.off('close', this.onClose);
    this.ws.off('error', this.onError);
  }

  private drop(reason: string) {
    if (this.closed) return;
    log.warn(`viewer dropped ${this.label} reason=${reason} hidden=${this.hidden} focused=${this.focused} missed=${this.missed} pending=${this.outstanding}`);
    this.dispose();
    this.detach(this.ticket);
    this.ws.terminate();
  }

  private tick() {
    if (this.closed) return;
    if (this.missed >= (this.focused ? VISIBLE_MISSES : BACKGROUND_MISSES)) {
      this.drop('heartbeat');
      return;
    }
    this.missed++;
    try { this.ws.ping(); } catch { this.drop('ping-failed'); }
  }

  control(msg: ClientControl) {
    if (this.closed) return;
    if (msg.type === 'lifecycle' && ['freeze','resume','pagehide','pageshow'].includes(msg.event)) {
      this.heard();
      log.info(`viewer lifecycle ${this.label} event=${msg.event} persisted=${msg.persisted === true} hidden=${this.hidden} focused=${this.focused}`);
    } else if (msg.type === 'visibility' && typeof msg.hidden === 'boolean') {
      this.heard();
      this.visibilityReported = true;
      const focused = !msg.hidden && msg.focused !== false;
      if (msg.hidden === this.hidden && this.focused === focused) return;
      this.hidden = msg.hidden;
      this.focused = focused;
      log.info(`viewer visibility ${this.label} hidden=${this.hidden} focused=${this.focused}`);
      this.restore();
    } else if (msg.type === 'parsed' && Number.isSafeInteger(msg.bytes) && msg.bytes > 0) {
      this.heard();
      this.outstanding = Math.max(0, this.outstanding - msg.bytes);
      this.restore();
    } else if (msg.type === 'restored' && this.awaitingSnapshot) {
      this.heard();
      this.awaitingSnapshot = false;
      this.restore();
    }
  }

  output(buf: Buffer) {
    if (this.closed || this.ws.readyState !== this.ws.OPEN) return;
    if (this.hidden || this.skipped || this.outstanding + buf.length > 2 * MiB) {
      this.skipped = true;
      this.restore();
      return;
    }
    if (this.ws.bufferedAmount + buf.length > 4 * MiB) {
      this.drop('socket-backlog');
      return;
    }
    this.outstanding += buf.length;
    this.ws.send(buf, { binary: true }, error => { if (error) this.drop('send-failed'); });
  }

  private restore() {
    if (!this.skipped || this.hidden || this.restoring || this.awaitingSnapshot ||
        this.outstanding >= MiB || this.closed) return;
    this.restoring = true;
    this.snapshot(screen => {
      this.restoring = false;
      if (this.closed || this.hidden || this.ws.readyState !== this.ws.OPEN) return;
      // A fragmented control sequence may not yet have a safe cut point.
      // Wait for the next output instead of disconnecting or polling.
      if (!screen) return;
      this.skipped = false;
      this.awaitingSnapshot = this.visibilityReported;
      this.ws.send(JSON.stringify({ type:'restore', ...screen, acknowledge:this.awaitingSnapshot }));
    });
  }
}
