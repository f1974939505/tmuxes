// Optional browser regression test. Build the client first, then provide
// playwright-core and a Chromium executable via TMUXES_TEST_BROWSER.
// The fixture never opens an SSH connection or reads the real clipboard.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright-core';

const names = ['A', '项目 notes (C++)', 'B', 'unsupported;name', 'dedicated'];
const app = express();
app.use(express.static(fileURLToPath(new URL('../client/dist/', import.meta.url))));
app.get('/api/targets', (_, res) => res.json({ targets: [{ id: 'fixture', kind: 'ssh', label: 'test' }] }));
app.get('/api/targets/fixture/sessions', (_, res) => res.json({
  sessions: names.map((name, i) => ({ name, identity: '77:$' + i, windows: 1, canSwitch: true })),
}));
app.get('/api/targets/fixture/folders', (_, res) => res.json({ folders: [], assign: {} }));
app.get('/api/targets/fixture/sessions/:name/files', (_, res) => res.json({ cwd: '/', path: '/', entries: [] }));
let connects = 0;
app.post('/api/targets/fixture/connect', (_, res) => { connects++; res.json({ ok: true }); });
const server = createServer(app);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.TMUXES_TEST_BROWSER, headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const opened = [], switched = [], input = [], errors = [];
  const signals = [];
  let currentSocket, ticket;
  const resumed = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      readText: () => new Promise((resolve, reject) => { window.clip = { resolve, reject }; }),
    } });
  });
  await page.routeWebSocket('**/ws?*', socket => {
    currentSocket = socket;
    const query = new URL(socket.url()).searchParams;
    let current = query.get('session');
    const view = query.get('view');
    opened.push({ view, session: current });
    const send = data => socket.send(JSON.stringify(data));
    const ready = seq => {
      ticket = crypto.randomUUID();
      send({ type:'ready', target:'fixture', session:current, seq, identity:'77:$' + names.indexOf(current), displayTicket:ticket });
    };
    socket.onMessage(frame => {
      if (typeof frame !== 'string') {
        input.push([current, frame.toString()]);
        send({ type: 'inputAck', bytes: frame.length });
        return;
      }
      const msg = JSON.parse(frame);
      if (['visibility','parsed','restored'].includes(msg.type)) signals.push(msg);
      if (msg.type !== 'switch') return;
      switched.push({ view, session: msg.session });
      if (msg.session === 'dedicated') {
        send({ type: 'switchFailed', seq: msg.seq, reason: 'dedicated', message: 'fixture' });
      } else {
        current = msg.session;
        ready(msg.seq);
      }
    });
    send({ type: 'restore', cols: 100, rows: 30, data: '' });
    ready(0);
  });
  await page.routeWebSocket('**/ws/resume?*', socket => {
    currentSocket = socket;
    const query = new URL(socket.url()).searchParams;
    let first = true;
    socket.onMessage(frame => {
      if (first) {
        first = false;
        resumed.push({valid:frame===ticket && !socket.url().includes(ticket), session:query.get('session'),
          identity: query.get('identity'), view:query.get('view')});
        if (resumed.length > 1) { void socket.close({code:4004,reason:'stale'}); return; }
        ticket = crypto.randomUUID();
        socket.send(JSON.stringify({type:'restore', cols:96, rows:26, data:'resume-ok'}));
        socket.send(JSON.stringify({type:'ready', target:'fixture', session:'A', identity:'77:$0', displayTicket:ticket}));
      } else if (typeof frame !== 'string') {
        input.push([query.get('session'), frame.toString()]);
        socket.send(JSON.stringify({type:'inputAck',bytes:frame.length}));
      } else signals.push(JSON.parse(frame));
    });
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.locator('#nav-sessions').click();
  await page.locator('.target-head').click();
  const row = name => page.locator('.session-row').filter({ has: page.getByText(name, { exact: true }) });
  const select = async name => {
    await row(name).click();
    await page.locator('.session-row.selected .name').getByText(name, { exact: true }).or(
      page.locator('.session-row.selected .name').filter({ hasText: name })).first().waitFor();
    await page.locator('.agent-toolbar button:enabled').first().waitFor();
  };
  const paste = async () => {
    await page.getByRole('button', { name: '粘贴', exact: true }).click();
    await page.waitForFunction(() => !!window.clip);
  };
  const visible = hidden => page.evaluate(hidden => {
    Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
    document.dispatchEvent(new Event('visibilitychange'));
    if(!hidden) window.dispatchEvent(new Event('focus'));
  },hidden);
  const expectSignal = async predicate => {
    for(let i=0;i<80;i++){
      if(signals.some(predicate)) return;
      await page.waitForTimeout(25);
    }
    assert.fail('missing browser signal: '+JSON.stringify(signals));
  };
  const pauseAndReturn = async () => {
    const n = opened.length, logins = connects;
    signals.length = 0;
    await visible(true);
    await expectSignal(m=>m.type==='visibility' && m.hidden);
    await visible(false);
    await expectSignal(m=>m.type==='visibility' && !m.hidden);
    currentSocket.send(JSON.stringify({type:'restore',cols:80,rows:25,data:'\x1bcresumed',acknowledge:true}));
    await expectSignal(m=>m.type==='restored');
    currentSocket.send(Buffer.alloc(65536,32));
    await expectSignal(m=>m.type==='parsed' && m.bytes>=65536);
    assert.equal(signals.filter(m=>m.type==='visibility').length,2);
    assert.equal(opened.length,n);
    assert.equal(connects,logins);
  };
  const finish = async (value, denied = false) => page.evaluate(({ value, denied }) => {
    if (denied) window.clip.reject(new Error('denied'));
    else window.clip.resolve(value);
    delete window.clip;
  }, { value, denied });

  await select('A');
  await pauseAndReturn();
  await paste();
  await select('B');
  await finish('stale-A');
  await paste();
  await select('A');
  await select('B');
  await finish('stale-B');
  await paste();
  await select(names[1]);
  await finish('', true);
  assert.equal(await page.locator('.terminal-paste').count(), 0);
  assert.equal(await row(names[3]).getAttribute('aria-disabled'), 'true');
  await select('A');
  await paste();
  await finish('current');
  await row('dedicated').click();
  await page.locator('.status-banner.error button').waitFor();
  assert.deepEqual(input, [['A', 'current']]);
  assert.equal(opened.length, 1);
  assert.equal(connects, 0);
  await page.locator('.status-banner.error button').click();
  await page.locator('.agent-toolbar button:enabled').first().waitFor();
  await pauseAndReturn();
  await select('B');
  await select('A');
  assert.equal(connects, 1);
  assert.deepEqual(opened.map(x => x.session), ['A', 'dedicated', 'B']);
  assert(opened[0].view && opened[0].view === opened[2].view);
  assert.equal(opened[1].view, null);
  assert(switched.every(x => x.view === opened[0].view));
  const backgroundClose = async () => {
    signals.length = 0;
    const count = resumed.length;
    await visible(true);
    await expectSignal(m => m.type==='visibility' && m.hidden);
    await currentSocket.close({code:1000,reason:'fixture'});
    await page.waitForTimeout(80);
    assert.equal(resumed.length, count);
    await visible(false);
  };
  await backgroundClose();
  await expectSignal(m => m.type==='visibility' && !m.hidden);
  await page.locator('.agent-toolbar button:enabled').first().waitFor();
  await paste();
  await finish('post-resume');
  await page.waitForTimeout(100);
  assert.deepEqual(input, [['A','current'], ['A','post-resume']]);
  await backgroundClose();
  await page.locator('.status-banner').filter({hasText:'原终端已失效'}).waitFor();
  await visible(true); await visible(false);
  await page.waitForTimeout(100);
  assert.deepEqual(resumed, Array(2).fill({valid:true,session:'A',identity:'77:$0',view:opened[0].view}));
  assert.equal(opened.length,3);
  assert.equal(connects,1);
  assert.deepEqual(errors, []);
  console.log('PASS: hidden/visible flow on shared and dedicated sockets, one-shot display recovery and refusal without logins, delayed paste, fallback and view reuse');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
