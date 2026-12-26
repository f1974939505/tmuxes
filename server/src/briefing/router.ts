import { Router } from 'express';
import { config } from '../config.js';
import { getTarget } from '../targets.js';
import { ProviderError } from './provider.js';
import { BriefingService } from './service.js';
import { hash } from './sources.js';
import { parseSettings } from './store.js';

export const briefing = new BriefingService();

export function briefingRouter(service: BriefingService) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname)
        || !config.isAllowedOrigin(req.headers.origin) || req.get('Sec-Fetch-Site') === 'cross-site') {
      res.sendStatus(403);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.is('application/json')) {
      res.sendStatus(415);
      return;
    }
    next();
  });
  router.get('/', async (req, res) => {
    const body = JSON.stringify(await service.view());
    const tag = '"' + hash(body) + '"';
    res.set('ETag', tag);
    if (req.get('If-None-Match') === tag) { res.status(304).end(); return; }
    res.type('json').send(body);
  });
  for (const operation of ['models', 'test'] as const) {
    router.post('/provider/' + operation, async (req, res) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once('close', abort);
      try {
        const result = await service.check(operation, req.body, controller.signal);
        if (!res.destroyed) res.json(result);
      } finally {
        res.off('close', abort);
      }
    });
  }
  router.put('/settings', async (req, res) => {
    const settings = parseSettings(req.body);
    if (!settings || (settings.enabled && (!settings.targetIds.length ||
        settings.targetIds.some(id => !getTarget(id) || getTarget(id)?.kind === 'winlocal')))) {
      res.status(400).json({error: 'invalid_settings'});
      return;
    }
    await service.configure(settings, req.body.provider);
    res.json(await service.view());
  });
  const isId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
  router.put('/task', async (req, res) => {
    const { id, action, reviewId } = req.body ?? {};
    if (!isId(id) || !['focus','unfocus','pause','resume','complete','reopen','continue'].includes(action)
        || (reviewId !== undefined && !isId(reviewId))) { res.sendStatus(400); return; }
    const result = await service.manage(id, action, reviewId);
    if (result === 'ok') res.json(service.board());
    else res.status(result === 'missing' ? 404 : 409).json({error:result});
  });
  router.put('/note', async (req, res) => {
    if (!isId(req.body?.id) || typeof req.body.note !== 'string') { res.sendStatus(400); return; }
    if (!await service.note(req.body.id, req.body.note, req.body.expectedNote)) { res.sendStatus(404); return; }
    res.json(service.board());
  });
  router.post('/billing/reset', async (_req, res) => {
    await service.resetBilling();
    res.json(service.board());
  });
  router.put('/pin', async (req, res) => {
    if (!isId(req.body?.id) || typeof req.body.pinned !== 'boolean') { res.sendStatus(400); return; }
    if (!await service.pin(req.body.id, req.body.pinned)) { res.sendStatus(404); return; }
    res.json(service.board());
  });
  router.delete('/history', async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
        || Object.keys(req.body).some(k => k !== 'id') ||
        (req.body.id !== undefined && !isId(req.body.id))) { res.sendStatus(400); return; }
    await service.clear(req.body.id);
    res.json(service.board());
  });
  router.use((err: unknown, _req: import('express').Request, res: import('express').Response,
    _next: import('express').NextFunction) => {
    const error = err instanceof ProviderError ? err.code : 'provider_error';
    const status = error === 'changed' || error === 'busy' ? 409 : error === 'timeout' ? 504
      : error.startsWith('invalid_') || error === 'missing_key' ? 400 : 502;
    if (!res.destroyed) res.status(status).json({error});
  });
  return router;
}
