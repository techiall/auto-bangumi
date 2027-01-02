import { randomUUID } from 'node:crypto';
import { loadConfig } from './config/app-config.js';
import { buildFileServerUrl, fileServerAuthorizationHeaders, pickDownloadedFile } from './files/file-transfer.js';
import { createLibraryTargetRelativePath } from './library/library-path.js';
import { QBittorrentApi } from './qbittorrent/api.js';
import { completeEpisode, withDb } from './state/db.js';
import type { DownloadedFile } from './files/types.js';
import type { ActiveEpisodeRecord, AppDb, MoveJob, MoveJobRecord } from './state/db.js';
import { resolveActiveEpisodeMetadata } from './state/episode-metadata.js';
import { HttpError } from './http-error.js';
import type { MoverJobPayload } from './mover/types.js';

const DEFAULT_LEASE_MS = envPositiveNumber('MOVE_JOB_LEASE_MS', 70 * 60 * 1000);
const MAX_MOVE_ATTEMPTS = 5;

export class MoverJobService {
  constructor(private readonly dbPath: string) {}

  async list() {
    const config = await loadConfig(this.dbPath);
    return withDb(this.dbPath, (db) =>
      Object.entries(db.data.moveJobs).map(([hash, job]) => this.toJob(hash, resolveMoveJob(config, job))),
    );
  }

  async claim(limit = 1) {
    await this.syncReadyJobs();

    const config = await loadConfig(this.dbPath);
    return withDb(this.dbPath, async (db) => {
      const now = new Date();
      const jobs: Array<MoverJobPayload & { leaseId: string }> = [];
      let changed = false;

      for (const [hash, job] of Object.entries(db.data.moveJobs)) {
        if (jobs.length >= limit) break;
        if (!isClaimable(job, now)) continue;

        changed = true;
        job.updatedAt = now.toISOString();
        if (job.attempts >= MAX_MOVE_ATTEMPTS) {
          failJob(job, 'Move lease expired.');
          continue;
        }
        job.status = 'moving';
        job.leaseId = randomUUID();
        job.attempts += 1;
        job.leaseExpiresAt = new Date(now.getTime() + DEFAULT_LEASE_MS).toISOString();
        delete job.error;
        jobs.push({ ...this.toJob(hash, resolveMoveJob(config, job)), leaseId: job.leaseId });
      }

      if (changed) await db.write();
      return { jobs };
    });
  }

  async renew(hash: string, payload: unknown) {
    return withDb(this.dbPath, async (db) => {
      const job = this.requireLease(db, hash, payload);
      job.leaseExpiresAt = new Date(Date.now() + DEFAULT_LEASE_MS).toISOString();
      await db.write();
      return { ok: true };
    });
  }

  async complete(hash: string, payload: unknown) {
    return withDb(this.dbPath, async (db) => {
      const job = this.requireLease(db, hash, payload);
      const targetPath = parseDisplayTargetPath(payload) || job.targetRelativePath;

      completeEpisode(db.data, hash, targetPath);
      await db.write();
      return { ok: true };
    });
  }

  async fail(hash: string, payload: unknown) {
    return withDb(this.dbPath, async (db) => {
      const job = this.requireLease(db, hash, payload);
      failJob(job, parseErrorMessage(payload));
      await db.write();

      return { ok: true };
    });
  }

  async retry(hash: string) {
    return withDb(this.dbPath, async (db) => {
      const job = this.findJob(db, hash);
      if (job.status !== 'failed') throw new HttpError(409, 'Only failed move jobs can be retried.');

      job.status = 'ready';
      job.attempts = 0;
      job.updatedAt = new Date().toISOString();
      delete job.error;
      delete job.leaseId;
      delete job.leaseExpiresAt;
      await db.write();

      return {
        ok: true,
        hash,
        status: job.status,
        attempts: job.attempts,
      };
    });
  }

  async openSource(hash: string, leaseId?: string) {
    const config = await loadConfig(this.dbPath);
    const job = await withDb(this.dbPath, (db) => this.requireLease(db, hash, { leaseId }));
    return fetch(buildFileServerUrl(config.qbittorrent, job.sourceRemotePath), {
      headers: fileServerAuthorizationHeaders(config.qbittorrent.fileServer),
    });
  }

