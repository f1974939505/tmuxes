import type { ServerControl } from '../types';

export interface TmuxSocket {
  /** Send raw keystrokes (as a binary frame, per the server protocol). */
  sendInput(data: string): void;
  sendBinaryInput(data: string): void;
  resize(cols: number, rows: number, claim?: boolean): void;
  close(): void;
}

export interface TmuxSocketCallbacks {
  onOutput: (bytes: Uint8Array) => void;
  onControl: (msg: ServerControl) => void;
  onOpen: () => void;
  onClose: (ev: CloseEvent) => void;
}

const encoder = new TextEncoder();

/** Open a WebSocket to the interactive-attach endpoint and wire the frame
 *  convention: binary frames = terminal bytes, text frames = JSON control. */
export function createTmuxSocket(url: string, cb: TmuxSocketCallbacks): TmuxSocket {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let ready = false;
  let pendingResize: { cols: number; rows: number; claim?: boolean } | undefined;
  const flushResize = () => {
    if (!ready || ws.readyState !== WebSocket.OPEN || !pendingResize) return;
    ws.send(JSON.stringify({ type: 'resize', ...pendingResize }));
    pendingResize = undefined;
  };

  ws.onopen = () => cb.onOpen();
  ws.onclose = (ev) => cb.onClose(ev);
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      try {
        const message = JSON.parse(ev.data) as ServerControl;
        if (message.type === 'ready') ready = true;
        cb.onControl(message);
        flushResize();
      } catch {
        /* ignore malformed control frame */
      }
    } else {
      cb.onOutput(new Uint8Array(ev.data as ArrayBuffer));
    }
  };

  return {
    sendInput(data) {
      // Binary frame so the server routes it straight to the PTY.
      if (ws.readyState === WebSocket.OPEN) ws.send(encoder.encode(data));
    },
    sendBinaryInput(data) {
      if (ws.readyState === WebSocket.OPEN) ws.send(Uint8Array.from(data, c => c.charCodeAt(0) & 255));
    },
    resize(cols, rows, claim) {
      pendingResize = { cols, rows, claim: claim || pendingResize?.claim };
      flushResize(); // the server accepts controls only after restoring the screen
    },
    close() {
      // Drop handlers so a deliberate close doesn't surface as "disconnected".
      ws.onclose = null;
      ws.onopen = null;
      ready = false; pendingResize = undefined;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'client navigated');
        }
      } catch {
        /* ignore */
      }
    },
  };
}
