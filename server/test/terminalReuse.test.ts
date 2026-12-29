import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('../src/ptyProcess.js', () => ({ spawnPty: spawn }));
vi.mock('../src/exe.js', () => ({ resolveExecutable: (file: string) => file }));
import { TerminalSession, track, existingTerminal, parkedTerminal, retirementCandidates, disposeAll } from '../src/ws/terminalSession.js';
import * as client from '../src/tmux/client.js';
import * as ssh from '../src/sshManagement.js';

function browser() {
  const ws = new EventEmitter() as any;
  ws.OPEN = 1; ws.readyState = 1; ws.bufferedAmount = 0;
  ws.send = vi.fn(); ws.ping = vi.fn(); ws.terminate = vi.fn();
  ws.close = () => ws.emit('close');
  return ws;
}
afterEach(() => { disposeAll(); spawn.mockReset(); vi.useRealTimers(); vi.restoreAllMocks(); });
describe('terminal reuse without additional SSH logins', () => {
  it('recovers only the matching verified display, once, without spawning, resizing or calling tmux', async () => {
    const proc={onData:vi.fn(),onExit:vi.fn(),kill:vi.fn(),resize:vi.fn(),write:vi.fn()};
    spawn.mockReturnValue(proc);
    vi.spyOn(ssh,'sshConnectionGeneration').mockReturnValue(1);
    const verify=vi.spyOn(client,'controlClient').mockResolvedValue({clientPid:12,serverPid:77,identity:'77:$1'});
    const target={id:'synthetic',host:'test.invalid',kind:'ssh' as const,label:'example'};
    const a=browser(), b=browser();
    const session=new TerminalSession(a,target,'demo',80,24,'view-a','77:$1');
    track(session);
    proc.onData.mock.calls[0][0]('\x1b[?1049h');
    const ready=(ws:any)=>ws.send.mock.calls.map(([p]:any[])=>typeof p==='string' && JSON.parse(p)).find((m:any)=>m.type==='ready');
    await vi.waitFor(()=>expect(ready(a)?.displayTicket).toBeTruthy());
    const {displayTicket:key}=ready(a);
    expect(session.resumeDisplay(b,key,'demo','77:$1','view-a')).toBe(false);
    a.emit('close',1001,Buffer.from('background'));
    expect(session.resumeDisplay(b,key,'demo','77:$2','view-a')).toBe(false);
    expect(session.resumeDisplay(b,key,'demo','77:$1','view-b')).toBe(false);
    expect(session.resumeDisplay(b,key,'different','77:$1','view-a')).toBe(false);
    proc.onData.mock.calls[0][0]('while-away');
    expect(session.resumeDisplay(b,key,'demo','77:$1','view-a')).toBe(true);
    await vi.waitFor(()=>expect(ready(b)?.displayTicket).toBeTruthy());
    expect(ready(b).displayTicket).not.toBe(key);
    expect(JSON.parse(b.send.mock.calls[0][0]).data).toContain('while-away');
    b.emit('message',Buffer.from('x'),true);
    expect(proc.write).toHaveBeenCalledWith(Buffer.from('x'));
    b.emit('close',1000);
    expect(session.resumeDisplay(browser(),key,'demo','77:$1','view-a')).toBe(false);
    // An existing inventory sees the same session name but a different tmux
    // identity. Even a subsequent movement back must not revive the ticket.
    session.movementWatcher()!(12,77,'demo','77:$2');
    expect(session.identity).toBe('77:$2');
    expect(session.resumeDisplay(browser(),ready(b).displayTicket,'demo','77:$2','view-a')).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(proc.resize).not.toHaveBeenCalled();
  });

  it('rejects old SSH generations on parked, dedicated and display-only paths', async () => {
    const proc={onData:vi.fn(),onExit:vi.fn(),kill:vi.fn(),resize:vi.fn(),write:vi.fn()};
    spawn.mockReturnValue(proc);
    const generation=vi.spyOn(ssh,'sshConnectionGeneration').mockReturnValue(1);
    const verify=vi.spyOn(client,'controlClient').mockResolvedValue({clientPid:12,serverPid:77,identity:'77:$1'});
    const target={id:'synthetic',host:'test.invalid',kind:'ssh' as const,label:'example'};
    const a=browser(),b=browser();
    const view=new TerminalSession(a,target,'demo',80,24,'browser','77:$1');
    const single=new TerminalSession(b,target,'demo',80,24,undefined,'77:$1');
    track(view);track(single);
    proc.onData.mock.calls[0][0]('\x1b[?1049h');
    await vi.waitFor(()=>expect(verify).toHaveBeenCalledTimes(1));
    const key=(ws:any)=>JSON.parse(ws.send.mock.calls.find(([p]:any[])=>typeof p==='string' && JSON.parse(p).type==='ready')[0]).displayTicket;
    const first=key(a),second=key(b);
    a.emit('close',1001);b.emit('close',1000);
    generation.mockReturnValue(3);
    expect(view.resumeDisplay(browser(),first,'demo','77:$1','browser')).toBe(false);
    expect(single.resumeDisplay(browser(),second,'demo','77:$1',undefined)).toBe(false);
    expect(existingTerminal(target.id,'demo')).toBeUndefined();
    expect(parkedTerminal(target.id,'browser','demo')).toBeUndefined();
    expect(retirementCandidates(target.id)).toHaveLength(2);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('a login banner cannot start verification early or allow a concurrent login via an alias', async () => {
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    let output!: (value:string)=>void;
    const proc={onData:(cb:typeof output)=>{output=cb;},onExit:vi.fn(),kill:vi.fn(),resize:vi.fn(),write:vi.fn()};
    spawn.mockReturnValue(proc);
    vi.spyOn(ssh,'sshConnectionGeneration').mockReturnValue(3);
    const verify=vi.spyOn(client,'controlClient').mockResolvedValue({clientPid:12,serverPid:77,identity:'77:$1'});
    const target={id:'ssh-test',host:'test.invalid',kind:'ssh' as const,label:'test'};
    const session=new TerminalSession(browser(),target,'job',80,24,'browser','77:$1');
    track(session);
    output('Login banner');
    await vi.advanceTimersByTimeAsync(3000);
    expect(verify).not.toHaveBeenCalled();
    expect(session.startingFor({...target,id:'alias'})).toBe(true);
    output('\x1b[?1049h');
    await vi.advanceTimersByTimeAsync(20000);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(session.startingFor(target)).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('retires a redundant unverified view only after a dedicated fallback and a safe policy check', async () => {
    let output!: (value:string)=>void;
    const first={onData:(cb:typeof output)=>{output=cb;},onExit:vi.fn(),kill:vi.fn(),resize:vi.fn(),write:vi.fn()};
    spawn.mockReturnValueOnce(first).mockReturnValueOnce({...first,kill:vi.fn()});
    const verify=vi.spyOn(client,'controlClient').mockRejectedValue(new client.ClientSwitchError('dedicated','mock'));
    const target={id:'ssh-test',host:'test.invalid',kind:'ssh' as const,label:'test'};
    const ws=browser();
    const session=new TerminalSession(ws,target,'job',80,24,'browser','77:$1');
    track(session);
    output('\x1b[?1049h');
    await vi.waitFor(()=>expect(session.failedView).toBe(true));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    ws.close();
    expect(retirementCandidates(target.id)).toHaveLength(0);
    const direct=new TerminalSession(browser(),target,'job',80,24,undefined,'77:$1');
    track(direct);
    const checks=retirementCandidates(target.id);
    expect(checks).toHaveLength(1);
    expect(first.kill).not.toHaveBeenCalled();
    checks[0]('77');
    expect(first.kill).toHaveBeenCalledTimes(1);
    expect(existingTerminal(target.id,'job','77:$1')).toBe(direct);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
  it('browser close and reopen retain the same PTY and restore the screen', async () => {
    let output: (s: string) => void = () => {};
    const proc = { onData: (cb: typeof output) => { output = cb; }, onExit: vi.fn(), resize: vi.fn(), kill: vi.fn(), write: vi.fn() };
    spawn.mockReturnValue(proc);
    const first = browser();
    const session = new TerminalSession(first, { id: 'ssh-test', host: 'cluster', kind: 'ssh', label: 'cluster' }, 'work', 80, 24);
    track(session);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalled());
    output('retained output');
    first.close();
    expect(proc.kill).not.toHaveBeenCalled();
    const second = browser();
    existingTerminal('ssh-test', 'work')!.attach(second, 80, 24);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(second.send.mock.calls.some((args: any[]) =>
      typeof args[0] === 'string' && JSON.parse(args[0]).type === 'restore' && args[0].includes('retained output'))).toBe(true));
    session.rename('renamed');
    expect(existingTerminal('ssh-test', 'work')).toBeUndefined();
    expect(existingTerminal('ssh-test', 'renamed')).toBe(session);
  });
  it('accepts input after delayed pong and restores the same dedicated PTY on foreground return', async () => {
    vi.useFakeTimers({toFake:['setInterval','clearInterval']});
    let out!: (data:string) => void;
    const proc = {onData: (fn:typeof out)=>{out=fn;}, onExit:vi.fn(),resize:vi.fn(),kill:vi.fn(),write:vi.fn()};
    spawn.mockReturnValue(proc);
    const ws=browser();
    const session=new TerminalSession(ws, {id:'fixture', kind:'ssh',host:'fixture.invalid',label:'test'}, 'test',80,24);
    track(session);
    await vi.waitFor(()=>expect(ws.send).toHaveBeenCalledTimes(2));
    ws.send.mockClear();
    vi.advanceTimersByTime(60_000);
    ws.emit('message',Buffer.from('x'),true);
    vi.advanceTimersByTime(60_000);
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(proc.write).toHaveBeenCalledWith(Buffer.from('x'));
    ws.send.mockClear();
    const visibility=(hidden:boolean)=>ws.emit('message',JSON.stringify({type:'visibility',hidden}),false);
    visibility(true);
    out('latest output');
    await new Promise(resolve=>setTimeout(resolve,30));
    expect(ws.send).not.toHaveBeenCalled();
    visibility(false);
    await vi.waitFor(()=>expect(ws.send).toHaveBeenCalledTimes(1));
    expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({type:'restore',acknowledge:true,data:expect.stringContaining('latest output')});
    expect(proc.kill).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('rechecks the exact generation and idle state before reclaiming parked clients', async () => {
    let now=10000;
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
    const proc={onData:vi.fn(),onExit:vi.fn(),resize:vi.fn(),kill:vi.fn(),write:vi.fn()};
    spawn.mockReturnValue(proc);
    const host={id:'test',kind:'ssh' as const,host:'demo.invalid',label:'demo'};
    const first=browser();
    const session=new TerminalSession(first,host,'same-name',80,24,undefined,'77:$1');
    track(session);
    await vi.waitFor(()=>expect(first.send).toHaveBeenCalledTimes(2));
    expect(existingTerminal('test','same-name','77:$1')).toBe(session);
    expect(existingTerminal('test','same-name','77:$2')).toBeUndefined();
    expect(retirementCandidates('test',now+3600000)).toHaveLength(0);
    first.close();
    expect(retirementCandidates('test',now+60000)).toHaveLength(0);
    now=session.parkedSince!+1800000;vi.setSystemTime(now);
    const [oldCheck]=retirementCandidates('test');
    oldCheck('78');
    expect(proc.kill).not.toHaveBeenCalled();
    const again=browser();
    session.attach(again,80,24);
    oldCheck('77');
    again.close();
    oldCheck('77');
    expect(proc.kill).not.toHaveBeenCalled();
    retirementCandidates('test',session.parkedSince!+1800000)[0]('77');
    expect(proc.kill).toHaveBeenCalledTimes(1);
    expect(existingTerminal('test','same-name')).toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('a slow viewer cannot pause the PTY or block a healthy viewer', async () => {
    let output: (s: string) => void = () => {};
    const proc = { onData: (cb: typeof output) => { output = cb; }, onExit: vi.fn(), resize: vi.fn(), kill: vi.fn(), write: vi.fn(), pause: vi.fn() };
    spawn.mockReturnValue(proc);
    const slow = browser(), healthy = browser();
    const session = new TerminalSession(slow, { id: 'local', kind: 'local', label: 'local' }, 'work', 80, 24);
    track(session); session.attach(healthy, 80, 24);
    await vi.waitFor(() => expect(healthy.send).toHaveBeenCalled());
    slow.bufferedAmount = 5 * 1024 * 1024;
    output('fresh output');
    await vi.waitFor(() => expect(slow.terminate).toHaveBeenCalledOnce());
    expect(proc.pause).not.toHaveBeenCalled();
    expect(proc.kill).not.toHaveBeenCalled();
    expect(proc.resize).not.toHaveBeenCalled();
    healthy.emit('message', Buffer.from('input'), true);
    for (const frame of ['null', 'false', '[]', '"resize"']) {
      expect(() => healthy.emit('message', Buffer.from(frame), false)).not.toThrow();
    }
    expect(proc.write).toHaveBeenCalledWith(Buffer.from('input'));
    const mouse = Buffer.from([27, 91, 77, 96, 200, 240]);
    healthy.emit('message', mouse, true);
    expect(proc.write).toHaveBeenLastCalledWith(mouse);
    expect(healthy.send.mock.calls.some((args: any[]) => Buffer.isBuffer(args[0]) && args[0].toString() === 'fresh output')).toBe(true);
  });

  it('passive viewers cannot change PTY geometry and native resize acknowledges before geometry', async () => {
    let output: (s: string) => void = () => {};
    const resizeOrdered = vi.fn<(cols: number, rows: number, applied: () => void) => void>();
    const proc = { onData: (cb: typeof output) => { output = cb; }, onExit: vi.fn(), resizeOrdered,
      resize: vi.fn(), kill: vi.fn(), write: vi.fn() };
    spawn.mockReturnValue(proc);
    const active = browser(), passive = browser();
    const session = new TerminalSession(active, { id: 'local', kind: 'local', label: 'local' }, 'work', 80, 24);
    track(session); session.attach(passive, 120, 40);
    await vi.waitFor(() => expect(passive.send).toHaveBeenCalledTimes(2));
    const sendSize = (ws: typeof active, cols: number, claim = false) =>
      ws.emit('message', JSON.stringify({ type: 'resize', cols, rows: 30, claim }), false);
    sendSize(passive, 130);
    expect(resizeOrdered).not.toHaveBeenCalled();
    sendSize(active, 100);
    sendSize(active, 101);
    sendSize(active, 102);
    expect(resizeOrdered.mock.calls.map(([cols]) => cols)).toEqual([100]);
    active.send.mockClear();
    output('before');
    await vi.waitFor(() => expect(active.send).toHaveBeenCalledTimes(1));
    resizeOrdered.mock.calls[0][2]();
    output('after');
    await vi.waitFor(() => expect(active.send).toHaveBeenCalledTimes(3));
    const frames = active.send.mock.calls.map(([frame]: [string | Buffer]) =>
      Buffer.isBuffer(frame) ? frame.toString() : JSON.parse(frame));
    expect(frames).toEqual(['before', { type: 'geometry', cols: 100, rows: 30 }, 'after']);
    expect(resizeOrdered.mock.calls.map(([cols]) => cols)).toEqual([100, 102]);
    sendSize(passive, 130, true);
    sendSize(active, 99);
    resizeOrdered.mock.calls[1][2]();
    await vi.waitFor(() => expect(resizeOrdered.mock.calls.map(([cols]) => cols)).toEqual([100, 102, 130]));
  });
});
