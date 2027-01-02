import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MoveAgent } from '../dist/agent.js';

for (const [name, source, success, rejected] of [
  ['empty stream', new Response(''), false],
  ['partial response', new Response('part', { status: 206 }), false],
  ['short stream', new Response('part', { headers: { 'content-length': '8' } }), false],
  ['expired before rename', new Response('video'), false, 'renew'],
  ['lost acknowledgement', new Response('video'), true, 'complete'],
  ['complete stream', new Response('video'), true],
]) {
  test(name, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'mover-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const target = join(root, 'episode.mkv');
    await writeFile(target, 'original');
    const job = {
      id: 'abc',
      leaseId: 'current',
      sourceUrl: '/source',
      targetRelativePath: 'episode.mkv',
      title: 'Test',
      season: 1,
      episode: 1,
    };
    await writeFile(target + '.part-other', 'busy');
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      requests.push(url.pathname);
      if (url.pathname === '/source') {
        assert.equal(options.headers['X-Move-Lease'], job.leaseId);
        return source;
      }
      if (options.body) assert.equal(JSON.parse(options.body).leaseId, job.leaseId);
      if (url.pathname.endsWith('/' + rejected)) return Response.json({}, { status: 409 });
      return Response.json({ jobs: [job] });
    });
    await new MoveAgent({
      downloadServerUrl: 'http://localhost/',
      libraryRoot: root,
      libraryDisplayRoot: root,
      serverCredentials: { username: 'test', password: 'test' },
      jobLimit: 1,
      transferTimeoutMs: 5000,
      apiTimeoutMs: 5000,
    }).runOnce();
    assert.deepEqual(requests, [
      '/api/mover/jobs/claim',
      '/source',
      ...(success || rejected === 'renew' ? ['/api/mover/jobs/abc/renew'] : []),
      '/api/mover/jobs/abc/' + (success ? 'complete' : 'fail'),
    ]);
    assert.equal(await readFile(target, 'utf8'), success ? 'video' : 'original');
    assert.deepEqual((await readdir(root)).sort(), ['episode.mkv', 'episode.mkv.part-other']);
  });
}
