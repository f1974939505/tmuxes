import { afterEach, expect, it, vi } from 'vitest';
import { createTmuxSocket } from '../src/hooks/useTmuxSocket';
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function displayFixture() {
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 0;
    sent: (string | Uint8Array)[] = [];
    constructor(readonly url: string) { sockets.push(this); }
    onopen?: () => void;
    onclose?: (event: {code: number}) => void;
    onmessage?: (event: {data: string}) => void;
    open() { this.readyState = 1; this.onopen?.(); }
    send(frame: string | Uint8Array) { this.sent.push(frame); }
    receive(message: object) { this.onmessage?.({data:JSON.stringify(message)}); }
    close(code = 1001) { this.readyState = 3; this.onclose?.({code}); }
  }
  vi.stubGlobal('WebSocket',Socket);
  const onClose = vi.fn(), onSuspended = vi.fn();
  const socket = createTmuxSocket('ws://localhost/ws?target=test&view=one&session=A', {
    onOpen() {}, onControl() {}, onOutput() {}, onClose, onSuspended,
  });
  const [first] = sockets;
  first.open();
  first.receive({type:'ready',session:'A',identity:'77:$1',displayTicket:'initial'});
  return {socket, first, sockets, onSuspended, onClose};
}

it('resumes the latest confirmed display exactly once on foreground and discards unsent input', () => {
  const {socket, first, sockets, onSuspended, onClose} = displayFixture();
  socket.switchTo('B','77:$2');
  first.receive({type:'ready',session:'B',seq:1,identity:'77:$2',displayTicket:'secret'});
  socket.sendInput('x'.repeat(200000));
  socket.visibility(true,false);
  first.close();
  expect(onSuspended).toHaveBeenCalledOnce();
  socket.visibility(false,false);
  expect(sockets).toHaveLength(1);
  socket.visibility(false,true);
  socket.visibility(false,true);
  expect(sockets).toHaveLength(2);
  const second = sockets[1];
  const url = new URL(second.url);
  expect(url.pathname).toBe('/ws/resume');
  expect(Object.fromEntries(url.searchParams)).toEqual({target:'test',view:'one',session:'B',identity:'77:$2'});
  second.open();
  socket.sendInput('before-ready');
  second.receive({type:'ready',session:'B',identity:'77:$2',displayTicket:'new'});
  socket.sendInput('new input');
  expect(second.sent).toEqual(['secret', new TextEncoder().encode('new input')]);
  expect(onClose).not.toHaveBeenCalled();
  socket.close();
});

it('handles a late close on foreground but never retries refusal or falls back to a new terminal', () => {
  const {socket,first,sockets,onClose} = displayFixture();
  socket.visibility(false,false);
  socket.visibility(false,true);
  first.close(1006);
  sockets[1].open();
  sockets[1].close(4004);
  socket.visibility(true,false);
  socket.visibility(false,true);
  expect(sockets.map(s => new URL(s.url).pathname)).toEqual(['/ws','/ws/resume']);
  expect(onClose).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledWith({code:4004});
});

it('abandons a hung display recovery after one timeout', () => {
  vi.useFakeTimers();
  const {socket,first,sockets,onClose} = displayFixture();
  socket.visibility(true,false);
  first.close(1000);
  socket.visibility(false,true);
  vi.advanceTimersByTime(20000);
  socket.visibility(false,true);
  expect(onClose).toHaveBeenCalledOnce();
  expect(sockets).toHaveLength(2);
  expect(sockets[1].readyState).toBe(3);
});

it.each(['switch','exit','foreground','dispose'])('does not restore on %s', reason => {
  const {socket, first, sockets} = displayFixture();
  if (reason !== 'foreground') socket.visibility(true,false);
  if (reason === 'switch') socket.switchTo('B');
  if (reason === 'exit') first.receive({type:'exit', code:255});
  first.close();
  if (reason === 'dispose') socket.close();
  socket.visibility(false,true);
  expect(sockets).toHaveLength(1);
});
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
