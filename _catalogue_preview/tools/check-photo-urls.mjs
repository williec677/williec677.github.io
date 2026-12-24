#!/usr/bin/env node
// Photo URL health check for the sharded official watch photos.
// Offline: every shard photo URL (file and thumb) must be a first-party GitHub Pages media URL
// https://mrtictoctalk.com/mrtictoctalk-watch-media/<brand>/<file>.webp, with zero jsDelivr URLs, and the shard
// brand folder must match the shard brand.
// Live (optional): --live [--sample N | --all] [--concurrency N] sends HEAD requests and requires HTTP 200 with an
// image/webp content type. Any 403, 404 or other failure exits non-zero.
// Usage: node _catalogue_preview/tools/check-photo-urls.mjs [--live] [--sample N] [--all] [--concurrency N] [--dir path]
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGES_BASE = 'https://mrtictoctalk.com/mrtictoctalk-watch-media/';
export const pagesPhotoUrl = /^https:\/\/mrtictoctalk\.com\/mrtictoctalk-watch-media\/([a-z0-9-]+)\/[a-z0-9-]+\.webp$/;
const root = fileURLToPath(new URL('../../', import.meta.url));

export async function collectShardUrls(dir = join(root, 'watch-search/data/photos')) {
  const files = (await readdir(dir)).filter(name => name.endsWith('.json')).sort();
  const urls = [];
  const problems = [];
  let photos = 0;
  for (const name of files) {
    const shard = JSON.parse(await readFile(join(dir, name), 'utf8'));
    const brand = shard.brand ?? name.replace(/\.json$/, '');
    for (const [id, photo] of Object.entries(shard.photos ?? {})) {
      photos++;
      for (const key of ['file', 'thumb']) {
        const url = photo[key];
        urls.push(url);
        if (typeof url !== 'string') { problems.push(id + ' ' + key + ' is not a string'); continue; }
        if (/jsdelivr/i.test(url)) { problems.push(id + ' ' + key + ' still uses jsDelivr: ' + url); continue; }
        const match = pagesPhotoUrl.exec(url);
        if (!match) { problems.push(id + ' ' + key + ' is not a first-party media URL: ' + url); continue; }
        if (match[1] !== brand) problems.push(id + ' ' + key + ' is filed under ' + match[1] + ' instead of ' + brand);
      }
    }
  }
  return { shards: files.length, photos, urls, problems };
}

async function head(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(30000) });
      if (response.status === 200 || attempt === 1) return { url, status: response.status, type: response.headers.get('content-type') ?? '' };
    } catch (error) {
      if (attempt === 1) return { url, status: 0, type: String(error?.cause?.code ?? error?.name ?? error) };
    }
  }
}

export async function liveCheck(urls, { concurrency = 12 } = {}) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (next < urls.length) {
      const url = urls[next++];
      results.push(await head(url));
    }
  }));
  const bad = results.filter(r => r.status !== 200 || !/^image\/webp\b/i.test(r.type));
  return { checked: results.length, bad };
}

function samplePerBrand(urls, perBrand) {
  const byBrand = new Map();
  for (const url of urls) {
    const brand = pagesPhotoUrl.exec(url)?.[1] ?? '?';
    if (!byBrand.has(brand)) byBrand.set(brand, []);
    byBrand.get(brand).push(url);
  }
  return [...byBrand.values()].flatMap(list => list.filter((_, i) => i % Math.max(1, Math.ceil(list.length / perBrand)) === 0).slice(0, perBrand));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 ? Number(args[i + 1]) : fallback; };
  const dirIndex = args.indexOf('--dir');
  const report = await collectShardUrls(dirIndex >= 0 ? resolve(args[dirIndex + 1]) : undefined);
  console.log('Photo shards: ' + report.shards + '; photos: ' + report.photos + '; URLs: ' + report.urls.length +
    '; first-party GitHub Pages URLs: ' + report.urls.filter(u => typeof u === 'string' && pagesPhotoUrl.test(u)).length +
    '; jsDelivr URLs: ' + report.urls.filter(u => typeof u === 'string' && /jsdelivr/i.test(u)).length);
  for (const problem of report.problems.slice(0, 20)) console.log('PROBLEM: ' + problem);
  let failed = report.problems.length > 0;
  if (args.includes('--live')) {
    const urls = args.includes('--all') ? report.urls : samplePerBrand(report.urls, value('--sample', 4));
    const live = await liveCheck(urls, { concurrency: value('--concurrency', 12) });
    console.log('Live check: ' + live.checked + ' URLs, ' + live.bad.length + ' not HTTP 200 image/webp');
    for (const r of live.bad.slice(0, 40)) console.log('LIVE FAIL: ' + r.status + ' ' + r.type + ' ' + r.url);
    failed ||= live.bad.length > 0;
  }
  if (failed) { console.log('Photo URL health check FAILED.'); process.exit(1); }
  console.log('Photo URL health check passed.');
}
