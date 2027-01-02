import './env.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { pathToFileURL } from 'node:url';
import { basicAuthorizationHeader } from './auth.js';
import { loadAgentConfig } from './config.js';
import { formatBytes, formatInterval } from './format.js';
import { logger } from './logger.js';
import { runRecurringTask } from './task-runner.js';
import type { AgentConfig, ClaimedJobs, MoverJob } from './types.js';

export class MoveAgent {
  constructor(private readonly config: AgentConfig) {}

  async runOnce() {
    const { jobs } = await this.request<ClaimedJobs>(`/api/mover/jobs/claim?limit=${this.config.jobLimit}`);
    for (const job of jobs) {
      try {
        await this.moveJob(job);
      } catch (error) {
        logger.warn(`Move job ${job.id} failed: ${(error as Error).message}`);
      }
    }
  }

  private async moveJob(job: MoverJob) {
    if (!job.leaseId) throw new Error('Missing lease. Upgrade the server and agent together.');
    let temporaryPath: string | undefined;
    let displayTargetPath = job.targetRelativePath;

    try {
      const targetPath = safeJoin(this.config.libraryRoot, job.targetRelativePath);
      displayTargetPath = this.displayPath(job.targetRelativePath);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const sourceUrl = new URL(job.sourceUrl, this.config.downloadServerUrl);
      const signal = AbortSignal.timeout(this.config.transferTimeoutMs);
      const response = await fetch(sourceUrl, {
        headers: { ...this.authorizationHeaders(), ...job.sourceHeaders, 'X-Move-Lease': job.leaseId },
        signal,
      });
      if (response.status !== 200 || response.headers.has('content-range') || !response.body) {
        await response.body?.cancel();
        throw new Error('Expected a complete download.');
      }

      const contentLength = Number(response.headers.get('content-length'));
      const progress = new MoveProgress(job, Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0);
      logger.info(`Moving ${formatJob(job)} to ${displayTargetPath}`);

      temporaryPath = `${targetPath}.part-${randomUUID()}`;
      await pipeline(
        Readable.fromWeb(response.body as ReadableStream),
        progress.stream(),
        createWriteStream(temporaryPath, { flags: 'wx', mode: 0o644 }),
        { signal },
      );
      progress.finish();
      await this.report(job, 'renew');
      await fs.rename(temporaryPath, targetPath);
    } catch (error) {
      if (temporaryPath) await fs.rm(temporaryPath, { force: true }).catch((err: Error) => logger.warn(err.message));
      const failure = withWritableLibraryHint(error, displayTargetPath) as Error;
      await this.report(job, 'fail', { message: failure.message });
      throw failure;
    }

    // A lost acknowledgement must not turn a successful copy into a failure.
    await this.report(job, 'complete', { displayTargetPath });
    logger.info(`Moved ${formatJob(job)} to ${displayTargetPath}`);
  }

  private report(job: MoverJob, action: 'renew' | 'complete' | 'fail', details: Record<string, string> = {}) {
    return this.request(`/api/mover/jobs/${encodeURIComponent(job.id)}/${action}`, {
      ...details,
      leaseId: job.leaseId,
    });
  }

  private async request<T = unknown>(pathName: string, body?: object): Promise<T> {
    const response = await fetch(new URL(pathName, this.config.downloadServerUrl), {
      method: 'POST',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.apiTimeoutMs),
      headers: {
        'Content-Type': 'application/json',
        ...this.authorizationHeaders(),
      },
    });

    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new Error(typeof data?.message === 'string' ? data.message : `Request failed (${response.status})`);
    }

    return data as T;
  }

  private displayPath(relativePath: string) {
    const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
    if (/^[a-z]:[\\/]/i.test(this.config.libraryDisplayRoot) || this.config.libraryDisplayRoot.includes('\\')) {
      return path.win32.join(this.config.libraryDisplayRoot, normalized);
    }

    return safeJoin(this.config.libraryDisplayRoot, normalized);
  }

  private authorizationHeaders() {
    return basicAuthorizationHeader(this.config.serverCredentials);
  }
}

function startMoveAgent() {
  const config = loadAgentConfig();
  logger.info(`Starting mover agent with ${formatInterval(config.pollIntervalMs)} interval`);
  const agent = new MoveAgent(config);
  return runRecurringTask('mover agent', () => agent.runOnce(), config.pollIntervalMs);
}

function safeJoin(root: string, relativePath: string) {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  const target = path.resolve(root, normalized);
  const resolvedRoot = path.resolve(root);

  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Target path escapes library root: ${relativePath}`);
  }

  return target;
}

function withWritableLibraryHint(error: unknown, displayTargetPath: string) {
  if (!(error instanceof Error)) return error;

  const code = (error as NodeJS.ErrnoException).code;
  if (code !== 'EACCES' && code !== 'EPERM') return error;

  return new Error(
    `${error.message}. The library mount is not writable for the mover agent. Check the host folder permissions for ${displayTargetPath}.`,
  );
}

class MoveProgress {
  private readonly startedAt = Date.now();
  private lastLoggedAt = this.startedAt;
  private transferredBytes = 0;

  constructor(
    private readonly job: MoverJob,
    private readonly totalBytes: number,
  ) {}

  stream() {
    return new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        this.transferredBytes += chunk.length;
        this.log(false);
        callback(null, chunk);
      },
    });
  }

  finish() {
    if (!this.transferredBytes || (this.totalBytes && this.transferredBytes !== this.totalBytes)) {
      throw new Error(
        `Incomplete download: received ${this.transferredBytes} bytes, expected ${this.totalBytes || 'nonzero'}.`,
      );
    }
    this.log(true);
  }

  private log(force: boolean) {
    const now = Date.now();
    if (!force && now - this.lastLoggedAt < 5_000) return;

    this.lastLoggedAt = now;
    const elapsedSeconds = Math.max((now - this.startedAt) / 1000, 0.001);
    const speed = this.transferredBytes / elapsedSeconds;
    const percent =
      this.totalBytes > 0 ? `${Math.min(100, (this.transferredBytes / this.totalBytes) * 100).toFixed(0)}% · ` : '';
    const total = this.totalBytes > 0 ? ` / ${formatBytes(this.totalBytes)}` : '';
    logger.info(
      `Moving ${formatJob(this.job)} ${percent}${formatBytes(this.transferredBytes)}${total} · ${formatBytes(speed)}/s`,
    );
  }
}

function formatJob(job: MoverJob) {
  return `${job.title} S${job.season}E${job.episode}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMoveAgent();
}
