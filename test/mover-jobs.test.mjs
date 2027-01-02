import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MoverJobService } from '../dist/server/mover-jobs.js';
import { QBittorrentApi } from '../dist/server/qbittorrent/api.js';
import { createDb, withDb } from '../dist/server/state/db.js';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'move-jobs-'));
  const path = join(root, 'state.sqlite');
  t.after(async () => {
    await withDb(path, (db) => db.close());
    await rm(root, { recursive: true, force: true });
  });
  await withDb(path, (db) => {
    db.data.active.abc = { number: 1, title: 'Test', season: 1, folder: 'Test', enclosureUrl: 'test' };
  });
  const api = QBittorrentApi.prototype;
  t.mock.method(api, 'createApiClient', () => ({}));
  t.mock.method(api, 'torrentsByHash', async () => new Map([['abc', { canMove: () => true }]]));
  t.mock.method(api, 'getTorrent', async () => ({ raw: { content_path: '/downloads/test.mkv' } }));
  t.mock.method(api, 'torrentFiles', async () => []);
  return { path, service: new MoverJobService(path) };
}

test('only the current lease can read, renew, fail or complete a job', async (t) => {
  const { path, service } = await setup(t);
  const [first] = (await service.claim()).jobs;
  const saved = await createDb(path);
  assert.equal(saved.data.moveJobs.abc.leaseId, first.leaseId);
  saved.close();
  assert.equal((await service.list())[0].leaseId, undefined);
  await withDb(path, (db) => {
    db.data.moveJobs.abc.leaseExpiresAt = new Date(0).toISOString();
  });
  await assert.rejects(service.renew('abc', first), { status: 409 });
  const [second] = (await service.claim()).jobs;
  assert.notEqual(first.leaseId, second.leaseId);
  await assert.rejects(service.openSource('abc', first.leaseId), { status: 409 });
  await assert.rejects(service.complete('abc', {}), { status: 409 });
  await assert.rejects(service.complete('abc', first), { status: 409 });
  await assert.rejects(service.fail('abc', first), { status: 409 });
  await service.renew('abc', second);
  await service.complete('abc', second);
  await withDb(path, ({ data }) => {
    assert.equal(data.moveJobs.abc, undefined);
    assert.equal(data.completed.abc.number, 1);
    assert.equal(data.completed.abc.enclosureUrl, undefined);
  });
});

test('five failures require a manual retry', async (t) => {
  const { service } = await setup(t);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const [job] = (await service.claim()).jobs;
    assert.equal(job.attempts, attempt);
    await service.fail('abc', job);
  }
  assert.deepEqual((await service.claim()).jobs, []);
  await service.retry('abc');
  assert.equal((await service.claim()).jobs[0].attempts, 1);
});

test('slow qB lookups allow deletion without recreating a move job', { timeout: 3000 }, async (t) => {
  const { path, service } = await setup(t);
  const started = Promise.withResolvers();
  const files = Promise.withResolvers();
  QBittorrentApi.prototype.torrentFiles.mock.mockImplementation(() => {
    started.resolve();
    return files.promise;
  });
  const sync = service.syncReadyJobs();
  await started.promise;
  await withDb(path, (db) => {
    delete db.data.active.abc;
  });
  files.resolve([]);
  await sync;
  assert.deepEqual(await service.list(), []);
});
