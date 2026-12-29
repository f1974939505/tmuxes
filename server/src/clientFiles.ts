import express, { type Express, type RequestHandler } from 'express';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export function serveClient(app: Express, directory: string): void {
  // npm normalizes timestamps. Two different builds can have equally long
  // HTML files and thus identical static-file ETags despite new script URLs.
  const entry: RequestHandler = async (_req, res) => {
    const html = await readFile(join(directory, 'index.html'));
    res.type('html').set('Cache-Control', 'no-store').end(html);
  };
  app.get(['/', '/index.html'], entry);
  app.use(express.static(directory, { index: false, redirect: false }));
  app.use((req, res, next) => {
    // A missing bundle must get a 404, never an HTML response as JavaScript.
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api') ||
        extname(req.path) || /^\/(assets|pdf-assets)(\/|$)/.test(req.path)) return next();
    return entry(req, res, next);
  });
}
