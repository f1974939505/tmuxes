import { BriefStore, validNote, type Identity } from './store.js';
import { ProviderError, type Input, type ChargeSink } from './provider.js';
import { hash, hasWork, sources, type Observation } from './sources.js';
import type { CallCharge, BriefBoard, BriefDigest, BriefSettings, BriefTarget, BriefTask, ProviderDraft, ProviderInfo, TaskAction } from './types.js';
import { TurnSignals } from './triggers.js';
import type { Target } from '../targets.js';

type MemberCursor = { after?: string; stamp?: string };
type TaskState = {
  project: Identity;
  rows: Observation[];
  sources: string;
  cursors: Map<string, MemberCursor>;
  status: BriefTask['status'];
  queuedAt?: number;
  generation?: number;
  failedInput?: string;
};
const cadence = 15_000;
// Include status-only observers, too. An old completion in a sibling pane
// cannot certify an entire project while another member is still working.
const reviewOf = (task: TaskState) => task.rows.every(r => r.state === 'idle' && r.reason === 'done')
  ? hash(task.project.id, task.rows.map(r => [r.id, r.updated])) : undefined;
const rank = (r: Observation) => r.reason === 'error' ? 0 : r.reason === 'decision' || r.state === 'waiting' ? 1
  : r.state === 'running' ? 2 : r.state === 'background' ? 3 : r.state === 'settling' ? 4
    : r.state === 'unknown' ? 5 : r.reason === 'done' ? 6 : 7;
