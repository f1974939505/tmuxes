// Linux/WSL integration. Real tmux, PTYs, HTTP and WebSockets. No network SSH.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import express from 'express';
import WebSocket from 'ws';
import headless from '@xterm/headless';
import unicode from '@xterm/addon-unicode11';
import { setTimeout as delay } from 'node:timers/promises';

if (process.platform !== 'linux') throw Error('Run inside Linux or WSL');
const root = mkdtempSync(join(tmpdir(), 'tmuxes-views-'));
delete process.env.TMUX; delete process.env.TMUX_PANE; delete process.env.TMUXES_TERMINAL_MODE;
Object.assign(process.env, { HOME: root, TMUX_TMPDIR: root, TMUXES_LOG_DIR: root,
  TMUXES_HOSTS: 'fixture', PATH: root + ':/usr/bin:/bin', LC_ALL: 'C.UTF-8' });
writeFileSync(join(root, 'ssh'), [
  '#!/bin/sh', 'set -eu', 'kind=$1', 'while [ "$1" != fixture ]; do shift; done', 'shift',
  'echo "$kind" >> "$HOME/launches"', 'exec /bin/sh -c "$*"',
].join('\n'), { mode: 0o700 });
assert.equal(spawnSync('sh', ['-c', 'command -v ssh'], { encoding: 'utf8' }).stdout.trim(), join(root, 'ssh'));
const { apiRouter } = await import('../server/dist/rest/router.js');
const { attachWebSocket } = await import('../server/dist/ws/wsServer.js');
const { registry, disposeAll } = await import('../server/dist/ws/terminalSession.js');
const { disposeSshTargets } = await import('../server/dist/sshManagement.js');
const app = express();
app.use(express.json({ limit: '5mb' })); app.use('/api', apiRouter);
const server = createServer(app);
attachWebSocket(server);
const tmux = (...args) => {
  const r = spawnSync('tmux', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
};
const sockets = [];
async function until(predicate, what) {
  for (let i = 0; i < 500; i++) { if (predicate()) return; await delay(10); }
  throw Error('Timed out: ' + what);
}
try {
  for (let n = 0; n < 20; n++) {
    tmux('new-session', '-d', '-s', String(n), 'printf "\\033[4' + (n % 6 + 1) +
      'mSCREEN-' + n + '-中文\\033[0m\\n"; exec cat');
  }
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const addr = '127.0.0.1:' + server.address().port;
  const api = 'http://' + addr + '/api/targets/env-fixture';
  const connect = await fetch(api + '/connect', { method: 'POST' });
  assert.equal(connect.status, 200);
  const sessions = (await (await fetch(api + '/sessions')).json()).sessions;
  assert.equal(sessions.length, 20);
  assert(sessions.every(s => s.canSwitch && s.identity));
  function view(name) {
    const id = randomUUID();
    const ws = new WebSocket('ws://' + addr + '/ws?target=env-fixture&view=' + id + '&session=' + encodeURIComponent(name) + '&cols=201&rows=47');
    const screen = new headless.Terminal({ cols: 201, rows: 47, allowProposedApi: true });
    screen.loadAddon(new unicode.Unicode11Addon()); screen.unicode.activeVersion = '11';
    const state = { ws, screen, ready: null, failed: null, id, text: () => screen.buffer.active.getLine(0)?.translateToString(true) };
    sockets.push(state);
    ws.on('message', (data, binary) => {
      if (binary) {
        screen.write(data, () => {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'parsed', bytes: data.length }));
        }); return;
      }
      const m = JSON.parse(String(data));
      if (m.type === 'restore' || m.type === 'geometry') {
        screen.write('', () => screen.resize(m.cols, m.rows));
        if (m.data) screen.write(m.data);
      }
      if (m.type === 'ready') state.ready = m;
      if (m.type === 'switchFailed') { state.failed = m; console.log('switch refused', m.seq, m.message); }
    });
    return state;
  }
  const v = view('0');
  await until(() => v.ready && v.text()?.includes('SCREEN-0-'), 'initial snapshot');
  const firstPid = v.ready.clientPid;
  // Browser-equivalent file and Git calls over the same fake transport.
  for (const target of ['local', 'env-fixture']) {
    const url = 'http://' + addr + '/api/targets/' + target;
    const file = join(root, 'data-' + target + '.md');
    writeFileSync(file, 'test\n中文');
    const query = new URLSearchParams({ session: '0', path: file });
    const opened = await fetch(url + '/file?' + query);
    assert.equal(opened.status, 200, await opened.clone().text());
    const first = opened.headers.get('etag');
    let rev = first;
    for (const content of ['中文 a\n', 'next test', '']) {
      const response = await fetch(url + '/file', { method: 'PUT', headers: {
        'If-Match': rev, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: '0', path: file, content }) });
      assert.equal(response.status, 200, await response.clone().text());
      rev = (await response.json()).version;
      assert.notEqual(rev, first);
      assert.equal(readFileSync(file, 'utf8'), content);
    }
    const conflict = await fetch(url + '/file', { method: 'PUT', headers: {
      'If-Match': first, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: '0', path: file, content: 'stale' }) });
    assert.equal(conflict.status, 412);
    assert.equal(readFileSync(file, 'utf8'), '');
    const data = Buffer.alloc(1024 * 1024 + 7);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    writeFileSync(file, data);
    const partial = await fetch(url + '/file/content?' + query + '&download=1', { headers: { Range: 'bytes=1842-734875' } });
    assert.equal(partial.status, 206);
    assert(Buffer.from(await partial.arrayBuffer()).equals(data.subarray(1842, 734876)));
  }
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout;
  };
  git('init', '-q', '-b', 'main');
  const name = '测试 -> code.txt';
  writeFileSync(join(root, name), 'base\n');
  git('add', '--', name);
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  writeFileSync(join(root, name), 'staged\n'); git('add', '--', name);
  writeFileSync(join(root, name), 'worktree\n');
  const gitUrl = api + '/sessions/0/git';
  const gitState = await (await fetch(gitUrl)).json();
  assert.equal(gitState.branch, 'main', JSON.stringify(gitState).slice(0, 120));
  assert(gitState.files.some(f => f.path === name && f.staged && f.unstaged));
  for (const staged of [true, false]) {
    const diff = await (await fetch(gitUrl + '/diff?' + new URLSearchParams({ path: name, staged }))).json();
    assert(diff.diff.includes(staged ? '+staged' : '+worktree'));
    assert(!diff.diff.includes(staged ? '+worktree' : '-base'));
  }
  const staleRepo = await fetch(gitUrl + '/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch: 'main', expected: { root: root + '/other', branch: 'main' } }) });
  assert.equal(staleRepo.status, 409);
  console.log('file versions, atomic saves, stale writes, multi-block ranges and staged/unstaged Git output passed');
  const count = Number(process.argv[2] || 1000);
  const begin = Date.now();
  for (let i = 1; i <= count; i++) {
    const name = String(i % 20);
    if (i % 7 === 0) v.ws.send(JSON.stringify({ type: 'resize', cols: i % 2 ? 112 : 201, rows: 47, claim: true }));
    v.ws.send(JSON.stringify({ type: 'switch', session: name, seq: i, identity: sessions.find(x => x.name === name).identity }));
    await until(() => v.ready?.seq === i && v.text()?.includes('SCREEN-' + name + '-中文'), 'switch ' + i);
    assert.equal(v.ready.clientPid, firstPid);
    assert.equal(v.screen.buffer.active.getLine(0).getCell(0).getBgColor(), i % 20 % 6 + 1);
    assert(v.screen.buffer.active.getLine(6).getCell(1).isBgDefault());
  }
  assert.equal(registry.size, 1);
  assert.equal(tmux('list-clients').split('\n').length, 1);
  const launches = () => readFileSync(join(root, 'launches'), 'utf8').trim().split('\n');
  assert.deepEqual(launches(), ['-T', '-tt']);
  console.log(count, 'switches', Date.now() - begin, 'ms, one PTY, one simulated management and one interactive channel');
  const spaced = '实验 notes (C++)';
  tmux('new-session', '-d', '-s', spaced, 'printf "SPECIAL-NAME\\n"; exec cat');
  v.ws.send(JSON.stringify({ type: 'switch', session: 'bad:name', seq: 9998 }));
  await until(() => v.failed?.seq === 9998, 'invalid name acknowledgement');
  assert.equal(v.failed.reason, 'invalid');
  v.ws.send(JSON.stringify({ type: 'switch', session: spaced, seq: 9999 }));
  await until(() => v.ready?.seq === 9999 && v.text()?.includes('SPECIAL-NAME'), 'switch after rejection');
  assert.equal(v.ready.clientPid, firstPid);
  assert.equal((await fetch(api + '/sessions/' + encodeURIComponent(spaced) + '/cwd')).status, 200);
  assert.deepEqual(launches(), ['-T', '-tt']);
  const other = view('3'); await until(() => other.ready, 'other ready');
  assert.notEqual(other.ready.clientPid, firstPid);
  for (const [seq, session] of [[10001, '11'], [10002, '18'], [10003, '7']]) {
    v.ws.send(JSON.stringify({ type: 'switch', session, seq }));
  }
  await until(() => v.ready?.seq === 10003 && v.text()?.includes('SCREEN-7-'), 'rapid switch');
  v.ws.send(Buffer.from('unique-input\r'));
  await until(() => tmux('capture-pane', '-p', '-t', '=7:').includes('unique-input'), 'keyboard routing');
  assert(!tmux('capture-pane', '-p', '-t', '=3:').includes('unique-input'));
  assert(other.text().includes('SCREEN-3-'));
  // An external switch (e.g. prefix+s) must follow the verified client only.
  v.ws.on('message', (buf, binary) => {
    if (!binary && JSON.parse(String(buf)).type === 'moved') v.moved = JSON.parse(String(buf)).session;
  });
  const tty = tmux('list-clients', '-F', '#{client_pid}|#{client_tty}').split('\n')
    .find(line => line.startsWith(firstPid + '|')).split('|')[1];
  tmux('switch-client', '-c', tty, '-t', '=5');
  const { invalidateSessionSnapshot } = await import('../server/dist/tmux/sessions.js');
  invalidateSessionSnapshot('env-fixture');
  await fetch(api + '/sessions');
  await until(() => v.moved === '5', 'external client switch');
  tmux('set-option', '-t', '5', 'destroy-unattached', 'on');
  v.ws.send(JSON.stringify({ type: 'switch', session: '11', seq: 10004 }));
  await until(() => v.failed?.seq === 10004, 'protected session');
  assert.equal(v.failed.reason, 'dedicated');
  tmux('set-option', '-t', '5', 'destroy-unattached', 'off');
  v.ws.send(JSON.stringify({ type: 'switch', session: '11', identity: '123:$9999', seq: 10005 }));
  await until(() => v.failed?.seq === 10005, 'wrong identity');
  assert.equal(v.failed.reason, 'changed');
  assert.equal(launches().length, 3);
  const closed = once(other.ws, 'close');
  other.ws.close();
  await closed;
  await delay(80);
  const restored = view('12');
  await until(() => restored.ready && restored.text()?.includes('SCREEN-12-'), 'parked PTY reuse');
  assert.equal(restored.ready.clientPid, other.ready.clientPid);
  assert.equal(launches().length, 3);
  tmux('detach-client', '-t', tty);
  await until(() => v.ws.readyState === WebSocket.CLOSED, 'terminal exit');
  await delay(150);
  assert.equal(launches().length, 3);
  assert.equal(restored.ws.readyState, WebSocket.OPEN);
  console.log('multi-view, input isolation, protected session and stale identity passed');
} finally {
  for (const { ws, screen } of sockets) { ws.terminate(); screen.dispose(); }
  disposeAll(); disposeSshTargets(); server.closeAllConnections(); server.close();
  spawnSync('tmux', ['kill-server'], { cwd: root });
  await delay(150);
  rmSync(root, { recursive: true, force: true });
}
