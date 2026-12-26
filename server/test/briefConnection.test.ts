import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { BriefStore } from '../src/briefing/store.js';
import { BriefingService } from '../src/briefing/service.js';
import { briefingRouter } from '../src/briefing/router.js';
import { hash, type Observation } from '../src/briefing/sources.js';
import { providerPresets, normalizeBaseUrl, normalizeProxyUrl } from '../src/briefing/presets.js';
import type { BriefBoard, ProviderDraft } from '../src/briefing/types.js';

// Keep both the keyring and all external network calls synthetic. Only the
// private HTTP server under test is reached via real loopback requests.
const secrets = vi.hoisted(() => new Map<string,string>());
vi.mock('../src/briefing/vault.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/briefing/vault.js')>(),
  sealKey: async (key: string, scope: string) => {
    const data = hash(key,scope).slice(0,32);
    secrets.set(scope + data, key);
    return { method:'keychain', data };
  },
  openKey: async ({data}: {data: string}, scope: string) => secrets.get(scope + data),
  deleteKey: async ({data}: {data: string}, scope: string) => { secrets.delete(scope + data); },
}));

const upstream = vi.fn();
const localFetch = globalThis.fetch;
const secret = 'synthetic-key-do-not-expose';
const address = 'https://fixture.invalid/v1';
const digest = { progress: '误差可接受' };
const answer = () => Response.json({ choices:[{ finish_reason:'stop',
  message:{role:'assistant', content: JSON.stringify(digest)} }] });
const source = {
  targets: () => [{ id:'local', kind:'local' as const, label:'Local' }],
  inventory: async (): Promise<Observation[]> => [], read: vi.fn(), runningWSL: async () => [],
  connected: () => true, generation: () => undefined,
};
let folder: string, base: string, service: BriefingService, server: Server, original: BriefBoard;
let draft: ProviderDraft;
async function boot() {
  service = new BriefingService(new BriefStore(folder), source);
  const app = express();
  app.use(express.json()); app.use('/api/briefing', briefingRouter(service));
  server = createServer(app);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const info = server.address();
  if (!info || typeof info === 'string') throw Error();
  base = 'http://127.0.0.1:'+info.port+'/api/briefing';
  original = await (await localFetch(base)).json() as BriefBoard;
}
async function close() {
  service.stop(); server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}
const send = async (operation: 'test'|'models'|'settings', input: unknown, origin?:string) => {
  const res = await localFetch(base+(operation === 'settings' ? '/settings' : '/provider/'+operation), {
    method:operation === 'settings'?'PUT':'POST',
    headers:{ 'content-type':'application/json', ...(origin ? {origin} : {}) }, body:JSON.stringify(input),
  });
  const text = await res.text();
  expect(text).not.toContain(secret);
  return { status:res.status, body:res.headers.get('content-type')?.startsWith('application/json')?JSON.parse(text):{} };
};
const save = async (provider: ProviderDraft) => send('settings', { ...original.settings, provider });
beforeEach(async () => {
  for (const key of ['OPENAI_API_KEY','TMUXES_BRIEFING_API_KEY','TMUXES_BRIEFING_BASE_URL','TMUXES_BRIEFING_MODEL'])
    vi.stubEnv(key, undefined);
  vi.stubGlobal('fetch', upstream.mockReset());
  secrets.clear();
  folder = await mkdtemp(join(tmpdir(),'brief-provider-'));
  await boot();
  draft = { kind:'compatible', baseUrl:address+'/', apiKey:secret, model:'fixture-small', revision:original.provider.revision };
});
afterEach(async () => {
  await close(); await rm(folder, {recursive:true, force:true});
  vi.unstubAllGlobals();vi.unstubAllEnvs();
});

