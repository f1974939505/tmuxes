import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttentionReason, NativeObserver, SessionInfo, Selection, Target } from '../types';
import { api, ApiError, notifyTargetConnected } from '../api';
import { isValidSessionName } from '../util';
import { useFolders } from '../folders';
import { useAttention } from '../attention';
import { useI18n } from '../i18n';
import { SessionTree } from './SessionTree';
import { NativeObserverPanel } from './NativeObserverPanel';
import { summarizeAttention } from '../offscreenAttention';

interface Props {
  target: Target;
  selection: Selection | null;
  nowMs: number;
  select: (sel: Selection | null) => void;
}

const POLL_MS = 5000;

function isAttentionReason(v: string | undefined): v is AttentionReason {
  return v === 'done' || v === 'decision' || v === 'error';
}

export function TargetGroup({ target, selection, nowMs, select }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [observers, setObservers] = useState<NativeObserver[]>([]);
  const [loading, setLoading] = useState(false);
  const [sshReady, setSshReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const [newShell, setNewShell] = useState(target.shells?.[0]?.id ?? '');
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const folders = useFolders(target.id, expanded && (target.kind !== 'ssh' || sshReady), target.kind === 'ssh');
  const attention = useAttention();
  const { fire, clearAlert } = attention;
  const { t } = useI18n();
  const alerts = summarizeAttention((sessions ?? []).flatMap(session => {
    const reason = attention.reasonFor(target.id, session.name);
    return reason ? [reason] : [];
  }));

  // Avoid overlapping fetches when a poll and a manual refresh race.
  const inFlight = useRef(false);
  // While offline, check only in-memory connection state on the local server.
  const pollingPaused = useRef(false);
  const reconnecting = useRef(false);
  // Last-seen agent hook event key per session; first sight is a baseline.
  const lastAgentEvent = useRef<Map<string, string>>(new Map());
  // PermissionRequest can be auto-reviewed by the agent and disappear quickly.
  // Only notify if the same waiting/decision event survives one more refresh.
  const decisionCandidates = useRef<Map<string, { key: string; notified: boolean }>>(new Map());

  const eventKey = (s: SessionInfo): string => {
    if (!s.agentKind || !s.agentState || !s.agentNonce) return '';
    return [
      s.agentKind,
      s.agentState,
      s.attentionReason ?? '',
      s.agentEvent ?? '',
      s.agentNonce,
    ].join(':');
  };

  const detectAttention = useCallback(
    (sessions: SessionInfo[]) => {
      const present = new Set<string>();
      for (const s of sessions) {
        present.add(s.name);
        const key = eventKey(s);
        const seen = lastAgentEvent.current.has(s.name);
        const prev = lastAgentEvent.current.get(s.name);
        lastAgentEvent.current.set(s.name, key);

        if (['running', 'background', 'settling', 'unknown'].includes(s.agentState ?? '') || !s.attentionReason) {
          decisionCandidates.current.delete(s.name);
          clearAlert(target.id, s.name);
        } else if (s.agentState === 'waiting' && s.attentionReason === 'decision' && key) {
          const candidate = decisionCandidates.current.get(s.name);
          if (candidate?.key === key) {
            if (seen && !candidate.notified) {
              fire(target.id, s.name, 'decision');
              decisionCandidates.current.set(s.name, { key, notified: true });
            }
          } else {
            decisionCandidates.current.set(s.name, { key, notified: false });
          }
        } else if (
          seen &&
          key &&
          key !== prev &&
          isAttentionReason(s.attentionReason)
        ) {
          decisionCandidates.current.delete(s.name);
          fire(target.id, s.name, s.attentionReason);
        } else {
          decisionCandidates.current.delete(s.name);
        }
      }
      // Forget sessions that vanished.
      for (const name of [...lastAgentEvent.current.keys()]) {
        if (!present.has(name)) {
          lastAgentEvent.current.delete(name);
          decisionCandidates.current.delete(name);
          clearAlert(target.id, name);
        }
      }
    },
    [fire, clearAlert, target.id],
  );

  const refresh = useCallback(async () => {
    if (inFlight.current || reconnecting.current) return;
    inFlight.current = true;
    try {
      const wasPaused = pollingPaused.current;
      if (wasPaused) {
        const { status } = await api.getTargetConnection(target.id);
        if (status !== 'connected') {
          setError(previous => {
            if (status === 'connecting') return t.sshRecovering;
            return previous && previous !== t.sshRecovering ? previous : t.sshOffline;
          });
          return;
        }
      }
      setLoading(true);
      const { sessions, observers } = await api.getSessions(target.id);
      pollingPaused.current = false;
      setSessions(sessions);
      setObservers(observers ?? []);
      setSshReady(true);
      detectAttention(sessions);
      setError(null);
      if (wasPaused) notifyTargetConnected(target.id);
      return sessions;
    } catch (e) {
      setSshReady(false);
      setError(e instanceof ApiError ? e.message : t.failedListSessions);
      if (target.kind === 'ssh') pollingPaused.current = true;
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
    return undefined;
  }, [target.id, target.kind, detectAttention, t.failedListSessions, t.sshRecovering, t.sshOffline]);

  const manualReconnect = useCallback(async () => {
    if (reconnecting.current) return;
    reconnecting.current = true;
    setLoading(true);
    try {
      await api.connectTarget(target.id);
      pollingPaused.current = false;
      setError(null);
    } catch (e) {
      setSshReady(false);
      pollingPaused.current = true;
      setError(e instanceof Error ? e.message : t.failedListSessions);
    } finally {
      reconnecting.current = false;
      setLoading(false);
    }
    if (!pollingPaused.current) await refresh();
  }, [refresh, target.id, t.failedListSessions]);

  useEffect(() => {
    if (!expanded && (target.kind !== 'ssh' || selection?.targetId !== target.id)) return;
    void refresh();
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [expanded, refresh, selection?.targetId, target.id, target.kind]);

  const submitCreate = async () => {
    const name = newName.trim();
    if (name && !isValidSessionName(name)) {
      setFormError(t.invalidSessionName);
      return;
    }
    setCreating(true);
    setFormError(null);
    try {
      const { name: created } = await api.createSession(target.id, {
        name: name || undefined,
        command: newCommand.trim() || undefined,
        shell: target.kind === 'winlocal' ? newShell || undefined : undefined,
      });
      setNewName('');
      setNewCommand('');
      setShowForm(false);
      const next = await refresh();
      const current = next?.find(s => s.name === created);
      select({ targetId: target.id, session: created, canSwitch: current?.canSwitch, identity: current?.identity });
    } catch (e) {
      setFormError(e instanceof ApiError ? e.message : t.failedCreateSession);
    } finally {
      setCreating(false);
    }
  };

  const handleRename = async (oldName: string, next: string) => {
    try {
      await api.renameSession(target.id, oldName, next);
      await refresh();
      if (selection?.targetId === target.id && selection.session === oldName) {
        select({ ...selection, session: next });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.renameFailed);
    }
  };

  const handleKill = async (name: string) => {
    try {
      await api.killSession(target.id, name);
      if (selection?.targetId === target.id && selection.session === name) select(null);
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.killFailed);
    }
  };

  return (
    <div className="target-group" data-target-label={target.label}>
      <div className="target-head" onClick={() => setExpanded((v) => !v)}
        data-attention={!expanded ? alerts.reason : undefined}
        data-attention-count={!expanded && alerts.count ? alerts.count : undefined}
        data-attention-label={target.label}>
        <span className="caret">{expanded ? '▾' : '▸'}</span>
        <span className="label">{target.label}</span>
        <span className="kind">{target.kind}</span>
        {!expanded && alerts.count > 0 && <span className={`attn-badge ${alerts.reason}`} title={t.hiddenAlerts(alerts.count)}>▸ {alerts.count}</span>}
        {expanded && loading && <span className="badge loading">…</span>}
        {expanded && error && (
          <span className="badge err" title={error}>
            !
          </span>
        )}
      </div>

      {expanded && (
        <div className="session-list">
          {error && (
            <div className="error-line">
              <span>{error}</span>
              {target.kind === 'ssh' && (
                <button onClick={manualReconnect} disabled={loading}>
                  {t.reconnect}
                </button>
              )}
            </div>
          )}

          <SessionTree
            targetId={target.id}
            sessions={sessions ?? []}
            folders={folders}
            selection={selection}
            nowMs={nowMs}
            select={select}
            onRename={(oldName, next) => void handleRename(oldName, next)}
            onKill={(name) => void handleKill(name)}
          />

          <div className="list-toolbar">
            <button onClick={() => folders.addFolder(null, t.folderDefaultName)} title={t.newFolderTitle}>
              {t.newFolder}
            </button>
            <button onClick={() => setShowForm((v) => !v)}>{t.newSession}</button>
          </div>
          {target.kind !== 'winlocal' && <NativeObserverPanel targetId={target.id}
            observers={observers} refresh={async () => { await refresh(); }} />}

          {showForm && (
            <div className="create-form" onClick={(e) => e.stopPropagation()}>
              {target.kind === 'winlocal' && target.shells && target.shells.length > 0 && (
                <select value={newShell} onChange={(e) => setNewShell(e.target.value)}>
                  {target.shells.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              )}
              <input
                autoFocus
                placeholder={t.nameOptional}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submitCreate()}
              />
              <input
                placeholder={t.commandOptional}
                value={newCommand}
                onChange={(e) => setNewCommand(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submitCreate()}
              />
              {formError && <div className="field-error">{formError}</div>}
              <div className="row">
                <button className="primary" disabled={creating} onClick={() => void submitCreate()}>
                  {t.create}
                </button>
                <button onClick={() => setShowForm(false)}>{t.cancel}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
