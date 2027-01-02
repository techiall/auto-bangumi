import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { QBittorrent } from '@ctrl/qbittorrent';
import { withDb } from '../dist/server/state/db.js';
import { SubscriptionService } from '../dist/server/subscriptions.js';

test('subscription cleanup preserves state on qB failure and accepts an empty success response', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'subscriptions-'));
  const path = join(root, 'state.sqlite');
  t.after(async () => {
    await withDb(path, (db) => db.close());
    await rm(root, { recursive: true, force: true });
  });
  const rss = 'https://example.org/feed';
  await withDb(path, (db) => {
    db.data.subscriptions.push({ title: 'Test', folder: 'Test', season: 1, rss });
    db.data.active.abc = { number: 1, enclosureUrl: 'test', subscriptionRss: rss };
  });
  const calls = [];
  t.mock.method(QBittorrent.prototype, 'request', async (endpoint, method, query, body) => {
    if (endpoint === '/app/webapiVersion') return '2.11.0';
    calls.push([endpoint, method, Object.fromEntries(body)]);
    if (calls.length === 1) throw new Error('Offline');
  });
  const service = new SubscriptionService(path);
  await assert.rejects(service.delete(rss), { status: 502 });
  assert.equal((await service.list()).subscriptions.length, 1);
  assert.deepEqual(await service.delete(rss), { subscriptions: [] });
  const expected = ['/torrents/delete', 'POST', { hashes: 'abc', deleteFiles: 'true' }];
  assert.deepEqual(calls, [expected, expected]);
  await withDb(path, (db) => assert.equal(db.data.active.abc, undefined));
});
