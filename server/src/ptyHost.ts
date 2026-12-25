import * as pty from 'node-pty';
let terminal: pty.IPty | undefined;
let output: string[] = [];
let bytes = 0;
let sending = false;
let ended = false;
let initialized = false;
let deferredSize: { cols: number; rows: number; id: number } | undefined;

function applySize(cols: number, rows: number, id: number): void {
  if (ended) return;
  if (output.length) send({ type: 'data', data: takeOutput() });
  try {
    terminal!.resize(cols, rows);
    send({ type: 'ack', id });
  } catch (error) {
    // ConPTY reports process exit before its final data has drained.
    if (error instanceof Error && error.message.includes('already exited')) return;
    send({ type: 'error', message: 'native resize failed' }, () => process.exit(1));
  }
}
function send(message: object, callback?: () => void): void {
  if (!process.connected) { process.exit(1); }
  process.send!(message, error => { if (error) process.exit(1); callback?.(); });
}
function takeOutput(): string {
  const data = output.join(''); output = []; bytes = 0;
  return data;
}
function flush(): void {
  if (sending || !output.length) return;
  sending = true;
  send({ type: 'data', data: takeOutput() }, () => { sending = false; flush(); });
}
process.on('message', (raw: unknown) => {
  const msg = raw as { paused: boolean; id: number; type: string; file: string; args: string[]; options: pty.IPtyForkOptions; data: string; binary?: boolean; cols: number; rows: number };
  try {
    if (msg.type === 'flow') {
      if (msg.paused) terminal?.pause(); else terminal?.resume();
      return;
    }
    if (msg.type === 'spawn') {
      terminal = pty.spawn(msg.file, msg.args, msg.options);
      terminal.onData(data => {
        bytes += Buffer.byteLength(data); output.push(data);
        if (bytes > 4 * 1024 * 1024) {
          send({ type: 'error', message: 'PTY output overflow; closing only this local terminal' });
          process.exit(1);
        }
        flush();
        if (!initialized) {
          initialized = true;
          // node-pty runs its own first-data initialization listeners in this turn.
          queueMicrotask(() => {
            const pending = deferredSize; deferredSize = undefined;
            if (pending) applySize(pending.cols, pending.rows, pending.id);
          });
        }
      });
      terminal.onExit(({ exitCode }) => {
        if (!ended) { ended = true;
          if (output.length) send({ type: 'data', data: takeOutput() });
          send({ type: 'exit', code: exitCode }, () => process.exit(0)); }
      });
    } else if (msg.type === 'write') terminal?.write(msg.binary ? Buffer.from(msg.data, 'base64') : msg.data);
    else if (msg.type === 'resize') {
      if (!initialized) deferredSize = msg;
      else applySize(msg.cols, msg.rows, msg.id);
      return;
    }
    else if (msg.type === 'kill') { terminal?.kill(); process.exit(0); }
    send({ type: 'ack', id: msg.id });
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  }
});
process.on('disconnect', () => { try { terminal?.kill(); } finally { process.exit(0); } });
