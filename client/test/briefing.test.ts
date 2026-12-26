import { describe, expect, it } from 'vitest';
import {
  canOpen, chargeLabel, dailyOverview, matchingTasks, sectionOf, selectedTask, taskSection, usd, type BriefMember, type BriefTask, type BriefTarget,
} from '../src/briefing';
import { focusFilter, sessionKey } from '../src/taskAttention';

const now = new Date(2026, 7, 12, 8, 0).getTime();
const midnight = new Date(now).setHours(0, 0, 0, 0);
const entry = (at: number, progress = 'Fit results') => ({ at, digest: { progress } });
const member = (overrides: Partial<BriefMember> = {}): BriefMember => ({
  id: 'a', session: 'data', targetId: 'test', agentKind: 'codex', state: 'running',
  status: 'ready', updated: now, ...overrides,
});
const task = (overrides: Partial<BriefTask> = {}): BriefTask => ({
  id: 'a', projectName:'Lab', projectKind:'folder', targetId: 'test', note:'', members:[member()], state: 'running',
  status: 'ready', pinned: false, updated: now, history: [entry(now)], ...overrides,
});

describe('briefing board', () => {
  it('takes completion only from the current idle turn, independently of summary text', () => {
    expect(sectionOf(task({ state: 'idle', reason: 'done' }))).toBe('done');
    for (const state of ['running', 'background', 'settling'] as const)
      expect(sectionOf(task({ state, reason: 'done' }))).toBe('active');
    expect(sectionOf(task({ state: 'idle' }))).toBe('other');
    expect(sectionOf(task({ state: 'unknown', reason: 'done' }))).toBe('other');
    expect(sectionOf(task({ state: 'waiting' }))).toBe('attention');
    expect(sectionOf(task({ state: 'idle', reason: 'error' }))).toBe('attention');
  });

  it('does not jump to a stale session, inactive pane or disconnected target', () => {
    const target: BriefTarget = { id: 'test', label: 'Server', kind: 'ssh', status: 'online' };
    expect(canOpen(member(), target)).toBe(true);
    expect(canOpen(member(), { ...target, id: 'other' })).toBe(false);
    expect(canOpen(member(), { ...target, status: 'offline' })).toBe(false);
    for (const options of [{ status: 'offline' }, { status: 'archived' }, { jumpDisabled: true }, { activePane: false }] as const)
      expect(canOpen(member(options), target)).toBe(false);
  });

  it('pins projects, prioritizes alerts and searches prior progress without mixing targets', () => {
    const tasks = [
      task(), task({ id: 'b', pinned: true, state: 'idle', reason:'done' }),
      task({ id: 'c', reason: 'error', state: 'idle' }),
      task({ id: 'd', updated: now+1, history: [entry(now, 'Compare'), entry(midnight, '拟合')] }),
      task({ id: 'e', status: 'archived', reason: 'error' }),
      task({ id: 'f', targetId: 'other' }),
    ];
    const { rows, counts } = matchingTasks(tasks, 'test', ' CoDEx ');
    expect(rows.map(row => row.id)).toEqual(['b', 'c', 'd', 'a', 'e']);
    expect(counts).toEqual({ all: 4, attention: 1, active: 2, review: 1, paused: 0, done: 0, other: 0, history: 1 });
    expect(matchingTasks(tasks, '', '拟合').rows.map(row => row.id)).toEqual(['d']);
    expect(tasks[0].id).toBe('a');
  });

  it('separates turn reviews from user completion and preserves urgent alerts', () => {
    const ended = task({ state:'idle', reason:'done', reviewPending:true });
    expect(taskSection(ended)).toBe('review');
    expect(taskSection({...ended, reviewPending:false})).toBe('active');
    expect(taskSection({...ended, phase:'done'})).toBe('done');
    expect(taskSection({...ended, phase:'paused'})).toBe('paused');
    expect(taskSection({...ended, phase:'done', reason:'error'})).toBe('attention');
    expect(taskSection({...ended, phase:'paused', state:'waiting', reason:'decision'})).toBe('attention');
  });

  it('attaches a task bar only to one unambiguous active session generation', () => {
    const sel = {targetId:'test', session:'data', identity:'pid:1'};
    const current = task({members:[member(sel)]});
    expect(selectedTask([task(),current], sel)).toBe(current);
    expect(selectedTask([current], {...sel, targetId:'elsewhere'})).toBeUndefined();
    expect(selectedTask([current], {...sel, identity:'pid:2'})).toBeUndefined();
    expect(selectedTask([current, {...current, id:'duplicate'}],sel)).toBeUndefined();
    expect(selectedTask([{...current, status:'offline'}],sel)).toBeUndefined();
    expect(selectedTask([{...current, members:[member({...sel, activePane:false})]}],sel)).toBeUndefined();
  });

  it('only silences ordinary completions outside the focused projects, across targets and sessions', () => {
    const allow = focusFilter([task({focused:true, members:[member(), member({session:'other'})]})]);
    expect(allow(sessionKey('test','data'),'done')).toBe(true);
    expect(allow(sessionKey('test','other'),'done')).toBe(true);
    for (const key of [sessionKey('remote','data'),sessionKey('test','elsewhere')]) {
      expect(allow(key,'error')).toBe(true);
      expect(allow(key,'decision')).toBe(true);
      expect(allow(key,'done')).toBe(false);
      expect(focusFilter()(key,'done')).toBe(true);
    }
  });

  it('does not surface unrecognized or merely launched sessions, including pinned and searched ones', () => {
    const tasks = [task({state:'unknown', pinned:true}), task({state:'idle'}),
      task({id:'paused',status:'offline'}), task({id:'only',state:'background'})];
    const {rows,counts} = matchingTasks(tasks,'','Lab');
    expect(rows.map(row=>row.id)).toEqual(['only','paused']);
    expect(counts).toMatchObject({all:1,active:1,history:1,other:0});
  });

  it('counts projects once when multiple sessions, notes or progress match a search', () => {
    const project = task({ projectName: '实验设计', note:'控制误差', members: [
      member({session:'fit'}), member({session:'fit_baseline',agentKind:'claude'}),
    ] });
    for (const query of ['实验', 'fit', '误差', 'baseline', 'claude']) {
      const result = matchingTasks([project], '', query);
      expect(result.rows).toEqual([project]);
      expect(result.counts.all).toBe(1);
    }
  });

  it('distinguishes missing prices, tiny estimates and reported costs', () => {
    const base = { model:'fixture', input:250, cached:10, output:90 };
    expect(chargeLabel({ ...base, basis:'unknown', cost:null }, 'en')).toBe('Cost unknown');
    expect(chargeLabel({ ...base, basis:'custom', cost:0 }, 'zh')).toBe('≈$0.00');
    expect(chargeLabel({ ...base, basis:'official', cost:0.000003 }, 'zh')).toBe('≈$0.000003');
    expect(chargeLabel({ ...base, basis:'reported', cost:0.059 }, 'en')).toBe('$0.059');
    expect(usd(1e-9)).toBe('<$0.000001');
    expect(usd(null)).toBe('—');
  });

  it('computes local daily progress once per task and only counts current decisions and failures', () => {
    const today = task({ history: [entry(now), entry(midnight)], reason: 'decision' });
    expect(dailyOverview([
      today,
      task({ id: 'b', status: 'archived', history: [entry(midnight)], reason: 'decision' }),
      task({ id: 'c', status: 'offline', history: [entry(midnight - 1)], reason: 'error' }),
      task({ id: 'd', state: 'idle', reason: 'error', history: [] }),
    ], now)).toEqual({ updated: 2, errors: 1, waiting: 1, latest: today });
  });
});
