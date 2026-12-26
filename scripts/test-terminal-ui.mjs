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
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      readText: () => new Promise((resolve, reject) => { window.clip = { resolve, reject }; }),
    } });
  });
  await page.routeWebSocket('**/ws?*', socket => {
    const query = new URL(socket.url()).searchParams;
    let current = query.get('session');
    const view = query.get('view');
    opened.push({ view, session: current });
    const send = data => socket.send(JSON.stringify(data));
    const ready = seq => send({ type: 'ready', target: 'fixture', session: current, seq });
    socket.onMessage(frame => {
      if (typeof frame !== 'string') {
        input.push([current, frame.toString()]);
        send({ type: 'inputAck', bytes: frame.length });
        return;
      }
      const msg = JSON.parse(frame);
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
  const finish = async (value, denied = false) => page.evaluate(({ value, denied }) => {
    if (denied) window.clip.reject(new Error('denied'));
    else window.clip.resolve(value);
    delete window.clip;
  }, { value, denied });

  await select('A');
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
  await select('B');
  await select('A');
  assert.equal(connects, 1);
  assert.deepEqual(opened.map(x => x.session), ['A', 'dedicated', 'B']);
  assert(opened[0].view && opened[0].view === opened[2].view);
  assert.equal(opened[1].view, null);
  assert(switched.every(x => x.view === opened[0].view));
  assert.deepEqual(errors, []);
  console.log('PASS: delayed paste, round trip, denied clipboard, special names, manual fallback and view reuse');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
