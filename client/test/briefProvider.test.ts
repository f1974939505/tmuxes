import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  changeEndpoint, effortOptions, errorCode, errorLabel, initialDraft, probeProvider, providerBody,
  sameEndpoint, validateDraft, type ProviderInfo,
} from '../src/briefProvider';
import { DEFAULT_PROXY_URL, providerPresets } from '../../server/src/briefing/presets';

const saved: ProviderInfo = {
  ...providerPresets[0], configured: true, revision: 'fixture', hasKey: true, keyStorage: 'system',
};
const draft = initialDraft(saved);
const key = 'typed-key-fixture';

afterEach(() => vi.unstubAllGlobals());

describe('briefing model settings', () => {
  it('sends only explicit edits and supports first-time setup without an existing key', () => {
    const empty = { ...saved, hasKey: false, configured: false };
    expect(validateDraft(draft, empty, 'test')).toBe('missing_key');
    expect(validateDraft({ ...draft, apiKey: key }, empty, 'test')).toBeNull();
    expect(validateDraft({ ...draft, model: '' }, empty, 'disabled')).toBeNull();
    expect(providerBody({ ...draft, apiKey: ' ' + key + ' ' })).toEqual({ ...draft, apiKey: key });
    expect(providerBody({ ...draft, apiKey: '  ' })).not.toHaveProperty('apiKey');
    expect(providerBody({ ...draft, clearKey: true })).toEqual({ ...draft, clearKey: true });
    expect(Object.keys(draft).sort()).toEqual(['baseUrl', 'effort', 'kind', 'model', 'revision']);
    expect(draft.effort).toBe('medium');
  });

  it('keeps effort choices compatible with the active model', () => {
    expect(effortOptions('gpt-6.3-astra')).toEqual(['auto','low','medium','high','xhigh','max']);
    expect(effortOptions('gpt-6-luna')).toContain('none');
    expect(effortOptions('gpt-6-luna')).not.toContain('minimal');
    expect(changeEndpoint({...draft,effort:'none'}, {model:'gpt-6.3-astra'}).effort).toBe('medium');
    expect(validateDraft({...draft, model:'gpt-6.3-astra',effort:'none'}, saved, 'test')).toBe('invalid_effort');
    expect(providerBody({...draft,effort:'auto'}).effort).toBe('auto');
  });

  it('uses custom rates only on the matching endpoint and model', () => {
    const rates = { input:2, cached:0.2, output:5 };
    const custom = initialDraft({ ...saved, rates, effort:'high' });
    expect(providerBody(custom)).toMatchObject({ rates, effort:'high' });
    expect(changeEndpoint(custom,{baseUrl:custom.baseUrl+'/'}).rates).toEqual(rates);
    expect(changeEndpoint(custom,{model:'another'}).rates).toBeUndefined();
    expect(changeEndpoint(custom,{kind:'compatible'}).rates).toBeUndefined();
    expect(changeEndpoint(custom,{baseUrl:'https://another.invalid/v1'}).rates).toBeUndefined();
    for (const cached of [-1,1_000_001,NaN,Infinity]) {
      expect(validateDraft({...custom,rates:{...rates,cached}},saved,'test')).toBe('invalid_rates');
    }
    expect(validateDraft({...custom,rates:{...rates,cached:0}},saved,'test')).toBeNull();
  });

  it('includes custom rates in the test only and displays the recorded test fee', async () => {
    const rates = { input:2, cached:0.2, output:5 };
    const charge = { id:'1', kind:'test', at:1, cost:0.001, basis:'custom' };
    const mock = vi.fn().mockResolvedValueOnce(Response.json({models:['x']}))
      .mockResolvedValueOnce(Response.json({ ok:true, latencyMs:12, charge }));
    vi.stubGlobal('fetch',mock);
    const signal = new AbortController().signal;
    await probeProvider('models',{...draft,rates},signal);
    expect(JSON.parse(mock.mock.calls[0][1].body)).not.toHaveProperty('rates');
    expect(await probeProvider('test',{...draft,rates},signal)).toEqual({latencyMs:12,charge});
    expect(JSON.parse(mock.mock.calls[1][1].body)).toMatchObject({rates,effort:'medium'});
  });

  it('carries neither typed nor retained keys across endpoint or protocol changes', () => {
    const typed = { ...draft, apiKey: key };
    expect(sameEndpoint(draft, { ...draft, baseUrl: draft.baseUrl + '/' })).toBe(true);
    expect(validateDraft(draft, saved, 'test')).toBeNull();
    for (const patch of [{ baseUrl: 'https://provider.invalid/v1' }, { kind: 'compatible' as const },
      { baseUrl: draft.baseUrl + '/other' }]) {
      const next = changeEndpoint(typed, patch);
      expect(next.apiKey).toBeUndefined();
      expect(validateDraft(next, saved, 'models')).toBe('missing_key');
    }
    expect(validateDraft({ ...draft, clearKey: true }, saved, 'test')).toBe('missing_key');
    expect(validateDraft({ ...draft, apiKey: 'invalid key' }, saved, 'models')).toBe('invalid_key');
    expect(validateDraft({ ...draft, baseUrl: 'https://example.org/v1?secret=value' }, saved, 'test')).toBe('invalid_url');
  });

  it('allows loopback discovery with no key, then a manually entered model', () => {
    const local = { ...draft, baseUrl: 'http://127.0.0.1:11434/v1', kind: 'compatible' as const, model: '' };
    expect(validateDraft(local, saved, 'models')).toBeNull();
    expect(validateDraft(local, saved, 'test')).toBe('invalid_model');
    expect(validateDraft({ ...local, model: 'org/demo:1.0' }, saved, 'test')).toBeNull();
    expect(validateDraft({ ...local, baseUrl: 'http://remote.invalid' }, saved, 'models')).toBe('invalid_url');
  });

  it('preserves proxy preferences independently of a provider key and address', () => {
    expect(DEFAULT_PROXY_URL).toBe('http://127.0.0.1:7897');
    const withProxy = initialDraft({ ...saved, proxyUrl: DEFAULT_PROXY_URL });
    expect(providerBody(withProxy)).toEqual({ ...draft, proxyUrl: DEFAULT_PROXY_URL });
    const portOnly = { ...withProxy, proxyUrl: '7897' };
    expect(validateDraft(portOnly, saved, 'test')).toBeNull();
    expect(sameEndpoint(portOnly, saved)).toBe(true);
    expect(providerBody(portOnly)).toEqual(providerBody(withProxy));
    const typed = changeEndpoint({ ...draft, apiKey: key }, { proxyUrl: '7897' });
    expect(typed.apiKey).toBe(key);
    const switched = changeEndpoint(typed, { baseUrl: 'https://other.invalid/v1' });
    expect(switched.proxyUrl).toBe('7897');
    expect(switched.apiKey).toBeUndefined();
    expect(providerBody({ ...withProxy, proxyUrl: undefined })).toEqual(draft);
  });

  it('blocks invalid proxies before model requests without silently connecting directly', async () => {
    const mock = vi.fn();
    vi.stubGlobal('fetch', mock);
    for (const proxyUrl of ['', ' ', '65536', 'https://other.invalid:7897', 'http://user:secret@localhost:7897']) {
      const invalid = { ...draft, proxyUrl };
      expect(validateDraft(invalid, saved, 'disabled')).toBe('invalid_proxy');
      for (const action of ['models', 'test'] as const) {
        expect(validateDraft(invalid, saved, action)).toBe('invalid_proxy');
        expect(await probeProvider(action, invalid, new AbortController().signal)).toEqual({ error: 'invalid_proxy' });
      }
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it('sends the normalized proxy for both discovery and test, and maps proxy errors', async () => {
    const mock = vi.fn().mockImplementation(() => Response.json({ error: 'proxy_unreachable' }, { status: 502 }));
    vi.stubGlobal('fetch', mock);
    for (const action of ['models', 'test'] as const) {
      const result = await probeProvider(action, { ...draft, proxyUrl: '7897' }, new AbortController().signal);
      expect(result).toEqual({ error: 'proxy_unreachable' });
    }
    expect(mock).toHaveBeenCalledTimes(2);
    for (const [, options] of mock.mock.calls) expect(JSON.parse(options.body).proxyUrl).toBe(DEFAULT_PROXY_URL);
    expect(errorLabel('proxy_unreachable', 'zh')).toContain('本机代理');
    expect(errorLabel('invalid_proxy', 'en')).toContain('port');
  });

  it('sends tests only to local briefing APIs and never includes targets or conversation data', async () => {
    const mock = vi.fn().mockResolvedValueOnce(Response.json({ models: ['a', 'org/b:3', 'a', 1, '', '<markup>'] }))
      .mockResolvedValueOnce(Response.json({ ok: true, latencyMs: 32.4 }));
    vi.stubGlobal('fetch', mock);
    const signal = new AbortController().signal;
    const input = { ...draft, targetIds: ['hidden'], messages: ['hidden'], apiKey: key };
    expect(await probeProvider('models', input, signal)).toEqual({ models: ['a', 'org/b:3'] });
    expect(await probeProvider('test', input, signal)).toEqual({ latencyMs: 32 });
    for (const [path, options] of mock.mock.calls) {
      expect(path).toMatch(/^\/api\/briefing\/provider\/(models|test)$/);
      expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store', signal });
      expect(JSON.parse(options.body)).toEqual({ ...draft, model: path.endsWith('/models') ? '' : draft.model, apiKey: key });
    }
  });

  it('accepts only known error codes and never shows upstream messages', async () => {
    for (const code of [key, 'toString', '__proto__', false]) {
      expect(await errorCode(Response.json({ error: code }), 'provider_error')).toBe('provider_error');
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: 'auth', detail: key }, { status: 401 }))
      .mockRejectedValueOnce(new Error(key)));
    const signal = new AbortController().signal;
    expect(await probeProvider('test', draft, signal)).toEqual({ error: 'auth' });
    expect(await probeProvider('models', draft, signal)).toEqual({ error: 'unreachable' });
    expect(errorLabel('auth', 'zh')).toContain('认证');
    expect(errorLabel('auth', 'en')).toContain('Authentication');
  });
});
