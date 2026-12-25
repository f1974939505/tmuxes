import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntry, OpenFile, Selection } from '../types';
import { api, ApiError } from '../api';
import { basename, previewKind, joinPath, parentPath } from '../util';
import { useI18n } from '../i18n';
import { FileDownload } from './FileDownload';

interface Props {
  selection: Selection | null;
  openFile: OpenFile | null;
  /** Native shell sessions have no tmux cwd — disables the file browser. */
  enabled: boolean;
  /** Pause automatic polling after SSH errors to avoid repeated failed attempts. */
  pauseOnError: boolean;
  onOpenFile: (file: OpenFile) => void;
}

const POLL_MS = 3000;

function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const clean = (p: string) => (p === '/' ? p : p.replace(/\/+$/, ''));
  return clean(a) === clean(b);
}

/** Bottom of the sidebar: the files/folders of the selected session's current
 *  working directory. Follows the session's cwd until you navigate away. */
export function FileExplorer({ selection, openFile, enabled, pauseOnError, onOpenFile }: Props) {
  const { t } = useI18n();
  const [cwd, setCwd] = useState<string | null>(null);
  const [manualPath, setManualPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const pollingPaused = useRef(false);

  const path = manualPath ?? cwd;
  const following = manualPath === null;
  const targetId = selection?.targetId;
  const session = selection?.session;

  // New selection → re-follow that session's cwd.
  useEffect(() => {
    setManualPath(null);
    setCwd(null);
    setEntries([]);
    setError(null);
    pollingPaused.current = false;
  }, [targetId, session]);

  const tick = useCallback(async () => {
    if (pollingPaused.current || document.hidden || request.current) return;
    if (!targetId || !session) return;
    const controller = request.current = new AbortController();
    try {
      const { cwd: latest, entries } = await api.getSessionFiles(
        targetId,
        session,
        manualPath ?? undefined, controller.signal,
      );
      if (controller.signal.aborted) return;
      setCwd(latest);
      setEntries(old => entries.length === old.length && entries.every((e, i) => e.name === old[i].name && e.type === old[i].type) ? old : entries);
      setError(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof ApiError ? e.message : t.cannotListDirectory);
      if (pauseOnError) pollingPaused.current = true;
    } finally { if (request.current === controller) request.current = null; }
  }, [targetId, session, manualPath, pauseOnError, t.cannotListDirectory]);

  const manualReconnect = useCallback(() => {
    pollingPaused.current = false;
    setError(null);
    void tick();
  }, [tick]);

  useEffect(() => {
    if (!targetId || !session || !enabled) return;
    void tick();
    const id = window.setInterval(() => void tick(), POLL_MS);
    const visible = () => { if (!document.hidden) void tick(); };
    const wake = (event: Event) => {
      if ((event as CustomEvent).detail.targetId === targetId) manualReconnect();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('tmuxes:target-connected', wake);
    return () => {
      request.current?.abort(); request.current = null;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('tmuxes:target-connected', wake);
      window.clearInterval(id);
    };
  }, [targetId, session, enabled, tick]);

  if (!selection) {
    return (
      <div className="explorer">
        <div className="explorer-empty">{t.selectSessionForFiles}</div>
      </div>
    );
  }

  if (!enabled) {
    return (
      <div className="explorer">
        <div className="explorer-empty">{t.fileBrowserUnavailable}</div>
      </div>
    );
  }

  const navigate = (entry: FileEntry) => {
    if (!path) return;
    const full = joinPath(path, entry.name);
    if (entry.type === 'dir') {
      setManualPath(full);
    } else if (previewKind(entry.name)) {
      onOpenFile({ targetId: selection.targetId, session: selection.session, path: full, name: entry.name });
    }
  };

  const atRoot = samePath(path, cwd);

  return (
    <div className="explorer">
      <div className="explorer-head">
        <span className="explorer-path" title={path ?? ''}>
          {path ? basename(path) : '…'}
        </span>
        <span className="explorer-actions">
          {!following && (
            <button title={t.backToSessionDirectory} onClick={() => setManualPath(null)}>
              ⌂
            </button>
          )}
          <button title={t.upOneLevel} disabled={!path || path === '/' || atRoot} onClick={() => path && setManualPath(parentPath(path))}>
            ↑
          </button>
        </span>
      </div>
      {error && (
        <div className="error-line">
          <span>{error}</span>
          {pauseOnError && (
            <button onClick={manualReconnect}>
              {t.reconnect}
            </button>
          )}
        </div>
      )}
      <div className="explorer-list">
        {entries.map((e) => {
          const openable = e.type === 'dir' || !!previewKind(e.name);
          const isOpen =
            openFile?.targetId === selection.targetId && openFile.session === selection.session && path && openFile.path === joinPath(path, e.name);
          return (
            <div
              key={e.name}
              className={`file-row ${e.type} ${openable ? '' : 'disabled'} ${isOpen ? 'open' : ''}`}
              onClick={() => openable && navigate(e)}
              title={e.name}
            >
              <span className="file-icon">{e.type === 'dir' ? '📁' : previewKind(e.name) === 'image' ? '🖼' : previewKind(e.name) ? '📄' : '▫'}</span>
              <span className="file-name">{e.name}</span>
              {e.type === 'file' && path && <FileDownload compact file={{ targetId: selection.targetId, session: selection.session, path: joinPath(path, e.name), name: e.name }} />}
            </div>
          );
        })}
        {entries.length === 0 && !error && <div className="explorer-empty">{t.emptyDirectory}</div>}
      </div>
    </div>
  );
}
