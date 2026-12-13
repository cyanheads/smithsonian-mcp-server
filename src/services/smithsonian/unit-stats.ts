/**
 * @fileoverview Optional EDAN /stats snapshot for unit_code term pages.
 * @module services/smithsonian/unit-stats
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, type RequestContext } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import type { ResponseCache } from './response-cache.js';
import type { Caller } from './shared-loads.js';

const count = z.int().nonnegative();
const metrics = z.object({ CC0_records: count, CC0_records_with_CC0_media: count });
const unit = z.object({
  unit: z.string().refine((code) => code.trim().length > 0),
  total_objects: count,
  metrics,
});
const snapshot = z.object({
  status: z.literal(200).optional(),
  responseCode: z.literal(1).optional(),
  error: z.never().optional(),
  response: z.object({
    time: z.string().refine((time) => time.trim().length > 0),
    total_objects: count,
    metrics: metrics.extend({ CC0_media: count }),
    units: z
      .array(unit)
      .min(1)
      .refine((rows) => new Set(rows.map((row) => row.unit)).size === rows.length),
  }),
});

function counts({ total_objects, metrics }: Omit<z.infer<typeof unit>, 'unit'>) {
  return {
    total_objects,
    cc0_records: metrics.CC0_records,
    cc0_records_with_media: metrics.CC0_records_with_CC0_media,
  };
}

const DAY_MS = 86_400_000;
const STATS_TIMEOUT_MS = 3000;
const RETURN_RESERVE_MS = 100;
type Counts = ReturnType<typeof counts>;

/** One page's unit counts and the independent all-unit figures. */
export interface UnitStats {
  stats: Record<string, Counts>;
  stats_as_of: string;
  stats_only?: Record<string, Counts>;
  totals: Counts & { cc0_media: number };
}

/**
 * The snapshot is optional. Make one attempt and leave time to return the vocabulary even
 * if the caller spent almost its entire deadline reading terms. A cancelled waiter still
 * rejects independently of other callers sharing the same public snapshot.
 */
export async function unitStats(
  cache: ResponseCache,
  ctx: RequestContext,
  caller: Caller,
  page: string[],
  unfilteredVocabulary: string[] | undefined,
): Promise<UnitStats | undefined> {
  const { baseUrl, apiKey } = getServerConfig();
  const url = `${baseUrl}/stats`;
  const deadline = Math.min(caller.deadline - RETURN_RESERVE_MS, Date.now() + STATS_TIMEOUT_MS);
  let data: z.infer<typeof snapshot>['response'];
  try {
    data = await cache.fetch(url, DAY_MS, { signal: caller.signal, deadline }, async (signal) => {
      const response = await fetchWithTimeout(url, STATS_TIMEOUT_MS, ctx, {
        headers: { Accept: 'application/json', 'X-Api-Key': apiKey },
        ...(signal && { signal }),
      });
      const parsed = snapshot.safeParse(await response.json());
      if (!parsed.success)
        throw serviceUnavailable(
          'The Smithsonian API returned incomplete or ambiguous unit statistics.',
        );
      return parsed.data.response;
    });
  } catch (error) {
    if (
      caller.signal?.aborted ||
      (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled) ||
      (error instanceof Error && error.name === 'AbortError')
    )
      throw error;
    if (!(error instanceof McpError || error instanceof SyntaxError)) throw error;
    return undefined;
  }
  const byCode = new Map(data.units.map((row) => [row.unit, counts(row)]));
  const stats: Record<string, Counts> = Object.create(null);
  for (const code of page) {
    const value = byCode.get(code);
    if (value) stats[code] = value;
  }
  const totals = { ...counts(data), cc0_media: data.metrics.CC0_media };
  const result = { stats, totals, stats_as_of: data.time };
  if (!unfilteredVocabulary) return result;
  for (const code of unfilteredVocabulary) byCode.delete(code);
  return { ...result, stats_only: Object.fromEntries(byCode) };
}
