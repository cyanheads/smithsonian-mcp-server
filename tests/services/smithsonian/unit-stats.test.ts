/**
 * @fileoverview EDAN vocabulary and statistics contracts at the HTTP boundary.
 * @module tests/services/smithsonian/unit-stats.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { smithsonianListTerms } from '@/mcp-server/tools/definitions/smithsonian-list-terms.tool.js';
import * as service from '@/services/smithsonian/smithsonian-service.js';
import { textOf } from '../../mcp-server/tools/definitions/tool-result.js';

const terms = ['AAA', 'SI', 'NMAfA', 'NASM', 'NMAH', 'SILNMAHTL', 'OCIO_DPO3D'];
const counts = {
  total_objects: 4211,
  metrics: { CC0_records: 112, CC0_records_with_CC0_media: 3502 },
};
const snapshot = {
  time: '2026-12',
  total_objects: 43022457,
  metrics: { CC0_records: 17462964, CC0_records_with_CC0_media: 5254620, CC0_media: 4798209 },
  units: [
    {
      unit: 'AAA',
      total_objects: 5382096,
      metrics: { CC0_records: 499393, CC0_records_with_CC0_media: 0 },
    },
    ...['FSG', 'SILAF', 'NMAfA', 'NMAH', 'SILNMAHTL', 'OCIO_DPO3D'].map((unit) => ({
      unit,
      ...counts,
    })),
  ],
};
const published = { total_objects: 4211, cc0_records: 112, cc0_records_with_media: 3502 };
const totals = {
  total_objects: 43022457,
  cc0_records: 17462964,
  cc0_records_with_media: 5254620,
  cc0_media: 4798209,
};
const stats = vi.fn(async (_signal: AbortSignal) => Response.json({ response: snapshot }));
const ctx = createMockContext({ tenantId: 'test' });
const list = (input: Record<string, unknown> = {}) =>
  runToolContract(
    smithsonianListTerms,
    { field: 'unit_code', ...input },
    { context: { tenantId: 'test' } },
  );
const paths: string[] = [];
beforeEach(() => {
  vi.stubEnv('SMITHSONIAN_API_KEY', 'test');
  vi.spyOn(service, 'getSmithsonianService').mockReturnValue(
    new service.SmithsonianService(createInMemoryStorage()),
  );
  paths.length = 0;
  stats.mockClear();
  vi.stubGlobal('fetch', async (url: string, options: { signal: AbortSignal }) => {
    const path = new URL(url).pathname.split('/').at(-1);
    if (!path) throw Error('Unexpected URL');
    paths.push(path);
    if (path === 'stats') return stats(options.signal);
    return Response.json({ response: { terms } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('matches both codes before slicing and keeps museum name matching', async () => {
  expect((await list({ contains: 'NMAH', start: 1 })).structuredContent).toMatchObject({
    terms: ['SILNMAHTL'],
    total: 2,
  });
  expect(
    (await list({ contains: 'Smithsonian National Air & Space Museum' })).structuredContent,
  ).toMatchObject({ terms: ['NASM'], labels: { NASM: 'National Air and Space Museum' } });
});

it('never requests stats for other fields or recovery lookups', async () => {
  await service
    .getSmithsonianService()
    .describeTerm('unit_code', 'FSG', ctx, service.startCallDeadline());
  for (const field of ['date', 'place', 'culture', 'topic', 'online_media_type']) {
    const out = await list({ field });
    expect(out.structuredContent).not.toHaveProperty('stats');
  }
  expect(paths).toEqual(['unit_code', 'date', 'place', 'culture', 'topic', 'online_media_type']);
});

it('joins exact page codes, reporting unmatched stats separately from the whole vocabulary', async () => {
  const result = await list({ rows: 3 });
  expect(result.structuredContent).toMatchObject({
    terms: ['AAA', 'SI', 'NMAfA'],
    total: 7,
    stats_as_of: '2026-12',
    totals,
    truncated: true,
  });
  expect(result.structuredContent).toHaveProperty('stats', {
    AAA: { total_objects: 5382096, cc0_records: 499393, cc0_records_with_media: 0 },
    NMAfA: published,
  });
  expect(result.structuredContent).toHaveProperty('stats_only', {
    FSG: published,
    SILAF: published,
  });
  const text = textOf(result);
  for (const part of [
    '2026-12',
    '43022457',
    '17462964',
    '5254620',
    '4798209',
    '5382096',
    '499393',
    '0 CC0 records with CC0 media',
    'FSG',
    'SILAF',
    '3502',
    '112',
    '4211',
    'start: 3',
  ])
    expect(text).toContain(part);
  expect(text).not.toContain('SILNMAHTL');
  const next = await list({ start: 3 });
  expect(next.structuredContent).toHaveProperty('stats', {
    NMAH: published,
    SILNMAHTL: published,
    OCIO_DPO3D: published,
  });
  expect(next.structuredContent).not.toHaveProperty('stats_only');
  expect(textOf(next)).not.toContain('FSG');
  expect(paths).toEqual(['unit_code', 'stats']);
});

it('keeps global totals on filtered, empty and past-end pages', async () => {
  for (const input of [{ contains: 'NMAH', rows: 1 }, { contains: 'FSG' }, { start: 99 }]) {
    const result = await list(input);
    expect(result.structuredContent).toMatchObject({ totals, stats_as_of: '2026-12' });
    expect(result.structuredContent).toHaveProperty(
      'stats',
      input.contains === 'NMAH' ? { NMAH: published } : {},
    );
    expect(result.structuredContent).not.toHaveProperty('stats_only');
    expect(textOf(result)).toContain('4798209');
    expect(textOf(result)).not.toContain('SILAF');
  }
});

it('does not fold unit code case or count a stats-only code as a filter', async () => {
  stats.mockResolvedValueOnce(
    Response.json({ response: { ...snapshot, units: [{ unit: 'NMAFA', ...counts }] } }),
  );
  const first = await list();
  expect(first.structuredContent).toHaveProperty('stats', {});
  expect(first.structuredContent).toHaveProperty('stats_only', { NMAFA: published });
  expect(textOf(first)).toContain('Statistics only (unavailable as filters)');
  const match = await list({ contains: 'NMAFA' });
  expect(match.structuredContent).toMatchObject({ terms: ['NMAfA'], total: 1 });
  expect(match.structuredContent).not.toHaveProperty('stats_only');
  expect(textOf(match)).not.toContain('NMAFA');
});

it.each([
  null,
  {},
  { ...snapshot, units: [] },
  { ...snapshot, units: [...snapshot.units, { unit: 'AAA', ...counts }] },
  { ...snapshot, units: [...snapshot.units, { unit: 'X', ...counts, total_objects: -1 }] },
  { ...snapshot, metrics: { ...snapshot.metrics, CC0_media: '0' } },
])('never caches incomplete or ambiguous statistics %#', async (response) => {
  stats.mockResolvedValueOnce(Response.json({ response }));
  const result = await list({ contains: 'FSG', rows: 40001 });
  expect(result.structuredContent).toMatchObject({
    terms: [],
    total: 0,
    notice: expect.stringContaining('statistics unavailable'),
  });
  expect(result.structuredContent).not.toHaveProperty('totals');
  expect(textOf(result)).toContain('statistics unavailable');
  expect(textOf(result)).toContain('Broaden');
  expect(textOf(result)).toContain('40000');
  expect((await list()).structuredContent).toMatchObject({ totals });
  expect(paths).toEqual(['unit_code', 'stats', 'stats']);
});

it('shares one snapshot across tenants until its one-day expiry', async () => {
  vi.useFakeTimers();
  await list();
  vi.setSystemTime(Date.now() + 86_399_999);
  await runToolContract(
    smithsonianListTerms,
    { field: 'unit_code' },
    { context: { tenantId: 'other' } },
  );
  expect(paths).toEqual(['unit_code', 'stats', 'unit_code']);
  vi.setSystemTime(Date.now() + 1);
  await list();
  expect(stats).toHaveBeenCalledTimes(2);
});

it.each([
  new Response('not JSON'),
  new Response('', { status: 503 }),
  new Response('', { status: 403 }),
])('preserves terms and paging through a failed stats read %#', async (response) => {
  stats.mockResolvedValueOnce(response);
  const result = await list({ rows: 1 });
  expect(result.structuredContent).toMatchObject({
    terms: ['AAA'],
    total: 7,
    truncated: true,
    notice: expect.stringContaining('statistics unavailable'),
  });
  expect(textOf(result)).toContain('start: 1');
  expect(textOf(result)).toContain('statistics unavailable');
  expect((await list()).structuredContent).toMatchObject({ totals });
  expect(stats).toHaveBeenCalledTimes(2);
});

it('keeps the remaining call budget for terms and does not start a late statistics request', async () => {
  vi.useFakeTimers();
  const deadline = service.startCallDeadline();
  vi.setSystemTime(deadline - 50);
  const page = await service
    .getSmithsonianService()
    .listTerms({ field: 'unit_code', start: 0, rows: 1 }, ctx, deadline);
  expect(page.terms).toEqual(['AAA']);
  expect(page.stats).toBeUndefined();
  expect(paths).toEqual(['unit_code']);
});

it('aborts a stalled load and retries on the next call', async () => {
  vi.useFakeTimers();
  const arrived = Promise.withResolvers<AbortSignal>();
  stats.mockImplementationOnce(
    (signal) =>
      new Promise((_resolve, reject) => {
        arrived.resolve(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const pending = list();
  const signal = await arrived.promise;
  await vi.advanceTimersByTimeAsync(3000);
  expect(signal.aborted).toBe(true);
  const result = await pending;
  expect(result.structuredContent).toMatchObject({
    terms,
    notice: expect.stringContaining('statistics unavailable'),
  });
  expect((await list()).structuredContent).toMatchObject({ totals });
});

it('isolates a cancelled waiter on a shared cold statistics read', async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<Response>();
  stats.mockImplementationOnce(() => gate.promise);
  const controller = new AbortController();
  const first = service
    .getSmithsonianService()
    .listTerms(
      { field: 'unit_code', start: 0, rows: 1 },
      createMockContext({ tenantId: 'test', signal: controller.signal }),
      service.startCallDeadline(),
    );
  const second = list({ start: 2, rows: 1 });
  await vi.advanceTimersByTimeAsync(0);
  expect(paths).toEqual(['unit_code', 'stats']);
  controller.abort();
  await expect(first).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  expect(stats.mock.calls[0]?.[0].aborted).toBe(false);
  gate.resolve(Response.json({ response: snapshot }));
  expect((await second).structuredContent).toMatchObject({ stats: { NMAfA: published } });
  expect(stats).toHaveBeenCalledTimes(1);
});

it('returns the terms error unchanged before attempting statistics', async () => {
  const fetch = vi.fn(async () => Response.json({ response: { terms: [] } }));
  vi.stubGlobal('fetch', fetch);
  const result = await list();
  expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'no_terms' } } });
  expect(textOf(result)).toContain('Try a different field name');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await list({ start: -1 })).isError).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});
