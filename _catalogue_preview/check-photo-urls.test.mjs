import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectShardUrls, liveCheck, pagesPhotoUrl, PAGES_BASE } from './tools/check-photo-urls.mjs';

test('every sharded watch photo URL is a first-party GitHub Pages media URL and none use jsDelivr', async () => {
  const report = await collectShardUrls();
  assert.equal(report.shards, 65);
  assert.equal(report.photos, 10128);
  assert.equal(report.urls.length, 20256);
  assert.deepEqual(report.problems, []);
  assert(report.urls.every(url => pagesPhotoUrl.test(url)));
});

test('watch photo loader accepts the first-party GitHub Pages media URLs used by every shard', async () => {
  const { validPhotoShard } = await import('../watch-search/photos.js');
  const shard = JSON.parse(await readFile(new URL('../watch-search/data/photos/certina.json', import.meta.url), 'utf8'));
  assert(validPhotoShard(shard, 'certina'));
  const [id, photo] = Object.entries(shard.photos)[0];
  assert(photo.file.startsWith(PAGES_BASE) && photo.thumb.startsWith(PAGES_BASE));
  for (const bad of [
    PAGES_BASE + 'certina/x.webp?v=1', PAGES_BASE + 'certina/x.webp#a', 'http://mrtictoctalk.com/mrtictoctalk-watch-media/certina/x.webp',
    'https://www.mrtictoctalk.com/mrtictoctalk-watch-media/certina/x.webp', PAGES_BASE + 'certina/../x.webp', PAGES_BASE + 'certina/x.png',
    'https://williec677.github.io/mrtictoctalk-watch-media/certina/x.webp'
  ]) {
    const copy = JSON.parse(JSON.stringify(shard));
    copy.photos[id].file = bad;
    assert(!validPhotoShard(copy, 'certina'), bad);
  }
});

test('photo URL health check flags jsDelivr, foreign hosts and wrong brand folders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'photo-urls-'));
  const entry = file => ({ file, thumb: file.replace('.webp', '-thumb.webp') });
  await writeFile(join(dir, 'rolex.json'), JSON.stringify({ brand: 'rolex', photos: {
    a: entry(PAGES_BASE + 'rolex/a.webp'),
    b: entry('https://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@' + 'a'.repeat(40) + '/rolex/b.webp'),
    c: entry(PAGES_BASE + 'omega/c.webp'),
    d: entry('https://example.com/rolex/d.webp')
  } }));
  const report = await collectShardUrls(dir);
  assert.equal(report.problems.length, 6);
  assert.equal(report.problems.filter(p => p.includes('jsDelivr')).length, 2);
});

test('live photo check retries once and reports non-200 or non-image responses', async () => {
  const original = globalThis.fetch;
  const calls = new Map();
  globalThis.fetch = async url => {
    calls.set(url, (calls.get(url) ?? 0) + 1);
    if (url.endsWith('/flaky.webp') && calls.get(url) === 1) return new Response(null, { status: 503 });
    if (url.endsWith('/gone.webp')) return new Response(null, { status: 403 });
    if (url.endsWith('/html.webp')) return new Response(null, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(null, { status: 200, headers: { 'content-type': 'image/webp' } });
  };
  try {
    const result = await liveCheck([PAGES_BASE + 'rolex/ok.webp', PAGES_BASE + 'rolex/flaky.webp', PAGES_BASE + 'rolex/gone.webp', PAGES_BASE + 'rolex/html.webp'], { concurrency: 2 });
    assert.equal(result.checked, 4);
    assert.deepEqual(result.bad.map(r => r.url.split('/').pop()).sort(), ['gone.webp', 'html.webp']);
    assert.equal(calls.get(PAGES_BASE + 'rolex/flaky.webp'), 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('thumbnail downloads never keep HTTP 403, empty or non-image responses and retry once', async () => {
  const { paintPhoto } = await import('../watch-search/photos.js');
  const originalFetch = globalThis.fetch, originalCreate = URL.createObjectURL;
  let created = 0;
  URL.createObjectURL = () => 'blob:pages-' + (++created);
  const tick = () => new Promise(r => setTimeout(r, 30));
  const paint = async url => {
    const img = { src: '', alt: '' };
    paintPhoto(img, { thumb: url, src: url.replace('-thumb', ''), alt: 'Certina', matched: 'certina-x' }, { privateView: true });
    await tick();
    return img.src;
  };
  const ok = () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp' } });
  try {
    // A transient 403 followed by a good image succeeds on the single automatic retry.
    let n = 0;
    globalThis.fetch = async () => (++n === 1 ? new Response('Package size exceeded', { status: 403 }) : ok());
    assert.match(await paint(PAGES_BASE + 'certina/retry-once-thumb.webp'), /^blob:pages-/);
    assert.equal(n, 2);
    // Persistent failures are retried once only, return nothing, and are not kept in memory.
    for (const bad of [
      () => new Response('Package size exceeded', { status: 403 }),
      () => new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'image/webp' } }),
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => { throw new TypeError('network'); }
    ]) {
      const url = PAGES_BASE + 'certina/fail-' + (++created) + '-thumb.webp';
      let calls = 0;
      globalThis.fetch = async () => { calls++; return bad(); };
      assert.equal(await paint(url), '');
      assert.equal(calls, 2, 'exactly one retry');
      globalThis.fetch = async () => ok();
      assert.match(await paint(url), /^blob:pages-/, 'a later successful load is not blocked by a cached failure');
    }
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
  }
});