function grouped(rows: Observation[]) {
  const groups = new Map<string, Observation[]>();
  for (const row of rows) {
    if (!row.pane || !hasWork(row.agentKind, row.state, row.reason)) continue;
    const id = row.projectId ?? row.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  return groups;
}

function fresh(project: Identity, rows: Observation[], sources: string, generation?: number): TaskState {
  return { project, rows, sources, status:'waiting', cursors:new Map(), generation };
}

/** One host-owned inventory and bounded background queue, shared by all browsers.
 * The only target capabilities available to this worker are metadata and verified read. */
export class BriefingService {
  private readonly tasks = new Map<string, TaskState>();
  private readonly signals = new Map<string, TurnSignals>();
  private readonly availability = new Map<string, BriefTarget['status']>();
  private readonly busy = new Map<string, { project: string; controller: AbortController }>();
  private readonly writing = new Set<string>();
  private timer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private stopped = false;
  private lastView = 0;
  private lastPoll = 0;
  private cooldown = 0;
  private failures = 0;
  private editing = 0;
  private readonly managing = new Set<string>();

  constructor(private readonly store = new BriefStore(), private readonly source = sources,
    private readonly provider: { info(): ProviderInfo; summarize(input: Input, signal: AbortSignal, onCharge?: ChargeSink): Promise<BriefDigest> }
      = store.connection) {}

  async start() {
    await this.store.init();
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => {
      if (this.store.settings.enabled || Date.now() - this.lastView < 40_000) this.wake();
    }, cadence);
    this.timer.unref();
    if (this.store.settings.enabled) this.wake();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.cancel();
  }

  private cancel(id?: string) {
    for (const { project, controller } of this.busy.values()) {
      if (!id || id === project) controller.abort();
    }
  }

  private wake() {
    if (Date.now() - this.lastPoll >= cadence - 500) void this.refresh().catch(() => {});
  }

  async view() {
    await this.store.init();
    this.lastView = Date.now();
    this.wake();
    return this.board();
  }

  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.polling ??= this.collect().finally(() => { this.polling = undefined; });
  }

  // Both the sidebar and workbench use existing snapshots. Never enqueue from
  // a browser-supplied event, or dispatch work directly in the session route.
  observe(target: Target, rows: Observation[]) {
    if (this.stopped || !this.source.connected(target)) return;
    const generation = this.source.generation(target);
    let track = this.signals.get(target.id);
    if (!track || track.generation !== generation) {
      track = new TurnSignals(generation);
      this.signals.set(target.id, track);
    }
    track.observe(rows, this.allowed(target.id) && !this.limited());
  }

  private disconnect(id: string) {
    this.availability.set(id, 'offline');
    this.signals.delete(id);
    this.busy.get(id)?.controller.abort();
    for (const task of this.tasks.values()) {
      if (task.project.targetId !== id) continue;
      task.queuedAt = undefined;
      if (task.status === 'pending') task.status = 'waiting';
    }
  }

  private async collect() {
    await this.store.init();
    this.lastPoll = Date.now();
    const targets = this.source.targets();
    const current = new Set(targets.map(t => t.id));
    for (const [id, task] of this.tasks) if (!current.has(task.project.targetId)) this.tasks.delete(id);
    for (const id of this.signals.keys()) if (!current.has(id)) this.signals.delete(id);
    for (const id of this.availability.keys()) if (!current.has(id)) this.availability.delete(id);
    const wsl = targets.some(t => t.kind === 'wsl') ? this.source.runningWSL() : undefined;
    await Promise.all(targets.map(async target => {
      const id = target.id;
      const online = target.kind === 'wsl' ? (await wsl)?.includes(target.distro!) : this.source.connected(target);
      if (!online || this.stopped) {
        this.disconnect(id);
        return;
      }
      const generation = this.source.generation(target);
      try {
        const rows = await this.source.inventory(target);
        if (this.stopped || !this.source.connected(target) || this.source.generation(target) !== generation) {
          this.disconnect(id);
          return;
        }
        this.availability.set(id, 'online');
        this.observe(target, rows);
        const fired = this.signals.get(id)?.take();
        const enabled = this.allowed(id) && !this.limited();
        const groups = grouped(rows);
        for (const [key, task] of this.tasks) {
          if (task.project.targetId === id && !groups.has(key)) this.tasks.delete(key);
        }
        for (const [key, members] of groups) {
          members.sort((a,b) => a.id.localeCompare(b.id));
          const first = members[0];
          const project: Identity = { id:key, targetId:id, projectName:first.projectName ?? first.session,
            projectKind:first.projectKind ?? 'session' };
          const signature = hash(members.filter(r => r.key).map(r => [r.id, r.key]));
          let task = this.tasks.get(key);
          // Changing verified members starts a fresh combined read. An outstanding
          // answer for the previous composition cannot replace the new project.
          if (!task || task.sources !== signature || task.generation !== generation) {
            task = fresh(project, members, signature, generation);
            this.tasks.set(key, task);
          } else { task.rows = members; task.project = project; }
          if (!enabled) task.queuedAt = undefined;
          else if (members.some(m => m.key && fired?.has(m.id))) task.queuedAt ??= Date.now();
        }
      } catch {
        if (this.source.connected(target)) this.availability.set(id, 'unavailable');
        else this.disconnect(id);
      }
      this.pump();
    }));
  }

  private allowed(targetId: string) {
    const settings = this.store.settings;
    return !this.stopped && !this.editing && settings.enabled && settings.targetIds.includes(targetId)
      && this.provider.info().configured;
  }

  private limited() {
    const { today, month } = this.store.usage;
    const { dailyLimit, monthlyLimit } = this.store.settings;
    return today >= dailyLimit || month >= monthlyLimit;
  }

  private pump() {
    if (this.stopped || this.editing || this.busy.size >= 2 || !this.store.settings.enabled ||
        !this.provider.info().configured || this.limited() || this.cooldown > Date.now()) return;
    const targets = new Map(this.source.targets().map(t => [t.id, t]));
    const due = [...this.tasks.values()].filter(task => {
      const { targetId } = task.project;
      return task.queuedAt !== undefined && !this.writing.has(task.project.id) && this.availability.get(targetId) === 'online'
        && this.allowed(targetId) && !this.busy.has(targetId);
    }).sort((a,b) => a.queuedAt! - b.queuedAt!);
    for (const task of due) {
      const target = targets.get(task.project.targetId);
      if (!target || this.busy.has(target.id) || !this.source.connected(target)
          || this.source.generation(target) !== task.generation) continue;
      // Consume before any await. A new turn during an in-flight request
      // gets one more slot. Failures do not requeue the old turn.
      task.queuedAt = undefined;
      const controller = new AbortController();
      this.busy.set(target.id, { project:task.project.id, controller });
      void this.update(target, task, controller.signal).catch(() => {
        if (!controller.signal.aborted) task.status = 'failed';
      }).finally(() => {
        this.busy.delete(target.id);
        // A disappearing binding or transport can invalidate a read before
        // it produces a result. No timer will retry this event.
        if (task.status === 'pending') task.status = 'waiting';
        this.pump();
      });
      if (this.busy.size >= 2) break;
    }
  }

  private async update(target: Target, task: TaskState, signal: AbortSignal) {
    const { project, rows } = task;
    const generation = this.source.generation(target);
    const valid = () => !signal.aborted && this.tasks.get(project.id) === task && this.allowed(target.id)
      && this.availability.get(target.id) === 'online' && this.source.connected(target)
      && this.source.generation(target) === generation;
    task.status = 'pending';
    const previous = this.store.records.find(item => item.id === project.id);
    const language = this.store.settings.language;
    const active = rows.filter(r => r.key);
    const messages: Input['messages'] = [];
    const cursors = new Map(task.cursors);
    let read = 0, reset = !task.cursors.size;
    // Serialize reads on the existing management channel. No project/session
    // identifiers go to a model; simple source numbers delimit the streams.
    for (const [index, member] of active.entries()) {
      if (!valid()) return;
      const prior = task.cursors.get(member.id);
      const page = await this.source.read(target, member, prior?.after).catch(() => null);
      if (!page) continue;
      read++;
      reset ||= page.reset;
      const last = page.messages.at(-1);
      const stamp = last ? page.stamp ?? hash(last.role, last.markdown) : prior?.stamp;
      cursors.set(member.id, { after:page.after, stamp });
      for (const m of page.messages) messages.push({role:m.role, markdown:m.markdown, source:index+1});
    }
    if (!valid()) return;
    if (!messages.length) {
      task.cursors = cursors;
      task.status = read < active.length ? 'unavailable' : task.failedInput ? 'failed' : previous?.history.length ? 'ready' : 'unavailable';
      return;
    }
    const note = previous?.note ?? '';
    const fingerprint = hash(project.id, note, language, active.map(r => [r.id, cursors.get(r.id)?.stamp]));
    if (this.store.wasErased(fingerprint) || fingerprint === previous?.fingerprint || fingerprint === task.failedInput) {
      task.cursors = cursors;
      task.status = fingerprint === task.failedInput ? 'failed' : 'ready';
      return;
    }
    if (!await this.store.reserve(target.id)) { task.status = 'waiting'; return; }
    if (!valid()) return;
    let charge: CallCharge | undefined;
    try {
      const digest = await this.provider.summarize({ language, messages, note,
        previous: reset ? undefined : previous?.history[0]?.digest }, signal, async usage => {
        charge = await this.store.bill(usage, project.projectName);
      });
      if (!valid()) return;
      await this.store.record(task.project, digest, fingerprint, charge);
      this.failures = 0;
      task.cursors = cursors;
      task.status = read < active.length ? 'unavailable' : 'ready';
      task.failedInput = undefined;
    } catch {
      if (!valid()) return;
      task.failedInput = fingerprint;
      task.status = 'failed';
      this.cooldown = Date.now() + Math.min(900_000, 30_000 * 2 ** Math.min(this.failures++, 5));
    }
  }

  async check(operation: 'models' | 'test', draft: ProviderDraft, signal: AbortSignal) {
    await this.store.init();
    if (this.stopped || this.editing) throw new ProviderError('busy');
    let charge: CallCharge | undefined;
    const result = await this.store.connection.check(operation, draft, signal, async usage => {
      charge = await this.store.bill(usage);
    });
    return { ...result, ...(charge && {charge}) };
  }

  async resetBilling() { await this.store.resetBilling(); }

  async note(id: string, value: string, expected?: string) {
    if (!validNote(value)) throw new ProviderError('invalid_settings');
    await this.store.init();
    if (this.editing || this.writing.has(id)) throw new ProviderError('busy');
    const task = this.tasks.get(id);
    const saved = this.store.records.find(row => row.id === id);
    if (!task) return false;
    if (expected !== undefined && expected !== (saved?.note ?? '')) throw new ProviderError('changed');
    if ((saved?.note ?? '') === value.trim()) return true;
    // Retain the last successful cursor and any subsequent signal. Editing a
    // note must not cancel another project's only chance to process a turn.
    this.writing.add(id);
    this.cancel(id);
    try {
      this.tasks.set(id, { ...task, status:'waiting', failedInput:undefined });
      await this.store.note(task.project, value.trim());
    } finally {
      this.writing.delete(id);
      this.pump();
    }
    return true;
  }

  async configure(settings: BriefSettings, draft?: ProviderDraft) {
    if (this.editing || this.stopped) throw new ProviderError('busy');
    await this.store.init();
    if (this.editing || this.stopped) throw new ProviderError('busy');
    if (draft === undefined && settings.enabled && !this.provider.info().configured) throw new ProviderError('invalid_settings');
    if (draft !== undefined && draft?.revision !== this.provider.info().revision) throw new ProviderError('changed');
    this.editing++;
    this.cancel();
    try {
      await this.store.setSettings(settings, draft);
      this.cooldown = this.failures = 0;
      for (const tracker of this.signals.values()) tracker.discard();
      for (const task of this.tasks.values()) {
        task.cursors.clear();
        task.queuedAt = task.failedInput = undefined;
        task.status = 'waiting';
      }
    } finally {
      this.editing--;
      this.pump();
    }
  }

  async clear(id?: string) {
    if (this.editing || (id ? this.writing.has(id) : this.writing.size)) throw new ProviderError('busy');
    if (id) this.writing.add(id);
    else this.editing++;
    this.cancel(id);
    try {
      await this.store.clear(id);
      for (const task of this.tasks.values()) {
        if (id && task.project.id !== id) continue;
        this.signals.get(task.project.targetId)?.discard(task.rows);
        task.status = 'waiting';
        task.queuedAt = task.failedInput = undefined;
      }
    } finally {
      if (id) this.writing.delete(id);
      else this.editing--;
      this.pump();
    }
  }

  async pin(id: string, pinned: boolean) {
    await this.store.init();
    const task = this.tasks.get(id)?.project ?? this.store.records.find(r => r.id === id);
    if (!task) return false;
    await this.store.pin(task, pinned);
    return true;
  }

  /** Human actions are local metadata changes. Never start a model, PTY or target command. */
  async manage(id: string, action: TaskAction, expectedReview?: string) {
    await this.store.init();
    if (this.managing.has(id)) return 'changed';
    const task = this.tasks.get(id);
    const saved = this.store.records.find(record => record.id === id);
    const project = task?.project ?? saved;
    if (!project) return 'missing';
    if (action !== 'unfocus') {
      const target = this.source.targets().find(t => t.id === project.targetId);
      if (!task || !target || this.availability.get(project.targetId) !== 'online' ||
          !this.source.connected(target)) return 'missing';
    }
    const token = task && reviewOf(task);
    const phase = saved?.phase ?? 'active';
    const pending = token && saved?.reviewed !== token && phase === 'active';
    // A tab still showing "Mark complete" must not accept a newer result,
    // and a stale resume/reopen cannot dismiss a review from another tab.
    if ((expectedReview && (!pending || expectedReview !== token)) ||
        (action === 'complete' && (phase !== 'active' || (pending && !expectedReview))) ||
        (action === 'resume' && phase !== 'paused') ||
        (action === 'reopen' && phase !== 'done') ||
        (phase === 'done' && (action === 'focus' || action === 'pause')) ||
        (action === 'continue' && !expectedReview)) return 'changed';
    this.managing.add(id);
    try {
      return await this.store.manage(project, action, token) ? 'ok' : 'focus_limit';
    } finally {
      this.managing.delete(id);
    }
  }

  board(): BriefBoard {
    const records = new Map(this.store.records.map(record => [record.id, record]));
    const targets: BriefTarget[] = this.source.targets().map(t => ({
      id: t.id, label: t.label, kind: t.kind,
      status: this.source.connected(t) ? this.availability.get(t.id) ?? 'pending' : 'offline',
    }));
    const online = new Set(targets.filter(t => t.status === 'online').map(t => t.id));
    const tasks: BriefTask[] = [];
    const limited = this.limited();
    for (const task of this.tasks.values()) {
      const { project, rows } = task;
      const record = records.get(project.id);
      records.delete(project.id);
      const offline = !online.has(project.targetId);
      const status = offline ? 'offline' : !rows.some(r=>r.key) ? 'unsupported' : !this.allowed(project.targetId) ? 'off'
        : limited && (task.status === 'waiting' || task.status === 'ready') ? 'limited'
        : task.queuedAt !== undefined ? 'pending'
        : task.status === 'waiting' && record?.history.length ? 'ready' : task.status;
      const top = rows.reduce((best, row) => rank(row) < rank(best) ? row : best);
      const members = rows.map(({key, projectId: _id, projectName: _name, projectKind: _kind, ...row}) => ({
        ...row, status: !offline && !key ? 'unsupported' as const : status,
        ...(offline ? {state: 'unknown' as const, reason: undefined, jumpDisabled: true} : {}),
      }));
      const reviewId = !offline ? reviewOf(task) : undefined;
      const phase = record?.phase ?? 'active';
      const reviewPending = !!reviewId && phase === 'active' && record?.reviewed !== reviewId;
      tasks.push({ ...project, members, status, state: offline ? 'unknown' : top.state,
        phase, focused: !!record?.focused, completedAt: record?.completedAt, reviewPending,
        ...(reviewPending && {reviewId}),
        reason: offline ? undefined : top.reason, updated: Math.max(...rows.map(r=>r.updated)),
        pinned: !!record?.pinned, note:record?.note ?? '', history: record?.history ?? [] });
    }
    // A saved note or pin is never proof that an agent is present on this startup.
    for (const { fingerprint: _, legacy: _legacy, reviewed: _reviewed, ...record } of records.values()) {
      tasks.push({ ...record, state: 'unknown', updated: record.history[0]?.at ?? 0, members:[],
        status: 'archived' });
    }
    return { settings: this.store.settings, provider: this.provider.info(), usage: this.store.usage,
      storageError: this.store.error, targets, tasks, billing:this.store.billing };
  }
}
