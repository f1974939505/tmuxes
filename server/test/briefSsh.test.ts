import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Target } from '../src/targets.js';
import type { Observation } from '../src/briefing/sources.js';

// Exercise real target routing, framing, queueing and reconnect policy. No
// child process, terminal, provider or cluster can be reached by these tests.
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

const target: Target = { id: 'cfg-lab', kind: 'ssh', label: 'Lab', host: 'lab.invalid' };
const alias = { ...target, id: 'env-lab', port: 22 };
const key = 'a'.repeat(64);
const row: Observation = {
  id: 'b'.repeat(64), targetId: target.id, session: 'demo', pane: '%3', state: 'running', updated: 0, key,
};
const snapshot = 'TMUXES_NATIVE_V1=' + JSON.stringify({
  raw: '2|0|123|456||v2:17:$1:off|demo\n1|0|321|654||v2:17:$2:off|plain',
  observers: [
    { key, kind: 'codex', session: 'demo', state: 'running', pane: '%3', activePane: false, updated: 10 },
    { key: 'c'.repeat(64), kind: 'claude', session: 'demo', state: 'waiting', reason: 'decision',
      pane: '%4', activePane: true, updated: 20 },
    { key: 'd'.repeat(64), kind: 'hermes', session: 'demo', state: 'background', pane: '%5', updated: 22 },
    { key: 'e'.repeat(64), kind: 'codex', session: 'demo', state: 'unknown', pane: '%6', updated: 24 },
    { key: 'f'.repeat(64), kind: 'claude', session: 'plain', state: 'idle', pane: '%7', updated: 25 },
    { key: 'malformed', kind: 'codex', session: 'plain', state: 'running', pane: '%8', updated: 26 },
  ],
});
const page = {
  availability: 'ready', key, after: 'opaque_1', messages: [{ role: 'assistant', markdown: 'example answer' }],
};
const projectMetadata = JSON.stringify({
  folders: [{ id: 'f', name: '课题 A', parentId: null }], assign: {demo: 'f'},
}) + '\nTMUXES_PROJECT_PATHS\n17:$1|123|/private/home/demo\n17:$2|321|/private/home/lab';

function channel(inventory = snapshot) {
  const transport = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
    stdin: Object.assign(new EventEmitter(), { write: vi.fn() }),
  });
  transport.stdin.write.mockImplementation((script: string) => {
    const id = script.match(/__TMUXES_BEGIN_([a-f0-9]+)__/)![1];
    const output = script.includes('tmuxes-projects') ? projectMetadata :
      script.includes('tmuxes-brief') ? JSON.stringify(page) : script.includes('snapshot') ? inventory : '';
    const data = Buffer.from(output).toString('base64');
    const framed = `\n__TMUXES_BEGIN_${id}__\n0\n${data}\n__TMUXES_STDERR_${id}__\n\n__TMUXES_END_${id}__\n`;
    queueMicrotask(() => transport.stdout.emit('data', Buffer.from(framed)));
  });
  return transport;
}

beforeEach(() => {
  vi.resetModules();
  spawn.mockReset();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(async () => {
  (await import('../src/sshManagement.js')).disposeSshTargets();
  vi.useRealTimers();
});

async function offlineReads() {
  const { sources } = await import('../src/briefing/sources.js');
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const t = i % 2 ? target : alias;
    expect(sources.connected(t)).toBe(false);
    await expect(sources.inventory(t)).rejects.toMatchObject({ status: 503 });
    expect(await sources.read(t, { ...row, targetId: t.id }, 'opaque_1')).toBeNull();
  }));
}

