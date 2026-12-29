import { once } from 'node:events';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, get, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { expect, it } from 'vitest';
import { serveClient } from '../src/clientFiles.js';

it('upgrades a cached npm homepage on the same port even with identical timestamps and lengths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tmuxes-entry-'));
  const html = join(dir, 'index.html');
  const install = async (version: string) => {
    await writeFile(html, '<script type="module" src="/assets/' + version + '.js"></script>');
    const timestamp = new Date('1985-10-26T08:15:00Z');
    await utimes(html, timestamp, timestamp);
  };
  const legacy = express().use(express.static(dir));
  const fixed = express();
  serveClient(fixed, dir);
  let app = legacy;
  const server = createServer((req, res) => app(req, res));
  try {
    await install('old');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    // fetch adds no-cache to conditional requests, masking the browser bug.
    const request = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((resolve, reject) => {
        get({ host: '127.0.0.1', port: address.port, path, headers }, response => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { text += chunk; });
          response.on('error', reject);
          response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, text }));
        }).on('error', reject);
      });
    const initial = await request('/');
    expect(initial.text).toContain('old.js');
    const cached = {
      'If-None-Match': initial.headers.etag!,
      'If-Modified-Since': initial.headers['last-modified']!,
    };
    await install('new');
    await mkdir(join(dir, 'assets'));
    await writeFile(join(dir, 'assets', 'new.js'), 'export default 1');
    expect((await request('/', cached)).status).toBe(304);
    app = fixed;
    for (const path of ['/', '/index.html', '/workbench']) {
      const result = await request(path, cached);
      expect(result.status).toBe(200);
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers.etag).toBeUndefined();
      expect(result.headers['last-modified']).toBeUndefined();
      expect(result.text).toContain('new.js');
    }
    const asset = await request('/assets/new.js');
    expect(asset.headers['content-type']).toContain('javascript');
    expect(asset.headers.etag).toBeTruthy();
    for (const url of ['/assets/old.js', '/pdf-assets/missing', '/api/unknown']) {
      const missing = await request(url);
      expect(missing.status).toBe(404);
      expect(missing.text).not.toContain('new.js');
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
