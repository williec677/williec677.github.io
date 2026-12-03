import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, extname, sep } from 'node:path';
import { compile } from './compile.mjs';

const site = process.argv[2];
const port = Number(process.argv[3] ?? 4173);
if (!site || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Supply a built site directory and an optional local port');
if (!(await stat(resolve(site, 'index.html'))).isFile()) throw new Error('Build the site first');

const route = '/_preview/catalogue/';
const output = await mkdtemp(join(tmpdir(), 'catalogue-preview-'));
await compile(output);
const contentTypes = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.mjs': 'text/javascript', '.js': 'text/javascript', '.xml': 'application/xml', '.txt': 'text/plain' };
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const server = createServer(async (request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return; }
    const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const preview = path.startsWith(route);
    const root = resolve(preview ? output : site);
    const relative = (preview ? path.slice(route.length) : path.slice(1)) + (path.endsWith('/') ? 'index.html' : '');
    const file = resolve(root, relative);
    if (!file.startsWith(root + sep)) { response.writeHead(404).end(); return; }
    const gzip = preview && relative.endsWith('.json') &&
      /\bgzip\b/.test(request.headers['accept-encoding'] ?? '') &&
      await stat(file + '.gz').catch(() => null);
    const payload = gzip ? file + '.gz' : file;
    const info = gzip || await stat(file);
    if (!info.isFile()) { response.writeHead(404).end(); return; }
    const headers = { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream', 'Content-Length': info.size };
    if (preview) Object.assign(headers, {
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Content-Security-Policy': csp,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    });
    if (preview && relative.endsWith('.json')) headers.Vary = 'Accept-Encoding';
    if (gzip) headers['Content-Encoding'] = 'gzip';
    response.writeHead(200, headers);
    if (request.method === 'HEAD') response.end();
    else createReadStream(payload).on('error', () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
server.on('close', () => rm(output, { recursive: true, force: true }));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
server.listen(port, '127.0.0.1', () => process.stdout.write('Preview at http://127.0.0.1:' + port + route + '\n'));
