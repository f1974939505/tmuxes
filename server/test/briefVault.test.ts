import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteKey, isSealedKey, openKey, sealKey, type SealedKey } from '../src/briefing/vault.js';

// All native helpers are mocked. Tests never touch an actual account/keychain.
const fake = vi.hoisted(() => ({ platform: vi.fn(), exec: vi.fn() }));
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), platform: fake.platform }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile: fake.exec,
}));

const key = 'synthetic-!+#"\\/?&=value';
const payload = Buffer.from(key).toString('base64');
const scope = 'compatible:https://example.invalid/v1';
const other = 'compatible:https://alternate.invalid/v1';
const calls: { file: string; args: string[]; stdin: string }[] = [];
let output: string | undefined;

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', key);
  vi.stubEnv('TMUXES_BRIEFING_API_KEY', key);
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  calls.length = 0;
  output = '';
  fake.exec.mockImplementation((file: string, args: string[], _options: unknown, done: Function) => ({
    stdin: {
      on: vi.fn(),
      end(stdin: string) {
        calls.push({ file, args, stdin });
        if (output === undefined) done(new Error('sensitive failure ' + key), key);
        else done(null, output);
      },
    },
  }));
});

afterEach(() => {
  try {
    for (const [file, args, options] of fake.exec.mock.calls) {
      expect(JSON.stringify({ file, args, options })).not.toContain(payload);
      expect(args.join(' ')).not.toContain(key);
      expect(options).toMatchObject({ shell: false, windowsHide: true, timeout: 8000, maxBuffer: 16384 });
      expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
      expect(options.env).not.toHaveProperty('TMUXES_BRIEFING_API_KEY');
    }
  } finally {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  }
});

describe('briefing key storage', () => {
  it('passes only encoded data on standard input to Windows user-scoped DPAPI', async () => {
    fake.platform.mockReturnValue('win32');
    output = Buffer.alloc(256, 1).toString('base64');
    const ref = await sealKey(key, scope);
    expect(ref).toEqual({ method: 'dpapi', data: output });
    expect(calls[0].file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(calls[0].args.join(' ')).toMatch(/-NoProfile -NonInteractive.*::Protect.*::CurrentUser/);
    expect(calls[0].stdin).toBe(payload);
    output = payload;
    expect(await openKey(ref, scope)).toBe(key);
    expect(calls[1].stdin).toBe(ref.data);
    expect(calls[1].args.join(' ')).toContain('::Unprotect');
    output = undefined;
    expect(await openKey(ref, other)).toBeUndefined();
    expect(calls[2].args).not.toEqual(calls[1].args);
    await deleteKey(ref, scope);
    expect(calls).toHaveLength(3);
  });

  it.each(['linux', 'darwin'])('stores namespaced random references on %s', async os => {
    fake.platform.mockReturnValue(os);
    const ref = await sealKey(key, scope);
    const apple = os === 'darwin';
    expect(ref.method).toBe(apple ? 'keychain' : 'secret-service');
    expect(ref.data).toMatch(/^[a-f0-9]{32}$/);
    expect(calls[0].file).toBe(apple ? '/usr/bin/security' : '/usr/bin/secret-tool');
    expect(calls[0].stdin).toContain(payload);
    expect(calls[0].stdin).not.toContain(key);
    expect(apple ? calls[0].stdin : calls[0].args.join(' ')).toContain(ref.data);
    if (apple) {
      expect(calls[0].args).toEqual(['-i']);
      expect(calls[0].stdin).toMatch(/^add-generic-password [^\n]+\n$/);
    }
    output = payload + '\n';
    expect(await openKey(ref, scope)).toBe(key);
    expect(calls[1].args[0]).toBe(apple ? 'find-generic-password' : 'lookup');
    output = undefined;
    expect(await openKey(ref, other)).toBeUndefined();
    expect(calls[2].args).not.toEqual(calls[1].args);
    output = '';
    await deleteKey(ref, scope);
    expect(calls[3].args).toContain(ref.data);
    expect(calls[3].args[0]).toBe(apple ? 'delete-generic-password' : 'clear');
  });

  it.each(['linux', 'darwin', 'win32'])('falls back to a temporary handle on %s, with no plaintext', async os => {
    fake.platform.mockReturnValue(os);
    output = undefined;
    const ref = await sealKey(key, scope);
    expect(ref.method).toBe('session');
    expect(ref.data).toMatch(/^[a-f0-9]{32}$/);
    expect(await openKey(ref, other)).toBeUndefined();
    expect(await openKey(ref, scope)).toBe(key);
    await deleteKey(ref, scope);
    expect(await openKey(ref, scope)).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('rejects malformed handles, foreign methods, injected fields and invalid inputs without a native call', async () => {
    fake.platform.mockReturnValue('linux');
    for (const raw of [
      null, { method: 'secret-service', data: '--help' },
      { method: 'secret-service', data: 'a'.repeat(32), service: 'foreign' },
      { method: 'dpapi', data: '!!' }, { method: 'executable', data: 'a'.repeat(32) },
    ]) {
      expect(isSealedKey(raw)).toBe(false);
      expect(await openKey(raw as SealedKey)).toBeUndefined();
      await deleteKey(raw as SealedKey);
    }
    expect(await openKey({ method: 'keychain', data: 'a'.repeat(32) })).toBeUndefined();
    for (const raw of ['', 'with\nnewline', 'x'.repeat(4097)]) await expect(sealKey(raw)).rejects.toThrow('Invalid briefing key');
    fake.platform.mockReturnValue('darwin');
    const large = 'x'.repeat(4096);
    const ref = await sealKey(large);
    expect(ref.method).toBe('session');
    expect(await openKey(ref)).toBe(large);
    await deleteKey(ref);
    expect(calls).toHaveLength(0);
  });
});
