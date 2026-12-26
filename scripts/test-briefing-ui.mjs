// Optional, local-only browser fixture. Requires a client build, playwright-core
// and a Chromium executable in TMUXES_TEST_BROWSER. All contents are synthetic.
import { chromium } from 'playwright-core';
import express from 'express';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const targets = [
  { id: 'local', kind: 'winlocal', label: 'Windows', status: 'online' },
  { id: 'study', kind: 'wsl', label: 'Ubuntu', status: 'online' },
  { id: 'cluster', kind: 'ssh', label: 'compute', status: 'online' },
  { id: 'away', kind: 'ssh', label: 'archive', status: 'offline' },
];
const now = Date.now();
const entries = [];
const task = (id, projectName, session, note, progress, state, reason, targetId, agentKind) => {
  const status = progress ? 'ready' : 'unsupported';
  const updated = now - Number(id) * 60_000;
  const member = { id:'pane-' + id, targetId, identity:'77:$' + id, canSwitch:true, session, state, reason, agentKind,
    pane:'%' + id, activePane: id !== '4', window:'0', status, updated };
  const members = id === '1' ? [member, { ...member, id:'pane-6', pane:'%6', identity:'77:$6',
    session:'reference', agentKind:'codex', state:'idle', reason:'done' }] : [member];
  const charge = { id:'call-' + id, model:'gpt-6.3-astra', at:updated, kind:'summary', projectName,
    basis:'official', input:1000, cached:400, output:200, cost:0.01296 };
  if (progress) entries.push(charge);
  return { id, targetId, projectName, projectKind:id === '5' ? 'session':'folder', state, reason, status, updated,
    phase:'active', focused:false, reviewPending:reason==='done', reviewId:reason==='done'?'turn-1':undefined,
    members, note, pinned:false, history:progress ? [
      { at:updated, digest:{ progress }, charge },
      { at:now - 3_700_000, digest:{ progress:'已准备基准数据' } },
    ] : [] };
};
const board = {
  targets, provider: { kind:'openai', configured:false, model:'gpt-6.3-astra', baseUrl:'https://api.openai.com/v1',
    hasKey:false, keyStorage:'none', revision:'initial' },
  settings: { enabled:false, targetIds:['study','cluster'],language:'zh',dailyLimit:60,monthlyLimit:1000 },
  tasks: [
    task('1','实验设计','parameters','确定下一轮实验参数','两种配置均通过验证，需决定优先精度还是速度。','waiting','decision','study','claude'),
    task('2','数值模拟','simulation','比较两种求解方法','初步结果一致，正在检查收敛趋势。','running',undefined,'cluster','codex'),
    task('3','报告插图','plots','整理可视化报告','图表已通过回归检查。','idle','done','study','claude'),
    task('4','性能基准','benchmark','追踪长任务','首批作业正在排队。','background',undefined,'cluster','codex'),
    task('5','console','console','','','unknown',undefined,'local'),
  ], usage: { today: 5, month: 8 }, storageError:false,
  billing: { total:0.05184, calls:entries.length, unknown:0, entries },
};
const app = express();
const fakeKey = 'fixture-key-for-local-ui-only';
const probes = [], saves = [];
let delayedModels;
app.use(express.json());
app.use(express.static(fileURLToPath(new URL('../client/dist/', import.meta.url))));
app.get('/api/targets', (_,res)=>res.json({ targets }));
let signal = { agentState:'running', agentNonce:'baseline' };
app.get('/api/targets/study/sessions', (_,res)=>res.json({
  sessions:[{ name:'plots', identity:'77:$3', agentKind:'claude', windows:1, canSwitch:true, ...signal }],
}));
app.get('/api/targets/study/folders', (_,res)=>res.json({folders:[],assign:{}}));
app.get('/api/targets/study/sessions/:session/files', (_,res)=>res.json({
  cwd:'/lab/experiment', path:'/lab/experiment', entries:[
    {name:'data',type:'dir'}, {name:'convergence.pdf',type:'file'}, {name:'report.md',type:'file'},
  ],
}));
app.get('/api/briefing', (_,res)=>res.json(board));
app.put('/api/briefing/task', (req,res)=>{
  const {id,action,reviewId}=req.body;
  const item=board.tasks.find(t=>t.id===id);
  if (!item) return res.sendStatus(404);
  if ((action==='continue'||action==='complete') && item.reviewId!==reviewId) return res.sendStatus(409);
  if (action==='focus' && board.tasks.filter(t=>t.focused).length>=3) return res.sendStatus(409);
  if (action==='focus'||action==='unfocus') item.focused=action==='focus';
  else {
    item.phase=action==='pause'?'paused':action==='complete'?'done':'active';
    if(item.phase!=='active') item.focused=false;
    if(action==='complete'||action==='continue') { item.reviewPending=false; delete item.reviewId; }
  }
  res.json(board);
});
app.put('/api/briefing/pin', (req,res)=>{
  board.tasks.find(t=>t.id===req.body.id).pinned=req.body.pinned; res.json(board);
});
app.put('/api/briefing/note', (req,res)=>{
  const item = board.tasks.find(t=>t.id === req.body.id);
  if (!item || req.body.expectedNote !== item.note) return res.sendStatus(409);
  item.note = req.body.note;
  res.json(board);
});
app.post('/api/briefing/billing/reset', (_,res)=>{
  board.billing = { total:0, calls:0, unknown:0, entries:[], resetAt:Date.now() };
  res.json(board);
});
app.post('/api/briefing/provider/models', (req,res)=>{
  probes.push({ action:'models', draft:req.body });
  if (delayedModels) { delayedModels.resolve(res); return; }
  res.json({ models:['fixture-large', 'fixture-small'] });
});
app.post('/api/briefing/provider/test', (req,res)=>{
  probes.push({ action:'test', draft:req.body });
  if (req.body.model === 'fixture-denied') {
    res.status(401).json({ error:'auth', detail:'raw-upstream-error' });
    return;
  }
  const charge = { id:'test-' + probes.length, kind:'test', model:req.body.model, at:Date.now(),
    input:1000,cached:0,output:100,cost:0.0025,basis:'custom' };
  board.billing.entries.unshift(charge);
  board.billing.total += charge.cost;
  board.billing.calls++;
  res.json({ ok:true, latencyMs:23, charge });
});
app.put('/api/briefing/settings', (req,res)=>{
  const { provider, ...settings } = req.body;
  saves.push(req.body);
  if (provider) {
    const { baseUrl, kind, model, proxyUrl, effort, rates } = provider;
    const hasKey = !provider.clearKey && (!!provider.apiKey ||
      (board.provider.hasKey && board.provider.baseUrl === baseUrl && board.provider.kind === kind));
    board.provider = { baseUrl, kind, model, proxyUrl, effort, rates, hasKey, configured:hasKey && !!model,
      keyStorage:hasKey ? 'system' : 'none', revision:'save-' + saves.length };
  }
  board.settings = settings;
  res.json(board);
});
app.delete('/api/briefing/history', (req,res)=>{
  for(const t of board.tasks) if(!req.body.id||t.id===req.body.id) t.history=[];
  res.json(board);
});
const server = createServer(app);
server.listen(0,'127.0.0.1'); await once(server,'listening');
let browser;
try {
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath:process.env.TMUXES_TEST_BROWSER, headless:true });
  const page = await browser.newPage({ viewport: {width:1460,height:890} });
  const errors=[], attachments=[], switches=[], connects=[], blocked=[];
  // Catch accidental direct calls to an actual provider before they leave the page.
  await page.route('**/*', route=>{
    const url = route.request().url();
    if (new URL(url).origin === base && !url.includes(fakeKey)) return route.continue();
    blocked.push('unexpected request');
    return route.abort();
  });
  page.on('pageerror', e=>errors.push(e.message));
  page.on('request', req=>{ if(req.url().endsWith('/connect')) connects.push(req.url()); });
  await page.routeWebSocket(/\/ws\?/, socket=>{
    const session = new URL(socket.url()).searchParams.get('session');
    attachments.push(session);
    const ready = (session,seq) => socket.send(JSON.stringify({type:'ready',target:'study',session,seq}));
    socket.onMessage(data=>{
      if(typeof data!=='string') return;
      const msg=JSON.parse(data);
      if(msg.type!=='switch') return;
      switches.push(msg.session);
      ready(msg.session,msg.seq);
    });
    const sample='\x1b[32mlab\x1b[0m:~/experiment$ python compare.py\r\n\r\n'
      +'  Configuration     Time       Relative error\r\n'
      +'  A                 3.1 s      0.04%\r\n'
      +'  B                 1.2 s      0.09%\r\n\r\n'
      +'\x1b[32m✓ Both configurations passed.\x1b[0m\r\n'
      +'  Report saved to report.md\r\n\r\n\x1b[32mlab\x1b[0m:~/experiment$ ';
    socket.send(JSON.stringify({type:'restore',cols:100,rows:32,data:sample}));
    ready(session,0);
  });
  page.setDefaultTimeout(5500);
  await page.addInitScript(()=>{
    // No sound leaves this fixture. Observe the application's actual delivery path.
    window.pings=0;
    window.AudioContext=class {
      createOscillator() { return {frequency:{},connect(){},start(){window.pings++;},stop(){}}; }
      createGain() { return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}}; }
    };
  });
  await page.goto(base);
  await page.locator('#brief-workbench').waitFor();
  await page.locator('#brief-suggestions').waitFor();
  const taskLink = id=>page.locator('.nav-task[data-project="'+id+'"]');
  const card = id=>page.locator('.brief-item[data-project="'+id+'"]');
  const focus = page.locator('.sidebar-header .focus-mode-toggle');
  const change = async button => {
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/briefing/task')&&r.status()===200),button.click()]);
    await page.locator('.task-actions button:enabled').first().waitFor({state:'attached'});
  };
  const refreshBoard = async () => {
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/briefing')),
      page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))]);
  };
  // Poll moves a card while typing. Keep the unsaved edit attached only to that project.
  const draft=card(2).locator('.brief-note');
  await draft.fill('尚未保存的任务');
  Object.assign(board.tasks[1],{state:'waiting',reason:'decision'});
  await refreshBoard();
  await page.locator('#brief-attention [data-project="2"]').waitFor();
  assert.equal(await draft.inputValue(),'尚未保存的任务');
  await draft.press('Escape');
  assert.equal(board.tasks[1].note,'比较两种求解方法');
  Object.assign(board.tasks[1],{state:'running',reason:undefined});
  await refreshBoard();
  await page.locator('#brief-suggestions [data-project="2"]').waitFor();
  assert(await focus.isDisabled());
  assert.equal(await page.locator('.nav-task').count(),4);
  await change(card(2).locator('.task-focus-action'));
  await page.locator('#brief-focus [data-focused=true]').waitFor();
  assert(await page.locator('#brief-review .brief-item').isVisible());
  assert(await page.locator('#brief-attention .brief-item').isVisible());
  if(process.env.TMUXES_BRIEF_SCREEN) await page.screenshot({path:'../desk.png'});
  await focus.click();
  await focus.locator('.deferred-count').waitFor();
  assert.equal(await focus.locator('.deferred-count').innerText(),'1');
  assert.equal(await page.locator('.nav-task').count(),2);
  assert(await taskLink(1).isVisible());
  assert(await taskLink(2).isVisible());
  assert(!await card(3).isVisible());
  await page.locator('#nav-sessions').click();
  const head = page.locator('[data-target-label="Ubuntu"] .target-head');
  const poll = async next => {
    if(next) {
      await head.click();
      signal=next;
    }
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/study/sessions')),head.click(),
    ]);
    await response.finished();
    await page.locator('.session-row').first().waitFor();
    await page.locator('.target-head .loading').waitFor({state:'detached'});
  };
  await poll();
  await poll({agentState:'idle',agentNonce:'complete',attentionReason:'done'});
  assert.equal(await page.locator('.attn-badge.done').count(),0);
  assert.equal(await page.evaluate(()=>window.pings),0);
  await poll({agentState:'idle',agentNonce:'failed',attentionReason:'error'});
  await page.locator('.attn-badge.error').waitFor();
  assert.equal(await page.evaluate(()=>window.pings),1);
  const waiting={agentState:'waiting',agentNonce:'ask',attentionReason:'decision'};
  await poll(waiting);
  await poll(waiting);
  await page.locator('.attn-badge.decision').waitFor();
  assert.equal(await page.evaluate(()=>window.pings),2);
  await poll({agentState:'idle',agentNonce:'result',attentionReason:'done'});
  await head.click();
  await page.locator('#nav-tasks').click();
  await page.locator('#brief-review .desk-link').click();
  assert.equal(await page.evaluate(()=>window.pings),2);
  assert(await taskLink(3).isVisible());
  await change(card(3).locator('.task-action-complete'));
  await page.locator('.nav-task[data-project="3"][data-section=done]').waitFor({state:'attached'});
  assert(!await card(3).isVisible());
  await page.locator('#nav-sessions').click();
  await page.locator('.target-head').first().waitFor();
  await page.locator('#nav-tasks').click();
  assert.equal(attachments.length+connects.length,0);
  await page.locator('#nav-all').click();
  await change(card(3).locator('.task-action-reopen'));
  await change(card(3).locator('.task-action-pause'));
  await change(card(3).locator('.task-action-resume'));
  assert.equal(board.tasks[2].phase,'active');
  await change(card(1).locator('.task-focus-action'));
  await change(card(3).locator('.task-focus-action'));
  assert(await card(4).locator('.task-focus-action').isDisabled());
  await change(card(3).locator('.task-focus-action'));
  await change(card(1).locator('.task-focus-action'));
  const row = name=>page.locator('.brief-row').filter({hasText:name});
  const item = name=>page.locator('.brief-item').filter({has:row(name)});
  const group = item('实验设计');
  await row('实验设计').waitFor();
  assert.equal(await page.locator('.brief-row').count(),4);
  assert.equal(await row('console').count(),0);
  assert.equal(await page.locator('.brief-filters [data-tone="other"]').count(),0);
  assert.equal(await row('实验设计').locator('.brief-progress').count(),1);
  assert.match(await row('实验设计').locator('.brief-source').innerText(), /2 个会话/);
  assert.match(await row('实验设计').locator('.brief-cost').innerText(), /0\.01296/);
  const note = group.locator('.brief-note');
  const myTask = '确定能稳定复现实验的最低计算成本。';
  await note.fill('撤销这次修改');
  await note.press('Escape');
  assert.equal(await note.inputValue(),'确定下一轮实验参数');
  await note.fill(myTask);
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/briefing/note') && r.status()===200), note.press('Enter')]);
  assert.equal(board.tasks[0].note,myTask);
  await group.locator('.brief-expand').click();
  await group.locator('.brief-timeline').waitFor();
  assert.equal(await group.locator('.brief-member').count(),2);
  assert.equal(await page.locator('.brief-row').count(),4);
  if(process.env.TMUXES_BRIEF_SCREEN) await page.screenshot({path:process.env.TMUXES_BRIEF_SCREEN});
  await group.locator('.brief-timeline summary').click();
  await group.getByText('已准备基准数据').waitFor();
  const billing = page.locator('#brief-billing');
  const billToggle = billing.locator('summary');
  await billToggle.click();
  assert.match(await billToggle.innerText(),/0\.05184/);
  assert.equal(await billing.locator('.brief-charge').count(),4);
  const firstFee = billing.locator('.brief-charge').first();
  assert.match(await firstFee.innerText(), /gpt-6\.3-astra/);
  assert.match(await firstFee.locator('.brief-cost').innerText(), /0\.01296/);
  page.once('dialog', d=>d.dismiss());
  await page.locator('#brief-reset-billing').click();
  assert.equal(board.billing.calls,4);
  page.once('dialog', d=>d.accept());
  await page.locator('#brief-reset-billing').click();
  await billing.locator('.brief-charge').first().waitFor({state:'detached'});
  assert.equal(board.billing.total,0);
  assert.equal(board.billing.calls,0);
  assert.deepEqual(board.usage,{today:5,month:8});
  assert.equal(board.tasks[0].history.length,2);
  assert.equal(await note.inputValue(),myTask);
  await billToggle.click();
  const pin = row('数值模拟').locator('.brief-pin');
  await pin.click();
  await page.locator('.brief-pin[aria-pressed=true]').waitFor();
  assert.equal(board.tasks[1].pinned,true);
  await row('性能基准').locator('.brief-expand').click();
  assert(await item('性能基准').locator('.brief-open').isDisabled());
  const openSettings = () => page.locator('#brief-settings').click();
  const preset = page.locator('#brief-preset'), protocol = page.locator('#brief-protocol');
  const url = page.locator('#brief-url'), key = page.locator('#brief-key');
  const model = page.locator('#brief-model'), models = page.locator('#brief-models');
  const probe = page.locator('#brief-test'), result = page.locator('#brief-provider-result');
  const enable = page.locator('.brief-form > .brief-toggle input');
  const effort = page.locator('#brief-effort'), customRates = page.locator('#brief-custom-rates');
  const rates = ['input','cached','output'].map(name=>page.locator('#brief-rate-'+name));
  const readRates = async () => Promise.all(rates.map(async field=>Number(await field.inputValue())));
  const chosenRates = { input:2, cached:0.2, output:5 };
  const proxy = page.locator('#brief-proxy-enable'), proxyUrl = page.locator('#brief-proxy-url');
  const localProxy = 'http://127.0.0.1:7897';
  const submit = async () => {
    await page.locator('.brief-form button[type=submit]').click();
    await page.locator('.brief-form').waitFor({state:'detached'});
  };
  const privateKeyStaysPrivate = async () => {
    assert(!JSON.stringify(board).includes(fakeKey));
    assert(!await page.evaluate(secret => JSON.stringify([localStorage,sessionStorage]).includes(secret), fakeKey));
  };

  await openSettings();
  await page.getByText('仅在确认本轮结束或转入后台时更新。', { exact:false }).waitFor();
  assert.equal(await effort.inputValue(),'medium');
  assert(!await customRates.isChecked());
  assert.deepEqual(await readRates(), [8,0.4,40]);
  assert(!await rates[0].isEditable());
  assert.equal(await protocol.inputValue(),'openai');
  assert.equal(await url.inputValue(),'https://api.openai.com/v1');
  assert.equal(await key.getAttribute('type'),'password');
  assert(!await enable.isChecked());
  assert(!await proxy.isChecked());
  assert(await proxyUrl.isDisabled());
  assert.equal(await proxyUrl.inputValue(),localProxy);
  await key.fill(fakeKey);
  await page.locator('#brief-show-key').click();
  assert.equal(await key.getAttribute('type'),'text');
  await page.locator('#brief-show-key').click();
  assert.equal(await key.getAttribute('type'),'password');
  await privateKeyStaysPrivate();

  // Simulate a slow discovery response from a provider we have since left.
  delayedModels = Promise.withResolvers();
  await models.click();
  const stale = await Promise.race([delayedModels.promise, new Promise((_,reject) =>
    setTimeout(() => reject(Error('No model request')),5000).unref())]);
  delayedModels = undefined;
  await preset.selectOption('DeepSeek');
  assert.equal(await protocol.inputValue(),'compatible');
  assert.equal(await key.inputValue(),'');
  const endpoint = await url.inputValue();
  assert.equal(new URL(endpoint).hostname,'api.deepseek.com');
  assert.equal(saves.length,0);
  await key.fill(fakeKey);
  // Test only form state and requests to this fixture. Never contact a real proxy.
  await proxy.check();
  await proxyUrl.fill('http://remote.invalid:7897');
  await models.click();
  await result.and(page.getByRole('alert')).waitFor();
  assert.equal(probes.length,1);
  assert(await page.locator('.brief-form button[type=submit]').isDisabled());
  await proxyUrl.fill('7897');
  assert.equal(await key.inputValue(),fakeKey);
  await models.click();
  await page.locator('#brief-model-search').waitFor();
  stale.json({ models:['fixture-small-stale'] });
  await page.locator('#brief-model-search').fill('small');
  const choices = page.locator('#brief-model-choices');
  assert.equal(await choices.locator('option[value="fixture-large"]').count(),0);
  assert.equal(await choices.locator('option[value="fixture-small-stale"]').count(),0);
  await choices.selectOption('fixture-small');
  assert.equal(await model.inputValue(),'fixture-small');
  await effort.selectOption('high');
  await customRates.check();
  for (const [i,price] of Object.values(chosenRates).entries()) await rates[i].fill(String(price));
  assert.deepEqual(await readRates(), Object.values(chosenRates));
  await probe.click();
  await result.filter({hasText:'23'}).waitFor();
  assert.match(await result.innerText(), /0\.0025/);
  if(process.env.TMUXES_PROVIDER_SCREEN) {
    await page.locator('.brief-provider').screenshot({ path:process.env.TMUXES_PROVIDER_SCREEN });
  }
  assert.equal(saves.length,0);
  assert.deepEqual(probes.map(p=>p.action),['models','models','test']);
  assert.equal(probes[0].draft.kind,'openai');
  assert(!probes[0].draft.proxyUrl);
  for (const { draft } of probes.slice(1)) {
    assert.equal(draft.baseUrl,endpoint);
    assert.equal(draft.kind,'compatible');
    assert.equal(draft.apiKey,fakeKey);
    assert.equal(draft.proxyUrl,localProxy);
    assert.equal(draft.revision,'initial');
    assert(!('targetIds' in draft || 'messages' in draft));
  }
  assert.equal(probes.at(-1).draft.model,'fixture-small');
  assert.equal(probes.at(-1).draft.effort,'high');
  assert.deepEqual(probes.at(-1).draft.rates,chosenRates);
  await enable.check();
  await page.locator('.brief-choices input').last().check();
  await page.locator('.brief-budgets input').first().fill('7');
  await submit();
  assert.equal(saves.length,1);
  assert.equal(saves[0].provider.apiKey,fakeKey);
  assert.equal(saves[0].provider.baseUrl,endpoint);
  assert.equal(saves[0].provider.proxyUrl,localProxy);
  assert.equal(saves[0].provider.model,'fixture-small');
  assert.equal(saves[0].provider.effort,'high');
  assert.deepEqual(saves[0].provider.rates,chosenRates);
  assert.equal(board.settings.enabled,true);
  assert.equal(board.settings.dailyLimit,7);
  assert(board.settings.targetIds.includes('away'));
  await privateKeyStaysPrivate();
  assert.equal(attachments.length,0);
  await billToggle.click();
  await billing.locator('.brief-charge').filter({hasText:'测试连接'}).waitFor();
  assert.equal(await billing.locator('.brief-charge').count(),1);
  await billToggle.click();
  await group.locator('.brief-member').filter({hasText:'reference'}).locator('.brief-open').click();
  await page.locator('.agent-toolbar button:enabled').first().waitFor();
  const bar = page.locator('.terminal-task-bar[data-project="1"]');
  await bar.waitFor();
  assert.equal(await bar.locator('.brief-note').inputValue(),myTask);
  if(process.env.TMUXES_BRIEF_SCREEN) await page.screenshot({path:'../bar.png'});
  const toggle = bar.locator('.task-bar-toggle');
  await toggle.click();
  assert(!await bar.locator('.brief-note').isVisible());
  await toggle.click();
  await bar.locator('.task-more').click();
  assert(await bar.locator('.task-action-pause').isVisible());
  await page.keyboard.press('Escape');
  await page.locator('#nav-sessions').click();
  await page.locator('#nav-tasks').click();
  await taskLink(1).locator('.task-link').click();
  await taskLink(1).locator('.task-member-link').filter({hasText:'reference'}).click();
  await page.locator('.xterm-helper-textarea:focus').waitFor({state:'attached'});
  const barNote=bar.locator('.brief-note');
  const edit='比较精度与计算时间';
  await barNote.fill(edit);
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/briefing/note')&&r.status()===200),barNote.press('Enter')]);
  await taskLink(1).locator('.task-member-link').filter({hasText:'parameters'}).click();
  assert.equal(await barNote.inputValue(),edit);
  await taskLink(3).locator('.task-link').click();
  await page.locator('.terminal-task-bar[data-project="3"]').waitFor();
  await page.locator('.xterm-helper-textarea:focus').waitFor({state:'attached'});
  assert.equal(await page.locator('.terminal-task-bar .brief-note').inputValue(),'整理可视化报告');
  await taskLink(1).locator('.task-member-link').filter({hasText:'reference'}).click();
  await bar.waitFor();
  assert.equal(await barNote.inputValue(),edit);
  await barNote.fill(myTask);
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/briefing/note')&&r.status()===200),barNote.press('Enter')]);
  await page.locator('.sidebar-overview').click();
  await page.locator('#nav-all').click();
  await group.locator('.brief-expand').click();
  page.once('dialog', d=>d.accept());
  await group.locator('.brief-clear').click();
  await group.locator('.brief-clear').waitFor({state:'detached'});
  assert.equal(board.tasks[0].history.length,0);
  assert.equal(board.tasks[0].note,myTask);
  assert.deepEqual(attachments,['reference']);
  assert.deepEqual(switches,['parameters','plots','reference']);
  await page.setViewportSize({width:820,height:720});
  await page.locator('.brief-search input').fill('simulation');
  assert.equal(await page.locator('.brief-row').count(),1);
  assert(await page.locator('.briefing').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.evaluate(()=>localStorage.setItem('tmuxes.settings',JSON.stringify({language:'en'})));
  await page.reload();
  await page.getByRole('heading',{name:'Workbench'}).waitFor();
  await page.locator('#nav-all').click();
  await row('数值模拟').waitFor();
  assert.equal(await note.inputValue(),myTask);
  await openSettings();
  await page.getByText('Summaries run when a turn finishes', { exact:false }).waitFor();
  assert.equal(await effort.inputValue(),'high');
  assert(await customRates.isChecked());
  assert.deepEqual(await readRates(), Object.values(chosenRates));
  assert.equal(await key.inputValue(),'');
  assert.equal(await model.inputValue(),'fixture-small');
  assert.equal(await url.inputValue(),endpoint);
  assert(await proxy.isChecked());
  assert.equal(await proxyUrl.inputValue(),localProxy);
  assert(await page.locator('.briefing').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await model.fill('fixture-denied');
  assert(!await customRates.isChecked());
  await probe.click();
  await result.and(page.getByRole('alert')).waitFor();
  assert.match(await result.innerText(),/authentication/i);
  assert(!await result.evaluate(el=>el.textContent.includes('raw-upstream-error')));
  assert.equal(probes.at(-1).draft.revision,'save-1');
  assert.equal(probes.at(-1).draft.model,'fixture-denied');
  assert.equal(probes.at(-1).draft.proxyUrl,localProxy);
  assert(!probes.at(-1).draft.apiKey);
  // A local endpoint can be tested with no key. The saved cloud credential
  // must never be copied into this draft or returned to the browser.
  await url.fill('http://127.0.0.1:11434/v1');
  assert(!await enable.isChecked());
  await model.fill('local-demo');
  await probe.click();
  await result.filter({hasText:'23'}).waitFor();
  assert.equal(probes.at(-1).draft.baseUrl,'http://127.0.0.1:11434/v1');
  assert(!probes.at(-1).draft.apiKey);
  assert.equal(saves.length,1);
  await page.locator('#brief-settings').click();
  await page.locator('.brief-form').waitFor({state:'detached'});
  await openSettings();
  assert(await enable.isChecked());
  assert(await proxy.isChecked());
  await proxy.uncheck();
  assert(await enable.isChecked());
  await probe.click();
  await result.filter({hasText:'23'}).waitFor();
  assert(!probes.at(-1).draft.proxyUrl);
  assert(!probes.at(-1).draft.apiKey);
  await page.locator('#brief-remove-key').click();
  assert(!await enable.isChecked());
  await submit();
  assert.equal(saves[1].provider.clearKey,true);
  assert(!saves[1].provider.proxyUrl);
  assert(!board.provider.proxyUrl);
  assert.equal(board.provider.hasKey,false);
  await privateKeyStaysPrivate();
  assert.deepEqual(blocked,[]);
  assert.deepEqual(connects,[]);
  assert.deepEqual(errors,[]);
  console.log('Isolated UI OK: focus and queues, review actions, sidebar, task bar, project aggregation, notes, billing reset, effort, rates, history, pin, proxy, discovery, test, key removal, member jump, mounted terminal, erase, narrow layout and English. No SSH or external calls.');
} finally { await browser?.close(); server.close(); }