  async syncReadyJobs() {
    const config = await loadConfig(this.dbPath);
    const pending = await withDb(this.dbPath, (db) =>
      Object.entries(db.data.active).filter(([hash]) => {
        const job = db.data.moveJobs[hash];
        return !job || job.status === 'ready';
      }),
    );
    if (!pending.length) return;

    const api = new QBittorrentApi(config.qbittorrent);
    const torrents = await api.torrentsByHash();
    const ready: Array<{ hash: string; record: ActiveEpisodeRecord; downloadedFile: DownloadedFile }> = [];
    for (const [hash, record] of pending) {
      if (!torrents.get(hash)?.canMove()) continue;
      const [rawTorrent, files] = await Promise.all([api.getTorrent(hash), api.torrentFiles(hash)]);
      const downloadedFile = pickDownloadedFile(rawTorrent.raw.content_path as string, files);
      ready.push({ hash, record, downloadedFile });
    }

    if (!ready.length) return;
    await withDb(this.dbPath, async (db) => {
      for (const { hash, record, downloadedFile } of ready) {
        const existing = db.data.moveJobs[hash];
        if (db.data.active[hash] !== record || (existing && existing.status !== 'ready')) continue;
        const activeEpisode = resolveActiveEpisodeMetadata(
          { ...config, subscriptions: db.data.subscriptions },
          hash,
          record,
        );
        const targetRelativePath = createLibraryTargetRelativePath({
          folder: activeEpisode.folder,
          season: activeEpisode.season,
          episode: activeEpisode.number,
          extension: downloadedFile.extension,
        });

        const now = new Date().toISOString();
        db.data.moveJobs[hash] = {
          status: 'ready',
          number: activeEpisode.number,
          targetRelativePath,
          sourceRemotePath: downloadedFile.remotePath,
          ...(activeEpisode.subscriptionRss
            ? { subscriptionRss: activeEpisode.subscriptionRss }
            : {
                title: activeEpisode.title,
                folder: activeEpisode.folder,
                season: activeEpisode.season,
              }),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          attempts: existing?.attempts ?? 0,
          error: existing?.error,
        };
      }
      await db.write();
    });
  }

  private requireLease(db: AppDb, hash: string, payload: unknown) {
    const job = this.findJob(db, hash);
    if (job.status !== 'moving' || !hasLiveLease(job, Date.now()) || job.leaseId !== toRecord(payload)?.leaseId) {
      throw new HttpError(409, 'Move lease expired or replaced.');
    }
    return job;
  }

  private findJob(db: AppDb, hash: string) {
    const job = db.data.moveJobs[hash];
    if (!job) throw new HttpError(404, 'Move job not found.');
    return job;
  }

  private toJob(hash: string, job: MoveJob): MoverJobPayload {
    return {
      id: hash,
      title: job.title,
      folder: job.folder,
      season: job.season,
      episode: job.number,
      sourceUrl: `/api/mover/jobs/${encodeURIComponent(hash)}/source`,
      sourceHeaders: {},
      targetRelativePath: job.targetRelativePath,
      attempts: job.attempts,
    };
  }
}

function resolveMoveJob(config: Awaited<ReturnType<typeof loadConfig>>, job: MoveJobRecord): MoveJob {
  const subscription = job.subscriptionRss
    ? config.subscriptions.find((current) => current.rss === job.subscriptionRss)
    : undefined;

  const title = subscription?.title ?? job.title ?? 'Unknown';
  return {
    ...job,
    title,
    folder: subscription?.folder ?? job.folder ?? title,
    season: subscription?.season ?? job.season ?? 1,
  };
}

function failJob(job: MoveJobRecord, message: string) {
  job.status = job.attempts >= MAX_MOVE_ATTEMPTS ? 'failed' : 'ready';
  job.error = message;
  job.updatedAt = new Date().toISOString();
  delete job.leaseId;
  delete job.leaseExpiresAt;
}

function hasLiveLease(job: MoveJobRecord, now: number) {
  return !!job.leaseId && !!job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) > now;
}

function isClaimable(job: MoveJobRecord, now: Date) {
  if (job.status === 'ready') return true;
  return job.status === 'moving' && !hasLiveLease(job, now.getTime());
}

function parseDisplayTargetPath(payload: unknown) {
  const body = toRecord(payload);
  if (!body) return undefined;

  const targetPath = String(body.displayTargetPath ?? body.targetPath ?? '').trim();
  return targetPath || undefined;
}

function parseErrorMessage(payload: unknown) {
  const body = toRecord(payload);
  if (!body) return 'Mover failed without details.';

  return String(body.message ?? '').trim() || 'Mover failed without details.';
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function envPositiveNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
