import type { Charge, Rates } from './types.js';

// Standard text inference, USD per million tokens, checked 2026-12-26.
// Match the configured service AND model. Compatible servers can redefine
// OpenAI model names and frequently charge a different price for them.
const openai = 'https://api.openai.com/v1';
const gemini = 'https://generativelanguage.googleapis.com/v1beta/openai';
const minimax = 'https://api.minimax.io/v1';
const router = 'https://openrouter.ai/api/v1';
const rates = (input: number, cached: number, output: number): Rates => ({ input, cached, output });

// https://developers.openai.com/api/docs/pricing.md
// Only these families have a separate write rate (30 minutes by default).
const cacheWriteModels = new Map([
  ['gpt-6.3-astra', rates(8, 0.40, 40)],
  ['gpt-6.2-astra', rates(8, 0.40, 40)],
  ['gpt-6.2-sol', rates(2, 0.10, 10)],
  ['gpt-6.1-terra', rates(1, 0.05, 5)],
  ['gpt-6.1-sol', rates(2, 0.10, 10)],
  ['gpt-6-astra', rates(10, 1, 50)],
  ['gpt-6-sol', rates(2, 0.20, 10)],
  ['gpt-6-luna', rates(0.10, 0.01, 0.50)],
  ['gpt-5.6-sol', rates(5, 0.50, 30)],
  ['gpt-5.6-terra', rates(2, 0.20, 12)],
  ['gpt-5.6-luna', rates(0.20, 0.02, 1.20)],
]);
const openaiRates = new Map([
  ...cacheWriteModels,
  ['gpt-5.5', rates(5, 0.50, 30)],
  ['gpt-5.4', rates(2.50, 0.25, 15)],
  ['gpt-5.4-mini', rates(0.75, 0.075, 4.50)],
  ['gpt-5.4-nano', rates(0.20, 0.02, 1.25)],
  ['gpt-5.2', rates(1.75, 0.175, 14)],
  ['gpt-5.1', rates(1.25, 0.125, 10)],
  ['gpt-4.1', rates(2, 0.50, 8)],
  ['gpt-4.1-mini', rates(0.40, 0.10, 1.60)],
  ['gpt-4o', rates(2.50, 1.25, 10)],
  ['gpt-4o-mini', rates(0.15, 0.075, 0.60)],
]);
// https://aistudio.google.com/docs/pricing (paid, standard, text only)
const geminiRates = new Map([
  ['gemini-4-carbon', rates(4, 0.20, 20)],
  ['gemini-4-neon', rates(3, 0.15, 15)],
  ['gemini-3.5-flash-lite', rates(0.30, 0.03, 2.50)],
  ['gemini-3.1-flash-lite', rates(0.25, 0.025, 1.50)],
  ['gemini-3-flash-preview', rates(0.50, 0.05, 3)],
]);
// https://platform.minimax.io/docs/guides/pricing-paygo
const minimaxRates = new Map([
  ['MiniMax-M4', rates(0.80, 0.05, 3.10)],
  ['MiniMax-M4-Highspeed', rates(1.60, 0.10, 6.20)],
  ['MiniMax-M3.1-Flash', rates(0.15, 0.015, 0.60)],
]);

// https://api-docs.deepseek.com/quick_start/pricing/
// Peak hours are wholly within the same calendar day in UTC and China.
// https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm
const holidayRanges: Record<number, number[][]> = {
  2026: [[101,103], [215,223], [404,406], [501,505], [619,621], [925,927], [1001,1007]],
  2027: [[101,103], [205,213], [403,405], [501,505], [609,609], [915,915], [1001,1007]],
};
function deepseekRates(model: string, when: Date): Rates | undefined {
  const flash = ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(model);
  if (!flash && model !== 'deepseek-v4-pro') return;
  const hour = when.getUTCHours(), day = when.getUTCDay();
  if (day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))) {
    const holidays = holidayRanges[when.getUTCFullYear()];
    if (!holidays) return; // Don't infer peak rates without a verified calendar.
    const date = (when.getUTCMonth() + 1) * 100 + when.getUTCDate();
    if (!holidays.some(([first, last]) => date >= first && date <= last))
      return flash ? rates(0.30, 0.006, 1.20) : rates(1.32, 0.044, 3.96);
  }
  return flash ? rates(0.15, 0.003, 0.60) : rates(0.66, 0.022, 1.98);
}

function root(value: string) { return value.trim().replace(/\/+$/, ''); }

export function defaultRates(baseUrl: string, model: string, when = new Date()): Rates | undefined {
  const base = root(baseUrl);
  if (base === 'https://api.deepseek.com' || base === 'https://api.deepseek.com/v1') return deepseekRates(model, when);
  const table = base === openai ? openaiRates : base === gemini ? geminiRates : base === minimax ? minimaxRates : undefined;
  const result = table?.get(model);
  return result && { ...result };
}

const object = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
const amount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const tokens = (x: unknown) => amount(x) && Number.isSafeInteger(x) ? x : null;

/** Record only the requested model, token counts and charge. Never copy a response body into the ledger. */
export function calculateCharge(raw: unknown, cfg: {baseUrl: string; model: string; rates?: Rates}): Charge {
  const response = object(raw);
  const usage = 'usage' in response ? object(response.usage) : response;
  const details = object(usage.input_tokens_details ?? usage.prompt_tokens_details);
  const input = tokens(usage.input_tokens ?? usage.prompt_tokens);
  // Reasoning tokens are a breakdown of output, not an additional charge.
  const output = tokens(usage.output_tokens ?? usage.completion_tokens);
  const read = details.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens;
  const cached = read === undefined && input !== null ? 0 : tokens(read);
  const model = cfg.model, base = root(cfg.baseUrl);
  const charge: Charge = { model, input, cached, output, cost: null, basis: 'unknown' };

  // https://openrouter.ai/docs/cookbook/administration/usage-accounting
  if (!cfg.rates && base === router && amount(usage.cost))
    return { ...charge, cost: usage.cost, basis: 'reported' };
  if (input === null || output === null || cached === null || cached > input) return charge;
  const writes = tokens(details.cache_write_tokens ?? 0);
  if (writes === null || writes > input - cached) return charge;
  const created = tokens(response.created_at ?? response.created);
  const when = created !== null && created <= 8.64e12 ? new Date(created * 1000) : new Date();
  const rate = cfg.rates ?? defaultRates(base, model, when);
  if (!rate || !amount(rate.input) || !amount(rate.cached) || !amount(rate.output)) return charge;
  if (!cfg.rates && response.service_tier != null &&
      !['auto', 'default', 'standard'].includes(String(response.service_tier))) return charge;
  const openAIStandard = !cfg.rates && base === openai;
  const long = openAIStandard && input > 272_000 &&
    (cacheWriteModels.has(model) || model === 'gpt-5.4' || model === 'gpt-5.5');
  // https://developers.openai.com/api/docs/guides/prompt-caching
  // The default 30m write rate replaces ordinary input for these tokens.
  if (!cfg.rates && writes && !(openAIStandard && cacheWriteModels.has(model))) return charge;
  const writeExtra = openAIStandard ? writes * (response.prompt_cache_retention === '12h' ? 1.5 : 0.25) : 0;
  const inputCost = ((input - cached + writeExtra) * rate.input + cached * rate.cached) * (long ? 2 : 1);
  const outputCost = output * rate.output * (long ? 1.5 : 1);
  const cost = (inputCost + outputCost) / 1_000_000;
  if (!Number.isFinite(cost)) return charge;
  return { ...charge, cost, basis: cfg.rates ? 'custom' : 'official' };
}
