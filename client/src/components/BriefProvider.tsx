import { useEffect, useRef, useState } from 'react';
import { DEFAULT_PROXY_URL, isLoopback, normalizeBaseUrl, normalizeProxyUrl, providerPresets } from '../../../server/src/briefing/presets';
import { defaultRates } from '../../../server/src/briefing/pricing';
import { chargeLabel } from '../briefing';
import {
  changeEndpoint, effortOptions, errorLabel, probeProvider, sameEndpoint, validateDraft,
  type Effort, type Probe, type ProbeResult, type ProviderDraft, type ProviderInfo,
} from '../briefProvider';
import { useI18n } from '../i18n';

type Props = {
  saved: ProviderInfo; draft: ProviderDraft; disabled: boolean;
  edit: (draft: ProviderDraft) => void; setProbing: (busy: boolean) => void;
  onTest: () => void;
};

const names: Record<string, string> = {
  'Qwen · DashScope': '通义千问 · 阿里云百炼',
  'Kimi · Moonshot CN': 'Kimi · 月之暗面（国内）',
  'GLM · Zhipu CN': 'GLM · 智谱（国内）',
  'SiliconFlow CN': '硅基流动（国内）',
  'MiniMax': 'MiniMax（国际）',
};

export function BriefProvider({ saved, draft, disabled, edit, setProbing, onTest }: Props) {
  const { language } = useI18n();
  const l = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [show, setShow] = useState(false);
  const [lastProxy, setLastProxy] = useState<string>(DEFAULT_PROXY_URL);
  const [models, setModels] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<ProbeResult>();
  const [action, setAction] = useState<Probe>();
  const pending = useRef<AbortController | null>(null);
  const endpoint = normalizeBaseUrl(draft.baseUrl);
  const local = endpoint && isLoopback(endpoint);
  const automatic = endpoint ? defaultRates(endpoint, draft.model.trim()) : undefined;
  const rates = draft.rates ?? automatic;
  const proxyEnabled = draft.proxyUrl !== undefined;
  const preset = providerPresets.find(p => p.baseUrl === endpoint && p.kind === draft.kind);
  const hasKey = saved.hasKey && sameEndpoint(saved, draft);
  const unavailable = saved.keyStorage === 'unavailable' && sameEndpoint(saved, draft);
  const retained = hasKey && !draft.clearKey && !draft.apiKey?.trim();
  const filter = query.trim().toLowerCase();
  const choices = models.filter(id => id.toLowerCase().includes(filter));

  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);

  const cancel = () => {
    pending.current?.abort();
    pending.current = null;
    setProbing(false);
    setAction(undefined);
    setResult(undefined);
  };
  const update = (next: ProviderDraft, resetList = true) => {
    cancel();
    if (resetList) { setModels([]); setQuery(''); }
    if (!next.apiKey || !sameEndpoint(draft, next)) setShow(false);
    edit(next);
  };
  const probe = async (kind: Probe) => {
    if (disabled || pending.current) return;
    const invalid = validateDraft(draft, saved, kind);
    if (invalid) { setResult({ error: invalid }); return; }
    const request = new AbortController();
    pending.current = request;
    setAction(kind);
    setResult(undefined);
    setProbing(true);
    if (kind === 'models') { setModels([]); setQuery(''); }
    const timer = window.setTimeout(() => request.abort(), 50_000);
    try {
      const response = await probeProvider(kind, draft, request.signal);
      if (pending.current !== request) return;
      if ('models' in response) setModels(response.models);
      setResult(response);
    } finally {
      window.clearTimeout(timer);
      if (kind === 'test') onTest();
      if (pending.current === request) {
        pending.current = null;
        setAction(undefined);
        setProbing(false);
      }
    }
  };

  const modelCount = models.length;
  const message = action ? l('请求中…', 'Request in progress…')
    : !result ? '' : 'error' in result ? errorLabel(result.error, language)
    : 'latencyMs' in result ? l('测试连接成功', 'Connection test succeeded') + ' · ' + result.latencyMs + ' ms · ' + chargeLabel(result.charge, language)
    : modelCount ? l('已获取 ' + modelCount + ' 个模型，可搜索选择或手动填写。', 'Found ' + modelCount + ' models. Search the list or enter an ID manually.')
    : l('没有可选模型，请手动填写模型 ID。', 'No models found. Enter the model ID manually.');
  const failed = result && 'error' in result;

  return <fieldset className="brief-provider" disabled={disabled}>
    <legend>{l('模型服务', 'Model provider')}</legend>
    <div className="brief-provider-pair">
      <div>
        <label htmlFor="brief-preset">{l('服务商预设', 'Provider preset')}</label>
        <select id="brief-preset" value={preset?.name ?? 'custom'} onChange={e => {
          const next = providerPresets.find(p => p.name === e.target.value);
          update(changeEndpoint(draft, { kind: next?.kind ?? 'compatible', baseUrl: next?.baseUrl ?? '', model: next?.model ?? '' }));
        }}>
          {providerPresets.map(p => <option key={p.name} value={p.name}>{language === 'zh' ? names[p.name] ?? p.name : p.name}</option>)}
          <option value="custom">{l('自定义', 'Custom')}</option>
        </select>
      </div>
      <div>
        <label htmlFor="brief-protocol">{l('接口协议', 'API protocol')}</label>
        <select id="brief-protocol" value={draft.kind} onChange={e => update(changeEndpoint(draft, {
          kind: e.target.value === 'openai' ? 'openai' : 'compatible',
        }))}>
          <option value="openai">OpenAI Responses</option>
          <option value="compatible">{l('OpenAI 兼容 · Chat Completions', 'OpenAI-compatible Chat Completions')}</option>
        </select>
      </div>
    </div>
    <div>
      <label htmlFor="brief-url">API URL</label>
      <input id="brief-url" type="url" autoComplete="off" spellCheck={false} placeholder="https://api.example.com/v1"
        aria-describedby="brief-url-hint" aria-invalid={!!draft.baseUrl && !endpoint}
        value={draft.baseUrl} onChange={e => update(changeEndpoint(draft, { baseUrl: e.target.value }))} />
      <p id="brief-url-hint">{l('填写 API 根地址，按服务商要求保留 /v1。更换地址或协议后请重新确认密钥及自动摘要。',
        'Enter the API base URL, including /v1 if required. Recheck the key and automatic summaries after changing the URL or protocol.')}</p>
    </div>
    <div>
      <div className="brief-proxy">
        <label htmlFor="brief-proxy-enable">
          <input id="brief-proxy-enable" type="checkbox" checked={proxyEnabled}
            aria-describedby="brief-proxy-hint"
            onChange={e => {
              if (!e.target.checked) setLastProxy(normalizeProxyUrl(draft.proxyUrl ?? '') ?? DEFAULT_PROXY_URL);
              update({ ...draft, proxyUrl: e.target.checked ? lastProxy : undefined });
            }} />
          {l('使用本机代理', 'Use local proxy')}
        </label>
        <input id="brief-proxy-url" type="text" disabled={!proxyEnabled} value={draft.proxyUrl ?? lastProxy}
          aria-label={l('代理地址或端口', 'Proxy URL or port')} aria-describedby="brief-proxy-hint"
          aria-invalid={draft.proxyUrl !== undefined && !normalizeProxyUrl(draft.proxyUrl)}
          placeholder={DEFAULT_PROXY_URL} autoComplete="off" spellCheck={false} autoCapitalize="off"
          onChange={e => update({ ...draft, proxyUrl: e.target.value })} />
      </div>
      <p id="brief-proxy-hint">{local
        ? l('当前模型位于本机，始终直连。代理设置仅用于远端模型请求，不影响 SSH。', 'This model runs locally and connects directly. Only remote model requests use the proxy. SSH is unaffected.')
        : l('可只填端口，如 7897。代理仅用于远端模型请求，代理失败时不会改为直连。本机模型和 SSH 不受影响。', 'A port such as 7897 is enough. Remote model requests stop if the proxy fails. Local models and SSH are unaffected.')}</p>
    </div>
    <div>
      <label htmlFor="brief-key">API Key{local && l('（可选）', ' (optional)')}</label>
      <div className="brief-provider-controls">
        <input id="brief-key" type={show ? 'text' : 'password'} value={draft.apiKey ?? ''} autoComplete="new-password"
          spellCheck={false} autoCapitalize="off" aria-describedby="brief-key-hint"
          placeholder={hasKey && !draft.clearKey ? l('已配置，留空保留当前密钥', 'Configured. Leave blank to keep it')
            : l('输入 API Key', 'Enter API key')}
          onChange={e => update({ ...draft, apiKey: e.target.value, clearKey: false })} />
        <button id="brief-show-key" type="button" aria-pressed={show} disabled={!draft.apiKey}
          onClick={() => setShow(!show)}>{show ? l('隐藏', 'Hide') : l('显示', 'Show')}</button>
        {(hasKey || unavailable) && <button id="brief-remove-key" type="button" className="danger"
          onClick={() => update({ ...draft, apiKey: '', clearKey: !draft.clearKey })}>
          {draft.clearKey ? l('撤销移除', 'Undo') : l('移除密钥', 'Remove key')}
        </button>}
      </div>
      <p id="brief-key-hint" className={draft.clearKey || (retained && saved.keyStorage === 'session') ? 'brief-warning' : ''}>
        {draft.clearKey ? l('保存后移除此密钥。', 'Saving removes this key.')
          : retained && saved.keyStorage === 'session' ? l('当前密钥仅在此次运行期间有效。重启 tmuxes 后请重新输入。', 'Key held in memory. Enter it again after restarting tmuxes.')
          : retained && saved.keyStorage === 'system' ? l('已由本机系统保护。要更换密钥，请直接输入新值。', 'Protected by this computer. Type a new key to replace it.')
          : unavailable && !draft.apiKey
            ? l('无法读取之前保存的密钥，请重新输入。', 'The saved key is unavailable. Enter it again.')
          : l('密钥交给本机 tmuxes 处理，不保存在浏览器中。', 'The local tmuxes server handles the key. The browser does not store it.')}
      </p>
    </div>
    <div>
      <label htmlFor="brief-model">{l('模型 ID', 'Model ID')}</label>
      <div className="brief-provider-controls">
        <input id="brief-model" autoComplete="off" spellCheck={false} value={draft.model}
          placeholder={l('手动输入或从模型列表选择', 'Enter an ID or choose from the model list')}
          onChange={e => update(changeEndpoint(draft, { model: e.target.value }), false)} />
        <button id="brief-models" type="button" disabled={!!action} onClick={() => void probe('models')}>
          {action === 'models' ? l('获取中…', 'Fetching…') : l('获取模型', 'Fetch models')}
        </button>
      </div>
    </div>
    {!!modelCount && <div className="brief-model-picker">
      <div>
        <label htmlFor="brief-model-search">{l('搜索模型', 'Search models')}</label>
        <input id="brief-model-search" type="search" autoComplete="off" value={query}
          onChange={e => setQuery(e.target.value)} placeholder={l('按名称筛选', 'Filter by name')} />
      </div>
      <div>
        <label htmlFor="brief-model-choices">{l('可选模型', 'Available models')} · {choices.length}</label>
        <select id="brief-model-choices" value={choices.includes(draft.model) ? draft.model : ''} disabled={!choices.length}
          onChange={e => update(changeEndpoint(draft, { model: e.target.value }), false)}>
          <option value="" disabled>{choices.length ? l('选择模型', 'Choose a model') : l('无匹配模型', 'No matching models')}</option>
          {choices.map(id => <option value={id} key={id}>{id}</option>)}
        </select>
      </div>
    </div>}
    <div className="brief-provider-pair brief-effort">
      <div>
        <label htmlFor="brief-effort">{l('思考强度', 'Reasoning effort')}</label>
        <select id="brief-effort" value={draft.effort ?? 'medium'}
          onChange={e => update({ ...draft, effort: e.target.value as Effort }, false)}>
          {effortOptions(draft.model).map(value => <option key={value} value={value}>{{
            auto: l('自动（由服务商决定）', 'Auto (provider default)'), none: l('关闭 · none', 'None'),
            minimal: l('最低 · minimal', 'Minimal'), low: l('低 · low', 'Low'), medium: l('中等 · medium', 'Medium'),
            high: l('高 · high', 'High'), xhigh: l('极高 · xhigh', 'Extra high'), max: l('最高 · max', 'Maximum'),
          }[value]}</option>)}
        </select>
      </div>
      <small>{l('模型支持的强度各不相同。若接口不接受此参数，请选「自动」。',
        'Available levels depend on the model. Select Auto to omit this parameter.')}</small>
    </div>
    <div className="brief-rate-box">
      <div className="brief-rate-head">
        <strong>{l('单价 · 美元 / 百万 Token', 'Rates · USD per million tokens')}</strong>
        <label htmlFor="brief-custom-rates">
          <input id="brief-custom-rates" type="checkbox" checked={!!draft.rates} disabled={!draft.model.trim()}
            onChange={e => update({ ...draft, rates: e.target.checked
              ? { ...(automatic ?? {input: NaN, cached: NaN, output: NaN}) } : undefined }, false)} />
          {l('自定义单价', 'Custom rates')}
        </label>
      </div>
      <div className="brief-rate-fields">
        {(['input', 'cached', 'output'] as const).map(name => {
          const value = rates?.[name];
          return <label key={name}>
            {{input:l('普通输入','Input'), cached:l('缓存输入','Cached input'), output:l('输出','Output')}[name]}
            <input type="number" id={'brief-rate-' + name} min="0" max="1000000" step="any" readOnly={!draft.rates}
              required={!!draft.rates} value={value != null && Number.isFinite(value) ? value : ''}
              placeholder={draft.rates ? l('请输入', 'Enter price') : '—'}
              onChange={e => { if (draft.rates) update({ ...draft, rates: { ...draft.rates, [name]: e.target.valueAsNumber } }, false); }} />
          </label>;
        })}
      </div>
      <small>{draft.rates
        ? l('仅用于此模型之后的调用。更换服务或模型会恢复自动单价。', 'Applies to future calls with this model. Changing providers or models restores automatic pricing.')
        : automatic
          ? l('按内置单价估算，实际收费以服务商账单为准。', 'Estimated from built-in rates. Check your provider for actual charges.')
          : l('没有内置单价。可填写自定义单价，未提供费用的调用将标记为未知。', 'No built-in rate. Enter custom prices or calls without reported costs will be marked unknown.')}</small>
    </div>
    <div className="brief-provider-test">
      <button id="brief-test" type="button" disabled={!!action} onClick={() => void probe('test')}>
        {action === 'test' ? l('测试中…', 'Testing…') : l('测试连接', 'Test connection')}
      </button>
      {action && <button type="button" onClick={cancel}>{l('停止等待', 'Stop waiting')}</button>}
      <small>{l('使用当前填写的配置发送一次示例请求，不含会话内容，服务商可能计费。测试不会自动保存。', 'Tests the draft with one sample request, without session data. Charges may apply. The test does not save settings.')}</small>
    </div>
    {message && <p id="brief-provider-result" role={failed ? 'alert' : 'status'} className={failed ? 'brief-error' : action ? '' : 'brief-success'}>{message}</p>}
  </fieldset>;
}
