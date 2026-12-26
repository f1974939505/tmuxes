import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSettings } from './settings';
import type { AttentionReason } from './types';
import type { BriefTask } from './briefing';
import { focusFilter, sessionKey as keyOf } from './taskAttention';

/** Tracks sessions that need attention after an agent hook event and delivers
 *  the notification: a sidebar highlight, a short sound, and a flashing tab
 *  title while the tab is in the background. */
interface AttentionApi {
  /** Current badge reason for a session, if any. */
  reasonFor: (targetId: string, session: string) => AttentionReason | undefined;
  /** Raise attention for a session. */
  fire: (targetId: string, session: string, reason: AttentionReason) => void;
  /** A session became active again — drop its badge. */
  clearAlert: (targetId: string, session: string) => void;
  /** The user is now looking at this session — acknowledge its alert. */
  setActive: (targetId: string | null, session: string | null) => void;
}

const AttentionContext = createContext<AttentionApi | null>(null);

let audioCtx: AudioContext | null = null;
function playPing(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audioCtx ??= new Ctor();
    const ctx = audioCtx;
    if (ctx.state === 'suspended') void ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = 880;
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.start(t);
    osc.stop(t + 0.3);
  } catch {
    /* audio not available / blocked before a gesture — ignore */
  }
}

export function AttentionProvider({ children, focus }: { children: ReactNode; focus?: BriefTask[] }) {
  const { settings } = useSettings();
  const [alerts, setAlerts] = useState<Record<string, AttentionReason>>({});
  const activeKey = useRef<string | null>(null);
  const deliver = useMemo(() => focusFilter(focus), [focus]);
  // Keep fire stable. Changing task filters must not restart target polling.
  const delivery = useRef(deliver);
  delivery.current = deliver;
  // Keep the latest sound preference readable inside async callbacks.
  const soundOn = useRef(settings.notifySound);
  soundOn.current = settings.notifySound;

  const fire = useCallback<AttentionApi['fire']>((targetId, session, reason) => {
    if (!settings.notifyAttention) return;
    const key = keyOf(targetId, session);
    // The user is already watching this session in the foreground — no need.
    if (key === activeKey.current && !document.hidden) return;

    setAlerts((prev) => ({ ...prev, [key]: reason }));
    if (soundOn.current && delivery.current(key, reason)) playPing();
  }, [settings.notifyAttention]);

  const clearAlert = useCallback<AttentionApi['clearAlert']>((targetId, session) => {
    const key = keyOf(targetId, session);
    setAlerts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const setActive = useCallback<AttentionApi['setActive']>((targetId, session) => {
    const key = targetId && session ? keyOf(targetId, session) : null;
    activeKey.current = key;
    if (!key) return;
    setAlerts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const reasonFor = useCallback<AttentionApi['reasonFor']>(
    (targetId, session) => {
      const key = keyOf(targetId, session);
      return deliver(key, alerts[key]) ? alerts[key] : undefined;
    },
    [alerts, deliver],
  );

  // Flash the tab title while there are pending alerts and the tab is hidden.
  const count = Object.entries(alerts).filter(([key, reason]) => deliver(key, reason)).length;
  useEffect(() => {
    const base = 'tmuxes';
    if (count === 0) {
      document.title = base;
      return;
    }
    let on = false;
    const render = () => {
      if (document.hidden) {
        on = !on;
        document.title = on ? `🔔 (${count}) ${base}` : base;
      } else {
        document.title = base;
      }
    };
    render();
    const id = window.setInterval(render, 1000);
    const onVis = () => {
      if (!document.hidden) {
        // Foreground again: stop flashing; acknowledge whatever is being viewed.
        document.title = base;
        if (activeKey.current) {
          const key = activeKey.current;
          setAlerts((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      } else {
        render();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      document.title = base;
    };
  }, [count]);

  const value = useMemo<AttentionApi>(
    () => ({ reasonFor, fire, clearAlert, setActive }),
    [reasonFor, fire, clearAlert, setActive],
  );
  return <AttentionContext.Provider value={value}>{children}</AttentionContext.Provider>;
}

export function useAttention(): AttentionApi {
  const ctx = useContext(AttentionContext);
  if (!ctx) throw new Error('useAttention must be used within AttentionProvider');
  return ctx;
}