describe('briefing sources over an existing SSH channel', () => {
  it('never starts SSH for passive session discovery, private reads or pagination', async () => {
    await offlineReads();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await offlineReads();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('does not request project metadata for shells or stale session options without bound observers', async () => {
    const ssh = await import('../src/sshManagement.js');
    const { sources } = await import('../src/briefing/sources.js');
    const first = channel('1|0|123|456|codex:running::start:12|v2:17:$1:off|plain');
    spawn.mockReturnValue(first);
    await ssh.connectSshTarget(target);
    expect(await sources.inventory(target)).toEqual([]);
    expect(first.stdin.write.mock.calls.some(([s])=>s.includes('tmuxes-projects'))).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('shares a single manual connection across browsers and aliases, including inactive panes', async () => {
    const ssh = await import('../src/sshManagement.js');
    const { sources, snapshotRows } = await import('../src/briefing/sources.js');
    const { listSessionSnapshot } = await import('../src/tmux/sessions.js');
    const { TurnSignals } = await import('../src/briefing/triggers.js');
    const first = channel();
    spawn.mockReturnValue(first);
    await Promise.all(Array.from({ length: 20 }, (_, i) => ssh.connectSshTarget(i % 2 ? target : alias)));
    expect(sources.generation(target)).toBe(sources.generation(alias));
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => sources.inventory(i % 2 ? target : alias)));
    const rows = results[1];
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ session: 'demo', pane: '%3', key, agentKind: 'codex', activePane: false });
    expect(rows[1]).toMatchObject({ pane: '%4', reason: 'decision', activePane: true });
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(rows[2].agentKind).toBe('hermes');
    expect(rows.some(m => m.session === 'plain' || m.state === 'unknown')).toBe(false);
    expect(rows[0]).toMatchObject({projectName:'课题 A',projectKind:'folder'});
    expect(rows[0].projectId).toBe(rows[1].projectId);
    expect(rows[0].projectId).toBe(rows[2].projectId);
    expect(JSON.stringify(rows)).not.toContain('/private/home');
    const beforeUnsupported = first.stdin.write.mock.calls.length;
    const cached = await listSessionSnapshot(target);
    const signals = new TurnSignals(sources.generation(target));
    signals.observe(rows,true);
    const seen = snapshotRows(target,cached);
    expect(seen.map(r=>r.id)).toEqual(rows.map(r=>r.id));
    for (let i=0;i<12;i++) signals.observe(seen,true);
    expect(signals.take().size).toBe(0);
    // A second browser seeing the transition must not request more metadata
    // or enqueue another summary for the same pane.
    const moved = { ...cached, observers:cached.observers.map(o=>o.key===key
      ? {...o,state:'background' as const,updated:12} : o) };
    for (let i=0;i<12;i++) signals.observe(snapshotRows(target,moved),true);
    expect([...signals.take()]).toEqual([rows[0].id]);
    expect(first.stdin.write).toHaveBeenCalledTimes(beforeUnsupported);
    expect(await sources.read(target, rows[2], undefined)).toBeNull();
    expect(first.stdin.write).toHaveBeenCalledTimes(beforeUnsupported);
    // A stale response from the other pane must not be accepted.
    expect(await sources.read(target, rows[1], undefined)).toBeNull();
    await Promise.all(results.map(async (result, i) => {
      const response = await sources.read(i % 2 ? target : alias, result[0], i ? 'opaque_1' : undefined);
      expect(response).toEqual({ messages: page.messages, after: 'opaque_1', reset: false });
    }));
    const scripts = first.stdin.write.mock.calls.map(([script]) => script as string);
    expect(scripts.filter(command => command.includes('snapshot')).length).toBeLessThanOrEqual(2);
    const metadata = scripts.filter(command => command.includes('tmuxes-projects'));
    expect(metadata).toHaveLength(2); // One batch per target snapshot, not per pane or caller.
    for (const command of metadata) {
      expect(command).toContain('__tmuxes_memory');
      expect(command).toContain('pane_current_path');
      expect(command).not.toMatch(/mktemp|send-keys|attach-session|switch-client|select-pane|select-window/);
    }
    const reads = scripts.filter(command => command.includes('tmuxes-brief'));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(reads.some(command => command.includes('opaque_1'))).toBe(true);
    for (const command of reads) {
      expect(command).toContain('__tmuxes_memory');
      expect(command).not.toMatch(/mktemp|send-keys|attach-session|switch-client|example answer/);
    }
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toContain('-T');
  });

  it('gates cached inventory immediately on transport loss and never retries a replacement', async () => {
    const ssh = await import('../src/sshManagement.js');
    const { sources } = await import('../src/briefing/sources.js');
    const first = channel(), next = channel();
    spawn.mockReturnValueOnce(first).mockReturnValueOnce(next);
    await ssh.connectSshTarget(target);
    await sources.inventory(target);
    first.emit('close', 255, null);
    await offlineReads();
    expect(spawn).toHaveBeenCalledTimes(1);
    // Only the existing management policy may schedule its one recovery.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sources.connected(alias)).toBe(true);
    expect((await sources.read(target, row, undefined))?.messages).toEqual(page.messages);
    next.emit('close', 255, null);
    await offlineReads();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await offlineReads();
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('does not reconnect when a private read times out', async () => {
    const ssh = await import('../src/sshManagement.js');
    const { sources } = await import('../src/briefing/sources.js');
    const first = channel();
    spawn.mockReturnValue(first);
    await ssh.connectSshTarget(target);
    first.stdin.write.mockImplementationOnce(() => true);
    const pending = sources.read(alias, { ...row, targetId: alias.id }, undefined);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toBeNull();
    first.emit('close', 255, null);
    await offlineReads();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
