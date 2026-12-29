import { rawInput } from './rawInput.js';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from '../config.js';
import { getTarget, isValidTargetId, type Target } from '../targets.js';
import { isExistingSessionName, isValidSessionName, isValidDimension } from '../validate.js';
import { TerminalSession, track, existingTerminal, parkedTerminal, registry } from './terminalSession.js';
import { winShell, type ShellClient, type WinShellSession } from '../winshell/manager.js';
import type { ClientControl } from './protocol.js';
import { log } from '../logger.js';
import { sshTargetConnected } from '../sshManagement.js';
import { TerminalViewer } from './viewer.js';

function reject(socket: Duplex, status: number, message: string): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function rawToString(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data);
}

let nextClientId = 1;

/** Attach a WS to a native shell session (one persistent pty, many clients). */
function attachWinShell(ws: WebSocket, target: Target, session: string, cols: number, rows: number, ticket?: string): void {
  let viewer: TerminalViewer;
  const client: ShellClient = {
    id: nextClientId++,
    sendBinary: buf => viewer.output(buf),
    sendControl: (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg), { binary: false });
    },
    isOpen: () => ws.readyState === ws.OPEN,
    close: (code, reason) => {
      try {
        ws.close(code, reason);
      } catch {
        /* ignore */
      }
    },
  };

  let shellSession: WinShellSession;
  const ready = () => client.sendControl({ type: 'ready', target: target.id, session, displayTicket: viewer.issueTicket() });
  try {
    if (ticket !== undefined) {
      const existing = winShell.resumeDisplay(session, ticket);
      if (!existing) { ws.close(4004, 'Display no longer available'); return; }
      shellSession = existing;
      shellSession.attach(client, () => { log.info(`viewer resumed id=win-${client.id} kind=winlocal`); ready(); });
    } else {
      shellSession = winShell.attachOrCreate(session, cols, rows, client, ready);
    }
  } catch (e) {
    client.sendControl({ type: 'error', message: e instanceof Error ? e.message : 'failed to start shell' });
    client.close(1011, 'shell error');
    return;
  }

  viewer = new TerminalViewer(ws, `id=win-${client.id} kind=winlocal`,
    receive => shellSession.snapshot(receive), lost => {
      shellSession.displays.park(lost);
      shellSession.detach(client);
    });
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      viewer.heard();
      const bytes = rawInput(data);
      shellSession.write(bytes, () => client.sendControl({ type: 'inputAck', bytes: bytes.length }));
      return;
    }
    let msg: ClientControl;
    try {
      msg = JSON.parse(rawToString(data)) as ClientControl;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    viewer.control(msg);
    if (msg.type === 'resize' && isValidDimension(msg.cols) && isValidDimension(msg.rows)) {
      viewer.heard();
      shellSession.resize(msg.cols, msg.rows, client, msg.claim);
    } else if (msg.type === 'ping') {
      viewer.heard();
      client.sendControl({ type: 'pong' });
    }
  });
}

// This endpoint is deliberately separate from the interactive launcher.
// Accept exactly one display ticket, in a frame rather than in the URL.
function resumeViewer(ws: WebSocket, target: Target, session: string, identity?: string, view?: string) {
  const timeout = setTimeout(() => ws.close(4004, 'Missing display ticket'), 5000);
  timeout.unref();
  ws.once('close', () => clearTimeout(timeout));
  const onError = () => ws.terminate();
  ws.on('error', onError);
  ws.once('message', (raw, binary) => {
    clearTimeout(timeout);
    const text = binary ? '' : rawToString(raw);
    if (!/^[a-f0-9-]{36}$/.test(text) || ws.readyState !== ws.OPEN) {
      ws.close(4004, 'Invalid display ticket'); return;
    }
    if (target.kind === 'ssh' && !sshTargetConnected(target)) {
      log.info('viewer resume refused reason=management-offline');
      ws.close(4003, 'SSH offline'); return;
    }
    if (target.kind === 'winlocal') {
      attachWinShell(ws, target, session, 0, 0, text);
      return;
    }
    for (const terminal of registry) {
      if (terminal.targetId !== target.id || terminal.view !== view) continue;
      if (terminal.resumeDisplay(ws, text, session, identity, view)) return;
    }
    log.info(`viewer resume refused kind=${target.kind} reason=stale-or-unavailable`);
    ws.close(4004, 'Display no longer available');
  });
}

export function attachWebSocket(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      reject(socket, 400, 'Bad Request');
      return;
    }

    const resume = url.pathname === '/ws/resume';
    if (!resume && url.pathname !== '/ws') {
      reject(socket, 404, 'Not Found');
      return;
    }

    // The WS upgrade bypasses Express middleware — enforce Origin here.
    if (!config.isAllowedOrigin(req.headers.origin)) {
      log.warn('rejected WS upgrade from disallowed origin');
      reject(socket, 403, 'Forbidden');
      return;
    }

    const targetId = url.searchParams.get('target') ?? '';
    const session = url.searchParams.get('session') ?? '';
    if (!isValidTargetId(targetId)) return reject(socket, 400, 'Bad Request');
    const target = getTarget(targetId);
    if (!target) return reject(socket, 404, 'Not Found');
    if (!resume && target.kind === 'ssh' && !sshTargetConnected(target)) {
      log.info('terminal attach refused reason=management-offline');
      return reject(socket, 503, 'SSH requires manual connection');
    }
    if (!(target.kind === 'winlocal' ? isValidSessionName(session) : isExistingSessionName(session)))
      return reject(socket, 400, 'Bad Request');

    const view = url.searchParams.get('view') || undefined;
    const identity = url.searchParams.get('identity') || undefined;
    if ((view && !/^[a-f0-9-]{36}$/.test(view)) || (identity && !/^\d+:\$\d+$/.test(identity)))
      return reject(socket, 400, 'Bad Request');
    const colsRaw = Number(url.searchParams.get('cols'));
    const rowsRaw = Number(url.searchParams.get('rows'));
    const cols = isValidDimension(colsRaw) ? colsRaw : 80;
    const rows = isValidDimension(rowsRaw) ? rowsRaw : 24;

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (resume) { resumeViewer(ws, target, session, identity, view); return; }
      log.info(`attach kind=${target.kind} mode=${view ? 'view' : 'session'} (${cols}x${rows})`);
      if (target.kind === 'winlocal') {
        attachWinShell(ws, target, session, cols, rows);
        return;
      }
      try {
        if (view && [...registry].some(item => item.targetId === target.id && item.currentGeneration && item.view === view && !item.idle)) {
          ws.close(1013, 'Existing terminal still busy'); return;
        }
        const existing = view ? parkedTerminal(target.id, view, session) : existingTerminal(target.id, session, identity);
        if (existing) { existing.attach(ws, cols, rows, session, identity); return; }
        // Duplicate mounts must not fan out into concurrent SSH handshakes.
        if (target.kind === 'ssh' && [...registry].some(item => item.startingFor(target))) {
          ws.close(1013, 'Terminal connection already in progress'); return;
        }
        track(new TerminalSession(ws, target, session, cols, rows, view, identity));
      } catch {
        ws.close(1011, 'Terminal launch failed; reconnect manually');
      }
    });
  });
}
