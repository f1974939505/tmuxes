// Linux / WSL: real tmux and the installed observer protocol, isolated home,
// simulated Claude records, a loopback-only fake model and no real credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';

if (process.platform !== 'linux') throw Error('Run in Linux or WSL');
const root = mkdtempSync(join(tmpdir(), 'tmuxes-brief-'));
for (const key of ['TMUX', 'TMUX_PANE', 'OPENAI_API_KEY', 'TMUXES_HOSTS','TMUXES_BRIEFING_API_KEY',
  'TMUXES_BRIEFING_BASE_URL','TMUXES_BRIEFING_MODEL']) delete process.env[key];
Object.assign(process.env, { HOME: root, TMUX_TMPDIR: root, TMUXES_BRIEFING_DIR: join(root,'data'),
  TMUXES_LOG_DIR: root, LC_ALL: 'C.UTF-8', PATH: root + ':/usr/bin:/bin' });
writeFileSync(join(root, 'ssh'), '#!/bin/sh\ntouch "$HOME/ssh-attempt"\nexit 1\n', { mode: 0o700 });
const runtime = join(root, '.local/share/tmuxes/observer');
cpSync(new URL('../server/dist/agentRuntime/', import.meta.url), runtime, { recursive: true });
mkdirSync(join(root, '.cache/tmuxes/observations'), { recursive: true });
const tmux = (...args) => execFileSync('tmux', args, { cwd: root, encoding: 'utf8' }).trim();
const sent = [];
const mock = express();
mock.use(express.json());
mock.get('/v1/models', (_req,res) => res.json({ data:[{id:'fixture'}] }));
mock.post('/v1/chat/completions', (req, res) => {
  assert(!req.get('authorization'));
  assert.equal(req.body.model, 'fixture');
  assert.equal(req.body.reasoning_effort, 'medium');
  assert(!req.body.tools);
  const prompt = JSON.parse(req.body.messages[1].content);
  sent.push(prompt);
  const next = JSON.stringify(prompt.messages).includes('SECOND');
  res.json({ usage:{prompt_tokens:1000, prompt_tokens_details:{cached_tokens:200}, completion_tokens:100},
    choices: [{ finish_reason: 'stop', message: { role: 'assistant',
      content: JSON.stringify({ progress:next ? '精度达标' : '仍待核对' }) } }] });
});
async function listen(app) {
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}
const model = await listen(mock);
let http, service;
try {
  const { briefingRouter, briefing } = await import('../server/dist/briefing/router.js');
  service = briefing;
  const app = express();
  app.use(express.json()); app.use('/api/briefing', briefingRouter(service));
  http = await listen(app);
  const route = http.url + '/api/briefing';
  const put = (path, body) => fetch(route + path, { method: 'PUT', headers: { 'Content-Type':'application/json' }, body: JSON.stringify(body) });
  tmux('new-session', '-d', '-s', 'lab', 'exec cat');
  tmux('new-window', '-d', '-t', 'lab:', 'exec cat');
  tmux('new-session', '-d', '-s', 'plain', 'exec cat');
  tmux('new-session', '-d', '-s', 'partner', 'exec cat');
  mkdirSync(join(root,'.config/tmuxes'),{recursive:true});
  writeFileSync(join(root,'.config/tmuxes/folders.json'),JSON.stringify({
    folders:[{id:'fixture-folder',name:'验证项目',parentId:null}], assign:{lab:'fixture-folder',partner:'fixture-folder'},
  }));
  const layout = () => tmux('list-panes', '-s', '-t', 'lab', '-F', '#{pane_id}|#{window_active}');
  const before = layout();
  const { invalidateSessionSnapshot, listSessionSnapshot } = await import('../server/dist/tmux/sessions.js');
  await service.refresh();
  assert.equal((await listSessionSnapshot({id:'local',kind:'local',label:'Local'})).sessions.length,3);
  assert.equal(service.board().tasks.length,0);
  invalidateSessionSnapshot('local');
  const transcript = join(root, 'fake.jsonl');
  const fixture = value => JSON.stringify({ sessionId: 'mock', type: 'assistant',
    message: { role: 'assistant', content: value } }) + '\n';
  writeFileSync(transcript, fixture('PRIVATE FIRST') + JSON.stringify({ type: 'tool', text: 'NEVER_PASS' }) + '\n');
  execFileSync('python3', ['-B', '-c', [
    'import native,sys,time,json',
    'line=native.command(["tmux","list-panes","-s","-t","lab","-F","#{pane_id}|#{socket_path}|#{pane_pid}|#{window_active}"])',
    'pane,sock,pid,_=next(row.split("|") for row in line.splitlines() if row.endswith("|0"))',
    'key=native.key_for("claude","mock","isolated")',
    'r={"kind":"claude","key":key,"id":"mock","since":1,"updated":time.time(),"state":{"running":True},',
    '   "binding":{"socket":sock,"pane":pane,"pid":int(pid),"stamp":native.process(pid)[1]},',
    '   "reading":{"transcript":sys.argv[1]}}',
    '(native.STORE/(key+".json")).write_text(json.dumps(r))',
  ].join('\n'), transcript], { cwd: runtime });
  const partner = join(root,'partner.jsonl');
  writeFileSync(partner,fixture('PRIVATE PARTNER'));
  execFileSync('python3',['-B','-c',[
    'import native,sys,time,json',
    'pane,sock,pid=native.command(["tmux","display-message","-p","-t","=partner:", "#{pane_id}|#{socket_path}|#{pane_pid}"]).split("|")',
    'key=native.key_for("claude","mock","partner")',
    'r={"kind":"claude","key":key,"id":"mock","since":1,"updated":time.time(),"state":{"complete_at":1},',
    '   "binding":{"socket":sock,"pane":pane,"pid":int(pid),"stamp":native.process(pid)[1]},',
    '   "reading":{"transcript":sys.argv[1]}}',
    '(native.STORE/(key+".json")).write_text(json.dumps(r))',
  ].join('\n'),partner],{cwd:runtime});
  await service.refresh();
  const original = await fetch(route);
  assert.equal(original.status, 200);
  const first = await original.json();
  const task = first.tasks.find(t => t.projectName === '验证项目');
  assert.equal(first.tasks.length, 1);
  assert.equal(task.members.length, 2);
  assert.equal(task.members.find(m=>m.session==='lab').activePane, false);
  assert.equal(task.state,'running');
  assert.equal(task.status, 'off');
  assert.equal(sent.length, 0);
  assert.equal((await fetch(route, {headers:{'If-None-Match': original.headers.get('ETag')}})).status, 304);
  assert.equal((await fetch(route, {headers:{ Origin: 'https://external.invalid' }})).status, 403);
  const manage = async (action,reviewId) => {
    const response = await put('/task',{id:task.id,action,reviewId});
    assert.equal(response.status,200);
    return (await response.json()).tasks.find(t=>t.id===task.id);
  };
  assert.equal(task.reviewPending,false);
  assert.equal((await manage('focus')).focused,true);
  assert.equal(sent.length,0);
  const provider = { revision:first.provider.revision, baseUrl:model.url+'/v1', kind:'compatible', model:'' };
  const probe = async action => (await fetch(route + '/provider/' + action, { method:'POST',
    headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(provider) })).json();
  const { models } = await probe('models');
  assert.deepEqual(models, ['fixture']);
  provider.model = models[0];
  provider.rates = {input:2,cached:0.5,output:3};
  assert.equal((await probe('test')).ok, true);
  assert.equal(sent.length, 1);
  assert(!JSON.stringify(sent).includes('PRIVATE'));
  sent.length = 0;
  assert.equal(service.board().provider.configured, false);
  const note = '验证独立复算是否一致';
  assert.equal((await put('/note',{id:task.id,note})).status,200);
  const settings = { ...first.settings, provider, enabled: true, targetIds: ['local'] };
  assert.equal((await put('/settings', settings)).status, 200);
  const check = async n => {
    for (let i=0; i<100; i++) {
      if (service.board().tasks.find(t => t.id === task.id)?.history.length === n) return;
      await sleep(50);
    }
    throw Error('Missing digest #' + n + ': ' + service.board().tasks.find(t => t.id === task.id)?.status);
  };
  const updateState = async state => {
    execFileSync('python3', ['-B', '-c', [
      'import native,time,json,sys',
      'p=native.STORE/(native.key_for("claude","mock","isolated")+".json")',
      'r=json.loads(p.read_text());r.update(state=json.loads(sys.argv[1]),updated=time.time());p.write_text(json.dumps(r))',
    ].join('\n'), JSON.stringify(state)], { cwd: runtime });
    invalidateSessionSnapshot('local');
    await service.refresh();
  };
  await updateState({running:true});
  await updateState({requests:['permission']});
  assert.equal(service.board().tasks[0].reason,'decision');
  assert.equal(sent.length,0);
  await updateState({tasks:['child:worker']});
  await check(1);
  assert.equal(sent.length, 1);
  assert(!JSON.stringify(sent).includes('NEVER_PASS'));
  assert.equal(sent[0].note,note);
  assert.equal(new Set(sent[0].messages.map(m=>m.source)).size,2);
  assert(JSON.stringify(sent).includes('PRIVATE PARTNER'));
  assert(JSON.stringify(sent).includes('PRIVATE FIRST'));
  assert.equal((await put('/pin', { id: task.id, pinned: true })).status, 200);
  appendFileSync(transcript, fixture('PRIVATE SECOND'));
  await updateState({tasks:['child:worker','child:more']});
  assert.equal(sent.length,1);
  await updateState({complete_at:1});
  await check(2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].previous.progress, '仍待核对');
  assert.equal(sent[1].messages.length, 1);
  const result = await (await fetch(route)).json();
  const finalTask = result.tasks.find(t => t.id === task.id);
  assert.equal(finalTask.history[0].digest.progress, '精度达标');
  assert.equal(finalTask.pinned, true);
  assert.equal(finalTask.history[0].charge.cost,0.002);
  assert.equal(result.billing.calls,3);
  assert.equal(result.billing.total,0.006);
  const reset = await (await fetch(route+'/billing/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json();
  assert.equal(reset.billing.total,0);
  assert.equal(reset.usage.today,2);
  assert.equal(reset.tasks.find(t=>t.id===task.id).note,note);
  assert.equal(reset.tasks.find(t=>t.id===task.id).history.length,2);
  assert.equal(finalTask.reason, 'done');
  assert.equal(finalTask.reviewPending,true);
  assert.equal(finalTask.phase,'active');
  assert.equal(finalTask.focused,true);
  const completed = await manage('complete', finalTask.reviewId);
  assert.equal(completed.phase,'done');
  assert(!completed.focused && !completed.reviewPending);
  assert.equal((await put('/task',{id:task.id,action:'continue',reviewId:finalTask.reviewId})).status,409);
  const reopened = await manage('reopen');
  assert.equal(reopened.phase,'active');
  assert.equal(reopened.reviewPending,false);
  assert.equal((await manage('pause')).phase,'paused');
  assert.equal((await manage('resume')).phase,'active');
  invalidateSessionSnapshot('local');
  await service.refresh();
  assert.equal(service.board().tasks[0].reviewPending,false);
  assert.equal(sent.length,2);
  assert(!JSON.stringify(result).includes('PRIVATE'));
  assert(!readFileSync(join(root, 'data/briefing.json'),'utf8').includes('PRIVATE'));
  assert.equal(layout(), before);
  assert.throws(() => readFileSync(join(root,'ssh-attempt')), {code:'ENOENT'});
  console.log('Real tmux OK: two sessions in one project, inactive pane, two incremental summaries, billing reset, verified completion, review, reopen, pause, history, opt-in, HTTP, no pane changes, no SSH.');
} finally {
  service?.stop();
  http?.server.close(); model.server.close();
  try { tmux('kill-server'); } catch { /* private server already gone */ }
  rmSync(root, { recursive:true, force:true });
}