describe('project task HTTP boundary', () => {
  const rows: Observation[] = Array.from({ length:4 }, (_, i) => ({
    targetId:'local', id:hash('task',i), session:'demo-'+i, agentKind:'codex', pane:'%'+i, key:hash('source',i),
    state:'idle', reason:'done', updated:10+i,
  }));
  const put = async (body: unknown, origin?: string) => localFetch(base+'/task', {
    method:'PUT', headers:{ 'Content-Type':'application/json', ...(origin ? {origin} : {}) }, body:JSON.stringify(body),
  });

  it('rejects invalid requests and accepts only current review IDs without exposing private state', async () => {
    const scan = vi.spyOn(source,'inventory').mockResolvedValue(rows);
    try {
      await service.refresh();
      const id = rows[0].id;
      const reviewId = service.board().tasks.find(t => t.id === id)!.reviewId;
      expect(reviewId).toBeDefined();
      scan.mockClear();
      for (const body of [{id:'raw',action:'focus'}, {id,action:'arbitrary'}, {id,action:'continue',reviewId:123}])
        expect((await put(body)).status).toBe(400);
      expect((await put({id,action:'focus'},'https://remote.invalid')).status).toBe(403);
      expect((await put({id:hash('unknown'),action:'pause'})).status).toBe(404);
      for (const stale of [undefined, hash('wrong turn')]) {
        const response = await put({id,action:'continue',reviewId:stale});
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({error:'changed'});
      }
      const response = await put({id,action:'continue',reviewId});
      expect(response.status).toBe(200);
      const board = await response.json() as BriefBoard;
      expect(board.tasks.find(t => t.id === id)).toMatchObject({phase:'active', reviewPending:false, reason:'done'});
      expect(JSON.stringify(board)).not.toContain(reviewId);
      expect(JSON.stringify(board)).not.toContain(rows[0].key);
      expect((await put({id,action:'complete',reviewId})).status).toBe(409);
      expect(scan).not.toHaveBeenCalled();
      expect(source.read).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    } finally { scan.mockRestore(); }
  });

  it('reports the three-project focus limit to competing browsers and releases a slot on completion', async () => {
    const scan = vi.spyOn(source,'inventory').mockResolvedValue(rows);
    try {
      await service.refresh();
      scan.mockClear();
      const results = await Promise.all(rows.map(({id}) => put({id,action:'focus'})));
      expect(results.map(r => r.status).sort()).toEqual([200,200,200,409]);
      const denied = results.findIndex(r => r.status === 409);
      expect(await results[denied].json()).toEqual({error:'focus_limit'});
      const focused = service.board().tasks.filter(t => t.focused);
      expect(focused).toHaveLength(3);
      const {id,reviewId} = focused[0];
      const completion = await put({id,action:'complete',reviewId});
      expect(completion.status).toBe(200);
      const board = await completion.json() as BriefBoard;
      expect(board.tasks.find(t => t.id === id)).toMatchObject({focused:false,phase:'done',reviewPending:false});
      expect((await put({id:rows[denied].id,action:'focus'})).status).toBe(200);
      expect(scan).not.toHaveBeenCalled();
      expect(source.read).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    } finally { scan.mockRestore(); }
  });
});

