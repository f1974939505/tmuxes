import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIGEST_LIMITS, parseDigest, providerInfo, summarize, type Digest } from '../src/briefing/provider.js';

const digest: Digest = { progress:'复算表明误差在可控范围内，尚需确认阈值。' };
const input = {
  messages: [
    { role: 'user' as const, markdown: '帮我检查第二组三个参数是否可靠。' },
    { role: 'assistant' as const, markdown: '初步误差很小，还需要知道截止值。' },
  ],
  language: 'zh' as const,
};
const fetchMock = vi.fn();
const signal = new AbortController().signal;
const response = (value: unknown = digest) => Response.json({
  status: 'completed',
  output: [{ type: 'reasoning', summary: [] }, {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(value) }],
  }],
});

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.stubEnv('OPENAI_API_KEY', 'fixture-openai');
  for (const name of ['API_KEY', 'BASE_URL', 'MODEL']) vi.stubEnv('TMUXES_BRIEFING_' + name, undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('stateless briefing model', () => {
  it('shares the text budget across streams and requests a single short answer focused on the human note', async () => {
    fetchMock.mockResolvedValueOnce(response());
    await summarize({ ...input, note:'只看稳定性', messages:[
      {role:'assistant',markdown:'first stream',source:1},
      ...input.messages.map(m => ({...m,source:2,markdown:'反复运行 '.repeat(1000)})),
    ] },signal);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const data = JSON.parse(body.input);
    expect(data.note).toBe('只看稳定性');
    expect(data.messages[0]).toMatchObject({source:1,text:'first stream'});
    expect(data.messages.filter((m:{source:number})=>m.source===2)
      .reduce((n:number,m:{text:string})=>n+m.text.length,0)).toBeLessThanOrEqual(3000);
    expect(body.text.format.schema.required).toEqual(['progress']);
    expect(body.text.format.schema.properties.progress.maxLength).toBe(72);
    for (const progress of ['字'.repeat(73),'第一句。第二句。第三句。']) {
      fetchMock.mockResolvedValueOnce(response({progress}));
      await expect(summarize(input,signal)).rejects.toThrow();
    }
  });

  it('keeps usage from a billed invalid response and passes effort to both protocols', async () => {
    const charged = vi.fn(async () => {});
    const config = {baseUrl:'https://api.openai.com/v1',key:'fake',kind:'openai' as const,model:'gpt-6.3-astra'};
    fetchMock.mockResolvedValueOnce(Response.json({status:'incomplete',usage:{input_tokens:1000,output_tokens:100}}));
    await expect(summarize(input,signal,{...config,effort:'high'},charged)).rejects.toThrow();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning.effort).toBe('high');
    expect(charged).toHaveBeenCalledWith(expect.objectContaining({cost:0.012,basis:'official'}));
    for (const effort of ['auto','medium'] as const) {
      fetchMock.mockResolvedValueOnce(Response.json({ choices:[{finish_reason:'stop',message:{
        role:'assistant',content:JSON.stringify(digest)}}] }));
      await summarize(input,signal,{...config,kind:'compatible',effort});
      const request = JSON.parse(fetchMock.mock.calls.at(-1)![1].body);
      expect(request.reasoning_effort).toBe(effort === 'auto' ? undefined : effort);
    }
  });
  it('uses a single strict Responses request, without tool calls, prior handles or private metadata', async () => {
    fetchMock.mockResolvedValue(response());
    const items = input.messages.map(m => ({ ...m, id: 'hidden-id', cwd: 'internal-path', raw: 'hidden-raw' }));
    const previous = { progress: '正在复核拟合。' };
    expect(await summarize({ ...input, previous, messages: items }, signal)).toEqual(digest);
    expect(providerInfo()).toEqual({ kind: 'openai', model: 'gpt-6-luna', configured: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-openai' } });
    expect(init.body).not.toMatch(/hidden-|internal-path|fixture-openai/);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ store: false, reasoning: { effort: 'medium' },
      text: { format: { type: 'json_schema', strict: true, schema: { additionalProperties: false } } } });
    expect(JSON.parse(body.input)).toEqual({ previous, messages: items.map(m => ({ role: m.role, text: m.markdown })) });
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('previous_response_id');
  });

  it('isolates the dedicated key before shell launch and binds it to the original endpoint', async () => {
    vi.resetModules();
    const fresh = await import('../src/briefing/provider.js');
    vi.stubEnv('TMUXES_BRIEFING_API_KEY', 'dedicated-fixture');
    vi.stubEnv('TMUXES_BRIEFING_MODEL', 'configured-model');
    fresh.isolateBriefingSecrets();
    expect(process.env.TMUXES_BRIEFING_API_KEY).toBeUndefined();
    expect(process.env.OPENAI_API_KEY).toBe('fixture-openai');
    fetchMock.mockResolvedValue(response());
    await fresh.summarize(input, signal);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer dedicated-fixture');
    vi.stubEnv('TMUXES_BRIEFING_BASE_URL', 'https://other.example/v1');
    await expect(fresh.summarize(input, signal)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends only filtered recent message excerpts with a total cap and no untrusted fields', async () => {
    const messages = [
      ...Array.from({ length: 16 }, () => ({ role: 'user' as const, markdown: 'old request' })),
      { role: 'system' as 'user', markdown: 'hidden system instructions' },
      { role: 'assistant' as const, markdown: [
        'Keep this', 'API_KEY="remove_this"', 'npm_123456789demo', 'ghp_123456789demo', 'fixture-openai',
        '~~~js\nconst command = "hidden-code"\n~~~', '-----BEGIN OPENSSH PRIVATE KEY-----',
        'hidden private data', '-----END OPENSSH PRIVATE KEY-----', 'https://internal.example/hidden',
        'Authorization: Bearer hidden-key', '密码：保密内容',
      ].join('\n') },
    ];
    fetchMock.mockResolvedValue(response());
    await summarize({ messages, previous: { ...digest, extras: 'untrusted' } as Digest, language: 'en' }, signal);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.instructions).toContain('English');
    expect(body.input).toContain('Keep this');
    expect(body.input).not.toMatch(/untrusted|remove_this|hidden|123456789demo|fixture-openai|保密内容/);
    expect(JSON.parse(body.input).messages.length).toBeLessThanOrEqual(12);
    fetchMock.mockResolvedValue(response());
    await summarize({ ...input, messages: ['far-too-old', '扩'.repeat(1999), '写'.repeat(10000), '新'.repeat(2400)]
      .map(markdown => ({ role: 'assistant', markdown })) }, signal);
    const bounded = JSON.parse(JSON.parse(fetchMock.mock.calls[1][1].body).input);
    expect(bounded.messages.map((m: { text: string }) => m.text.length)).toEqual([1999, 2000, 2000]);
  });

  it.each(['http://127.0.0.1:11434/v1/', 'http://[::1]/v1', 'https://api.example/v1'])(
    'sends only dedicated credentials to an explicit compatible endpoint %s', async base => {
      vi.stubEnv('TMUXES_BRIEFING_BASE_URL', base);
      vi.stubEnv('TMUXES_BRIEFING_MODEL', 'local:4b');
      if (base.startsWith('https:')) vi.stubEnv('TMUXES_BRIEFING_API_KEY', 'separate-fixture');
      fetchMock.mockResolvedValue(Response.json({ choices: [{
        finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(digest) },
      }] }));
      expect(await summarize(input, signal)).toEqual(digest);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(base.replace(/\/$/, '') + '/chat/completions');
      expect(init.headers.Authorization).toBe(base.startsWith('https:') ? 'Bearer separate-fixture' : undefined);
      expect(JSON.stringify(init)).not.toContain('fixture-openai');
      expect(JSON.parse(init.body).response_format.type).toBe('json_object');
    },
  );

  it.each(['http://remote.example/v1', 'file:///tmp/server', 'https://key@api.example',
    'https://api.example?token=test', 'https://api.example/#test', 'not-a-url'])(
    'rejects unsafe operator endpoint %s', async base => {
      vi.stubEnv('TMUXES_BRIEFING_BASE_URL', base);
      vi.stubEnv('TMUXES_BRIEFING_API_KEY', 'separate-fixture');
      vi.stubEnv('TMUXES_BRIEFING_MODEL', 'model');
      expect(providerInfo().configured).toBe(false);
      await expect(summarize(input, signal)).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('never contacts a provider when cancelled, unconfigured or lacking usable messages', async () => {
    await expect(summarize(input, AbortSignal.abort())).rejects.toThrow();
    await expect(summarize({ ...input, messages: [] }, signal)).rejects.toThrow();
    vi.stubEnv('OPENAI_API_KEY', undefined);
    expect(providerInfo().configured).toBe(false);
    await expect(summarize(input, signal)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid fields including hidden content, excess length and credentials', () => {
    for (const [name, limit] of Object.entries(DIGEST_LIMITS)) {
      expect(parseDigest({ ...digest, [name]: '序'.repeat(limit + 1) })).toBeUndefined();
      expect(parseDigest({ ...digest, [name]: '序'.repeat(limit) })).toBeDefined();
    }
    for (const part of [{ priority: 'done' }, { extra: 'raw' }, { progress: 4 }, { progress: '' },
      { progress: 'too\nmany lines' }, { progress: '\u202eRTL' }, { progress: 'sk-demo-secret-fixture' }]) {
      expect(parseDigest({ ...digest, ...part })).toBeUndefined();
    }
  });

  it('rejects echoes of an unrelated complete message and copied fragments across fields', async () => {
    const text = 'Totally unrelated private conversation from an earlier user turn';
    for (const copied of [{ progress: text }, { progress: 'Totally unrelated PRIVATE conversation' },
      { progress: '帮我检查第二组三个参数是否可靠' }]) {
      fetchMock.mockResolvedValue(response({ ...digest, ...copied }));
      await expect(summarize({ ...input, messages: [{ role: 'user', markdown: text }, ...input.messages] }, signal))
        .rejects.toThrow('Briefing unavailable.');
    }
  });

  it('never retries, executes tools or includes raw provider errors in failures', async () => {
    const cases = [
      new Response('secret remote error', { status: 429 }),
      new Response('a'.repeat(65537)),
      Response.json({ status: 'incomplete', output: [] }),
      Response.json({ status: 'completed', output: [{ type: 'function_call', arguments: 'secret' }] }),
      Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant',
        content: [{ type: 'refusal', refusal: 'secret' }] }] }),
      response({ ...digest, arbitrary: 'secret' }),
    ];
    for (const result of cases) {
      fetchMock.mockResolvedValueOnce(result);
      await expect(summarize(input, signal)).rejects.toThrow(/^Briefing unavailable\.$/);
    }
    fetchMock.mockRejectedValueOnce(new Error('secret fetch error'));
    await expect(summarize(input, signal)).rejects.toThrow(/^Briefing unavailable\.$/);
    expect(fetchMock).toHaveBeenCalledTimes(cases.length + 1);
  });
});
