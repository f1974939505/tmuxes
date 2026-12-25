import { beforeEach, expect, it, vi } from 'vitest';
const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../src/targetCommand.js', () => ({ runTargetCommand: run }));
import { createSession, launchAgentInSession } from '../src/tmux/sessions.js';
const target = { id: 'local', kind: 'local' as const, label: 'local' };
const ok = { code: 0, signal: null, stdout: '', stderr: '' };
beforeEach(() => run.mockReset());
it('types plain codex from the toolbar and preserves an explicit --no-daemon command', async () => {
  run.mockResolvedValue(ok);
  await launchAgentInSession(target, 'work', 'codex');
  expect(run.mock.calls[1][1]({}).args).toEqual(['send-keys', '-t', '=work:', '-l', 'codex']);
  await createSession(target, { name: 'legacy', command: 'codex --no-daemon' });
  expect(run.mock.calls.at(-2)![1]({}).args).toEqual(['send-keys', '-t', '=legacy:', '-l', 'codex --no-daemon']);
});
it('failed initial command is reported and Enter is not sent after failed typing', async () => {
  run.mockResolvedValueOnce(ok).mockResolvedValueOnce({ ...ok, code: 1, stderr: 'pane disappeared' });
  await expect(createSession(target, { name: 'work', command: 'echo hello' })).rejects.toThrow('pane disappeared');
  expect(run).toHaveBeenCalledTimes(2);
});
