import type { Observation } from './sources.js';

// Only status metadata lives here. No titles, transcript content or credentials.
// Keep recent members even across a transient unknown/empty snapshot, so a
// recovered binding or a folder move does not replay the same completion.
type Seen = Pick<Observation, 'state' | 'reason' | 'updated'>;
const limit = 4096;

export class TurnSignals {
  private readonly seen = new Map<string, Seen>();
  private readonly pending = new Set<string>();
  private initialized = false;

  constructor(readonly generation?: number) {}

  observe(rows: Observation[], enabled: boolean) {
    for (const row of rows) {
      if (!row.key || !row.pane || row.jumpDisabled) continue;
      const {id, state, reason, updated} = row;
      const last = this.seen.get(id);
      // An older snapshot can finish resolving its project metadata after a
      // newer sidebar snapshot. A settled Codex turn may keep the same stamp.
      if (last && (updated < last.updated ||
          (updated === last.updated && state === 'settling' && last.reason === 'done'))) continue;
      const background = state === 'background' && !reason && last?.state !== 'background';
      const done = state === 'idle' && reason === 'done' &&
        (last?.reason !== 'done' || last.updated !== updated);
      if (this.initialized && enabled && (background || done)) this.pending.add(id);
      this.seen.delete(id);
      this.seen.set(id, {state, reason, updated});
    }
    this.initialized = true;
    // Never evict members of the current snapshot.
    while (this.seen.size > Math.max(limit, rows.length)) {
      const oldest = this.seen.keys().next().value!;
      this.seen.delete(oldest);
      this.pending.delete(oldest);
    }
  }

  take(): Set<string> {
    const result = new Set(this.pending);
    this.pending.clear();
    return result;
  }

  discard(rows?: Observation[]) {
    if (!rows) this.pending.clear();
    else for (const row of rows) this.pending.delete(row.id);
  }
}
