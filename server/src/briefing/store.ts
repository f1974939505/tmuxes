import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isValidTargetId } from '../targets.js';
import { parseDigest } from './provider.js';
import { BriefConnection, decodeConnection, type StoredConnection } from './connection.js';
import { appendCharge, emptyBilling, parseBilling, parseCall } from './billing.js';
import type { Billing, CallCharge, Charge, BriefDigest, BriefEntry, BriefSettings, BriefTask, ProviderDraft, TaskAction, TaskPhase } from './types.js';

export type Identity = Pick<BriefTask, 'id' | 'targetId' | 'projectName' | 'projectKind'>;
type Lifecycle = { focused?: boolean; phase?: TaskPhase; completedAt?: number; reviewed?: string };
export type BriefRecord = Identity & Pick<BriefTask, 'pinned' | 'history' | 'note'> & Lifecycle & { fingerprint?: string; legacy?: boolean };
type Usage = { date: string; today: number; month: number };
type State = { version: 2; billing: Billing; settings: BriefSettings; provider?: StoredConnection; destination?: string; usage: Usage; records: BriefRecord[]; erased?: string[] };

// A previous opt-in for a local model must never silently switch to the cloud.
function destination(provider?: StoredConnection) {
  const endpoint = provider ? provider.kind + ':' + provider.baseUrl
    : process.env.TMUXES_BRIEFING_BASE_URL?.trim() || 'https://api.openai.com/v1';
  return createHash('sha256').update(endpoint).digest('hex');
}

const MAX_TASKS = 300;
const MAX_FOCUSED = 3;
const MAX_HISTORY = 20;
const MAX_BYTES = 16 * 1024 * 1024;
const defaults: BriefSettings = { enabled: false, targetIds: [], language: 'zh', dailyLimit: 60, monthlyLimit: 1000 };
const localDir = () => process.env.TMUXES_BRIEFING_DIR || (process.platform === 'win32'
  ? join(process.env.LOCALAPPDATA || homedir(), 'tmuxes', 'briefing')
  : join(homedir(), '.local', 'state', 'tmuxes', 'briefing'));

const validHash = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const validCount = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;

export function parseSettings(value: unknown): BriefSettings | undefined {
  if (!value || typeof value !== 'object') return;
  const { enabled, targetIds, language, dailyLimit, monthlyLimit } = value as BriefSettings;
  if (typeof enabled !== 'boolean' || !Array.isArray(targetIds) || targetIds.length > 512 ||
      !targetIds.every(isValidTargetId) || (language !== 'en' && language !== 'zh') ||
      !validCount(dailyLimit, 5000) || !dailyLimit || !validCount(monthlyLimit, 100000) || !monthlyLimit) return;
  return { enabled, targetIds: [...new Set(targetIds)], language, dailyLimit, monthlyLimit };
}

// Always construct new, allowlisted objects. A live task may also contain
// messages, paths, paging cursors or provider data that must never reach disk.
function identity({ id, targetId, projectName, projectKind }: Identity): Identity {
  if (!validHash(id) || !isValidTargetId(targetId) || typeof projectName !== 'string' || !projectName.trim() ||
      projectName.length > 512 || /\p{Cc}/u.test(projectName) || !['folder','directory','session'].includes(projectKind))
    throw new Error('Invalid briefing identity');
  return { id, targetId, projectName, projectKind };
}

function lifecycle({ focused, phase, completedAt, reviewed }: Lifecycle): Lifecycle {
  if ((focused !== undefined && typeof focused !== 'boolean') ||
      (phase !== undefined && !['active', 'paused', 'done'].includes(phase)) ||
      (focused && phase !== undefined && phase !== 'active') ||
      (completedAt !== undefined && (phase !== 'done' || !validCount(completedAt, 8.64e15))) ||
      (reviewed !== undefined && !validHash(reviewed))) throw new Error('Invalid task lifecycle');
  return { focused, phase, completedAt, reviewed };
}

// Keep explicit user choices even when their project has no active terminal or summary.
function hasUserState(row: BriefRecord): boolean {
  return row.pinned || !!row.note || !!row.focused || row.phase === 'paused' || row.phase === 'done' || !!row.reviewed;
}

