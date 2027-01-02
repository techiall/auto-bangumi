import { setTimeout as delay } from 'node:timers/promises';

export async function fetchWithRetry(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    if (attempt > 1) await delay(1000);
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      if (attempt === 4) throw error;
      continue;
    }
    if (response.ok) return response;
    await response.body?.cancel();
    if (attempt === 4 || (response.status < 500 && ![408, 429].includes(response.status))) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
  }
}
