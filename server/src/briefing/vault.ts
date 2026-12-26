import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { platform } from 'node:os';
import { win32 } from 'node:path';

/** Only ciphertext or an opaque reference may leave the vault. Bind every
 * operation to the provider's protocol + normalized URL, including lookups. */
export type SealedKey = {
  method: 'dpapi' | 'keychain' | 'secret-service' | 'session';
  data: string;
};

const session = new Map<string, string>();
const validKey = (key: string) => /^[\x21-\x7e]{1,4096}$/.test(key);
const namespace = (scope: string) => createHash('sha256').update('tmuxes.briefing.v1\0' + scope).digest('hex');
const base64 = (data: string) => !!data && data.length <= 16384 && Buffer.from(data, 'base64').toString('base64') === data;

export function isSealedKey(value: unknown): value is SealedKey {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
  const { method, data } = value as SealedKey;
  if (typeof data !== 'string') return false;
  if (method === 'dpapi') return data.length >= 128 && base64(data);
  return ['keychain', 'secret-service', 'session'].includes(method) && /^[0-9a-f]{32}$/.test(data);
}

// No shell, command-line key, inherited API token, diagnostic output or PATH
// lookup. A locked or absent keyring must not prevent using the current session.
function helper(file: string, args: string[], stdin = ''): Promise<string | undefined> {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
    'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise(resolve => {
    try {
      const child = execFile(file, args, {
        cwd: platform() === 'win32' ? win32.dirname(file) : '/usr/bin',
        env, shell: false, windowsHide: true, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 16384,
      }, (error, output) => resolve(error ? undefined : output.trim()));
      child.stdin?.on('error', () => resolve(undefined));
      child.stdin?.end(stdin);
    } catch { resolve(undefined); }
  });
}

async function dpapi(operation: 'Protect' | 'Unprotect', input: string, context: string) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  if (!/^[A-Za-z]:\\/.test(root)) return;
  const exe = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    "$scope=[Text.Encoding]::ASCII.GetBytes('" + context + "')",
    '$result=[System.Security.Cryptography.ProtectedData]::' + operation +
      '($bytes,$scope,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join(';');
  return helper(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], input);
}

const mac = '/usr/bin/security';
const linux = '/usr/bin/secret-tool';
const macArgs = (context: string, id: string) => ['-s', 'tmuxes.briefing.' + context, '-a', id];
const linuxArgs = (context: string, id: string) => ['application', 'tmuxes-briefing', 'provider', context, 'item', id];

export async function sealKey(key: string, scope = ''): Promise<SealedKey> {
  if (typeof key !== 'string' || !validKey(key)) throw new Error('Invalid briefing key');
  const context = namespace(scope);
  const id = randomBytes(16).toString('hex');
  const payload = Buffer.from(key).toString('base64');
  if (platform() === 'win32') {
    const data = await dpapi('Protect', payload, context);
    const sealed = { method: 'dpapi', data };
    if (isSealedKey(sealed) && data !== payload) return sealed;
  } else if (platform() === 'darwin') {
    // security -i accepts one 4096-byte command on stdin. Every field is
    // fixed or encoded, so even punctuation in a key cannot add commands.
    const line = ['add-generic-password', ...macArgs(context, id), '-w', payload].join(' ') + '\n';
    if (line.length < 4096 && await helper(mac, ['-i'], line) !== undefined) return { method: 'keychain', data: id };
  } else if (platform() === 'linux') {
    const args = ['store', '--label=tmuxes briefing', ...linuxArgs(context, id)];
    if (await helper(linux, args, payload) !== undefined) return { method: 'secret-service', data: id };
  }
  session.set(context + id, key);
  return { method: 'session', data: id };
}

export async function openKey(sealed: SealedKey, scope = ''): Promise<string | undefined> {
  if (!isSealedKey(sealed)) return;
  const context = namespace(scope);
  if (sealed.method === 'session') return session.get(context + sealed.data);
  let payload: string | undefined;
  if (sealed.method === 'dpapi' && platform() === 'win32') {
    payload = await dpapi('Unprotect', sealed.data, context);
  } else if (sealed.method === 'keychain' && platform() === 'darwin') {
    payload = await helper(mac, ['find-generic-password', ...macArgs(context, sealed.data), '-w']);
  } else if (sealed.method === 'secret-service' && platform() === 'linux') {
    payload = await helper(linux, ['lookup', ...linuxArgs(context, sealed.data)]);
  }
  if (!payload || !base64(payload)) return;
  const key = Buffer.from(payload, 'base64').toString('utf8');
  return validKey(key) ? key : undefined;
}

/** DPAPI has no separate keyring item. Discard its ciphertext on config save. */
export async function deleteKey(sealed: SealedKey, scope = ''): Promise<void> {
  if (!isSealedKey(sealed)) return;
  const context = namespace(scope);
  if (sealed.method === 'session') session.delete(context + sealed.data);
  else if (sealed.method === 'keychain' && platform() === 'darwin') {
    await helper(mac, ['delete-generic-password', ...macArgs(context, sealed.data)]);
  } else if (sealed.method === 'secret-service' && platform() === 'linux') {
    await helper(linux, ['clear', ...linuxArgs(context, sealed.data)]);
  }
}
