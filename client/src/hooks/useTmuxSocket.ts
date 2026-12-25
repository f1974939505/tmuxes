import type { ClientControl } from '../../../server/src/ws/protocol';
import type { ServerControl } from '../types';

export interface TmuxSocket {
  sendInput(data: string): void;
  sendBinaryInput(data: string): void;
  resize(cols: number, rows: number, claim?: boolean): void;
  switchTo(session: string, identity?: string): boolean;
  redraw(): void;
  parsed(bytes: number): void;
  close(): void;
}

export interface TmuxSocketCallbacks {
  onOutput: (bytes: Uint8Array) => void;
  onControl: (msg: ServerControl) => void;
  onOpen: () => void;
  onClose: (ev: CloseEvent) => void;
}

const encoder = new TextEncoder();
const FRAME = 32 * 1024;
const WINDOW = 128 * 1024;

/** Bound input in flight. A switch waits for accepted input, then locks the
 * keyboard until the newest requested session has been confirmed. */
export function createTmuxSocket(url: string, cb: TmuxSocketCallbacks): TmuxSocket {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let failed = false, ready = false, seq = 0, outstanding = 0, queued = 0, parsed = 0;
  let pendingSwitch: { session: string; identity?: string; seq: number } | undefined;
  let pendingResize: { cols: number; rows: number; claim?: boolean } | undefined;
  const input: Uint8Array[] = [];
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
  ws.onopen = () => cb.onOpen();
  ws.onclose = (ev) => cb.onClose(ev);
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
