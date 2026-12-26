import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BriefStore } from '../src/briefing/store.js';
import { BriefingService } from '../src/briefing/service.js';
import { hash, type Observation, type Page } from '../src/briefing/sources.js';
import type { Target } from '../src/targets.js';
import type { BriefDigest } from '../src/briefing/types.js';

const targets: Target[] = [
  { id: 'local', label: 'Local', kind: 'local' },
  { id: 'winlocal', label: 'Native', kind: 'winlocal' },
  { id: 'linux', label: 'Linux', kind: 'wsl', distro: 'Linux' },
  { id: 'stopped', label: 'Frozen', kind: 'wsl', distro: 'Frozen' },
  { id: 'ssh', label: 'Remote', kind: 'ssh', host: 'fixture.invalid' },
];
const digest: BriefDigest = { progress: '尚未收敛' };
const settings = { enabled: true, dailyLimit: 3, monthlyLimit: 6, targetIds: ['local'], language: 'zh' as const };
let online = false;
let sshGeneration = 1;
const row = (id: string): Observation => ({ id: hash(id, 'a'), targetId: id, session: 'demo', state: 'running',
  updated: 12, ...(id !== 'winlocal' && { key: hash('hidden', id), pane: '%0', agentKind: 'codex' }) });
const observed = new Map<string, Observation[]>();
const inventory = vi.fn(async (target: Target) => observed.get(target.id) ?? [row(target.id)]);
const ended = (id: string, updated = 20): Observation => ({ ...row(id), state:'idle', reason:'done', updated });
const background = (id: string, updated = 15): Observation => ({ ...row(id), state:'background', updated });
const read = vi.fn(async (_t: Target, _r: Observation, _cursor?: string): Promise<Page | null> => ({
  after: 'cursor-private', reset: false, stamp: hash('last'), messages: [{ role: 'user', markdown: 'private question' }],
}));
const summarize = vi.fn(async (_input: unknown, _signal: AbortSignal) => digest);
const source = { inventory, read, targets: () => targets, runningWSL: async () => ['Linux'],
  connected: (target: Target) => target.kind !== 'ssh' || online,
  generation: (target: Target) => target.kind === 'ssh' ? sshGeneration : undefined };
const provider = { info: () => ({ configured: true, model: 'fake', kind: 'compatible', baseUrl: 'http://localhost/v1',
  hasKey: false, revision: 'fixture', keyStorage: 'none' } as const), summarize };
