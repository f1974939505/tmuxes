import type { ClientControl } from '../../../server/src/ws/protocol';
import type { ServerControl } from '../types';

export interface TmuxSocket {
  sendInput(data: string): void;
  sendBinaryInput(data: string): void;
  resize(cols: number, rows: number, claim?: boolean): void;
  switchTo(session: string, identity?: string): boolean;
  redraw(): void;
  parsed(bytes: number): void;
  restored(): void;
  lifecycle(event: 'pagehide' | 'pageshow' | 'freeze' | 'resume', persisted?: boolean): void;
  visibility(hidden: boolean, focused: boolean): void;
  close(): void;
}

export interface TmuxSocketCallbacks {
  onOutput: (bytes: Uint8Array) => void;
  onControl: (msg: ServerControl) => void;
  onOpen: () => void;
  onSuspended?: () => void;
  onClose: (ev: CloseEvent) => void;
}

const encoder = new TextEncoder();
const FRAME = 32 * 1024;
const WINDOW = 128 * 1024;

// Only a foreground transition may recover a lost display. Keep its ticket
// in this component's memory, never in a URL, log or persistent browser store.
// A failed recovery cannot fall back to /ws or to a target connection.
export function createTmuxSocket(url: string, cb: TmuxSocketCallbacks): TmuxSocket {
  let hidden = false, focused = true, closed = false, suspended = false;
  let background = false, returned = 0;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let ticket: string | undefined;
  let session: string | undefined, identity: string | undefined;
  let lost: CloseEvent | undefined;
  let transport: TmuxSocket;

  const clearDeadline = () => {
    clearTimeout(deadline);
    deadline = undefined;
  };
  const recover = () => {
    if (closed || !suspended || hidden || !focused || !lost || !ticket || !session) return;
    const display = new URL(url);
    display.pathname = '/ws/resume';
    display.searchParams.set('session', session);
    if (identity) display.searchParams.set('identity',identity);
    else display.searchParams.delete('identity');
    const previous = lost, token = ticket;
    suspended = background = false;
    returned = 0;
    ticket = lost = undefined;
    try {
      transport = openTransport(display.href, handlers, token);
      deadline = setTimeout(() => {
        transport.close();
        cb.onClose(previous);
      }, 8000);
    } catch { cb.onClose(previous); }
  };
  const handlers: TmuxSocketCallbacks = {
    ...cb,
    onControl(message) {
      if (message.type === 'ready') {
        clearDeadline();
        ticket = message.displayTicket;
        session = message.session;
        identity = message.identity;
      } else if (message.type === 'moved') {
        session = message.session;
        identity = message.identity;
      } else if (message.type === 'exit' || message.type === 'switchFailed' || message.type === 'error') {
        clearDeadline();
        ticket = undefined;
      }
      cb.onControl(message);
    },
    onClose(event) {
      clearDeadline();
      if (closed) return;
      if (ticket && session && (hidden || !focused || (returned > 0 && Date.now() - returned <= 5000)) &&
          [1000,1001,1005,1006].includes(event.code)) {
        suspended = true;
        lost = event;
        cb.onSuspended?.();
        recover();
        return;
      }
      ticket = undefined;
      cb.onClose(event);
    },
  };
  transport = openTransport(url, handlers);
  return {
    sendInput: data => transport.sendInput(data),
    sendBinaryInput: data => transport.sendBinaryInput(data),
    resize: (cols,rows,claim) => transport.resize(cols,rows,claim),
    parsed: bytes => transport.parsed(bytes),
    redraw: () => transport.redraw(),
    restored: () => transport.restored(),
    lifecycle(event,persisted) {
      if (event === 'freeze' || event === 'pagehide') background = true;
      transport.lifecycle(event,persisted);
    },
    visibility(nextHidden,nextFocused) {
      hidden = nextHidden;
      focused = !nextHidden && nextFocused;
      if (!focused) background = true;
      else if (background) { background = false; returned = Date.now(); }
      if (suspended) recover();
      else transport.visibility(hidden,focused);
    },
    switchTo(next,id) {
      // A previous session's ticket and unconfirmed input must never carry
      // over across a switch, including switches racing a closing socket.
      ticket = lost = undefined;
      suspended = false;
      return transport.switchTo(next,id);
    },
    close() {
      closed = true;
      clearDeadline();
      ticket = lost = undefined;
      transport.close();
    },
  };
}

