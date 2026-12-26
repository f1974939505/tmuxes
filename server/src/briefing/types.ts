/** Only the write-only draft may contain a key. No credentials in response types. */
export type ProviderKind = 'openai' | 'compatible';
export type Effort = 'auto' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Rates = { input: number; cached: number; output: number };
export type Charge = {
  model: string; input: number | null; cached: number | null; output: number | null; cost: number | null;
  basis: 'official' | 'custom' | 'reported' | 'unknown';
};
export type CallCharge = Charge & {
  id: string; at: number; kind: 'summary' | 'test'; projectName?: string;
};
export type Billing = { total: number; calls: number; unknown: number; entries: CallCharge[]; resetAt?: number };
export type ProviderDraft = {
  effort?: Effort; rates?: Rates;
  kind: ProviderKind; baseUrl: string; model: string; revision: string;
  apiKey?: string; clearKey?: boolean; proxyUrl?: string;
};
export type ProviderInfo = {
  effort?: Effort; rates?: Rates;
  configured: boolean; model: string; kind: ProviderKind; baseUrl: string;
  hasKey: boolean; revision: string; proxyUrl?: string;
  keyStorage: 'none' | 'system' | 'session' | 'environment' | 'unavailable';
};
export type ProviderErrorCode = 'invalid_url' | 'invalid_model' | 'invalid_key' | 'missing_key'
  | 'auth' | 'rate_limit' | 'not_found' | 'incompatible' | 'unreachable' | 'timeout'
  | 'changed' | 'busy' | 'provider_error' | 'invalid_settings' | 'invalid_proxy' | 'proxy_unreachable'
  | 'invalid_rates' | 'invalid_effort';
export type BriefDigest = { progress: string };
export type BriefSettings = {
  enabled: boolean; targetIds: string[]; language: 'zh' | 'en';
  dailyLimit: number; monthlyLimit: number;
};
export type BriefEntry = { at: number; digest: BriefDigest; charge?: CallCharge };
export type TaskPhase = 'active' | 'paused' | 'done';
export type TaskAction = 'focus' | 'unfocus' | 'pause' | 'resume' | 'complete' | 'reopen' | 'continue';
export type BriefMember = {
  id: string; targetId: string; session: string; identity?: string;
  window?: string; pane?: string; activePane?: boolean; canSwitch?: boolean; jumpDisabled?: boolean;
  agentKind?: 'codex' | 'claude' | 'opencode' | 'hermes';
  state: 'running' | 'waiting' | 'idle' | 'background' | 'settling' | 'unknown';
  reason?: 'done' | 'decision' | 'error';
  status: 'off' | 'unsupported' | 'waiting' | 'pending' | 'ready' | 'limited' | 'failed' | 'offline' | 'archived' | 'unavailable';
  updated: number;
};
export type BriefTask = Pick<BriefMember, 'id' | 'targetId' | 'state' | 'reason' | 'status' | 'updated'> & {
  focused?: boolean; phase?: TaskPhase; completedAt?: number; reviewPending?: boolean; reviewId?: string;
  projectName: string; projectKind: 'folder' | 'directory' | 'session';
  members: BriefMember[]; note: string; pinned: boolean; history: BriefEntry[];
};
export type BriefTarget = {
  id: string; label: string; kind: 'local' | 'winlocal' | 'ssh' | 'wsl';
  status: 'online' | 'offline' | 'pending' | 'unavailable';
};
export type BriefBoard = {
  settings: BriefSettings; targets: BriefTarget[]; tasks: BriefTask[];
  provider: ProviderInfo;
  usage: { today: number; month: number };
  billing: Billing;
  storageError: boolean;
};
