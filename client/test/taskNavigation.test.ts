import { describe, expect, it } from 'vitest';
import type { BriefMember, BriefTask } from '../src/briefing';
import { isSelectedMember, navigationGroups, navSections } from '../src/taskNavigation';

const member: BriefMember = {
  id: 'member', targetId: 'dev', session: 'run', identity: '77', agentKind: 'claude',
  state: 'running', status: 'ready', updated: 100,
};
const task = (id: string, extra: Partial<BriefTask> = {}): BriefTask => ({
  id, projectName: id, projectKind: 'folder', targetId: member.targetId, members: [member],
  state: 'running', status: 'ready', updated: 100, history: [], note: '', pinned: false,
  ...extra,
});

describe('task navigation', () => {
  const tasks = [
    task('urgent', { reason: 'error', phase: 'paused' }),
    task('paused', { phase: 'paused' }),
    task('review', { state: 'idle', reason: 'done', reviewPending: true }),
    task('completed', { state: 'idle', reason: 'done', phase: 'done' }),
    task('focused', { focused: true, reason: 'error' }),
    task('decision', { state: 'waiting' }),
    task('second', { focused: true }),
    task('active'),
  ];
  it('shows each project once, with focused tasks first and unreviewed turns separate from completed projects', () => {
    const groups = navigationGroups(tasks, false);
    expect(navSections.map(section => groups.get(section)?.map(t => t.id))).toEqual([
      ['focused', 'second'], ['decision', 'urgent'], ['review'], ['active'], ['paused'], ['completed'],
    ]);
  });

  it('keeps decisions and errors visible in focus mode', () => {
    const visible = [...navigationGroups(tasks, true).values()].flat();
    expect(visible.map(t => t.id).sort()).toEqual(['decision', 'focused', 'second', 'urgent']);
  });

  it('skips stale or unrecognized projects and keeps the jump list stable across progress updates', () => {
    const rows = [
      task('stale', { status: 'offline', focused: true }), task('archived', { status: 'archived' }),
      task('unknown', { state: 'unknown' }), task('empty', { members: [] }),
      task('b', { updated: 900 }), task('a'), task('pinned', { pinned: true }),
    ];
    expect([...navigationGroups(rows, false).values()].flat().map(t => t.id)).toEqual(['pinned', 'a', 'b']);
  });

  it('highlights only the active pane of the same target and session generation', () => {
    const selected = { targetId: 'dev', session: 'run', identity: '77' };
    expect(isSelectedMember(member, selected)).toBe(true);
    expect(isSelectedMember(member, null)).toBe(false);
    expect(isSelectedMember({ ...member, activePane: false }, selected)).toBe(false);
    for (const change of [{ identity: '78' }, { session: 'compile' }, { targetId: 'prod' }]) {
      expect(isSelectedMember(member, { ...selected, ...change })).toBe(false);
    }
  });
});