describe('provider settings HTTP boundary', () => {
  it('accepts a port or a loopback proxy, rejecting remote or malformed settings before any request', async () => {
    expect(normalizeProxyUrl('7897')).toBe('http://127.0.0.1:7897');
    expect(normalizeProxyUrl(' LOCALHOST:7897/ ')).toBe('http://localhost:7897');
    expect(normalizeProxyUrl('https://[::1]:1080')).toBe('https://[::1]:1080');
    for (const proxyUrl of ['0','65536','https://example.invalid:3128','http://localhost:80/other',
      'http://user:secret@localhost:7897','127.0.0.1:7897#part','http://localhost:80?token=123',
      'http://localhost.invalid:7897','file:///path','socks4://localhost:1080',1234,null]) {
      expect((await send('models',{ ...draft, proxyUrl })).body.error).toBe('invalid_proxy');
      expect((await send('settings',{ ...original.settings, provider:{ ...draft, proxyUrl } })).status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();
    expect(secrets.size).toBe(0);
  });

  it('routes remote requests per draft, persists the choice without replacing the key, and never retries directly', async () => {
    expect(original.provider.proxyUrl).toBeUndefined();
    const saved = await save(draft);
    const proxied = { ...draft, apiKey:undefined, revision:saved.body.provider.revision, proxyUrl:'7897' };
    upstream.mockRejectedValueOnce(new Error(secret));
    expect((await send('test', proxied)).body.error).toBe('proxy_unreachable');
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0][1].dispatcher).toBeDefined();
    expect(service.board().provider.proxyUrl).toBeUndefined();
    expect((await save(proxied)).body.provider.proxyUrl).toBe('http://127.0.0.1:7897');
    await close(); await boot();
    expect(original.provider).toMatchObject({hasKey:true,proxyUrl:'http://127.0.0.1:7897'});
    const restored = { ...proxied, revision:original.provider.revision };
    upstream.mockResolvedValueOnce(Response.json({data:[{id:'available'}]}));
    expect((await send('models',restored)).body.models).toEqual(['available']);
    expect(upstream.mock.calls[1][1].dispatcher).toBeDefined();
    expect(upstream.mock.calls[1][1].headers.Authorization).toBe('Bearer '+secret);
    upstream.mockResolvedValueOnce(answer());
    await send('test',{...restored,baseUrl:'http://localhost:11434/v1'});
    expect(upstream.mock.calls[2][1].dispatcher).toBeUndefined();
    const direct = await save({...restored,proxyUrl:undefined});
    expect(direct.body.provider.proxyUrl).toBeUndefined();
    expect(direct.body.provider.hasKey).toBe(true);
    expect(secrets.size).toBe(1);
  });

  it('discovers safe IDs and tests an unsaved draft using only synthetic content, without starting monitoring', async () => {
    expect(original.provider.configured).toBe(false);
    upstream.mockResolvedValueOnce(Response.json({ data:[{id:'test/z:free'},{id:'a'},{id:'a'},{id:secret},
      {id:'not a model'}, {id:'<script>'}], private:secret }));
    expect(await send('models',{...draft,model:''})).toEqual({status:200,body:{models:['a','test/z:free']}});
    expect(upstream.mock.calls[0][0]).toBe(address+'/models');
    expect(upstream.mock.calls[0][1]).toMatchObject({ method:'GET',redirect:'error',headers:{Authorization:'Bearer '+secret} });
    upstream.mockResolvedValueOnce(answer());
    const response = await send('test',{...draft, messages:['DO NOT PASS'], transcript:'PRIVATE'});
    expect(response.body).toMatchObject({ok:true,latencyMs:expect.any(Number), charge:{kind:'test',cost:null}});
    expect(service.board().billing).toMatchObject({calls:1,unknown:1});
    const [url,opts] = upstream.mock.calls[1];
    expect(url).toBe(address+'/chat/completions');
    expect(opts.body).not.toMatch(/DO NOT PASS|PRIVATE|synthetic-key/);
    expect(JSON.parse(opts.body)).toMatchObject({model:'fixture-small',response_format:{type:'json_object'}});
    expect(service.board().provider).toEqual(original.provider);
    expect(service.board().usage.today).toBe(0);
    expect(source.read).not.toHaveBeenCalled();
    expect(secrets.size).toBe(0);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('saves once, restores after restart, retains an omitted key, and clears it across launches', async () => {
    const saved = await save(draft);
    expect(saved.body.provider).toMatchObject({ keyStorage:'system', configured:true, model:draft.model,
      baseUrl:address, hasKey:true, kind:'compatible' });
    expect(JSON.stringify(saved.body)).not.toMatch(/credential|keychain/);
    expect(await readFile(join(folder,'briefing.json'),'utf8')).not.toContain(secret);
    expect((await save(draft)).status).toBe(409);
    await close(); await boot();
    expect(original.provider.hasKey).toBe(true);
    const edit = {...draft,apiKey:undefined, revision:original.provider.revision, model:'other'};
    upstream.mockResolvedValueOnce(answer());
    expect((await send('test',edit)).body.ok).toBe(true);
    expect(upstream.mock.calls[0][1].headers.Authorization).toBe('Bearer '+secret);
    const another = await save(edit);
    expect(another.body.provider.hasKey).toBe(true);
    expect(secrets.size).toBe(1);
    const cleared = await save({...edit, revision:another.body.provider.revision,clearKey:true});
    expect(cleared.body.provider.hasKey).toBe(false);
    expect(secrets.size).toBe(0);
    await close(); await boot();
    expect(original.provider.configured).toBe(false);
  });

  it('fails closed when the saved key is unavailable and allows its removal', async () => {
    const local = { ...draft, baseUrl:'http://127.0.0.1:11434/v1' };
    expect((await save(local)).status).toBe(200);
    await close();
    secrets.clear();
    await boot();
    expect(original.provider).toMatchObject({keyStorage:'unavailable',hasKey:false,configured:false});
    const next = { ...local, apiKey:undefined, revision:original.provider.revision };
    expect((await send('test',next)).body.error).toBe('missing_key');
    expect(upstream).not.toHaveBeenCalled();
    expect((await save({...next,clearKey:true})).body.provider).toMatchObject({keyStorage:'none',configured:true});
  });

  it('does not reuse a credential for a different authority, path or protocol and rejects unrelated origins', async () => {
    const revision = (await save(draft)).body.provider.revision;
    const edit = { ...draft, revision, apiKey:undefined };
    for(const patch of [{baseUrl:address+'/other'}, {baseUrl:'https://different.invalid/v1'}, {kind:'openai'}]) {
      expect((await send('models',{ ...edit,...patch })).body.error).toBe('missing_key');
    }
    expect((await send('test',edit,'https://untrusted.invalid')).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(answer());
    const home = {...edit,baseUrl:'http://127.0.0.1:11434/v1'};
    expect((await send('test',home)).status).toBe(200);
    expect(upstream.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect((await save(home)).body.provider).toMatchObject({configured:true,hasKey:false});
    expect(secrets.size).toBe(0);
  });

  it('uses the OpenAI Responses contract and returns safe failure codes without reflecting provider bodies', async () => {
    const openai = {...draft,kind:'openai',baseUrl:providerPresets[0].baseUrl};
    upstream.mockResolvedValueOnce(Response.json({status:'completed',output:[{ type:'message',role:'assistant',
      content:[{type:'output_text',text:JSON.stringify(digest)}] }]}));
    expect((await send('test',openai)).status).toBe(200);
    expect(upstream.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toMatchObject({store:false,model:draft.model});
    for(const [status,code] of [[401,'auth'],[429,'rate_limit'],[404,'not_found'],[500,'provider_error'],[200,'incompatible']] as const) {
      upstream.mockResolvedValueOnce(new Response(secret,{status}));
      expect((await send('test',draft)).body).toEqual({error:code});
    }
    expect(upstream).toHaveBeenCalledTimes(6);
  });

  it('accepts every preset and blocks unsafe or malformed input before network access', async () => {
    for (const preset of providerPresets) expect(normalizeBaseUrl(preset.baseUrl)).toBe(preset.baseUrl);
    for (const baseUrl of ['file:///file','http://remote.invalid','https://user@site.invalid',
      address+'?key=dummy',address+'#ignore',address+'/chat/completions',address+'/models',address+'/responses',
      address+'/../danger',address+'/'+secret]) {
      expect((await send('test',{...draft,baseUrl})).body.error).toBe('invalid_url');
    }
    expect((await send('test',{...draft,apiKey:'a\nb'})).body.error).toBe('invalid_key');
    expect((await send('test',{...draft,model:''})).body.error).toBe('invalid_model');
    expect(upstream).not.toHaveBeenCalled();
  });
});