/** Bound input in flight. A switch waits for accepted input, then locks the
 * keyboard until the newest requested session has been confirmed. */
function openTransport(url: string, cb: TmuxSocketCallbacks, ticket?: string): TmuxSocket {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let failed = false, ready = false, seq = 0, outstanding = 0, queued = 0, parsed = 0;
  let pendingSwitch: { session: string; identity?: string; seq: number } | undefined;
  let pendingResize: { cols: number; rows: number; claim?: boolean } | undefined;
  const input: Uint8Array[] = [];
  let visibility: 'hidden' | 'blurred' | 'focused' | undefined;
  const send = (message: ClientControl) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  const flush = () => {
    if (!ready || ws.readyState !== WebSocket.OPEN) return;
    while (input.length && outstanding + input[0].length <= WINDOW) {
      const frame = input.shift()!;
      queued -= frame.length; outstanding += frame.length;
      ws.send(frame);
    }
    if (pendingSwitch) {
      if (outstanding || queued) return;
      ready = false;
      send({ type: 'switch', ...pendingSwitch });
      pendingSwitch = undefined;
    } else if (pendingResize) {
      send({ type: 'resize', ...pendingResize });
      pendingResize = undefined;
    }
  };
  const queue = (data: Uint8Array) => {
    if (!ready || pendingSwitch || !data.length || ws.readyState !== WebSocket.OPEN) return;
    if (queued + data.length > 8 * 1024 * 1024) {
      cb.onControl({ type: 'error', message: 'Input too large. Paste smaller sections.' }); return;
    }
    queued += data.length;
    for (let i = 0; i < data.length; i += FRAME) input.push(data.subarray(i, i + FRAME));
    flush();
  };
  ws.onopen = () => {
    if (ticket) ws.send(ticket);
    cb.onOpen();
  };
  ws.onclose = (ev) => {
    ready = false;
    input.length = 0;
    pendingResize = pendingSwitch = undefined;
    cb.onClose(ev);
  };
  ws.onmessage = ev => {
    if (typeof ev.data !== 'string') { cb.onOutput(new Uint8Array(ev.data as ArrayBuffer)); return; }
    let message: ServerControl;
    try { message = JSON.parse(ev.data); } catch { return; }
    if (message?.type === 'inputAck') {
      outstanding = Math.max(0, outstanding - message.bytes);
    } else if (message?.type === 'ready' || message?.type === 'switchFailed') {
      if (pendingSwitch) { ready = true; flush(); return; }
      if ((message.seq ?? 0) !== seq) return;
      ready = message.type === 'ready';
      failed = !ready;
      cb.onControl(message);
    } else if (message.type !== 'moved' || (ready && !pendingSwitch)) cb.onControl(message);
    flush();
  };
  return {
    sendInput(data) { queue(encoder.encode(data)); },
    sendBinaryInput(data) { queue(Uint8Array.from(data, c => c.charCodeAt(0) & 255)); },
    switchTo(session, identity) {
      if (ws.readyState > WebSocket.OPEN) return false;
      if (failed) { failed = false; ready = true; }
      pendingSwitch = { session, identity, seq: ++seq };
      flush();
      return true;
    },
    redraw() { if (ready) send({ type: 'redraw' }); },
    lifecycle(event,persisted) { send({type:'lifecycle',event,persisted}); },
    visibility(hidden, focused) {
      // This is a hint to the current local WebSocket only. Never redial.
      const next = hidden ? 'hidden' : focused ? 'focused' : 'blurred';
      if (visibility === next || ws.readyState !== WebSocket.OPEN) return;
      visibility = next;
      send({ type:'visibility', hidden, focused: next === 'focused' });
    },
    restored() { send({ type:'restored' }); },
    parsed(bytes) {
      parsed += bytes;
      if (parsed >= 64 * 1024) { send({ type: 'parsed', bytes: parsed }); parsed = 0; }
    },
    resize(cols, rows, claim) {
      pendingResize = { cols, rows, claim: claim || pendingResize?.claim };
      flush();
    },
    close() {
      ready = false; input.length = 0; pendingResize = pendingSwitch = undefined;
      ws.onclose = ws.onopen = ws.onmessage = ws.onerror = null;
      if (ws.readyState <= WebSocket.OPEN) ws.close(1000, 'client navigated');
    },
  };
}
