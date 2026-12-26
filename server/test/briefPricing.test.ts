import { describe, expect, it } from 'vitest';
import { calculateCharge, defaultRates } from '../src/briefing/pricing.js';
import { providerPresets } from '../src/briefing/presets.js';

const openai = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.3-astra' };
const gateway = { baseUrl: 'https://example.invalid/v1', model: openai.model };
const openrouter = { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-6.3-astra' };
const counts = {
  input_tokens: 1_000, input_tokens_details: { cached_tokens: 400 },
  output_tokens: 200, output_tokens_details: { reasoning_tokens: 150 },
};

describe('briefing charge estimates', () => {
  it('matches only exact model and provider pairs, including the current and default models', () => {
    expect(defaultRates(openai.baseUrl, openai.model)).toEqual({ input: 8, cached: 0.4, output: 40 });
    const first = providerPresets[0];
    expect(defaultRates(first.baseUrl + '/', first.model)).toEqual({ input: 0.1, cached: 0.01, output: 0.5 });
    expect(defaultRates(gateway.baseUrl, gateway.model)).toBeUndefined();
    expect(defaultRates(openai.baseUrl + '/other', openai.model)).toBeUndefined();
    expect(defaultRates(openai.baseUrl, openai.model + '-unknown')).toBeUndefined();
    expect(defaultRates(openai.baseUrl, 'constructor')).toBeUndefined();
    expect(defaultRates('https://api.minimax.io/v1', 'MiniMax-M4')).toEqual({ input: 0.8, cached: 0.05, output: 3.1 });
    expect(defaultRates('https://generativelanguage.googleapis.com/v1beta/openai/', 'gemini-4-neon'))
      .toEqual({ input: 3, cached: 0.15, output: 15 });
  });

  it('counts cached inputs once and reasoning inside output without copying private response data', () => {
    const result = calculateCharge({ usage: counts, output: 'confidential', model:'untrusted-id' }, openai);
    expect(result).toEqual({ model: openai.model, input: 1_000, cached: 400, output: 200,
      cost: 0.01296, basis:'official' });
    expect(calculateCharge({ prompt_tokens:1_000, prompt_tokens_details:{cached_tokens:400},
      completion_tokens:200, completion_tokens_details:{reasoning_tokens:150} }, openai)).toEqual(result);
  });

  it('handles standard cache writes and the long context threshold including cached input', () => {
    const usage = { input_tokens:272_000, output_tokens:10, input_tokens_details:{
      cached_tokens:200_000, cache_write_tokens:2_000 } };
    expect(calculateCharge(usage, openai).cost).toBeCloseTo((70_000 * 8 + 200_000 * 0.4 + 2_000 * 10 + 10 * 40) / 1e6, 12);
    expect(calculateCharge({...usage, input_tokens:272_001}, openai).cost)
      .toBeCloseTo((70_001 * 16 + 200_000 * 0.8 + 2_000 * 20 + 10 * 60) / 1e6, 12);
    expect(calculateCharge({usage,service_tier:'priority'},openai).cost).toBeNull();
  });

  it('respects explicit zero rates and custom rates across providers', () => {
    const rates = {input:1,cached:0.25,output:2};
    for (const model of [openai, gateway, openrouter]) {
      const charge = calculateCharge({...counts,cost:123},{...model,rates});
      expect(charge.cost).toBeCloseTo((600 + 100 + 400) / 1e6,12);
      expect(charge.basis).toBe('custom');
    }
    expect(calculateCharge(counts,{...gateway,rates:{ input:0, cached:0, output:0 }}))
      .toMatchObject({cost:0,basis:'custom'});
    expect(calculateCharge(counts,{...gateway,rates:{ ...rates, input:Infinity }}).cost).toBeNull();
  });

  it('uses the reported OpenRouter USD total only from OpenRouter, including a free request', () => {
    for (const cost of [0,0.000000157]) {
      const usage = {cost,cost_details:{upstream_inference_cost:1.3}};
      expect(calculateCharge({usage},openrouter)).toMatchObject({cost,basis:'reported'});
      expect(calculateCharge({usage},gateway)).toMatchObject({cost:null,basis:'unknown'});
    }
    expect(calculateCharge({usage:{cost:-1}}, openrouter).cost).toBeNull();
  });

  it('does not assign a price to invalid, unknown or missing token counts', () => {
    for (const usage of [null,undefined,{}, {input_tokens: 3}, {prompt_tokens:8, completion_tokens:-1},
      {...counts,input_tokens:200}, {...counts,output_tokens:0.5}, {...counts,input_tokens:Infinity},
      {...counts, input_tokens_details:{cached_tokens:-1}}, {...counts, input_tokens_details:{cache_write_tokens:1_001}}]) {
      expect(calculateCharge({usage},openai)).toMatchObject({cost:null,basis:'unknown'});
    }
    expect(calculateCharge(counts,gateway)).toMatchObject({input:1_000,cached:400,output:200,cost:null,basis:'unknown'});
    expect(calculateCharge({prompt_tokens:0,completion_tokens:0},openai)).toMatchObject({cost:0,basis:'official'});
  });

  it('uses DeepSeek UTC windows, weekends, holidays and cache-hit aliases', () => {
    const cfg = {baseUrl:'https://api.deepseek.com', model:'deepseek-flash'};
    const usage = { prompt_tokens:100, prompt_cache_hit_tokens:50, completion_tokens:10 };
    const charge = (date:string) => calculateCharge({ usage,created:Date.parse(date)/1000 },cfg).cost;
    const offPeak = (50 * 0.15 + 50 * 0.003 + 10 * 0.6) / 1e6;
    expect(charge('2026-12-25T01:00:00Z')).toBeCloseTo(offPeak * 2,12);
    expect(charge('2026-12-25T04:00:00Z')).toBeCloseTo(offPeak,12);
    expect(charge('2026-12-26T07:00:00Z')).toBeCloseTo(offPeak,12);
    expect(charge('2027-02-08T07:00:00Z')).toBeCloseTo(offPeak,12);
  });
});
