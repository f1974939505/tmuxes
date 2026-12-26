import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BriefStore, parseSettings } from '../src/briefing/store.js';
import type { BriefDigest, BriefSettings } from '../src/briefing/types.js';

const settings: BriefSettings = {
  enabled: true, language: 'zh', targetIds: ['local', 'wsl-test'], dailyLimit: 2, monthlyLimit: 3,
};
const task = { id: 'c'.repeat(64), targetId: 'local', projectName: '任务 (2) +', projectKind: 'folder' } as const;
const digest: BriefDigest = { progress: '核验收敛后再增加样本' };
const fp = 'a'.repeat(64);
let root: string, dir: string, path: string, store: BriefStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tmuxes-briefing-'));
  dir = join(root, 'private');
  path = join(dir, 'briefing.json');
  store = new BriefStore(dir);
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('local briefing store', () => {
  it('serializes simultaneous focus requests across targets and counts archived projects after restart', async () => {
    const tasks = Array.from({ length: 5 }, (_, i) => ({
      ...task, targetId: i % 2 === 0 ? 'local' : 'wsl-test', id: String(i).repeat(64),
    }));
    const results = await Promise.all(tasks.map(t => store.manage(t, 'focus')));
    expect(results).toEqual([true, true, true, false, false]);
    expect(store.records.filter(r => r.focused)).toHaveLength(3);
    expect(await store.manage(tasks[1], 'focus')).toBe(true);
    await store.clear();
    const again = new BriefStore(dir);
    expect(await again.manage(tasks[3], 'focus')).toBe(false);
    expect(await again.manage(tasks[1], 'unfocus')).toBe(true);
    expect(await again.manage(tasks[3], 'focus')).toBe(true);
    expect(await again.manage(tasks[0], 'pause')).toBe(true);
    expect(await again.manage(tasks[4], 'focus')).toBe(true);
    expect(await again.manage(tasks[0], 'focus')).toBe(false);
    expect(again.records.find(r => r.id === tasks[0].id)).toMatchObject({ phase: 'paused', focused: false });
    expect(await again.manage(tasks[4], 'complete')).toBe(true);
    expect(await again.manage(tasks[0], 'focus')).toBe(true);
    expect(again.records.find(r => r.id === tasks[0].id)).toMatchObject({ phase: 'active', focused: true });
    expect(again.records.filter(r => r.focused)).toHaveLength(3);
  });

  it('keeps agent updates independent of manual review, completion and focus', async () => {
    const event = '1'.repeat(64), next = '2'.repeat(64);
    const charge = await store.bill({ model:'test', input:9, cached:0, output:2, basis:'official', cost:0.001 }, task.projectName);
    await store.pin(task, true);
    await store.note(task, 'Check whether the result holds');
    const tainted = { ...task, phase: 'done', focused: true, completedAt: 1, reviewed: 'untrusted' };
    await store.record(tainted, digest, fp, charge);
    expect(store.records[0].phase).toBeUndefined();
    expect(store.records[0].focused).toBeUndefined();
    expect(store.records[0].reviewed).toBeUndefined();
    await store.manage(task, 'focus');
    await store.manage(task, 'continue', event);
    expect(store.records[0]).toMatchObject({ phase: 'active', focused: true, reviewed: event, fingerprint: fp });
    await store.manage(task, 'pause');
    await store.manage(task, 'resume', next);
    expect(store.records[0]).toMatchObject({ phase: 'active', focused: false, reviewed: next });
    await store.manage(task, 'focus');
    const started = Date.now();
    await store.manage(task, 'complete');
    const completedAt = store.records[0].completedAt!;
    expect(completedAt).toBeGreaterThanOrEqual(started);
    await store.manage(task, 'complete');
    expect(store.records[0]).toMatchObject({
      phase:'done', focused:false, completedAt, fingerprint:fp, pinned:true, note:'Check whether the result holds',
      history: [{ digest, charge }],
    });
    await store.record(task, { progress:'Another turn finished' }, next);
    await store.pin(task, false);
    await store.note(task, '');
    await store.resetBilling();
    expect(store.records[0]).toMatchObject({ phase:'done', focused:false, completedAt, fingerprint:next });
    await store.clear(task.id);
    const restored = new BriefStore(dir);
    await restored.init();
    expect(restored.records[0]).toMatchObject({ phase:'done', completedAt, history:[] });
    expect(restored.wasErased(next)).toBe(true);
    await restored.manage(task, 'reopen', event);
    expect(restored.records[0]).toMatchObject({ phase:'active', reviewed:event });
    expect(restored.records[0].completedAt).toBeUndefined();
    const reopened = new BriefStore(dir);
    await reopened.init();
    expect(reopened.records[0]).toMatchObject({ phase:'active', reviewed:event });
  });

  it('evicts a generated summary ahead of any saved user decision', async () => {
    await store.manage(task, 'complete');
    const snapshot = JSON.parse(await readFile(path,'utf8'));
    const oldest = { ...task, id:'1'.repeat(64), pinned:false, note:'', history:[{at:42,digest}] };
    snapshot.records.unshift(oldest, ...Array.from({ length:298 }, (_, i) =>
      ({ ...oldest, id:i.toString(16).padStart(64,'0'), phase:'paused' })));
    await writeFile(path,JSON.stringify(snapshot));
    const restored = new BriefStore(dir);
    const incoming = { ...task, id:'d'.repeat(64) };
    await restored.manage(incoming, 'focus');
    expect(restored.records).toHaveLength(300);
    expect(restored.records.find(r => r.id === oldest.id)).toBeUndefined();
    expect(restored.records.find(r => r.id === task.id)?.phase).toBe('done');
    await expect(restored.manage({ ...task, id:'e'.repeat(64) }, 'pause')).rejects.toThrow('Too many saved projects');
    expect(restored.error).toBe(false);
    expect(restored.records.filter(r => r.phase === 'paused')).toHaveLength(298);
  });

  it('rejects invalid actions, untrusted event text and malformed stored lifecycle fields', async () => {
    await expect(store.manage(task, 'unknown' as never)).rejects.toThrow('Invalid task action');
    await expect(store.manage(task, 'continue', 'raw user input')).rejects.toThrow('Invalid review token');
    expect(await readdir(root)).toEqual([]);
    await store.note(task,'保留笔记');
    const snapshot = JSON.parse(await readFile(path,'utf8'));
    for (const fields of [{phase:'agentDone'}, {phase:'paused',focused:true}, {focused:1},
      {phase:'done',completedAt:-2}, {reviewed:'raw user input'}]) {
      const raw = JSON.stringify({ ...snapshot, records:[{ ...snapshot.records[0], ...fields }] });
      await writeFile(path,raw);
      const restored = new BriefStore(dir);
      await restored.init();
      expect(restored.error).toBe(true);
      await expect(restored.manage(task, 'focus')).rejects.toThrow('Briefing storage unavailable');
      expect(await readFile(path,'utf8')).toBe(raw);
    }
  });

  it('migrates a session-era snapshot without attributing prior costs or guessing a project', async () => {
    await store.setSettings(settings);
    await store.reserve('local');
    const data = JSON.parse(await readFile(path,'utf8'));
    data.version = 1;
    delete data.billing;
    data.records = [{id:task.id,targetId:'local',session:'old',agentKind:'claude',pinned:true,
      history:[{at:12,digest:{title:'Old',idea:'An idea',method:'Testing',conclusion:'Prior finding',next:'',priority:'normal'}}]}];
    await writeFile(path,JSON.stringify(data));
    const migrated = new BriefStore(dir);
    await migrated.init();
    expect(migrated.error).toBe(false);
    expect(migrated.settings).toEqual(settings);
    expect(migrated.records[0]).toMatchObject({legacy:true,projectName:'old',pinned:true,
      history:[{at:12,digest:{progress:'Prior finding'}}]});
    expect(migrated.billing.calls).toBe(0);
    expect(migrated.usage.today).toBe(1);
    await migrated.resetBilling();
    expect(await readFile(path,'utf8')).toContain('An idea');
    const reopened = new BriefStore(dir);
    await reopened.init();
    expect(reopened.records).toEqual(migrated.records);
    await reopened.clear();
    expect(await readFile(path,'utf8')).not.toContain('An idea');
  });

  it('accounts once per call, including equal progress; resets totals independently from notes, history and limits', async () => {
    await store.setSettings(settings);
    await store.reserve('local');
    const charge = {model:'test',input:500,cached:100,output:12,basis:'custom' as const,cost:0.00018};
    await store.note(task,'验证误差');
    const first = await store.bill(charge,task.projectName);
    await store.record(task,digest,fp,first);
    const second = await store.bill(charge,task.projectName);
    await store.record(task,digest,fp,second);
    await store.bill({...charge,basis:'unknown',cost:null});
    const again = new BriefStore(dir);
    await again.init();
    expect(again.billing).toMatchObject({calls:3,unknown:1,total:0.00036});
    expect(again.records[0].history).toHaveLength(1);
    expect(again.records[0].history[0].charge?.id).toBe(second.id);
    await again.resetBilling();
    const restored = new BriefStore(dir);
    await restored.init();
    expect(restored.billing).toMatchObject({total:0,calls:0,unknown:0,entries:[]});
    expect(restored.records[0].note).toBe('验证误差');
    expect(restored.records[0].history[0].digest).toEqual(digest);
    expect(restored.records[0].history[0].charge).toBeUndefined();
    expect(restored.usage.today).toBe(1);
    await restored.clear();
    expect(restored.records[0].note).toBe('验证误差');
  });
  it('stays disabled without creating files and restricts writes to allowlisted metadata', async () => {
    await store.init();
    expect(store.settings.enabled).toBe(false);
    expect(await store.reserve('local')).toBe(false);
    expect(await readdir(root)).toEqual([]);
    const sensitive = { messages: [{ markdown: 'do not keep' }], cursor: '/private/raw', apiKey: 'not retained' };
    const live = { ...task, ...sensitive };
    const fromClient = { ...settings, ...sensitive };
    await store.setSettings(fromClient);
    await store.record(live, digest, fp);
    await store.pin(live, true);
    const raw = await readFile(path, 'utf8');
    expect(raw).not.toMatch(/messages|markdown|cursor|apiKey|do not keep|private|not retained/);
    expect(await readdir(dir)).toEqual(['briefing.json']);
    if (process.platform !== 'win32') {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    const again = new BriefStore(dir);
    await again.init();
    expect(again.settings).toEqual(settings);
    expect(again.records).toEqual([{ ...task, note: '', pinned: true, fingerprint: fp, history: [{ at: expect.any(Number), digest }] }]);
    again.settings.targetIds.push('other');
    again.records[0].history.splice(0);
    expect(again.records).toEqual(store.records);
    expect(again.settings).toEqual(settings);
  });

  it('serializes competing callers, persists debits before dispatch, and rolls over at local day and month boundaries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 30, 23, 59));
    store = new BriefStore(dir);
    await store.setSettings(settings);
    expect(await store.reserve('other')).toBe(false);
    const results = await Promise.all(Array.from({ length: 12 }, () => store.reserve('local')));
    expect(results.filter(Boolean)).toHaveLength(2);
    const again = new BriefStore(dir);
    await again.init();
    expect(await again.reserve('local')).toBe(false);
    vi.setSystemTime(new Date(2026, 0, 31, 0, 1));
    expect(again.usage).toEqual({ today: 0, month: 2 });
    expect(await again.reserve('local')).toBe(true);
    expect(await again.reserve('local')).toBe(false);
    vi.setSystemTime(new Date(2026, 0, 30));
    expect(await again.reserve('local')).toBe(false);
    vi.setSystemTime(new Date(2026, 1, 1));
    expect(again.usage).toEqual({ today: 0, month: 0 });
    expect(await again.reserve('local')).toBe(true);
    await again.setSettings({ ...settings, enabled: false });
    expect(await again.reserve('local')).toBe(false);
    expect(again.usage).toEqual({ today: 1, month: 1 });
  });

  it('keeps bounded newest-first history, dedupes unchanged digests and clears without removing pins or budgets', async () => {
    await store.setSettings(settings);
    await store.reserve('local');
    const other = { ...task, id: 'd'.repeat(64) };
    await Promise.all([
      store.pin(task, true),
      store.record(other, digest, fp),
      ...Array.from({ length: 22 }, (_, n) => store.record(task, { ...digest, progress: String(n) }, fp)),
    ]);
    await store.record(task, { ...digest, progress: '21' }, 'b'.repeat(64));
    expect(store.records[0].history.map(row => row.digest.progress)).toEqual(Array.from({ length: 20 }, (_, i) => String(21 - i)));
    expect(store.records[0]).toMatchObject({ pinned: true, fingerprint: 'b'.repeat(64) });
    await store.clear(other.id);
    expect(store.records).toHaveLength(1);
    await store.clear();
    expect(store.records).toEqual([{ ...task, note: '', pinned: true, history: [] }]);
    expect(store.usage).toEqual({ today: 1, month: 1 });
    expect(store.settings).toEqual(settings);
    await store.pin(task, false);
    expect(store.records).toEqual([]);
    expect(await readFile(path, 'utf8')).not.toContain('核验收敛');
  });

  it('rejects unexpected digest data, raw ids and invalid budgets without disabling valid operations', async () => {
    const extra = { ...digest, markdown: 'raw text' };
    await expect(store.record(task, extra, fp)).rejects.toThrow();
    await expect(store.record({ ...task, id: 'unhashed' }, digest, fp)).rejects.toThrow();
    await expect(store.record(task, digest, '/path')).rejects.toThrow();
    await expect(store.record(task, { ...digest, progress: '字'.repeat(161) }, fp)).rejects.toThrow();
    await expect(store.setSettings({ ...settings, dailyLimit: 5001 })).rejects.toThrow();
    expect(parseSettings({ ...settings, monthlyLimit: 100001 })).toBeUndefined();
    expect(parseSettings({ ...settings, dailyLimit: 0 })).toBeUndefined();
    expect(parseSettings({ ...settings, targetIds: ['target/path'] })).toBeUndefined();
    expect(store.error).toBe(false);
    expect(await readdir(root)).toEqual([]);
    await store.setSettings(settings);
    expect(store.settings).toEqual(settings);
  });

  it('fails closed on corrupt storage without resetting paid usage or overwriting the file', async () => {
    await store.setSettings(settings);
    await store.reserve('local');
    const invalid = JSON.parse(await readFile(path, 'utf8'));
    invalid.usage.month = -1;
    const original = JSON.stringify(invalid);
    await writeFile(path, original);
    const again = new BriefStore(dir);
    await again.init();
    expect(again.error).toBe(true);
    expect(again.settings.enabled).toBe(false);
    await expect(again.setSettings(settings)).rejects.toThrow('Briefing storage unavailable');
    expect(await readFile(path, 'utf8')).toBe(original);
  });

  it('never reports a reservation as successful when local writes fail', async () => {
    await store.setSettings(settings);
    await rm(dir, { recursive: true });
    await writeFile(dir, 'occupied');
    await expect(store.reserve('local')).rejects.toThrow('Briefing storage unavailable');
    expect(store.error).toBe(true);
    expect(store.settings.enabled).toBe(false);
    expect(store.usage).toEqual({ today: 0, month: 0 });
    expect(await readFile(dir, 'utf8')).toBe('occupied');
  });
});
