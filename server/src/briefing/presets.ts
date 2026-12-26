import type { ProviderKind } from './types.js';

export const DEFAULT_PROXY_URL = 'http://127.0.0.1:7897';

/** A port always refers to the tmuxes host, not the browser or a monitored machine. */
export function normalizeProxyUrl(value: string): string | null {
  const raw = value.trim();
  const match = /^(?:(?:(https?):\/\/)?(127\.0\.0\.1|localhost|\[::1\]):)?([0-9]{1,5})\/?$/i.exec(raw);
  if (!match) return null;
  const port = Number(match[3]);
  if (port < 1 || port > 65535) return null;
  return (match[1]?.toLowerCase() ?? 'http') + '://' + (match[2]?.toLowerCase() ?? '127.0.0.1') + ':' + port;
}

// API roots only. Construct the operation paths on the host, never from model output.
export const providerPresets: { name: string; kind: ProviderKind; baseUrl: string; model: string }[] = [
  { name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna' },
  { name: 'OpenRouter', kind: 'compatible', baseUrl: 'https://openrouter.ai/api/v1', model: '' },
  { name: 'DeepSeek', kind: 'compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  { name: 'Qwen · DashScope', kind: 'compatible', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { name: 'Kimi · Moonshot CN', kind: 'compatible', baseUrl: 'https://api.moonshot.cn/v1', model: '' },
  { name: 'GLM · Zhipu CN', kind: 'compatible', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: '' },
  { name: 'SiliconFlow CN', kind: 'compatible', baseUrl: 'https://api.siliconflow.cn/v1', model: '' },
  { name: 'MiniMax', kind: 'compatible', baseUrl: 'https://api.minimax.io/v1', model: '' },
  { name: 'Gemini', kind: 'compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '' },
  { name: 'Nous Portal', kind: 'compatible', baseUrl: 'https://inference-api.nousresearch.com/v1', model: '' },
  { name: 'Ollama', kind: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
  { name: 'LM Studio', kind: 'compatible', baseUrl: 'http://127.0.0.1:1234/v1', model: '' },
];

export function isLoopback(value: string): boolean {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname); }
  catch { return false; }
}

export function normalizeBaseUrl(value: string): string | null {
  const raw = value.trim();
  if (raw.length > 512 || !/^https?:\/\/[^/]/i.test(raw) || /[\s\\?#@]|%|\p{Cc}/u.test(raw) ||
      /(?:^|\/)\.{1,2}(?:\/|$)|\/(?:sk-|ghp_|github_pat_|npm_)[\w-]{8,}/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || (url.protocol !== 'https:' && !isLoopback(raw))) return null;
    const path = url.pathname.replace(/\/+$/, '');
    if (!/^[\w./~-]*$/.test(path) || /\/(?:chat\/completions|responses|models)$/i.test(path)) return null;
    return url.origin + path;
  } catch { return null; }
}
