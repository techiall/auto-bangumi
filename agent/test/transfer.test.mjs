import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MoveAgent } from '../dist/agent.js';

for (const [name, source, success] of [
  ['empty stream', new Response(''), false],
  ['partial response', new Response('part', { status: 206 }), false],
  ['short stream', new Response('part', { headers: { 'content-length': '8' } }), false],
  ['complete stream', new Response('video'), true],
]) {
  test(name, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'mover-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const target = join(root, 'episode.mkv');
    await writeFile(target, 'original');
    const job = {
      id: 'abc',
      sourceUrl: '/source',
      targetRelativePath: 'episode.mkv',
      title: 'Test',
      season: 1,
      episode: 1,
    };
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      requests.push(url.pathname);
      if (url.pathname === '/source') return source;
      return Response.json({ jobs: [job] });
    });
    await new MoveAgent({
      downloadServerUrl: 'http://localhost/',
      libraryRoot: root,
      libraryDisplayRoot: root,
      serverCredentials: { username: 'test', password: 'test' },
      jobLimit: 1,
      jobAttempts: 1,
      transferTimeoutMs: 5000,
      apiTimeoutMs: 5000,
    }).runOnce();
    assert.deepEqual(requests, [
      '/api/mover/jobs/claim',
      '/source',
      '/api/mover/jobs/abc/' + (success ? 'complete' : 'fail'),
    ]);
    assert.equal(await readFile(target, 'utf8'), success ? 'video' : 'original');
    assert.deepEqual(await readdir(root), ['episode.mkv']);
  });
}
