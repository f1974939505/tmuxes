// Optional after a server build. All traffic stays on loopback. Only this
// child trusts the synthetic certificate. Requires the openssl CLI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[2] !== '--fixture') {
  const root = mkdtempSync(join(tmpdir(), 'tmuxes-brief-proxy-'));
  try {
    const cert = join(root, 'model.pem');
    const config = join(root, 'request.cnf');
    writeFileSync(config, '[req]\ndistinguished_name=dn\n[dn]\n');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-config', config, '-subj', '/CN=brief.invalid', '-addext', 'subjectAltName=DNS:brief.invalid,IP:127.0.0.1',
      '-keyout', join(root, 'model.key'), '-out', cert], { stdio: 'ignore', windowsHide: true });
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: cert };
    for (const key of ['TMUXES_BRIEFING_API_KEY','OPENAI_API_KEY','TMUXES_BRIEFING_BASE_URL',
      'TMUXES_BRIEFING_MODEL','NODE_USE_ENV_PROXY','NODE_TLS_REJECT_UNAUTHORIZED']) delete env[key];
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--fixture', root],
      { env, stdio: 'inherit', windowsHide: true, timeout: 25_000 });
  } finally { rmSync(root, { recursive: true, force: true }); }
} else {
  const { BriefConnection } = await import('../server/dist/briefing/connection.js');
  const tls = { key:readFileSync(join(process.argv[3], 'model.key')), cert:readFileSync(join(process.argv[3],'model.pem')) };
  const requests = [], tunnels = [];
  const fakeKey = 'local-fixture-only';
  const model = secureServer(tls, async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    assert.equal(req.headers.authorization, 'Bearer ' + fakeKey);
    const content = Buffer.concat(chunks).toString();
    requests.push({ path:req.url, content });
    const text = JSON.stringify({progress:'Numbers match'});
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/v1/models' ? { data:[{id:'fixture'}] }
      : req.url === '/v1/responses' ? { status:'completed',output:[
        {type:'message',role:'assistant',content:[{type:'output_text',text}]}] }
        : {choices:[{finish_reason:'stop',message:{role:'assistant',content:text}}]}));
  });
  async function listen(server) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return server.address().port;
  }
  const port = await listen(model);
  const sockets = new Set();
  let reject = false;
  function tunnel(req, client, head) {
    assert.equal(req.url, 'brief.invalid:443');
    assert(!req.headers.authorization && !req.headers['proxy-authorization']);
    assert(!JSON.stringify(req.headers).includes(fakeKey));
    tunnels.push(req.url);
    if (reject) { client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); return; }
    const remote = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      remote.pipe(client).pipe(remote);
    });
    for (const sock of [client, remote]) {
      sockets.add(sock);
      sock.on('error', () => sock.destroy());
      sock.on('close', () => sockets.delete(sock));
    }
  }
  const proxy = createServer().on('connect',tunnel);
  const secure = secureServer(tls).on('connect',tunnel);
  try {
    const portOnly = String(await listen(proxy));
    const protectedPort = await listen(secure);
    process.env.TMUXES_BRIEFING_BASE_URL = 'https://brief.invalid/v1';
    process.env.TMUXES_BRIEFING_API_KEY = fakeKey;
    process.env.TMUXES_BRIEFING_MODEL = 'fixture';
    const conn = new BriefConnection();
    const draft = { ...conn.info(), proxyUrl:portOnly };
    const signal = AbortSignal.timeout(18_000);
    assert.deepEqual((await conn.check('models', draft, signal)).models,['fixture']);
    assert((await conn.check('test',draft,signal)).ok);
    assert.equal(conn.info().proxyUrl,undefined);
    let persisted;
    await conn.save(draft,true,async state => { persisted = state; });
    assert(!JSON.stringify(persisted).includes(fakeKey));
    const restored = new BriefConnection();
    await restored.restore(persisted);
    await restored.summarize({ language:'en', messages:[{role:'user',markdown:'Fixture-only turn'}] }, signal);
    assert(!requests[1].content.includes('Fixture-only turn'));
    assert(requests[2].content.includes('Fixture-only turn'));
    const settings = restored.info();
    assert((await restored.check('test', { ...settings, kind:'openai', apiKey:fakeKey,
      proxyUrl:'https://127.0.0.1:' + protectedPort },signal)).ok);
    assert.deepEqual(requests.map(item=>item.path),['/v1/models','/v1/chat/completions','/v1/chat/completions','/v1/responses']);
    assert.equal(tunnels.length,4);
    reject = true;
    await assert.rejects(restored.check('models', settings, signal), { code:'proxy_unreachable' });
    assert.equal(tunnels.length,5);
    assert.equal(requests.length,4);
    const local = { ...settings, baseUrl:'https://127.0.0.1:'+port+'/v1', apiKey:fakeKey };
    assert.deepEqual((await restored.check('models',local,signal)).models,['fixture']);
    assert.equal(tunnels.length,5);
    console.log('Isolated HTTP and HTTPS proxies OK: discovery, both API formats, saved summary route, failed tunnel, loopback bypass.');
  } finally {
    for (const socket of sockets) socket.destroy();
    for (const server of [model,proxy,secure]) { server.closeAllConnections(); server.close(); }
  }
}
