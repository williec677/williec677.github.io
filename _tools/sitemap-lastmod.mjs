#!/usr/bin/env node
// Regenerates _data/sitemap_lastmod.json: the last git commit date (America/New_York) of every
// source file behind a URL in the built sitemap.xml. sitemap.xml reads this file at build time,
// because the production deploy checks out the repository without git history.
//
// Usage: node _tools/sitemap-lastmod.mjs <built site dir> [--check]
//   default: rewrite _data/sitemap_lastmod.json from git history and the built sitemap
//   --check: exit 1 if the committed file differs from what git history says today
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const check = args.includes('--check');
const siteDir = args.find(a => !a.startsWith('--'));
if (!siteDir) { console.error('Usage: node _tools/sitemap-lastmod.mjs <built site dir> [--check]'); process.exit(2); }
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const tracked = new Set(git('ls-files').split('\n').filter(Boolean));
const last = new Map();
let day = null;
for (const line of git('log', '--format=C %cd', '--date=format-local:%Y-%m-%d', '--name-only', '--no-renames', 'HEAD').split('\n')) {
  if (line.startsWith('C ')) day = line.slice(2);
  else if (line && !last.has(line)) last.set(line, day);
}
const xml = readFileSync(join(siteDir, 'sitemap.xml'), 'utf8');
const files = {};
const missing = [];
for (const loc of xml.match(/<loc>([^<]*)<\/loc>/g) ?? []) {
  const url = loc.slice(5, -6).replace(/&amp;/g, '&');
  const path = new URL(url).pathname;
  const rel = decodeURIComponent(path).replace(/^\/+|\/+$/g, '');
  const cands = rel ? [rel, rel + '/index.html', rel + '/index.md', rel + '.html', rel + '.md'] : ['index.html', 'index.md'];
  let hit = cands.find(c => tracked.has(c));
  if (!hit && rel) hit = [...tracked].find(t => t.startsWith('_posts/') && t.endsWith('-' + rel + '.md'));
  if (!hit || !last.has(hit)) { missing.push(path); continue; }
  files[hit] = last.get(hit);
}
if (missing.length) { console.error('No tracked source file for: ' + missing.join(', ')); process.exit(1); }
const sorted = Object.fromEntries(Object.keys(files).sort().map(k => [k, files[k]]));
const snapshot = git('log', '-1', '--format=%cd', '--date=format-local:%Y-%m-%d', 'HEAD').trim();
const out = JSON.stringify({ snapshot, files: sorted }, null, 1) + '\n';
const target = join(root, '_data/sitemap_lastmod.json');
if (check) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== out) { console.error('_data/sitemap_lastmod.json is out of date; rerun node _tools/sitemap-lastmod.mjs ' + siteDir); process.exit(1); }
  console.log('sitemap_lastmod.json is current for ' + Object.keys(sorted).length + ' source files');
} else {
  writeFileSync(target, out);
  console.log('Wrote _data/sitemap_lastmod.json with ' + Object.keys(sorted).length + ' source files, snapshot ' + snapshot);
}
