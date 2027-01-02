import type express from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { logger } from '../config/logger.js';
import { HttpError } from '../http-error.js';
import type { MoverJobService } from '../mover-jobs.js';

export function registerMoverRoutes(app: express.Express, moverJobs: MoverJobService) {
  app.get('/api/mover/jobs', async (_request, response) => {
    response.json({ jobs: await moverJobs.list() });
  });

  app.post('/api/mover/jobs/claim', async (request, response) => {
    const limit = Number(request.query.limit ?? 1);
    response.json(await moverJobs.claim(Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10) : 1));
  });

  for (const action of ['renew', 'complete', 'fail'] as const) {
    app.post(`/api/mover/jobs/:hash/${action}`, async (request, response) => {
      response.json(await moverJobs[action](request.params.hash, request.body));
    });
  }

  app.get('/api/mover/jobs/:hash/source', async (request, response, next) => {
    try {
      const source = await moverJobs.openSource(request.params.hash, request.get('X-Move-Lease'));
      if (
        source.status !== 200 ||
        source.headers.has('content-range') ||
        source.headers.get('content-length') === '0'
      ) {
        await source.body?.cancel();
        throw new HttpError(502, 'Expected a complete, non-empty download.');
      }
      if (!source.body) throw new HttpError(502, 'Download source returned an empty body.');

      const contentType = source.headers.get('content-type');
      const contentLength = source.headers.get('content-length');
      if (contentType) response.setHeader('content-type', contentType);
      if (contentLength) response.setHeader('content-length', contentLength);

      await pipeline(Readable.fromWeb(source.body as ReadableStream), response);
    } catch (error) {
      if (response.headersSent) {
        logger.warn(`Move source stream ended early for ${request.params.hash}: ${(error as Error).message}`);
        return;
      }

      next(error);
    }
  });
}
