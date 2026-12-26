import { randomUUID } from 'node:crypto';
import { environmentConnection, isConfigured, listModels, ProviderError, summarize, validModel,
  type ChargeSink, type Connection, type Input } from './provider.js';
import { isLoopback, normalizeBaseUrl, normalizeProxyUrl } from './presets.js';
import type { ProviderDraft, ProviderInfo } from './types.js';
import { deleteKey, isSealedKey, openKey, sealKey, type SealedKey } from './vault.js';

export type StoredConnection = Pick<Connection, 'baseUrl' | 'kind' | 'model' | 'proxyUrl' | 'effort' | 'rates'> & {
  credential?: SealedKey | 'environment';
};
const scope = (c: StoredConnection) => c.kind + ':' + c.baseUrl;

function endpoint(raw: unknown, key=''): Omit<StoredConnection, 'credential'> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProviderError('invalid_settings');
  const { baseUrl: url, model: id, kind, proxyUrl: proxy, effort = 'medium', rates } = raw as ProviderDraft;
  if (kind !== 'openai' && kind !== 'compatible') throw new ProviderError('invalid_settings');
  const baseUrl = typeof url === 'string' && normalizeBaseUrl(url);
  if (!baseUrl || (key.length >= 6 && baseUrl.includes(key))) throw new ProviderError('invalid_url');
  if (typeof id !== 'string' || (id.trim() && !validModel(id.trim(), key))) throw new ProviderError('invalid_model');
  if (!['auto','none','minimal','low','medium','high','xhigh','max'].includes(effort)) throw new ProviderError('invalid_effort');
  const address: StoredConnection = { baseUrl, model: id.trim(), kind, effort };
  if (rates !== undefined) {
    if (!rates || ![rates.input,rates.cached,rates.output].every(n => Number.isFinite(n) && n >= 0 && n <= 1e6))
      throw new ProviderError('invalid_rates');
    address.rates = { input: rates.input, cached: rates.cached, output: rates.output };
  }
  if (proxy === undefined || proxy === '') return address;
  const proxyUrl = typeof proxy === 'string' && normalizeProxyUrl(proxy);
  if (!proxyUrl) throw new ProviderError('invalid_proxy');
  return { ...address, proxyUrl };
}

export function decodeConnection(raw: unknown): StoredConnection {
  const address = endpoint(raw);
  const { credential } = raw as StoredConnection;
  if (credential !== undefined && credential !== 'environment' && !isSealedKey(credential))
    throw new ProviderError('invalid_key');
  return { ...address, credential };
}

function requireReady(config: Connection, modelRequired = true) {
  if (!config.key && !isLoopback(config.baseUrl)) throw new ProviderError('missing_key');
  if (modelRequired && !config.model) throw new ProviderError('invalid_model');
}

/** One running server owns the current connection. A draft cannot mutate it by testing. */
export class BriefConnection {
  private active = environmentConnection();
  private credential?: StoredConnection['credential'] = this.active.key ? 'environment' : undefined;
  private revision = randomUUID();
  private testing = false;

  async restore(saved: StoredConnection) {
    const { credential, ...address } = saved;
    let key = '';
    if (credential === 'environment') {
      const legacy = environmentConnection();
      if (scope(legacy) === scope(address)) key = legacy.key;
    } else if (credential) {
      key = await openKey(credential, scope(address)) ?? '';
    }
    this.active = { ...address, key };
    this.credential = credential;
  }

  info(): ProviderInfo {
    const { kind, baseUrl, model, key, proxyUrl, effort = 'medium', rates } = this.active;
    return {
      kind, baseUrl, model, revision: this.revision, hasKey: !!key, proxyUrl, effort, rates,
      configured: isConfigured(this.active) && (!this.credential || !!key),
      keyStorage: !this.credential ? 'none' : !key ? 'unavailable' : this.credential === 'environment'
        ? 'environment' : this.credential.method === 'session' ? 'session' : 'system',
    };
  }

  private resolve(draft: ProviderDraft) {
    if (!draft || draft.revision !== this.revision) throw new ProviderError('changed');
    if ((draft.clearKey !== undefined && typeof draft.clearKey !== 'boolean')
      || (draft.apiKey !== undefined && typeof draft.apiKey !== 'string')) throw new ProviderError('invalid_key');
    const replacement = draft.apiKey?.trim() || '';
    if (replacement && (draft.clearKey || !/^[\x21-\x7e]{1,4096}$/.test(replacement))) throw new ProviderError('invalid_key');
    const address = endpoint(draft, replacement || this.active.key);
    const keep = !replacement && !draft.clearKey && scope(address) === scope(this.active);
    const config = { ...address, key: keep ? this.active.key : replacement };
    return { config, keep, address };
  }

  async save(draft: ProviderDraft, enabled: boolean, write: (saved: StoredConnection) => Promise<void>) {
    const { config, keep, address } = this.resolve(draft);
    if (enabled) {
      if (keep && this.credential && !config.key) throw new ProviderError('missing_key');
      requireReady(config);
    }
    const old = this.credential;
    const oldScope = scope(this.active);
    const credential = keep ? old : config.key ? await sealKey(config.key, scope(config)) : undefined;
    try {
      await write({ ...address, credential });
    } catch (err) {
      if (!keep && credential && credential !== 'environment') await deleteKey(credential, scope(config));
      throw err;
    }
    this.active = config;
    this.credential = credential;
    this.revision = randomUUID();
    if (!keep && old && old !== 'environment') await deleteKey(old, oldScope);
  }

  summarize(input: Input, signal: AbortSignal, onCharge?: ChargeSink) {
    return summarize(input, signal, this.active, onCharge);
  }

  async check(operation: 'models' | 'test', draft: ProviderDraft, signal: AbortSignal, onCharge?: ChargeSink) {
    if (this.testing) throw new ProviderError('busy');
    const { config, keep } = this.resolve(operation === 'models' ? { ...draft, model: '' } : draft);
    if (keep && this.credential && !config.key) throw new ProviderError('missing_key');
    requireReady(config, operation === 'test');
    const start = Date.now();
    this.testing = true;
    try {
      const request = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      if (operation === 'models') return { models: await listModels(config, request) };
      // Exercise exactly the same JSON contract as production, with no session data.
      await summarize({
        language: 'zh', messages: [{ role: 'assistant',
          markdown: 'A sample calculation was independently repeated and the two results agreed. Verification is complete.' }],
      }, request, config, onCharge);
      return { ok: true, latencyMs: Date.now() - start };
    } finally {
      this.testing = false;
    }
  }
}