let dir: string, service: BriefingService, store: BriefStore;
beforeEach(async () => {
  online = false;
  sshGeneration = 1;
  observed.clear();
  dir = await mkdtemp(join(tmpdir(), 'tmuxes-briefing-test-'));
  store = new BriefStore(dir);
  service = new BriefingService(store, source, provider);
  vi.clearAllMocks();
});
afterEach(async () => {
  service.stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
const ready = () => vi.waitFor(() => expect(service.board().tasks.find(t => t.targetId === 'local')?.status).toBe('ready'));
const observeLocal = async (...rows: Observation[]) => {
  observed.set('local', rows);
  await service.refresh();
};

describe('host task briefing', () => {
  it('uses the first inventory only as a baseline and never reads on routine updates, alerts or edits', async () => {
    vi.useFakeTimers({toFake:['Date']});
    const live = row('local');
    const old = { ...ended('local',10), id:hash('old'), session:'old', pane:'%1', key:hash('old key') };
    const sample = async (event: Observation) => {
      // Simulate a quiet dashboard left open beyond the old two-minute read interval.
      vi.setSystemTime(Date.now()+180_000);
      await observeLocal(old,event);
      return service.board().tasks.find(t=>t.id===live.id)!;
    };
    await service.configure(settings);
    await sample(background('local'));
    await sample(background('local',21));
    await sample({ ...live, updated:22 });
    await sample({ ...live, state:'settling', updated:23 });
    expect(await sample({ ...live, state:'waiting', reason:'decision', updated:24 }))
      .toMatchObject({state:'waiting',reason:'decision'});
    expect(await sample({ ...live, state:'idle', reason:'error', updated:25 }))
      .toMatchObject({state:'idle',reason:'error'});
    await service.note(live.id,'人工修改');
    await service.configure({...settings, language:'en'});
    await sample({ ...live, updated:26 });
    await service.configure({...settings, enabled:false});
    await sample(ended('local',27));
    await service.configure(settings);
    await sample(ended('local',27));
    expect(read).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    expect(store.usage.today).toBe(0);
  });

  it('coalesces simultaneous member signals and recognizes a short new turn between polls', async () => {
    const projectId=hash('shared project');
    const first = { ...ended('local'), projectId };
    const second = { ...background('local'), projectId, id:hash('second'), key:hash('second key'), session:'other', pane:'%1' };
    await service.configure(settings);
    await observeLocal(); // An online, empty target still establishes a baseline.
    await observeLocal(first,second);
    await ready();
    expect(read).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(service.board().tasks.find(t=>t.id===projectId)?.reviewPending).toBe(false);
    await observeLocal({...second,updated:23},first);
    expect(read).toHaveBeenCalledTimes(2);
    // The first member has finished another turn even though its running state
    // was too brief to appear in an inventory. The second remains in background.
    read.mockResolvedValueOnce({reset:false, after:'new', stamp:hash('new'),
      messages:[{role:'assistant',markdown:'new result'}]});
    summarize.mockResolvedValueOnce({progress:'下一轮完成'});
    await observeLocal({...first,updated:24},{...second,updated:24});
    await vi.waitFor(()=>expect(store.records[0]?.history).toHaveLength(2));
    expect(summarize).toHaveBeenCalledTimes(2);
    expect(store.usage.today).toBe(2);
  });

  it('does not replay SSH alerts after a monitored outage or a generation change between polls', async () => {
    online = true;
    await service.configure({...settings,targetIds:['ssh']});
    await service.refresh();
    online = false;
    await service.refresh();
    online = true;
    observed.set('ssh',[ended('ssh')]);
    await service.refresh();
    sshGeneration++;
    observed.set('ssh',[background('ssh',21)]);
    await service.refresh();
    expect(read).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    observed.set('ssh',[ended('ssh',22)]);
    await service.refresh();
    await vi.waitFor(()=>expect(store.records[0]?.history).toHaveLength(1));
    expect(read).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('captures a short event seen by session viewers without doing work on their request path', async () => {
    await service.configure(settings);
    await service.refresh();
    inventory.mockClear();
    const target=targets[0];
    const endedOnce=ended('local',18);
    service.observe(target,[{...row('local'),state:'settling',updated:18}]);
    service.observe(target,[endedOnce]);
    service.observe(target,[endedOnce]);
    service.observe(target,[{...row('local'),updated:20}]);
    expect(inventory).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await observeLocal({...row('local'),updated:20});
    await ready();
    expect(read).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledTimes(1);
    // A slower viewer resolving project metadata must not replay a stale event.
    service.observe(target,[endedOnce]);
    service.observe(target,[background('local',19)]);
    await observeLocal({...row('local'),updated:21});
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('preserves another project’s in-flight result and a third project’s short event during a note edit', async () => {
    const editing = row('local');
    const second = { ...editing, id:hash('second'), session:'second', pane:'%1', key:hash('second key') };
    const third = { ...editing, id:hash('third'), session:'third', pane:'%2', key:hash('third key') };
    const active = { ...second, state:'background' as const, updated:15 };
    let complete!: (result: BriefDigest) => void;
    summarize.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    await service.configure(settings);
    await observeLocal(editing,second,third);
    await observeLocal(editing,active,third);
    await vi.waitFor(()=>expect(summarize).toHaveBeenCalledTimes(1));

    // Hold only the user's save. The model returns on a different project
    // and an existing sidebar snapshot catches a third project's short turn.
    const save = store.note.bind(store);
    let release!: () => void;
    const paused = new Promise<void>(resolve=>{release=resolve;});
    const write = vi.spyOn(store,'note').mockImplementationOnce(async (project,note)=>{
      await paused;
      await save(project,note);
    });
    const saving = service.note(editing.id,'新目标');
    try {
      await vi.waitFor(()=>expect(write).toHaveBeenCalledTimes(1));
      service.observe(targets[0],[editing,active,{...third,state:'idle',reason:'done',updated:18}]);
      complete(digest);
      await new Promise(resolve=>setImmediate(resolve));
    } finally {
      release();
      await saving;
    }
    await observeLocal(editing,active,{...third,updated:21});
    const summarized = () => store.records.filter(r=>r.history.length).map(r=>r.id).sort();
    await vi.waitFor(()=>expect(summarized()).toEqual([second.id,third.id].sort()));
    expect(store.records.find(r=>r.id===editing.id)).toMatchObject({note:'新目标',history:[]});
    expect(read).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('keeps one follow-up when a turn ends during its background summary', async () => {
    let complete!: (result: BriefDigest) => void;
    summarize.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    await service.configure(settings);
    await service.refresh();
    await observeLocal(background('local'));
    await vi.waitFor(()=>expect(summarize).toHaveBeenCalledTimes(1));
    read.mockResolvedValueOnce({reset:false, stamp:hash('final result'),
      messages:[{role:'assistant',markdown:'final result'}]});
    summarize.mockResolvedValueOnce({progress:'本轮结束'});
    await observeLocal(ended('local'));
    await observeLocal(ended('local'));
    expect(read).toHaveBeenCalledTimes(1);
    complete(digest);
    await vi.waitFor(()=>expect(store.records[0]?.history).toHaveLength(2));
    expect(read.mock.calls[1][2]).toBe('cursor-private');
    expect(summarize.mock.calls[1][0]).toMatchObject({previous:digest});
    await observeLocal(ended('local'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('does not queue over-budget signals for midnight, but accepts the next new event', async () => {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date().setHours(23,58,0,0));
    await service.configure({...settings, dailyLimit:1});
    await service.refresh();
    await observeLocal(background('local'));
    await vi.waitFor(()=>expect(store.records[0]?.history).toHaveLength(1));
    expect(service.board().tasks.find(t=>t.targetId==='local')?.status).toBe('limited');
    expect(store.usage.today).toBe(1);
    await observeLocal(ended('local'));
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now()+180_000);
    await observeLocal(ended('local'));
    expect(store.usage.today).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValueOnce({reset:false, stamp:hash('tomorrow'),
      messages:[{role:'assistant',markdown:'new outcome'}]});
    summarize.mockResolvedValueOnce({progress:'第二天的新结果'});
    await observeLocal(ended('local',21));
    await vi.waitFor(()=>expect(store.records[0]?.history).toHaveLength(2));
    expect(store.usage.today).toBe(1);
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('consumes unavailable and failed events once, without a timer retry or duplicate charge', async () => {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date().setHours(12,0,0,0));
    await service.configure(settings);
    await service.refresh();
    const local = () => service.board().tasks.find(t=>t.targetId==='local');
    read.mockResolvedValueOnce(null);
    await observeLocal(background('local'));
    await vi.waitFor(()=>expect(local()?.status).toBe('unavailable'));
    vi.setSystemTime(Date.now()+300_000);
    await observeLocal(background('local',17));
    expect(read).toHaveBeenCalledTimes(1);
    expect(summarize).not.toHaveBeenCalled();
    summarize.mockRejectedValueOnce(new Error('offline provider'));
    await observeLocal(ended('local'));
    await vi.waitFor(()=>expect(local()?.status).toBe('failed'));
    vi.setSystemTime(Date.now()+3_600_000);
    await observeLocal(ended('local'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(store.usage.today).toBe(1);
  });

  it('waits for every project member, including status-only agents, and keeps review separate from human completion', async () => {
    const id = hash('review project');
    const first: Observation = { ...row('local'), projectId:id, state:'idle', reason:'done' };
    const other: Observation = { ...first, id:hash('other member'), session:'other', pane:'%1', agentKind:'hermes', key:undefined };
    const task = () => service.board().tasks.find(t => t.id === id)!;
    const observe = async (...rows: Observation[]) => {
      await observeLocal(...rows);
      return task();
    };
    for (const state of ['running','background','settling'] as const) {
      expect(await observe(first,{ ...other, state, reason:undefined })).toMatchObject({
        state, phase:'active', focused:false, reviewPending:false,
      });
    }
    expect(await service.manage(id,'continue')).toBe('changed');
    expect(await service.manage(id,'focus')).toBe('ok');
    const decision: Observation = { ...other, state:'waiting', reason:'decision' };
    expect(await observe(first,decision)).toMatchObject({ reason:'decision', focused:true, reviewPending:false });
    await service.manage(id,'pause');
    expect(await observe({ ...first, reason:'error' },decision)).toMatchObject({
      phase:'paused', state:'idle', reason:'error', focused:false, reviewPending:false,
    });
    expect(await service.manage(id,'resume')).toBe('ok');
    const review = await observe(first,other);
    expect(review).toMatchObject({phase:'active',reason:'done',reviewPending:true});
    expect(review.reviewId).toMatch(/^[a-f0-9]{64}$/);
    expect((await observe(other,first)).reviewId).toBe(review.reviewId);
    expect(await service.manage(id,'continue')).toBe('changed');
    expect(await service.manage(id,'continue',review.reviewId)).toBe('ok');
    expect(task()).toMatchObject({phase:'active',reason:'done',reviewPending:false});
    expect(task().reviewId).toBeUndefined();
    expect(await service.manage(id,'complete',review.reviewId)).toBe('changed');
    expect((await observe(first,other)).reviewPending).toBe(false);

    const next = await observe(first,{ ...other, updated:99 });
    expect(next.reviewPending).toBe(true);
    expect(next.reviewId).not.toBe(review.reviewId);
    expect(await service.manage(id,'complete',review.reviewId)).toBe('changed');
    for (const stale of ['complete', 'resume', 'reopen'] as const)
      expect(await service.manage(id,stale)).toBe('changed');
    expect(task().reviewId).toBe(next.reviewId);
    expect(await service.manage(id,'complete',next.reviewId)).toBe('ok');
    expect(await service.manage(id,'focus')).toBe('changed');
    expect(task()).toMatchObject({phase:'done',completedAt:expect.any(Number),reviewPending:false});
    expect((await observe(first, { ...other, state:'running', reason:undefined })).phase).toBe('done');
    expect(await observe(first,{ ...other, updated:100 })).toMatchObject({phase:'done',reviewPending:false});
    expect(await service.manage(id,'reopen')).toBe('ok');
    expect(task()).toMatchObject({phase:'active',reviewPending:false});
    expect(task().completedAt).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
  });

  it('allows only one browser to resolve a pending review and rejects a stale outcome after work resumes', async () => {
    const active = row('local');
    await observeLocal(ended('local'));
    const task = () => service.board().tasks.find(t => t.id === active.id)!;
    const token = task().reviewId;
    expect(token).toBeDefined();
    const decisions = await Promise.all([
      service.manage(active.id,'continue',token),
      service.manage(active.id,'complete',token),
    ]);
    expect(decisions.sort()).toEqual(['changed','ok']);
    expect(task().reviewPending).toBe(false);
    await observeLocal({...active,updated:21});
    expect(task().state).toBe('running');
    expect(await service.manage(active.id,'complete',token)).toBe('changed');
  });

  it('keeps management local even with summaries enabled and releases focus on detached or archived projects', async () => {
    online = true;
    await service.configure({ ...settings, targetIds:['ssh'] });
    await service.refresh();
    const id = row('ssh').id;
    const task = () => service.board().tasks.find(t => t.id === id)!;
    observed.set('ssh', [ended('ssh')]);
    await service.refresh();
    await vi.waitFor(() => expect(task().status).toBe('ready'));
    observed.set('ssh', [{ ...row('ssh'), updated:21 }]);
    await service.refresh();
    const previous = { usage:store.usage, billing:store.billing, history:task().history };
    inventory.mockClear(); read.mockClear(); summarize.mockClear();
    expect(await service.manage(id,'focus')).toBe('ok');
    expect(task()).toMatchObject({ focused:true, state:'running' });
    expect(await service.manage(id,'pause')).toBe('ok');
    expect(task()).toMatchObject({ phase:'paused', focused:false, state:'running' });
    expect(await service.manage(id,'focus')).toBe('ok');
    expect(task()).toMatchObject({ phase:'active', focused:true, state:'running' });
    online = false; // Drop the fake transport between inventory polls.
    expect(task().status).toBe('offline');
    expect(await service.manage(id,'complete')).toBe('missing');
    expect(await service.manage(id,'unfocus')).toBe('ok');
    expect(task().focused).toBe(false);
    expect(inventory).not.toHaveBeenCalled();
    online = true;
    expect(await service.manage(id,'focus')).toBe('ok');
    service.stop();
    const restored = new BriefStore(dir);
    await restored.init();
    service = new BriefingService(restored, source, provider);
    expect(task()).toMatchObject({ status:'archived', focused:true, members:[] });
    expect(await service.manage(id,'focus')).toBe('missing');
    expect(await service.manage(id,'unfocus')).toBe('ok');
    expect(task().focused).toBe(false);
    expect({ usage:service.board().usage, billing:service.board().billing, history:task().history }).toEqual(previous);
    expect(inventory).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
  });

  it('coalesces a project, drops a stale model result after an edit, and never lets the model replace the note', async () => {
    const id = hash('folder');
    const lab = { ...row('local'), projectId:id,projectName:'原名',projectKind:'folder' as const };
    const partner = { ...lab, id:hash('second'),session:'second',pane:'%1',key:hash('other'),state:'idle' as const,reason:'done' as const,updated:14 };
    let release!: (answer: BriefDigest) => void;
    summarize.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    await service.configure(settings);
    await observeLocal(lab);
    await observeLocal(partner,lab);
    await vi.waitFor(()=>expect(summarize).toHaveBeenCalledTimes(1));
    const project = service.board().tasks.find(t=>t.id===id)!;
    expect(project.members).toHaveLength(2);
    expect(project.state).toBe('running');
    expect(project.reason).toBeUndefined();
    expect(project.projectName).toBe('原名');
    expect(summarize.mock.calls[0][0]).toMatchObject({messages:[{source:1},{source:2}]});
    expect(await service.note(id,'复核结论','')).toBe(true);
    await expect(service.note(id,'覆盖用户输入','')).rejects.toMatchObject({code:'changed'});
    release({progress:'outdated'});
    await new Promise(resolve => setImmediate(resolve));
    await observeLocal(lab,partner);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.records[0].history).toEqual([]);
    await observeLocal({...lab, state:'background', updated:15},partner);
    await ready();
    expect(summarize.mock.calls[1][0]).toMatchObject({note:'复核结论'});
    expect(store.records[0]).toMatchObject({note:'复核结论',history:[{digest}]});
    expect(summarize).toHaveBeenCalledTimes(2);
    expect(await service.note(id,'复核结论')).toBe(true);
    expect(summarize).toHaveBeenCalledTimes(2);
    await observeLocal({...lab,updated:99},partner);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('shows only detected work while collapsed, never wakes stopped distros or reads text by default', async () => {
    await Promise.all([service.refresh(), service.refresh(), service.refresh()]);
    expect(inventory).toHaveBeenCalledTimes(3);
    expect(service.board().tasks.map(t => t.targetId).sort()).toEqual(['linux', 'local']);
    expect(service.board().targets.filter(t => t.status === 'offline')).toHaveLength(2);
    online = true;
    await service.refresh();
    expect(service.board().tasks).toHaveLength(3);
    expect(read).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
  });

  it('admits an agent only with work evidence, restores notes and never summarizes unrecognized siblings', async () => {
    const projectId = hash('lab');
    const identified = { ...row('local'), projectId, projectName:'Lab' };
    const unknown = { ...identified, state:'unknown' as const };
    const unused = { ...identified, id:hash('inactive'), state:'idle' as const };
    const shell = { ...identified, id:hash('shell'), key:undefined, agentKind:undefined, pane:undefined };
    const sample = async (...members: Observation[]) => {
      await observeLocal(...members);
      return service.board().tasks.find(t=>t.id===projectId);
    };
    await service.configure(settings);
    expect(await sample(shell,unused,unknown)).toBeUndefined();
    expect(await service.note(projectId,'premature')).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(store.usage.today).toBe(0);
    const project = await sample(shell,identified,unused);
    expect(project?.members.map(m=>m.id)).toEqual([identified.id]);
    expect(read).not.toHaveBeenCalled();
    await sample(shell,{...identified,state:'background',updated:15},unused);
    await ready();
    expect(read).toHaveBeenCalledTimes(1);
    await service.configure({...settings,enabled:false});
    expect(await service.note(projectId,'保留任务说明')).toBe(true);
    expect(await sample(unknown)).toMatchObject({status:'archived',members:[],note:'保留任务说明'});
    expect(await service.note(projectId,'not detected')).toBe(false);
    expect(await sample({...identified,state:'idle',reason:'done',updated:20})).toMatchObject({state:'idle',reason:'done',note:'保留任务说明'});
    expect(await sample({...identified,agentKind:'opencode',state:'idle',reason:'error',key:undefined,updated:21}))
      .toMatchObject({status:'unsupported',reason:'error'});
    expect(await service.note(projectId,'新的目标')).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('coalesces viewers, summarizes incrementally and never exposes raw text or changes a state', async () => {
    online = true;
    await service.configure(settings);
    await Promise.all(Array.from({ length: 10 }, () => service.refresh()));
    expect(read).not.toHaveBeenCalled();
    observed.set('local', [background('local')]);
    await Promise.all(Array.from({ length: 10 }, () => service.refresh()));
    await ready();
    await Promise.all(Array.from({ length: 10 }, () => service.view()));
    expect(read).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledTimes(1);
    const original = row('local');
    await service.pin(original.id, true);
    expect(service.board().tasks.find(t => t.id === original.id)).toMatchObject({ pinned: true, state: 'background' });
    read.mockResolvedValueOnce({ after: 'next', reset: false, stamp: hash('another turn'), messages: [
      { role: 'user', markdown: 'private question' },
    ] });
    summarize.mockResolvedValueOnce({ ...digest, progress: '收敛已验证' });
    await observeLocal(ended('local'));
    await vi.waitFor(() => expect(store.records[0].history).toHaveLength(2));
    expect(read.mock.calls[1][2]).toBe('cursor-private');
    expect(summarize.mock.calls[1][0]).toMatchObject({ previous: digest });
    for (const raw of [JSON.stringify(service.board()), await readFile(join(dir,'briefing.json'),'utf8')]) {
      expect(raw).not.toMatch(/private|messages|markdown/);
      expect(raw).not.toContain(original.key);
    }
    expect(service.board().tasks.find(t => t.id === original.id)?.reason).toBe('done');
    await service.clear(original.id);
    expect(store.records[0].history).toHaveLength(0);
    expect(store.usage.today).toBe(2);
  });

  it('persists only short history and skips the same final item after restarting', async () => {
    await service.configure(settings);
    await service.refresh();
    await observeLocal(ended('local'));
    await ready();
    service.stop();
    service = new BriefingService(new BriefStore(dir), source, provider);
    await service.refresh();
    await ready();
    expect(read).toHaveBeenCalledTimes(1);
    // A new status event can still point at exactly the same transcript item.
    // Rechecking it must not spend a second call or restore an erased summary.
    await observeLocal(ended('local',21));
    await ready();
    expect(read).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(service.board().usage.today).toBe(1);
    await service.clear();
    service.stop();
    service = new BriefingService(new BriefStore(dir), source, provider);
    await service.refresh();
    expect(read).toHaveBeenCalledTimes(2);
    await observeLocal(ended('local',22));
    expect(read).toHaveBeenCalledTimes(3);
    expect(service.board().tasks.every(t => !t.history.length)).toBe(true);
    expect(summarize).toHaveBeenCalledTimes(1);
    vi.stubEnv('TMUXES_BRIEFING_BASE_URL', 'https://different.invalid/v1');
    const reopened = new BriefStore(dir);
    await reopened.init();
    expect(reopened.settings.enabled).toBe(false);
  });

  it('discards late completions on opt-out, even with a model ignoring cancellation', async () => {
    let release!: (d: BriefDigest) => void;
    summarize.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await service.configure(settings);
    await service.refresh();
    await observeLocal(ended('local'));
    await vi.waitFor(() => expect(summarize).toHaveBeenCalledTimes(1));
    await service.configure({ ...settings, enabled: false });
    expect(summarize.mock.calls[0][1].aborted).toBe(true);
    release(digest);
    await new Promise(resolve => setImmediate(resolve));
    expect(store.records).toEqual([]);
    expect(store.usage.today).toBe(1);
  });

  it('archives a replaced conversation and ignores stale output when an SSH target drops', async () => {
    online = true;
    await service.configure({ ...settings, targetIds: ['local','ssh'] });
    await service.refresh();
    observed.set('ssh', [ended('ssh')]);
    await observeLocal(ended('local'));
    await vi.waitFor(() => expect(store.records).toHaveLength(2));
    online = false;
    await observeLocal({ ...row('local'), key: undefined, id: hash('replacement') });
    const rows = service.board().tasks;
    expect(rows.find(t => t.id === row('local').id)?.status).toBe('archived');
    expect(rows.find(t => t.id === hash('replacement'))?.history).toEqual([]);
    const offline = rows.find(t => t.targetId === 'ssh')!;
    expect(offline).toMatchObject({ status: 'offline', state: 'unknown' });
    expect(offline.members.length).toBeGreaterThan(0);
    expect(offline.members.every(m => m.jumpDisabled && m.status === 'offline')).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('bounds provider calls across concurrent destinations and handles unavailable collectors', async () => {
    read.mockResolvedValueOnce(null);
    await service.configure({ ...settings, targetIds: ['local','linux'], dailyLimit: 1 });
    await service.refresh();
    observed.set('linux', [ended('linux')]);
    await observeLocal(ended('local'));
    await vi.waitFor(() => expect(store.records).toHaveLength(1));
    expect(service.board().tasks.find(t => t.targetId === 'local')?.status).toBe('unavailable');
    expect(summarize).toHaveBeenCalledTimes(1);
    await service.refresh();
    expect(store.usage.today).toBe(1);
  });
});
