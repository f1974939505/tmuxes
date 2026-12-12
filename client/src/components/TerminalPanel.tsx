import { useEffect, useRef, useState } from 'react';
import { createTerminal, type TerminalHandle } from '../hooks/useTerminal';
import { createTmuxSocket, type TmuxSocket } from '../hooks/useTmuxSocket';
import { api, ApiError, linkedFile, terminalSocketUrl } from '../api';
import type { ConnStatus, LaunchAgent, OpenFile, Target } from '../types';
import { useI18n } from '../i18n';
import { StatusBanner } from './StatusBanner';
import { TerminalClipboard } from './TerminalClipboard';
import type { Terminal } from '@xterm/xterm';

interface Props {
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

/** Mounted with key={targetId/session}, so a selection change is a full
 *  remount — no stale terminal/socket state. */
export function TerminalPanel({ targetId, targetKind, targetLabel, session, fontSize, onRead, onRender, onOpenFile }: Props) {
  const { t } = useI18n();
  const tRef = useRef(t);
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<TerminalHandle | null>(null);
  const socketRef = useRef<TmuxSocket | null>(null);
  const refitRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<ConnStatus>({ kind: 'connecting' });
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
    const host = hostRef.current;
    if (!host) return;

    setStatus({ kind: 'connecting' });

    let disposed = false;
    let fileRequest: AbortController | undefined;
    const handle = createTerminal(host, fontSize, targetKind === 'winlocal' ? undefined : path => {
      fileRequest?.abort(); fileRequest = new AbortController();
      const signal = fileRequest.signal;
      setFileError('');
      void linkedFile({ targetId, session }, path, undefined, signal).then(file => {
        if (!disposed && !signal.aborted) onOpenFileRef.current(file);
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
    let pendingOutput = 0;

    const socket = createTmuxSocket(
      terminalSocketUrl(targetId, session, initial.cols, initial.rows),
      {
        onOpen: () => {
          /* wait for bytes before declaring connected */
        },
        onOutput: (bytes) => {
          pendingOutput += bytes.byteLength;
          if (pendingOutput > 4 * 1024 * 1024) {
            socket.close();
            setStatus({ kind: 'error', message: tRef.current.terminalOutputOverflow });
            return;
          }
          handle.term.write(bytes, () => { pendingOutput -= bytes.byteLength; });
          setStatus((s) => (s.kind === 'connecting' || s.kind === 'ssh' ? { kind: 'connected' } : s));
        },
        onControl: (msg) => {
          if (msg.type === 'restore') {
            // Geometry changes must stay ordered with xterm's asynchronous
            // parser; resizing before older bytes parse corrupts TUI layout.
            handle.term.write('', () => { if (!disposed) handle.term.resize(msg.cols, msg.rows); });
            handle.term.write(msg.data);
          } else if (msg.type === 'geometry') {
            handle.term.write('', () => { if (!disposed) handle.term.resize(msg.cols, msg.rows); });
          } else if (msg.type === 'ready') {
            setStatus({ kind: 'connected' });
            refitRef.current();
          } else if (msg.type === 'ssh') {
            setStatus((s) => (s.kind === 'connecting' ? { kind: 'ssh', message: msg.message } : s));
          } else if (msg.type === 'error') {
            setStatus({ kind: 'error', message: msg.message });
          } else if (msg.type === 'exit') {
            exited = true;
            setStatus({
              kind: 'disconnected',
              message:
                msg.code === 0 || msg.code === null
                  ? tRef.current.sessionEnded
                  : tRef.current.sessionEndedExit(msg.code),
            });
          }
        },
        onClose: () => {
          if (!exited) {
            setStatus({
              kind: targetKind === 'ssh' ? 'ssh' : 'disconnected',
              message:
                targetKind === 'ssh'
                  ? tRef.current.sshInterrupted
                  : tRef.current.disconnected,
            });
          }
        },
      },
    );

    socketRef.current = socket;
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
    const focusFit = () => scheduleFit(true);
    const visibilityFit = () => { if (!document.hidden) scheduleFit(document.hasFocus()); };
    refitRef.current = refit;
    const observer = new ResizeObserver(refit);
    observer.observe(host);
    // Browser zoom/DPR, font readiness and returning from a hidden tab can
    // change character metrics without changing the host's CSS dimensions.
    window.addEventListener('resize', refit);
    window.addEventListener('focus', focusFit);
    host.addEventListener('focusin', focusFit);
    document.addEventListener('visibilitychange', visibilityFit);
    document.fonts?.addEventListener('loadingdone', refit);
    void document.fonts?.ready.then(refit);
    if (document.hasFocus()) focusFit();

    return () => {
      disposed = true; fileRequest?.abort();
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      window.removeEventListener('resize', refit);
      window.removeEventListener('focus', focusFit);
      host.removeEventListener('focusin', focusFit);
      document.removeEventListener('visibilitychange', visibilityFit);
      document.fonts?.removeEventListener('loadingdone', refit);
      refitRef.current = () => {};
      dataSub.dispose();
      binarySub.dispose();
      socket.close();
      handle.dispose();
      handleRef.current = null;
      socketRef.current = null;
    };
  }, [targetId, targetKind, session, generation]);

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
    if (targetKind === 'ssh') {
      setStatus({ kind: 'connecting' });
      try {
        await api.connectTarget(targetId);
      } catch (e) {
        setStatus({ kind: 'ssh', message: e instanceof Error ? e.message : t.sshInterrupted });
        return;
      }
    }
    setGeneration(g => g + 1);
  };

  return (
    <div className="panel">
      <TerminalClipboard terminal={terminal} fontSize={fontSize} onRead={onRead} onRender={onRender} connected={status.kind === 'connected'}
        overlay={<StatusBanner status={status} onReconnect={reconnect} />}
        actions={targetKind !== 'winlocal' && (
        <>
          <button
            disabled={startingAgent !== null}
            onClick={() => void launchAgent('claude')}
            title={t.runClaude}
          >
            claude
          </button>
          <button
            disabled={startingAgent !== null}
            onClick={() => void launchAgent('codex')}
            title={t.runCodex}
          >
            codex
          </button>
          <button disabled={startingAgent !== null} onClick={() => void launchAgent('opencode')} title={t.runOpenCode}>
            opencode
          </button>
          <button disabled={startingAgent !== null} onClick={() => void launchAgent('hermes')} title={t.runHermes}>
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
