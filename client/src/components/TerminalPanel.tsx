import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { createTerminal, type TerminalHandle } from '../hooks/useTerminal';
import { createTmuxSocket, type TmuxSocket } from '../hooks/useTmuxSocket';
import { api, ApiError, linkedFile, terminalSocketUrl } from '../api';
import type { ConnStatus, LaunchAgent, OpenFile, Target } from '../types';
import { useI18n } from '../i18n';
import { StatusBanner } from './StatusBanner';
import { TerminalClipboard } from './TerminalClipboard';
import type { Terminal } from '@xterm/xterm';

interface Props {
  onMoved: (name: string, identity: string) => void;
  canSwitch?: boolean;
  openRequest: number;
  identity?: string;
  targetId: string;
  targetKind: Target['kind'];
  targetLabel: string;
  session: string;
  fontSize: number;
  onRead: () => void;
  onRender: (text: string) => void;
  onOpenFile: (file: OpenFile) => void;
}

const RESIZE_DEBOUNCE_MS = 80;

const viewId = crypto.randomUUID();
export function TerminalPanel({ onMoved, canSwitch, openRequest, identity, targetId, targetKind, targetLabel, session, fontSize, onRead, onRender, onOpenFile }: Props) {
  const { t } = useI18n();
  const tRef = useRef(t);
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<TerminalHandle | null>(null);
  const socketRef = useRef<TmuxSocket | null>(null);
  const refitRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<ConnStatus>({ kind: 'connecting' });
  const fallback = useRef(false);
  const sessionKey = JSON.stringify([targetId, session, identity]);
  const [dedicatedFor, setDedicatedFor] = useState<string | null>(null);
  const reusable = canSwitch && dedicatedFor !== sessionKey;
  const mountKey = reusable ? targetId : sessionKey;
  const reconnecting = useRef<symbol | null>(null);
  const viewSocket = useRef<TmuxSocket | null>(null);
  useLayoutEffect(() => {
    setDedicatedFor(key => key === sessionKey ? key : null);
    fallback.current = false;
    return () => { reconnecting.current = null; };
  }, [sessionKey]);
  const move = useRef(onMoved);
  move.current = onMoved;
  const requested = useRef(session);
  const requestedIdentity = useRef(identity);
  const desired = useRef(session);
  desired.current = session;
  const [generation, setGeneration] = useState(0);
  const [startingAgent, setStartingAgent] = useState<LaunchAgent | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const [fileError, setFileError] = useState('');
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    requested.current = session;
    requestedIdentity.current = identity;
    const host = hostRef.current;
    if (!host) return;

    setStatus({ kind: 'connecting' });

    let disposed = false;
    let fileRequest: AbortController | undefined;
    const handle = createTerminal(host, fontSize, targetKind === 'winlocal' ? undefined : path => {
      fileRequest?.abort(); fileRequest = new AbortController();
      const signal = fileRequest.signal;
      setFileError('');
      const origin = desired.current;
      void linkedFile({ targetId, session: origin }, path, undefined, signal).then(file => {
        if (!disposed && !signal.aborted && origin === desired.current) onOpenFileRef.current(file);
      }).catch(e => {
        if (!disposed && !signal.aborted) setFileError(`${tRef.current.failedOpenLinkedFile} ${e instanceof Error ? e.message : ''}`);
      });
    });
    handleRef.current = handle;
    setTerminal(handle.term);
    const initial = handle.refit() ?? { cols: 80, rows: 24 };
    let lastCols = initial.cols;
    let lastRows = initial.rows;
    let exited = false;
    let displayEpoch = 0;
    let pendingOutput = 0;

    const socket = createTmuxSocket(
      terminalSocketUrl(targetId, session, initial.cols, initial.rows, reusable ? viewId : undefined, identity),
      {
        onOpen: () => socket.visibility(document.hidden, document.hasFocus()),
        onSuspended: () => {
          displayEpoch++;
          pendingOutput = 0;
          setStatus({ kind: 'connecting' });
        },
        onOutput: (bytes) => {
          const epoch = displayEpoch;
          pendingOutput += bytes.byteLength;
          if (pendingOutput > 4 * 1024 * 1024) {
            exited = true;
            socket.close();
            setStatus({ kind: 'error', message: tRef.current.terminalOutputOverflow });
            return;
          }
          handle.term.write(bytes, () => {
            if (epoch !== displayEpoch) return;
            pendingOutput -= bytes.byteLength;
            if (!disposed) socket.parsed(bytes.byteLength);
          });
        },
        onControl: (msg) => {
          const epoch = displayEpoch;
          if (msg.type === 'restore') {
            // Geometry changes must stay ordered with xterm's asynchronous
            // parser; resizing before older bytes parse corrupts TUI layout.
            handle.term.write('', () => { if (!disposed) handle.term.resize(msg.cols, msg.rows); });
            handle.term.write(msg.data, () => {
              if (!disposed && epoch === displayEpoch && msg.acknowledge) socket.restored();
            });
          } else if (msg.type === 'geometry') {
            handle.term.write('', () => { if (!disposed) handle.term.resize(msg.cols, msg.rows); });
          } else if (msg.type === 'ready') {
            handle.term.write('', () => {
              if (disposed || exited || epoch !== displayEpoch || msg.session !== desired.current) return;
              fallback.current = false;
              setStatus({ kind: 'connected' });
              if (document.hasFocus() && (document.activeElement === document.body ||
                  document.activeElement?.closest('.session-row,.status-banner,.task-link,.task-member-link'))) handle.term.focus();
              refitRef.current();
            });
          } else if (msg.type === 'moved') {
            requested.current = msg.session;
            requestedIdentity.current = msg.identity;
            move.current(msg.session, msg.identity);
          } else if (msg.type === 'switchFailed') {
            fallback.current = msg.reason === 'dedicated';
            setStatus({ kind: 'error', message: msg.reason === 'invalid' ? tRef.current.unsupportedSessionName
              : msg.reason === 'unavailable' ? tRef.current.terminalControlUnavailable
              : fallback.current ? tRef.current.terminalDedicated : tRef.current.sessionChanged });
          } else if (msg.type === 'ssh') {
            setStatus((s) => (s.kind === 'connecting' ? { kind: 'ssh', message: msg.message } : s));
          } else if (msg.type === 'error') {
            setStatus({ kind: 'error', message: msg.message });
          } else if (msg.type === 'exit') {
            exited = true;
            setStatus({
              kind: 'disconnected',
              message:
                targetKind === 'ssh' && msg.code === 255 ? tRef.current.sshTerminalExited
                : msg.code === 0 || msg.code === null
                  ? tRef.current.sessionEnded
                  : tRef.current.sessionEndedExit(msg.code),
            });
          }
        },
        onClose: (event) => {
          if (!exited) {
            exited = true;
            setStatus({
              kind: 'disconnected',
              message: event.code === 1013 ? tRef.current.terminalBusy
                : event.code === 4003 ? tRef.current.sshDisplayOffline
                : event.code === 4004 ? tRef.current.displayExpired : tRef.current.viewerClosed,
            });
          }
        },
      },
    );

    socketRef.current = socket;
    viewSocket.current = reusable ? socket : null;
    const dataSub = handle.term.onData((d) => socket.sendInput(d));
    const binarySub = handle.term.onBinary((d) => socket.sendBinaryInput(d));
    handle.term.focus();

    // Debounced fit on container resize → push new geometry to the PTY.
    let resizeTimer: number | undefined;
    let claimSize = false;
    const scheduleFit = (claim = false) => {
      if (disposed) return;
      claimSize ||= claim;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (disposed || document.hidden) return;
        const geo = handle.refit(false);
        const claim = claimSize && document.hasFocus();
        claimSize = false;
        if (geo && (claim || geo.cols !== lastCols || geo.rows !== lastRows)) {
          lastCols = geo.cols;
          lastRows = geo.rows;
          socket.resize(geo.cols, geo.rows, claim);
        }
        handle.term.refresh(0, handle.term.rows - 1);
      }, RESIZE_DEBOUNCE_MS);
    };
    const refit = () => scheduleFit();
    const focusFit = () => {
      socket.visibility(document.hidden, document.hasFocus());
      scheduleFit(true);
    };
    const visibilityFit = () => {
      socket.visibility(document.hidden, document.hasFocus());
      if (!document.hidden) scheduleFit(document.hasFocus());
    };
    const pageHide = (ev: PageTransitionEvent) => {
      socket.lifecycle('pagehide', ev.persisted);
      socket.visibility(true, false);
    };
    const pageShow = (ev: PageTransitionEvent) => {
      socket.lifecycle('pageshow', ev.persisted);
      visibilityFit();
    };
    const freeze = () => { socket.lifecycle('freeze'); socket.visibility(true, false); };
    const resume = () => { socket.lifecycle('resume'); visibilityFit(); };
    refitRef.current = refit;
    const observer = new ResizeObserver(refit);
    observer.observe(host);
    // Browser zoom/DPR, font readiness and returning from a hidden tab can
    // change character metrics without changing the host's CSS dimensions.
    window.addEventListener('resize', refit);
    window.addEventListener('focus', focusFit);
    const blur = () => socket.visibility(document.hidden, false);
    window.addEventListener('blur', blur);
    host.addEventListener('focusin', focusFit);
    document.addEventListener('visibilitychange', visibilityFit);
    window.addEventListener('pageshow', pageShow);
    window.addEventListener('pagehide', pageHide);
    document.addEventListener('freeze', freeze);
    document.addEventListener('resume', resume);
    document.fonts?.addEventListener('loadingdone', refit);
    void document.fonts?.ready.then(refit);
    if (document.hasFocus()) focusFit();

    return () => {
      disposed = true; fileRequest?.abort();
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      window.removeEventListener('resize', refit);
      window.removeEventListener('focus', focusFit);
      window.removeEventListener('blur', blur);
      host.removeEventListener('focusin', focusFit);
      document.removeEventListener('visibilitychange', visibilityFit);
      window.removeEventListener('pageshow', pageShow);
      window.removeEventListener('pagehide', pageHide);
      document.removeEventListener('freeze', freeze);
      document.removeEventListener('resume', resume);
      document.fonts?.removeEventListener('loadingdone', refit);
      refitRef.current = () => {};
      dataSub.dispose();
      binarySub.dispose();
      socket.close();
      handle.dispose();
      handleRef.current = null;
      socketRef.current = null;
      viewSocket.current = null;
    };
  }, [mountKey, targetKind, generation, reusable]);

  useLayoutEffect(() => {
    // Leaving a dedicated attachment mounts the shared view in the effect
    // above. Never send a switch to the outgoing dedicated socket.
    if (!reusable || !viewSocket.current || (requested.current === session && requestedIdentity.current === identity)) return;
    requestedIdentity.current = identity;
    requested.current = session;
    handleRef.current?.term.clearSelection();
    setStatus({ kind: 'connecting' });
    setFileError(''); setAgentError(null);
    if (!viewSocket.current.switchTo(session, identity)) {
      setStatus({ kind: 'disconnected', message: tRef.current.disconnected });
    }
    refitRef.current();
  }, [session, identity, reusable]);

  // A task link may return to the already attached view. There is no new
  // socket "ready" event in that case. Board polls must never steal focus.
  useLayoutEffect(() => {
    if (openRequest && document.hasFocus()) handleRef.current?.term.focus();
  }, [openRequest]);

  // Live-apply terminal font size without remounting (preserves scrollback).
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    if (handle.term.options.fontSize === fontSize) return;
    handle.term.options.fontSize = fontSize;
    refitRef.current();
  }, [fontSize]);

  const launchAgent = async (agent: LaunchAgent) => {
    setStartingAgent(agent);
    setAgentError(null);
    try {
      await api.launchAgent(targetId, session, agent);
      handleRef.current?.term.focus();
    } catch (e) {
      setAgentError(e instanceof ApiError ? e.message : t.failedLaunchAgent);
    } finally {
      setStartingAgent(null);
    }
  };

  const reconnect = async () => {
    if (reconnecting.current) return;
    const attempt = reconnecting.current = Symbol();
    const dedicated = status.kind === 'error' && reusable && fallback.current;
    if (targetKind === 'ssh') {
      setStatus({ kind: 'connecting' });
      try {
        await api.connectTarget(targetId);
      } catch (e) {
        if (reconnecting.current !== attempt) return;
        reconnecting.current = null;
        setStatus({ kind: 'ssh', message: e instanceof Error ? e.message : t.sshInterrupted });
        return;
      }
    }
    if (reconnecting.current !== attempt) return;
    reconnecting.current = null;
    if (dedicated) setDedicatedFor(sessionKey);
    setGeneration(g => g + 1);
  };

  return (
    <div className="panel">
      <TerminalClipboard sessionKey={sessionKey} onRedraw={reusable ? () => socketRef.current?.redraw() : undefined} terminal={terminal} fontSize={fontSize} onRead={onRead} onRender={onRender} connected={status.kind === 'connected'}
        overlay={<StatusBanner status={status} onReconnect={reconnect} />}
        actions={targetKind !== 'winlocal' && (
        <>
          <button
            disabled={status.kind !== 'connected' || startingAgent !== null}
            onClick={() => void launchAgent('claude')}
            title={t.runClaude}
          >
            claude
          </button>
          <button
            disabled={status.kind !== 'connected' || startingAgent !== null}
            onClick={() => void launchAgent('codex')}
            title={t.runCodex}
          >
            codex
          </button>
          <button disabled={status.kind !== 'connected' || startingAgent !== null} onClick={() => void launchAgent('opencode')} title={t.runOpenCode}>
            opencode
          </button>
          <button disabled={status.kind !== 'connected' || startingAgent !== null} onClick={() => void launchAgent('hermes')} title={t.runHermes}>
            hermes
          </button>
          {agentError && <span className="agent-error" title={agentError}>!</span>}
        </>
      )}>
        <div className="term-host" ref={hostRef} />
      </TerminalClipboard>
      {status.kind !== 'connected' && status.kind !== 'connecting' && (
        <div className="panel-placeholder" style={{ pointerEvents: 'none' }}>
          <div style={{ opacity: 0.4 }}>
            {targetLabel} · {session}
          </div>
        </div>
      )}
      {fileError && <div className="linked-file-error" role="alert">{fileError} <button onClick={() => setFileError('')}>✕</button></div>}
    </div>
  );
}
