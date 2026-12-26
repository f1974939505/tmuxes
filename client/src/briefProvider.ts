import { isLoopback, normalizeBaseUrl, normalizeProxyUrl } from '../../server/src/briefing/presets';
import type { CallCharge, Effort, ProviderDraft, ProviderErrorCode, ProviderInfo, Rates } from '../../server/src/briefing/types';

export type { Effort, ProviderDraft, ProviderErrorCode, ProviderInfo, Rates };
const efforts = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export function effortOptions(model: string): Effort[] {
  const name = model.trim().toLowerCase().replace(/^openai\//, '');
  if (/^gpt-6\.3-astra(?:$|-)/.test(name)) return efforts.filter(e => e !== 'minimal' && e !== 'none');
  if (/^gpt-6-luna(?:$|-)/.test(name)) return efforts.filter(e => e !== 'minimal');
  return [...efforts];
}
export type Probe = 'models' | 'test';
export type ProbeResult =
  | { error: ProviderErrorCode }
  | { models: string[] }
  | { latencyMs: number; charge?: CallCharge };

const errors: Record<ProviderErrorCode, [string, string]> = {
  invalid_rates: ['请填写三项单价，每项须为 0 到 1,000,000 之间的数字。', 'Enter all three prices, each from 0 to 1,000,000.'],
  invalid_effort: ['请选择有效的思考强度。', 'Choose a valid reasoning effort.'],
  invalid_proxy: ['请输入有效的本机代理端口（如 7897）或本机 HTTP(S) 代理地址。', 'Enter a valid local proxy port such as 7897 or a loopback HTTP(S) proxy URL.'],
  proxy_unreachable: ['无法通过本机代理连接模型服务，请检查代理端口和运行状态。', 'Cannot reach the model service through the local proxy. Check that it is running on the specified port.'],
  invalid_url: ['请填写 API 根地址。远端需使用 HTTPS，地址中不能包含密钥、查询参数或具体接口。', 'Enter the API base URL. Use HTTPS for remote services and omit credentials, query strings and endpoint suffixes.'],
  invalid_model: ['请获取模型后选择一个，或直接填写有效的模型 ID。', 'Fetch and select a model or enter a valid model ID.'],
  invalid_key: ['请检查 API Key，确保没有空格或换行。', 'Check the API key for spaces or line breaks.'],
  missing_key: ['请填写该服务的 API Key。', 'Enter the API key for this service.'],
  auth: ['认证失败，请检查密钥和访问权限。', 'Authentication failed. Check the API key and permissions.'],
  rate_limit: ['请求受限，请检查额度或稍后重试。', 'Request limited. Check the quota or try again later.'],
  not_found: ['未找到接口或模型，请检查 API URL、协议和模型 ID。', 'Endpoint or model not found. Check the API URL, protocol and model ID.'],
  incompatible: ['响应格式不兼容，请检查协议或换一个支持 JSON 输出的模型。', 'Incompatible response. Check the protocol or choose a model that supports JSON output.'],
  unreachable: ['无法连接模型服务，请检查地址和网络。', 'Cannot reach the model service. Check the address and network.'],
  timeout: ['请求超时，请稍后重试。', 'Request timed out. Try again later.'],
  changed: ['模型配置已更改，请关闭并重新打开简报设置。', 'Model settings changed. Close and reopen Briefing settings.'],
  busy: ['另一项请求正在处理，请稍后重试。', 'A request is already in progress. Try again shortly.'],
  provider_error: ['请求失败，请检查模型服务是否可用。', 'Request failed. Check the model service.'],
  invalid_settings: ['无法保存，请检查简报设置。', 'Unable to save. Review the briefing settings.'],
};
const modelId = /^[\w.][\w.:/-]{0,159}$/;

export function errorLabel(error: ProviderErrorCode, language: 'zh' | 'en') {
  return errors[error][language === 'zh' ? 0 : 1];
}

// Never display upstream error text. It could echo a credential or a request.
export async function errorCode(response: Response, fallback: ProviderErrorCode): Promise<ProviderErrorCode> {
  const body = await response.json().catch(() => null);
  return typeof body?.error === 'string' && Object.hasOwn(errors, body.error) ? body.error : fallback;
}

export function initialDraft(info: ProviderDraft): ProviderDraft {
  const { revision, kind, baseUrl, model, proxyUrl, effort = 'medium', rates } = info;
  return { revision, kind, baseUrl, model, effort, ...(rates && { rates: { ...rates } }), ...(proxyUrl !== undefined && { proxyUrl }) };
}

export function sameEndpoint(a: ProviderDraft, b: ProviderDraft) {
  const url = normalizeBaseUrl(a.baseUrl);
  return a.kind === b.kind && url !== null && url === normalizeBaseUrl(b.baseUrl);
}

// A typed key belongs only to the endpoint the user was looking at when typing.
export function changeEndpoint(current: ProviderDraft, patch: Partial<ProviderDraft>): ProviderDraft {
  const next = { ...current, ...patch };
  const same = sameEndpoint(current, next);
  if (!same || current.model.trim() !== next.model.trim()) delete next.rates;
  if (next.effort && !effortOptions(next.model).includes(next.effort)) next.effort = 'medium';
  return same ? next : initialDraft(next);
}

export function providerBody(draft: ProviderDraft): ProviderDraft {
  const key = draft.apiKey?.trim();
  return {
    revision: draft.revision, kind: draft.kind, model: draft.model.trim(),
    effort: draft.effort ?? 'medium',
    ...(draft.rates && { rates: { input: draft.rates.input, cached: draft.rates.cached, output: draft.rates.output } }),
    baseUrl: normalizeBaseUrl(draft.baseUrl) ?? draft.baseUrl.trim(),
    ...(draft.proxyUrl !== undefined && { proxyUrl: normalizeProxyUrl(draft.proxyUrl) ?? draft.proxyUrl }),
    ...(key ? { apiKey: key } : draft.clearKey ? { clearKey: true } : {}),
  };
}

export function validateDraft(draft: ProviderDraft, saved: ProviderInfo, action: Probe | 'disabled'): ProviderErrorCode | null {
  const endpoint = normalizeBaseUrl(draft.baseUrl);
  if (!endpoint) return 'invalid_url';
  if (draft.proxyUrl !== undefined && !normalizeProxyUrl(draft.proxyUrl)) return 'invalid_proxy';
  const key = draft.apiKey?.trim();
  if (key && !/^[\x21-\x7e]{1,4096}$/.test(key)) return 'invalid_key';
  const retained = sameEndpoint(draft, saved) && saved.hasKey && !draft.clearKey;
  if (action !== 'disabled' && sameEndpoint(draft, saved) && saved.keyStorage === 'unavailable'
      && !draft.clearKey && !key) return 'missing_key';
  if (action !== 'disabled' && !key && !retained && !isLoopback(endpoint)) return 'missing_key';
  const model = draft.model.trim();
  if (action !== 'models' && (model || action === 'test') && !modelId.test(model)) return 'invalid_model';
  if (draft.effort !== undefined && !effortOptions(model).includes(draft.effort)) return 'invalid_effort';
  if (action !== 'models' && draft.rates && (!model || ![draft.rates.input, draft.rates.cached, draft.rates.output]
    .every(n => Number.isFinite(n) && n >= 0 && n <= 1_000_000))) return 'invalid_rates';
  return null;
}

export async function probeProvider(action: Probe, draft: ProviderDraft, signal: AbortSignal): Promise<ProbeResult> {
  if (draft.proxyUrl !== undefined && !normalizeProxyUrl(draft.proxyUrl)) return { error: 'invalid_proxy' };
  try {
    const body = providerBody(draft);
    if (action === 'models') { body.model = ''; delete body.rates; }
    const response = await fetch('/api/briefing/provider/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', redirect: 'error', body: JSON.stringify(body), signal,
    });
    if (!response.ok) return { error: await errorCode(response, 'provider_error') };
    const result = await response.json();
    if (action === 'test' && result?.ok === true && Number.isFinite(result.latencyMs)) {
      return { latencyMs: Math.max(0, Math.round(result.latencyMs)), charge: result.charge };
    }
    if (action === 'models' && Array.isArray(result?.models)) {
      const models: string[] = result.models.filter((id: unknown) => typeof id === 'string' && modelId.test(id));
      return { models: [...new Set(models)] };
    }
    return { error: 'incompatible' };
  } catch {
    return { error: signal.aborted ? 'timeout' : 'unreachable' };
  }
}
