import type {
  FileEntry,
  FilePreview,
  GitCommitDetail,
  GitDiffResult,
  GitOperationResult,
  GitState,
  LaunchAgent,
  NativeObserver,
  SessionDirectory,
  SessionInfo,
  Target,
  WindowInfo,
  AgentMessages,
  OpenFile,
  Selection,
} from './types';
import { fileReference, resolveFileReference } from './fileLinks';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function notifyTargetConnected(targetId: string): void {
  window.dispatchEvent(new CustomEvent('tmuxes:target-connected', { detail: { targetId } }));
}

export const api = {
  getMessages(targetId: string, session: string, cursor?: string, direction: 'newer' | 'older' = 'newer', signal?: AbortSignal): Promise<AgentMessages> {
    const qs = new URLSearchParams({ direction });
    if (cursor) qs.set('cursor', cursor);
    return request(`/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/messages?${qs}`, { signal });
  },
  connectTarget(targetId: string): Promise<{ ok: true }> {
    return request<{ ok: true }>(`/api/targets/${encodeURIComponent(targetId)}/connect`, { method: 'POST' }).then(result => {
      notifyTargetConnected(targetId);
      return result;
    });
  },
  getTargetConnection(targetId: string): Promise<{ status: 'connected' | 'connecting' | 'offline' }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/connection`);
  },
  getTargets(): Promise<{ targets: Target[] }> {
    return request('/api/targets');
  },
  getSessions(targetId: string): Promise<{ sessions: SessionInfo[]; observers?: NativeObserver[] }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/sessions`);
  },
  installObserver(targetId: string, agent: LaunchAgent): Promise<{ message: string }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/agent-monitor/install`, {
      method: 'POST', body: JSON.stringify({ agent }),
    });
  },
  bindObserver(targetId: string, key: string, session: string): Promise<{ ok: true }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/agent-monitor/bind`, {
      method: 'POST', body: JSON.stringify({ key, session }),
    });
  },
  createSession(
    targetId: string,
    body: { name?: string; command?: string; shell?: string },
  ): Promise<{ name: string }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/sessions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  renameSession(targetId: string, name: string, newName: string): Promise<{ name: string }> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: JSON.stringify({ newName }) },
    );
  },
  killSession(targetId: string, name: string): Promise<void> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    );
  },
  launchAgent(targetId: string, name: string, agent: LaunchAgent): Promise<{ ok: true }> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(name)}/agent`,
      { method: 'POST', body: JSON.stringify({ agent }) },
    );
  },
  getWindows(targetId: string, name: string): Promise<{ windows: WindowInfo[] }> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(name)}/windows`,
    );
  },
  getCwd(targetId: string, name: string, signal?: AbortSignal): Promise<{ cwd: string }> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(name)}/cwd`,
      { signal },
    );
  },
  listFiles(targetId: string, session: string, path: string): Promise<{ path: string; entries: FileEntry[] }> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/files?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`,
    );
  },
  getSessionFiles(targetId: string, session: string, path?: string, signal?: AbortSignal): Promise<SessionDirectory> {
    const qs = path === undefined ? '' : `?path=${encodeURIComponent(path)}`;
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/files${qs}`, { signal },
    );
  },
  getGitState(targetId: string, session: string): Promise<GitState> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git`,
    );
  },
  gitFetch(targetId: string, session: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/fetch`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch } }) },
    );
  },
  gitPull(targetId: string, session: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/pull`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch } }) },
    );
  },
  gitPush(targetId: string, session: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/push`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch } }) },
    );
  },
  gitSync(targetId: string, session: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/sync`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch } }) },
    );
  },
  gitCheckout(targetId: string, session: string, branch: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/checkout`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch }, branch }) },
    );
  },
  getGitDiff(targetId: string, session: string, path: string, staged = false): Promise<GitDiffResult> {
    const qs = new URLSearchParams({ path, staged: staged ? '1' : '0' });
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/diff?${qs.toString()}`,
    );
  },
  getGitCommit(targetId: string, session: string, hash: string): Promise<GitCommitDetail> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/commit/${encodeURIComponent(hash)}`,
    );
  },
  gitCommit(targetId: string, session: string, message: string, expected: Pick<GitState, 'root' | 'branch'>): Promise<GitOperationResult> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/sessions/${encodeURIComponent(session)}/git/commit`,
      { method: 'POST', body: JSON.stringify({ expected: { root: expected.root, branch: expected.branch }, message }) },
    );
  },
  getFile(targetId: string, session: string, path: string): Promise<FilePreview> {
    return request(
      `/api/targets/${encodeURIComponent(targetId)}/file?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`,
    );
  },
  async getFileUpdate(file: OpenFile, version: string | null, mode: 'text' | 'metadata' | 'media', signal: AbortSignal): Promise<{ version: string; preview?: FilePreview }> {
    const url = mode === 'media' ? fileContentUrl(file.targetId, file.session, file.path) :
      `/api/targets/${encodeURIComponent(file.targetId)}/file?${new URLSearchParams({ session: file.session, path: file.path })}`;
    const res = await fetch(url, { method: mode === 'text' ? 'GET' : 'HEAD', cache: 'no-store', signal,
      headers: version ? { 'If-None-Match': version } : undefined });
    if (!res.ok && res.status !== 304) {
      let message = `${res.status} ${res.statusText}`;
      if (mode === 'text') { try { message = (await res.json()).error || message; } catch { /* empty response */ } }
      throw new ApiError(res.status, message);
    }
    const etag = res.headers.get('etag');
    if (!etag) throw new Error('File version missing; update the tmuxes server.');
    return { version: etag, preview: res.status !== 304 && mode === 'text' ? await res.json() as FilePreview : undefined };
  },
  saveFile(targetId: string, session: string, path: string, content: string, version?: string | null): Promise<{ ok: true; version: string }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(version ? { 'If-Match': version } : {}) },
      body: JSON.stringify({ session, path, content }),
    });
  },
  getFolders(targetId: string): Promise<{ folders: unknown[]; assign: Record<string, unknown> }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/folders`);
  },
  saveFolders(
    targetId: string,
    payload: { folders: unknown[]; assign: Record<string, string> },
  ): Promise<{ ok: true }> {
    return request(`/api/targets/${encodeURIComponent(targetId)}/folders`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
};

/** Resolve only on a user's click, preserving the originating session. All
 *  file reads still go through the existing server-side workspace checks. */
export async function linkedFile(source: Selection, value: string, directory?: string, signal?: AbortSignal): Promise<OpenFile> {
  if (!fileReference(value)) throw new Error('Unsupported file path.');
  let path = resolveFileReference(value, directory);
  if (!path) {
    const { cwd } = await api.getCwd(source.targetId, source.session, signal);
    path = resolveFileReference(value, cwd);
  }
  if (!path) throw new Error('Cannot resolve file path.');
  return { ...source, path, name: path.split('/').pop()! };
}

export function fileContentUrl(targetId: string, session: string, path: string, download = false): string {
  const query = new URLSearchParams({ session, path });
  if (download) query.set('download', '1');
  return `/api/targets/${encodeURIComponent(targetId)}/file/content?${query}`;
}

/** Build the WebSocket URL for an interactive attach (same-origin). */
export function terminalSocketUrl(targetId: string, session: string, cols: number, rows: number, view?: string, identity?: string): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const params = new URLSearchParams({
    target: targetId,
    session,
    cols: String(cols),
    rows: String(rows),
  });
  if (view) params.set('view', view);
  if (identity) params.set('identity', identity);
  return `${proto}://${location.host}/ws?${params.toString()}`;
}