export function validNote(value: unknown): value is string {
  return typeof value === 'string' && [...value].length <= 160 && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

function entry(at: number, value: unknown, charge?: CallCharge): BriefEntry {
  const digest = parseDigest(value);
  if (!digest || !Number.isSafeInteger(at) || at < 0) throw new Error('Invalid briefing entry');
  return Object.freeze({ at, digest: Object.freeze(digest), ...(charge && {charge: parseCall(charge)}) });
}

// Old summaries stay available only in the archive. A session name alone never
// proves that its history belongs to a particular new folder.
function oldEntry(item: BriefEntry & { original?: unknown }) {
  // Preserve earlier generated fields on disk until the user clears history.
  // None of those fields are inputs to the new project-level prompt.
  const old = (item.original ?? item.digest) as Record<string, string>;
  const { title, idea, method, conclusion, next, priority } = old;
  if (![title,idea,method,conclusion,next].every(s => typeof s === 'string' && (!s || parseDigest({progress:s})))
      || !['low','normal','high'].includes(priority)) throw new Error('Invalid archived summary');
  const progress = conclusion || next || idea || method || title;
  return { ...entry(item.at, { progress }), original: { title, idea, method, conclusion, next, priority } };
}

function today(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function current(usage: Usage): Usage {
  const date = today();
  // Avoid issuing a fresh allowance if a system clock jumps backwards.
  if (date <= usage.date) return usage;
  return { date, today: 0, month: date.slice(0, 7) === usage.date.slice(0, 7) ? usage.month : 0 };
}

function decode(raw: string): State {
  const state = JSON.parse(raw) as Omit<State, 'version'> & { version: 1 | 2 };
  const settings = parseSettings(state.settings);
  const { date, today, month } = state.usage;
  if (![1,2].includes(state.version) || !settings || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !validCount(today, 5000) || !validCount(month, 100000) || today > month ||
      !Array.isArray(state.records) || state.records.length > MAX_TASKS) throw new Error('Invalid briefing store');
  const records = state.records.map((row): BriefRecord => {
    const { fingerprint, pinned, history } = row;
    if ((fingerprint !== undefined && !validHash(fingerprint)) || typeof pinned !== 'boolean' ||
        !Array.isArray(history) || history.length > MAX_HISTORY) throw new Error('Invalid briefing record');
    if (state.version === 1) {
      const name = (row as unknown as {session:string}).session;
      return { ...identity({ ...row, projectKind:'session', projectName:name }), legacy:true, pinned, note:'',
        history: history.map(oldEntry) };
    }
    if (!validNote(row.note)) throw new Error('Invalid task note');
    return { ...identity(row), ...lifecycle(row), fingerprint, pinned, note:row.note, ...(row.legacy === true && {legacy:true}),
      history: row.legacy ? history.map(oldEntry) : history.map(item => entry(item.at, item.digest, item.charge)) };
  });
  if (records.filter(row => row.focused).length > MAX_FOCUSED) throw new Error('Too many focused projects');
  const provider = state.provider === undefined ? undefined : decodeConnection(state.provider);
  if (state.destination !== destination(provider)) settings.enabled = false;
  const erased = Array.isArray(state.erased) ? state.erased.filter(validHash).slice(0, MAX_TASKS) : [];
  return { version: 2, billing:parseBilling(state.billing), settings, provider, destination: destination(provider), usage: { date, today, month }, records, erased };
}

/** Local-only state owned by one server and shared by its browsers.
 * Reading the inventory alone never creates a file. */
export class BriefStore {
  readonly connection = new BriefConnection();
  private readonly path: string;
  private state: State = { version: 2, billing:emptyBilling(), settings: defaults, usage: { date: today(), today: 0, month: 0 }, records: [] };
  private loading?: Promise<void>;
  private pending = Promise.resolve();
  private failed = false;

  constructor(private readonly directory = localDir()) {
    this.path = join(directory, 'briefing.json');
  }

  get billing() { return { ...this.state.billing, entries: this.state.billing.entries.slice() }; }
  async bill(charge: Charge, projectName?: string): Promise<CallCharge> {
    let item!: CallCharge;
    await this.update(state => {
      const billing = appendCharge(state.billing, charge, projectName);
      item = billing.entries[0];
      return { ...state, billing };
    });
    return item;
  }

  async resetBilling() {
    await this.update(state => ({
      ...state, billing:{ ...emptyBilling(), resetAt: Date.now() },
      records:state.records.map(row => row.legacy ? row : { ...row, history:row.history.map(({at,digest}) => ({at,digest})) }),
    }));
  }

  get error() { return this.failed; }
  wasErased(fingerprint: string) { return !!this.state.erased?.includes(fingerprint); }
  get settings(): BriefSettings {
    const settings = this.state.settings;
    return { ...settings, enabled: settings.enabled && !this.failed, targetIds: [...settings.targetIds] };
  }
  // Immutable entries can be shared by readers without copying every string.
  get records(): BriefRecord[] {
    return this.state.records.map(row => ({ ...row, history: row.legacy
      ? row.history.map(({at, digest}) => ({at,digest})) : row.history.slice() }));
  }
  get usage() {
    const { today, month } = current(this.state.usage);
    return { today, month };
  }

  init(): Promise<void> {
    return this.loading ??= this.load();
  }

  private async load(): Promise<void> {
    try {
      const info = await lstat(this.path);
      if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Invalid briefing store');
      this.state = decode(await readFile(this.path, 'utf8'));
      if (this.state.provider) {
        await this.connection.restore(this.state.provider);
        if (!this.connection.info().configured) this.state.settings.enabled = false;
      }
    } catch (error) {
      // Never overwrite a damaged file, resurrect old opt-ins or start a
      // fresh budget on a read error. The rest of tmuxes remains available.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.failed = true;
    }
  }

  private async write(next: State): Promise<void> {
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('Briefing store too large');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temp = join(this.directory, '.' + randomUUID() + '.tmp');
    const file = await open(temp, 'wx', 0o600);
    try {
      try { await file.writeFile(body); await file.sync(); }
      finally { await file.close(); }
      await rename(temp, this.path);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  private update(change: (state: State) => State | undefined): Promise<boolean> {
    const action = this.pending.then(async () => {
      await this.init();
      if (this.failed) throw new Error('Briefing storage unavailable');
      const next = change(this.state);
      if (!next) return false;
      try { await this.write(next); }
      catch {
        this.failed = true;
        throw new Error('Briefing storage unavailable');
      }
      this.state = next;
      return true;
    });
    this.pending = action.then(() => {}, () => {});
    return action;
  }

  async setSettings(value: BriefSettings, draft?: ProviderDraft): Promise<void> {
    const settings = parseSettings(value);
    if (!settings) throw new Error('Invalid briefing settings');
    await this.init();
    const save = async (provider?: StoredConnection) => {
      await this.update(state => ({ ...state, settings, provider, destination: destination(provider) }));
    };
    if (draft !== undefined) await this.connection.save(draft, settings.enabled, save);
    else await save(this.state.provider);
  }

  /** Debit before dispatch, including failed provider requests. */
  reserve(targetId?: string): Promise<boolean> {
    return this.update(state => {
      const usage = current(state.usage), settings = state.settings;
      if (!settings.enabled || (targetId !== undefined && !settings.targetIds.includes(targetId)) ||
          usage.today >= settings.dailyLimit || usage.month >= settings.monthlyLimit) return;
      return { ...state, usage: { date: usage.date, today: usage.today + 1, month: usage.month + 1 } };
    });
  }

  private async put(task: Identity, change: (row: BriefRecord, others: readonly BriefRecord[]) => void | false): Promise<boolean> {
    const key = identity(task);
    return this.update(state => {
      const old = state.records.find(row => row.id === key.id);
      const row: BriefRecord = old ? { ...old, ...key } : { ...key, note: '', pinned: false, history: [] };
      const records = state.records.filter(r => r.id !== key.id);
      if (change(row, records) === false) return;
      if (hasUserState(row) || row.history.length) records.unshift(row);
      if (records.length > MAX_TASKS) {
        let oldest = records.length - 1;
        while (oldest > 0 && hasUserState(records[oldest])) oldest--;
        if (!oldest) throw new Error('Too many saved projects');
        records.splice(oldest, 1);
      }
      return { ...state, records };
    });
  }

  manage(task: Identity, action: TaskAction, reviewToken?: string): Promise<boolean> {
    return this.put(task, (row, others) => {
      if (reviewToken !== undefined && !validHash(reviewToken)) throw new Error('Invalid review token');
      switch (action) {
        case 'focus':
          // The check and write share the queue with all browsers, including
          // changes to projects no longer present in the live inventory.
          if (others.filter(other => other.focused).length >= MAX_FOCUSED) return false;
          row.focused = true;
          row.phase = 'active';
          delete row.completedAt;
          break;
        case 'unfocus':
          row.focused = false;
          break;
        case 'pause':
          row.phase = 'paused';
          row.focused = false;
          delete row.completedAt;
          break;
        case 'complete':
          row.phase = 'done';
          row.focused = false;
          row.completedAt ??= Date.now();
          break;
        case 'resume':
        case 'reopen':
        case 'continue':
          row.phase = 'active';
          delete row.completedAt;
          if (reviewToken) row.reviewed = reviewToken;
          break;
        default:
          throw new Error('Invalid task action');
      }
      return;
    });
  }

  async pin(task: Identity, pinned: boolean): Promise<void> {
    await this.put(task, row => { row.pinned = pinned === true; });
  }

  async note(task: Identity, note: string): Promise<void> {
    if (!validNote(note)) throw new Error('Invalid task note');
    await this.put(task, row => { row.note = note; });
  }

  async record(task: Identity, digest: BriefDigest, fingerprint: string, charge?: CallCharge): Promise<void> {
    if (!validHash(fingerprint)) throw new Error('Invalid briefing fingerprint');
    await this.put(task, row => {
      const next = entry(Date.now(), digest, charge && this.state.billing.entries.some(c=>c.id===charge.id) ? charge : undefined);
      row.fingerprint = fingerprint;
      if (JSON.stringify(row.history[0]?.digest) !== JSON.stringify(next.digest)) {
        row.history = [next, ...row.history.slice(0, MAX_HISTORY - 1)];
      } else if (next.charge) {
        row.history = [next, ...row.history.slice(1)];
      }
    });
  }

  async clear(id?: string): Promise<void> {
    if (id !== undefined && !validHash(id)) throw new Error('Invalid briefing identity');
    await this.update(state => {
      // Remember only opaque last-item fingerprints. Restarting should not
      // recreate a summary from the same turn a user has just deleted.
      const erased = new Set<string>();
      const records = state.records.flatMap(row => {
        if (id !== undefined && row.id !== id) return [row];
        if (row.fingerprint) erased.add(row.fingerprint);
        if (!hasUserState(row)) return [];
        const { fingerprint: _, ...retained } = row;
        return [{ ...retained, history: [] }];
      });
      return { ...state, records, erased: [...new Set([...erased, ...state.erased ?? []])].slice(0, MAX_TASKS) };
    });
  }
}
