import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisplayTickets, TerminalViewer } from '../src/ws/viewer.js';
import { log } from '../src/logger.js';
import type { ScreenSnapshot } from '../src/terminalScreen.js';

vi.mock('../src/logger.js', () => ({log: { info: vi.fn(), warn: vi.fn() }}));
const tick = 30_000;
const screen = {data:'current frame',cols:90,rows:30};
const chunk = Buffer.alloc(64 * 1024, 'a');
function fixture() {
  vi.useFakeTimers();
  const ws = Object.assign(new EventEmitter(), {
    OPEN:1, readyState:1, bufferedAmount:0,
    send:vi.fn(), ping:vi.fn(), terminate:vi.fn(),
  });
  const snapshots = vi.fn<(callback: (value: ScreenSnapshot | null) => void) => void>(f => f(screen));
  const detach = vi.fn();
  const link = new TerminalViewer(ws as any, 'test', snapshots, detach);
  const visibility = (hidden:boolean) => link.control({type:'visibility',hidden});
  const sent = () => ws.send.mock.calls.map(([d])=>d);
  return {ws, link, detach, snapshots, visibility, sent};
}
afterEach(()=>vi.useRealTimers());

describe('loopback WebSocket viewer', () => {
  it('limits lost display tickets by age, count and use', () => {
    vi.useFakeTimers();
    const tickets = new DisplayTickets();
    for (let i = 0; i <= 16; i++) tickets.park(String(i));
    expect(tickets.consume('0')).toBe(false);
    expect(tickets.consume('1')).toBe(true);
    expect(tickets.consume('1')).toBe(false);
    expect(tickets.available).toBe(true);
    vi.advanceTimersByTime(30 * 60_000);
    expect(tickets.available).toBe(false);
    expect(tickets.consume('16')).toBe(false);
  });

  it('logs lifecycle events and close codes without recording supplied text or keys', () => {
    const {ws, link, detach, visibility} = fixture();
    const key = link.issueTicket();
    visibility(true);
    link.control({type:'lifecycle',event:'pagehide',persisted:true});
    ws.emit('close',1001,Buffer.from('private reason'));
    const lines = vi.mocked(log.info).mock.calls.flat().join('\n');
    expect(lines).toContain('event=pagehide persisted=true');
    expect(lines).toContain('code=1001 cause=peer hidden=true focused=false');
    expect(lines).not.toContain('private reason');
    expect(lines).not.toContain(key);
    expect(detach).toHaveBeenCalledWith(key);
    const next = fixture();
    next.link.issueTicket();
    next.ws.emit('close',1000,Buffer.from('client navigated'));
    expect(next.detach).toHaveBeenCalledWith(undefined);
    expect(log.info).toHaveBeenLastCalledWith(expect.stringContaining('code=1000 cause=navigation'));
  });

  it('accepts valid client traffic as liveness and tolerates two consecutive missed pongs', () => {
    const {ws,link,detach} = fixture();
    vi.advanceTimersByTime(tick*3);
    expect(ws.terminate).not.toHaveBeenCalled();
    link.control({type:'parsed', bytes:100});
    vi.advanceTimersByTime(tick*2);
    ws.emit('pong');
    vi.advanceTimersByTime(tick*3);
    expect(detach).not.toHaveBeenCalled();
    link.control({type:'parsed', bytes:-5});
    vi.advanceTimersByTime(tick);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a hidden viewer across stalls, sends one restoration on return and no duplicate on focus', () => {
    const {ws,link,visibility,snapshots,sent} = fixture();
    visibility(true);
    vi.advanceTimersByTime(55*60_000);
    for(let i=0;i<400;i++) link.output(chunk);
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(snapshots).not.toHaveBeenCalled();
    visibility(false);
    visibility(false);
    expect(snapshots).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sent()[0])).toEqual({ ...screen, type:'restore', acknowledge:true });
    visibility(true);
    link.output(chunk);
    visibility(false);
    expect(snapshots).toHaveBeenCalledTimes(1);
    link.control({type:'restored'});
    expect(snapshots).toHaveBeenCalledTimes(2);
    link.control({type:'restored'});
    link.output(chunk);
    expect(sent().at(-1)).toBe(chunk);
    ws.emit('close',1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives an unfocused but still visible window extra time without freezing it', () => {
    const {ws,link,sent} = fixture();
    link.control({type:'visibility',hidden:false,focused:false});
    vi.advanceTimersByTime(20*60_000);
    link.output(chunk);
    expect(sent()).toEqual([chunk]);
    expect(ws.terminate).not.toHaveBeenCalled();
    link.control({type:'visibility',hidden:false,focused:true});
    vi.advanceTimersByTime(tick*2);
    ws.emit('pong');
    expect(ws.terminate).not.toHaveBeenCalled();
    link.dispose();
  });

  it('bounds one stalled renderer without stalling another, and recovers at the low watermark', () => {
    const a = fixture(), b = fixture();
    for(let n=0;n<128;n++){
      a.link.output(chunk); b.link.output(chunk);
      b.link.control({type:'parsed',bytes:chunk.length});
    }
    expect(a.sent().length).toBe(32);
    expect(b.sent().length).toBe(128);
    expect(a.snapshots).not.toHaveBeenCalled();
    a.link.control({type:'parsed',bytes:chunk.length*17});
    expect(a.snapshots).toHaveBeenCalledTimes(1);
    expect(JSON.parse(a.sent().at(-1))).toMatchObject({type:'restore'});
    expect(a.ws.terminate).not.toHaveBeenCalled();
    a.link.dispose(); b.link.dispose();
  });

  it('does not terminate a viewer at a partial escape sequence, or replay late frames after close', () => {
    const {link,ws,visibility,snapshots,sent} = fixture();
    visibility(true);link.output(chunk);
    snapshots.mockImplementationOnce(cb=>cb(null));
    visibility(false);
    expect(sent()).toEqual([]);
    expect(ws.terminate).not.toHaveBeenCalled();
    let complete!: (s: ScreenSnapshot|null)=>void;
    snapshots.mockImplementationOnce(cb=>{complete=cb;});
    link.output(chunk);
    ws.emit('close',1006);
    complete(screen);
    expect(sent()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('expires a genuinely dead hidden viewer, but never creates a connection', () => {
    const {ws,visibility,detach} = fixture();
    visibility(true);
    vi.advanceTimersByTime(2*60*60_000);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
