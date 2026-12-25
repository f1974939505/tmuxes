import { afterEach, expect, it, vi } from 'vitest';
import { createTmuxSocket } from '../src/hooks/useTmuxSocket';
afterEach(() => vi.unstubAllGlobals());
it('retains the newest connecting geometry until the server is ready to accept controls', () => {
  const sent: string[] = [], controls: string[] = [];
  let instance: Socket;
  class Socket {
    static OPEN = 1; readyState = 0;
    onopen?: () => void; onmessage?: (event: { data: string }) => void;
    constructor() { instance = this; }
    send(data: string) { controls.push('send'); sent.push(data); }
    close() {}
  }
  vi.stubGlobal('WebSocket', Socket);
  const socket = createTmuxSocket('ws://localhost/test', {
    onOutput() {}, onControl: msg => controls.push(msg.type), onOpen() {}, onClose() {},
  });
  socket.resize(100, 30); socket.resize(110, 35);
  instance!.readyState = Socket.OPEN; instance!.onopen!();
  socket.resize(120, 40); expect(sent).toEqual([]);
  instance!.onmessage!({ data: JSON.stringify({ type: 'restore', cols: 80, rows: 24, data: '' }) });
  expect(sent).toEqual([]);
  instance!.onmessage!({ data: JSON.stringify({ type: 'ready', target: 'local', session: 'test' }) });
  expect(sent).toEqual([JSON.stringify({ type: 'resize', cols: 120, rows: 40 })]);
  expect(controls).toEqual(['restore', 'ready', 'send']);
  socket.close(); socket.resize(90, 25); expect(sent).toHaveLength(1);
});
it('preserves non-UTF8 mouse bytes separately from UTF8 keyboard text', () => {
  const sent: Uint8Array[] = [];
  let instance: Socket;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { instance = this; }
    onmessage?: (ev: { data: string }) => void;
    send(data: Uint8Array) { sent.push(data); }
  }
  vi.stubGlobal('WebSocket', Socket);
  const socket = createTmuxSocket('ws://localhost/test', {
    onOutput() {}, onControl() {}, onOpen() {}, onClose() {},
  });
  instance!.onmessage!({ data: JSON.stringify({ type: 'ready' }) });
  socket.sendInput('中文');
  socket.sendBinaryInput(String.fromCharCode(27, 91, 77, 96, 200, 240));
  expect(sent[0]).toEqual(new TextEncoder().encode('中文'));
  expect([...sent[1]]).toEqual([27, 91, 77, 96, 200, 240]);
});

it('gates input, bounds a Unicode paste and coalesces pending switches to the last intent', () => {
  const frames: (string | Uint8Array)[] = [];
  let instance: Socket;
  class Socket {
    static OPEN = 1; readyState = 1;
    constructor() { instance = this; }
    onmessage?: (ev: { data: string }) => void;
    send(data: string | Uint8Array) { frames.push(data); }
  }
  vi.stubGlobal('WebSocket', Socket);
  const ready: string[] = [];
  const socket = createTmuxSocket('ws://localhost/test', {
    onOutput() {}, onOpen() {}, onClose() {},
    onControl(msg) { if (msg.type === 'ready') ready.push(msg.session); },
  });
  const receive = (msg: object) => instance!.onmessage!({ data: JSON.stringify(msg) });
  socket.sendInput('before ready'); expect(frames).toHaveLength(0);
  receive({ type: 'ready', session: 'A', seq: 0 });
  const paste = '中文✍'.repeat(55000);
  socket.sendInput(paste);
  expect(frames).toHaveLength(4);
  socket.switchTo('B'); socket.switchTo('C'); socket.sendInput('wrong target');
  const bytes: Uint8Array[] = [];
  while (frames.length && typeof frames[0] !== 'string') {
    const frame = frames.shift() as Uint8Array;
    expect(frame.length).toBeLessThanOrEqual(32768);
    bytes.push(frame);
    receive({ type: 'inputAck', bytes: frame.length });
  }
  expect(Buffer.concat(bytes).toString()).toBe(paste);
  expect(JSON.parse(frames.shift() as string)).toMatchObject({ type: 'switch', seq: 2, session: 'C' });
  socket.switchTo('D');
  receive({ type: 'ready', session: 'C', seq: 2 });
  expect(JSON.parse(frames.shift() as string)).toMatchObject({ type: 'switch', session: 'D', seq: 3 });
  receive({ type: 'ready', session: 'D', seq: 3 });
  expect(ready).toEqual(['A', 'D']);
  socket.sendInput('ok');
  expect(frames).toEqual([new TextEncoder().encode('ok')]);
});
