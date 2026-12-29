/**
 * @fileoverview Tests for smithsonian_find_related tool.
 * @module tests/mcp-server/tools/definitions/smithsonian-find-related.tool.test
 */

import {
  forbidden,
  invalidParams,
  JsonRpcErrorCode,
  notFound,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadClampSwitch } from '@/config/server-config.js';
import { smithsonianFindRelated } from '@/mcp-server/tools/definitions/smithsonian-find-related.tool.js';
import { smithsonianSearchObjects } from '@/mcp-server/tools/definitions/smithsonian-search-objects.tool.js';
import { noticeTrailer } from '@/mcp-server/tools/markdown-encoders.js';
import type { FacetFilter } from '@/services/smithsonian/oa-mirror.js';
import * as svcModule from '@/services/smithsonian/smithsonian-service.js';
import type { ObjectSummary, RawEDAN, RawIndexedName } from '@/services/smithsonian/types.js';
import { codeSpans, headings, images, items, labelValues, quotes } from '../markdown-read-back.js';
import { textOf } from './tool-result.js';

function makeAnchorRaw(id = 'nasm_TEST001'): RawEDAN {
  return {
    id: 'ld1-anchor',
    title: 'Anchor Object',
    unitCode: 'NASM',
    url: `edanmdm:${id}`,
    content: {
      descriptiveNonRepeating: {
        record_ID: id,
        unit_code: 'NASM',
        metadata_usage: { access: 'CC0' },
      },
      indexedStructured: {
        culture: ['American'],
        object_type: ['Aircraft'],
        date: ['1960s'],
        topic: ['Aviation'],
      },
      freetext: {
        name: [{ label: 'Manufacturer', content: 'Lockheed' }],
      },
    },
  };
}

function makeRelatedRows(): ObjectSummary[] {
  return [
    {
      record_id: 'nasm_RELATED001',
      title: 'Related Aircraft 1',
      unit_code: 'NASM',
      museum_name: 'National Air and Space Museum',
      is_cc0: true,
      has_cc0_images: true,
      has_media: true,
    },
    {
      record_id: 'nmah_RELATED002',
      title: 'Related Object 2',
      unit_code: 'NMAH',
      museum_name: 'National Museum of American History',
      is_cc0: false,
      has_cc0_images: false,
      has_media: false,
    },
  ];
}

describe('smithsonianFindRelated', () => {
  function fanoutService(search: svcModule.SmithsonianService['search'], raw = makeAnchorRaw()) {
    const service = new svcModule.SmithsonianService(createInMemoryStorage());
    vi.spyOn(service, 'getContent').mockResolvedValue({ record: raw });
    vi.spyOn(service, 'search').mockImplementation(search);
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
    return service;
  }

  it.each([true, false])(
    'decodes the party signal while preserving the raw continuation (indexed %s, #117)',
    async (indexed) => {
      const raw = makeAnchorRaw();
      const name = 'Ky&#x16B;sh&#x16B; &amp;#39;';
      raw.content = {
        indexedStructured: indexed ? { name: [{ content: name }] } : {},
        freetext: { name: [{ label: 'Maker &amp; Donor', content: name }] },
      };
      const service = fanoutService(async () => ({ rows: makeRelatedRows(), rowCount: 2 }), raw);
      const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });
      const signal = `${indexed ? 'name' : 'maker & donor'}: Kyūshū &#39;`;
      expect(result.structuredContent).toMatchObject({
        search_signals_used: [signal],
        signals: [
          {
            signal,
            search_continuation: indexed ? { query: '', filters: { name } } : { query: name },
          },
        ],
      });
      expect(service.search).toHaveBeenCalledWith(
        expect.objectContaining(
          indexed
            ? { query: '', filters: [{ field: 'name', value: name }] }
            : { query: name, filters: [] },
        ),
        expect.anything(),
        expect.anything(),
      );
      expect(items(textOf(result))).toContain(signal);
      expect(codeSpans(textOf(result)).some((span) => span.includes(name))).toBe(true);
    },
  );

  it('uses the first nonempty term of each indexed signal verbatim', async () => {
    const raw = makeAnchorRaw();
    raw.content!.indexedStructured = {
      culture: ['', ' '],
      topic: ['', 'Tippecanoe', 'other'],
      object_type: ['', '*'],
      date: ['', '1880s'],
      name: ['', { content: 'Harrison' }],
    };
    const service = fanoutService(async () => ({ rows: makeRelatedRows(), rowCount: 2 }), raw);
    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });
    const page = smithsonianFindRelated.output.parse(result.structuredContent);
    expect(page.signals.map((s) => s.search_continuation)).toEqual([
      { query: '', filters: { culture: ' ' } },
      { query: '', filters: { name: 'Harrison' } },
      { query: '', filters: { topic: 'Tippecanoe' } },
      { query: '', filters: { date: '1880s', object_type: '*' } },
    ]);
    expect(textOf(result)).toContain('topic: "Tippecanoe"');
    expect(page.related.map((row) => row.has_cc0_images)).toEqual([true, false]);
    expect(textOf(result)).toContain('**CC0 images:** Yes');
    expect(textOf(result)).toContain('**CC0 images:** No');
    expect(service.search).toHaveBeenCalledTimes(4);
  });

  describe('paging by original signal rank', () => {
    const id = 'nasm_TEST001';
    const series = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

    function serve(names: string[], topics: string[]) {
      const raw = makeAnchorRaw();
      raw.content!.indexedStructured = { name: ['Pilot'], topic: ['Aviation'] };
      const row = makeRelatedRows()[0]!;
      const service = fanoutService(async ({ filters, start, rows }) => {
        const ids = filters?.[0]?.field === 'name' ? names : topics;
        return {
          rows: ids.slice(start, start + rows).map((record_id) => ({ ...row, record_id })),
          rowCount: ids.length,
        };
      }, raw);
      return vi.mocked(service.search);
    }

    async function page(start: number, limit: number) {
      const result = await runToolContract(smithsonianFindRelated, { id, start, limit });
      expect(result.isError).not.toBe(true);
      const output = smithsonianFindRelated.output
        .extend(smithsonianFindRelated.enrichment!)
        .parse(result.structuredContent);
      const ids = output.related.map((item) => item.record_id);
      const text = textOf(result);
      expect([...text.matchAll(/\*\*ID:\*\* `([^`]+)`/g)].map((match) => match[1])).toEqual(ids);
      if (output.notice)
        expect(quotes(textOf({ content: result.content.slice(1) }))).toContain(output.notice);
      return { ...output, ids, text };
    }

    it('preserves signal order for ties and pages beyond a single signal’s reach', async () => {
      serve(series('N', 3000), series('T', 3000));
      expect((await page(5000, 4)).ids).toEqual(['N2501', 'T2501', 'N2502', 'T2502']);
      expect((await page(5999, 2)).truncated).toBeUndefined();
    });

    it.each(['anchor', 'overlap'])(
      'keeps the 50-row order across page sizes with %s',
      async (kind) => {
        const names = series('N', 60);
        if (kind === 'anchor') names[0] = id;
        else names[12] = 'T1';
        serve(names, series('T', 60));
        const all = await page(0, 50);
        expect(all.ids.slice(0, 3)).toEqual(
          kind === 'anchor' ? ['T1', 'N2', 'T2'] : ['N1', 'T1', 'N2'],
        );
        if (kind === 'overlap') {
          expect(all.related[1]?.similarity_signals).toEqual(['name: Pilot', 'topic: Aviation']);
          expect(items(all.text).slice(3, 5)).toEqual(['name: Pilot', 'topic: Aviation']);
        }
        for (const limit of [1, 5, 10, 25]) {
          const walk: string[] = [];
          for (let start = 0; start < 50; start += limit)
            walk.push(...(await page(start, limit)).ids);
          expect(walk).toEqual(all.ids);
        }
      },
    );

    it.each([0, 999, 1999, 2999, 3999])(
      'fills a stalled singleton at %i under the original deadline',
      async (start) => {
        const search = serve([], [id, ...series('T', 6000)]);
        expect((await page(start, 1)).ids).toEqual([`T${start + 1}`]);
        const calls = search.mock.calls.filter(([p]) => p.filters?.[0]?.field === 'topic');
        expect(calls.at(-1)?.[0]).toMatchObject(
          start === 0 ? { start: 0, rows: 2 } : { start: start + 1, rows: 1 },
        );
        expect(new Set(search.mock.calls.map((call) => call[2])).size).toBe(1);
      },
    );

    it('advances by a short page without a second chunk and stops at the per-signal cap', async () => {
      const search = serve([], [id, ...series('T', 6000)]);
      const first = await page(0, 1000);
      expect(first).toMatchObject({
        shown: 999,
        notice: expect.stringContaining('Advance start to 999'),
      });
      expect(search).toHaveBeenCalledTimes(2);
      expect((await page(999, 2)).ids).toEqual(['T1000', 'T1001']);
      const end = await page(4999, 1);
      expect(end).toMatchObject({ truncated: true, shown: 0, truncationCeiling: 5000 });
      expect(end.notice).not.toMatch(/Advance start|Try start/);
      expect(search.mock.calls.every(([p]) => p.start + p.rows <= 5000)).toBe(true);
    });

    it('drops a signal whose deferred read times out, retaining the successful signal', async () => {
      const common = [id, ...series('N', 999)];
      const search = serve([...common, 'missed'], [...common, 'found']);
      const read = search.getMockImplementation()!;
      search.mockImplementation(async (params, ctx, deadline) => {
        if (params.start === 1000 && params.filters?.[0]?.field === 'name') {
          throw timeout('SECRET');
        }
        return read(params, ctx, deadline);
      });
      const result = await page(999, 1);
      expect(result.ids).toEqual(['found']);
      expect(result.signals.map((s) => s.signal)).toEqual(['topic: Aviation']);
      expect(result.notice).toContain('name: Pilot (timeout)');
      expect(result.text).not.toContain('SECRET');
      expect(result.truncated).toBeUndefined();
    });

    it('stops at an exhausted chunk boundary without an extra request', async () => {
      const search = serve([], [id, ...series('T', 999)]);
      const result = await page(999, 1);
      expect(result.ids).toEqual([]);
      expect(result.truncated).toBeUndefined();
      expect(result.notice).not.toMatch(/Advance start|Try start/);
      expect(search).toHaveBeenCalledTimes(2);
    });

    it('names all outstanding tails, including a duplicate-only signal', async () => {
      const common = series('N', 5001);
      serve(common, common);
      const result = await page(4999, 1);
      expect(result.ids).toEqual(['N5000']);
      expect(result.truncationCeiling).toBe(10000);
      expect(result.notice).toContain('name: Pilot');
      expect(result.notice).toContain('topic: Aviation');
      expect(result.notice).not.toContain('Advance start');
    });

    it.each([
      ['empty', 1500, 1000, 0, 3],
      ['repeated', 6000, 1000, 0, 3],
      ['short', 6000, 4999, 0, 6],
      ['repeated', 5000, 5000, 0, 6],
      ['short', 6000, 2000, 6000, 6],
    ] as const)(
      'reports an incomplete signal after a %s chunk with %i matches at offset %i',
      async (kind, total, start, nameCount, calls) => {
        const search = serve(series('N', nameCount), series('T', total));
        const read = search.getMockImplementation()!;
        search.mockImplementation(async (params, ctx, deadline) => {
          if (params.start !== 1000 || params.filters?.[0]?.field !== 'topic') {
            return read(params, ctx, deadline);
          }
          const rows = kind === 'empty' ? 0 : kind === 'short' ? 999 : params.rows;
          return read({ ...params, start: kind === 'repeated' ? 0 : 1000, rows }, ctx, deadline);
        });
        const result = await page(start, 1);
        expect(result.related).toHaveLength(nameCount ? 1 : 0);
        expect(result.truncated).toBe(true);
        expect(result.notice).toContain('incomplete');
        expect(result.notice).toContain('topic: Aviation');
        expect(result.notice).toContain('search_continuation');
        expect(result.notice).toContain('start: 0');
        expect(result.notice).not.toMatch(/Advance start|end here|start: 5000/);
        expect(search).toHaveBeenCalledTimes(calls);
      },
    );

    it('counts a duplicate-only prefix whose next chunk extends the merge', async () => {
      const common = series('N', 1000);
      serve(common, [...common, 'new']);
      expect(await page(0, 1000)).toMatchObject({
        truncated: true,
        shown: 1000,
        truncationCeiling: 2001,
      });
      const last = await page(1000, 1000);
      expect(last.ids).toEqual(['new']);
      expect(last.truncated).toBeUndefined();
    });

    it('walks past 5000, then points only to the outstanding signal at its actual offset', async () => {
      serve([id, ...series('N', 5)], series('T', 8925));
      const ids: string[] = [];
      for (const start of [0, 1000, 2000, 3000, 4000, 5000, 5005]) {
        const result = await page(start, 1000);
        expect(result).toMatchObject({
          truncated: true,
          shown: Math.min(1000, 5005 - start),
          truncationCeiling: 5006,
        });
        ids.push(...result.ids);
        if (start < 5000) {
          expect(result.notice).toContain(`Advance start to ${start + 1000}`);
        } else {
          expect(result.notice).not.toMatch(/Advance start|Try start|name: Pilot/);
          expect(result.notice).toContain('topic: Aviation');
          expect(result.notice).toContain('signals[].search_continuation');
          expect(result.notice).toContain('smithsonian_search_objects');
          expect(result.notice).toContain('start: 5000');
          expect(result.signals[1]?.row_count).toBe(8925);
        }
      }
      expect(ids).toHaveLength(5005);
      expect(new Set(ids).size).toBe(5005);
    });
  });

  it.each(['empty', 'page', 'mixed', 'key', 'timeout'] as const)(
    'offers recovery only for the failed signals it applies to (%s)',
    async (kind) => {
      const search = vi
        .fn()
        .mockRejectedValueOnce(
          kind === 'key'
            ? forbidden('PRIVATE', { reason: 'api_key_rejected' })
            : kind === 'timeout'
              ? timeout('PRIVATE')
              : invalidParams('PRIVATE', { reason: 'request_rejected' }),
        );
      if (kind === 'mixed') search.mockRejectedValueOnce(timeout('PRIVATE'));
      search.mockResolvedValue(
        kind === 'page' ? { rows: makeRelatedRows(), rowCount: 2 } : { rows: [], rowCount: 0 },
      );
      fanoutService(search);
      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        limit: 1,
      });
      expect(result.isError).not.toBe(true);
      const notice = (result.structuredContent as { notice: string }).notice;
      expect(notice).toContain('culture: American');
      expect(notice).not.toContain('PRIVATE');
      expect(quotes(textOf(result))).toContain(notice);
      if (kind === 'timeout') {
        expect(notice).toContain('timeout');
        expect(notice).toMatch(/retry/i);
      } else if (kind === 'key') {
        expect(notice).toContain('api_key_rejected');
        expect(notice).toContain('SMITHSONIAN_API_KEY');
        expect(notice).not.toMatch(/retry this call/i);
      } else {
        expect(notice).toContain('request_rejected');
        expect(notice).toContain('smithsonian_search_objects');
        if (kind === 'mixed') {
          expect(notice).toContain('timeout');
          expect(notice).toMatch(/retry.*temporar/i);
        } else {
          expect(notice).not.toMatch(/retry/i);
        }
      }
      if (kind === 'page') {
        expect(notice).toContain('Advance start to 1');
        expect(result.structuredContent).toMatchObject({
          related: [{ record_id: 'nasm_RELATED001' }],
        });
      } else {
        expect(notice).not.toContain('signals[].search_continuation');
      }
    },
  );

  it('discloses partial failures safely together with paging guidance', async () => {
    const search = vi
      .fn()
      .mockImplementation(({ filters }) =>
        filters[0]?.field === 'culture'
          ? Promise.reject(new Error('SECRET upstream body'))
          : Promise.resolve({ rows: makeRelatedRows(), rowCount: 100 }),
      );
    fanoutService(search);
    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001', limit: 1 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('culture: American'),
      truncated: true,
    });
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('failed');
    expect(text).toContain('search_continuation');
    expect(text).not.toContain('SECRET');
  });

  it('propagates the first all-failed signal in input order', async () => {
    const first = new Error('first failure');
    fanoutService(
      vi.fn().mockRejectedValueOnce(first).mockRejectedValue(new Error('later failure')),
    );
    await expect(
      smithsonianFindRelated.handler(
        smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
        createMockContext({ errors: smithsonianFindRelated.errors }),
      ),
    ).rejects.toBe(first);
  });

  it.each(['no signals', 'no matches', 'past end', 'partial empty'])(
    'explains empty related results: %s',
    async (kind) => {
      const raw = kind === 'no signals' ? { title: 'Sparse', content: {} } : makeAnchorRaw();
      const search = vi.fn().mockResolvedValue({
        rows: kind === 'past end' ? makeRelatedRows() : [],
        rowCount: kind === 'past end' ? 2 : 0,
      });
      if (kind === 'partial empty') search.mockRejectedValueOnce(new Error('SECRET'));
      fanoutService(search, raw);
      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        start: kind === 'past end' ? 10 : 0,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ related: [], notice: expect.any(String) });
      expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toMatch(
        /try|search|start/i,
      );
    },
  );

  it.each(['before', 'mixed', 'all failed'])(
    'never degrades cancellation into success: %s',
    async (kind) => {
      let controller = new AbortController();
      let calls = 0;
      const search = vi.fn().mockImplementation(async () => {
        calls++;
        if (kind === 'mixed' && calls === 1) return { rows: makeRelatedRows(), rowCount: 2 };
        controller.abort();
        if (kind !== 'before') throw new Error('SECRET');
        return { rows: makeRelatedRows(), rowCount: 2 };
      });
      fanoutService(search);
      if (kind === 'before') controller.abort();
      const pending = smithsonianFindRelated.handler(
        smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
        createMockContext({ errors: smithsonianFindRelated.errors, signal: controller.signal }),
      );
      await expect(pending).rejects.toBeDefined();
      controller = new AbortController();
      calls = 0;
      if (kind === 'before') controller.abort();
      const result = await runToolContract(
        smithsonianFindRelated,
        { id: 'nasm_TEST001' },
        { context: { signal: controller.signal } },
      );
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.RequestCancelled },
      });
      expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toMatch(
        /cancel|abort/i,
      );
    },
  );
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('discloses a later-chunk failure without retaining a gapped signal', async () => {
    const search = vi.fn().mockImplementation(async ({ start, rows, filters }) => {
      if (start > 0 && filters[0]?.field === 'culture') throw new Error('SECRET chunk failure');
      return {
        rows: Array.from({ length: rows }, (_, i) => ({
          ...makeRelatedRows()[0]!,
          record_id: `record-${start + i}`,
        })),
        rowCount: 2000,
      };
    });
    fanoutService(search);
    const result = await runToolContract(smithsonianFindRelated, {
      id: 'nasm_TEST001',
      start: 1000,
      limit: 1,
    });
    expect(result.isError).not.toBe(true);
    const output = result.structuredContent as {
      signals: Array<{ signal: string }>;
      notice: string;
    };
    expect(output.signals.length).toBeGreaterThan(0);
    expect(output.signals.some((s) => s.signal.startsWith('culture:'))).toBe(false);
    expect(output.notice).toContain('culture: American');
    expect(output.notice).toContain('failed');
    expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).not.toContain(
      'SECRET',
    );
    expect(search.mock.calls.some(([params]) => params.start === 1000)).toBe(true);
  });

  it('bounds and flattens failed signal labels without relaying thrown text', async () => {
    const raw = makeAnchorRaw();
    raw.content!.indexedStructured!.culture = ['long\n'.repeat(1000)];
    fanoutService(
      vi
        .fn()
        .mockRejectedValueOnce(new Error('PRIVATE upstream body'))
        .mockResolvedValue({ rows: [], rowCount: 0 }),
      raw,
    );
    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('unavailable');
    expect(notice).not.toContain('\n');
    expect(notice).not.toContain('PRIVATE');
    expect(notice.length).toBeLessThan(600);
  });

  it('carries a failed signal label raw in structuredContent.notice', async () => {
    // structuredContent carries catalog text as written; escaping it for Markdown belongs
    // to the content[] render.
    const raw = makeAnchorRaw();
    raw.content!.indexedStructured!.culture = ['Plains *Indian*'];
    fanoutService(
      vi
        .fn()
        .mockImplementation(({ filters }) =>
          filters[0]?.field === 'culture'
            ? Promise.reject(new Error('down'))
            : Promise.resolve({ rows: makeRelatedRows(), rowCount: 2 }),
        ),
      raw,
    );
    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('culture: Plains *Indian* (unavailable)');
  });

  it('describes anchor-only fetched windows without claiming the full signal is empty', async () => {
    const service = fanoutService(vi.fn());
    vi.mocked(service.search).mockResolvedValue({
      rows: [service.toSummary(makeAnchorRaw())],
      rowCount: 10,
    });
    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001', limit: 1 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      related: [],
      signals: expect.arrayContaining([expect.objectContaining({ row_count: 10 })]),
      notice: expect.stringContaining('fetched windows'),
    });
    expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toContain(
      'search_continuation',
    );
  });

  it('returns related objects for a valid anchor ID', async () => {
    const anchorRaw = makeAnchorRaw();
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor Object',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi.fn().mockResolvedValue({ rows: makeRelatedRows(), rowCount: 2 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.anchor.record_id).toBe('nasm_TEST001');
    expect(result.anchor.title).toBe('Anchor Object');
    expect(result.related.length).toBeGreaterThan(0);
    expect(result.search_signals_used.length).toBeGreaterThan(0);
    // Anchor should not appear in related
    for (const rel of result.related) {
      expect(rel.record_id).not.toBe('nasm_TEST001');
    }
  });

  it('throws invalid_id for empty ID', async () => {
    const result = await runToolContract(smithsonianFindRelated, { id: '   ' });
    const expectedHint = smithsonianFindRelated.errors?.find(
      (e) => e.reason === 'invalid_id',
    )?.recovery;
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_id', recovery: { hint: expectedHint } } },
    });
    expect(textOf(result)).toContain('(reason invalid_id)');
    expect(textOf(result)).toContain(expectedHint);
  });

  it('propagates not_found with reason and recovery from the service (issues #10, #25)', async () => {
    // find_related fetches the anchor via getContent; the stand-in mirrors the real
    // service throw site — reason only — and the framework fills the declared hint.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockRejectedValue(
        notFound('No Smithsonian object found for ID "nasm_GONE".', {
          recordId: 'nasm_GONE',
          reason: 'not_found',
        }),
      ),
      toSummary: vi.fn(),
      search: vi.fn(),
    } as unknown as svcModule.SmithsonianService);

    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_GONE' });
    const expectedHint = smithsonianFindRelated.errors?.find(
      (e) => e.reason === 'not_found',
    )?.recovery;
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'not_found', recovery: { hint: expectedHint } },
      },
    });
  });

  it('deduplicates results — no duplicate record_ids', async () => {
    const anchorRaw = makeAnchorRaw();
    // Fan-out returns overlapping results
    const duplicated = [...makeRelatedRows(), makeRelatedRows()[0]!];
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor Object',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi.fn().mockResolvedValue({ rows: duplicated, rowCount: duplicated.length }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    const ids = result.related.map((r) => r.record_id);
    const unique = new Set(ids);
    expect(ids.length).toBe(unique.size);
  });

  it('caps results at the limit', async () => {
    const anchorRaw = makeAnchorRaw();
    // 15 distinct related objects
    const manyRelated: ObjectSummary[] = Array.from({ length: 15 }, (_, i) => ({
      record_id: `nasm_MANY${i + 1}`,
      title: `Many ${i + 1}`,
      unit_code: 'NASM',
      museum_name: 'National Air and Space Museum',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      }),
      search: vi.fn().mockResolvedValue({ rows: manyRelated, rowCount: 15 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 5 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.related.length).toBeLessThanOrEqual(5);
  });

  it('interleaves fan-out signals so each contributes before any backfills', async () => {
    // Setup: anchor has culture + maker + topic signals.
    // Each fan-out returns distinct non-overlapping results.
    const anchorRaw = makeAnchorRaw();
    const anchorSummary = {
      record_id: 'nasm_TEST001',
      title: 'Anchor',
      unit_code: 'NASM',
      museum_name: 'National Air and Space Museum',
      is_cc0: true,
      has_cc0_images: true,
      has_media: true,
    };

    // Build distinct result sets per signal
    const cultureResults: ObjectSummary[] = Array.from({ length: 5 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    const makerResults: ObjectSummary[] = Array.from({ length: 5 }, (_, i) => ({
      record_id: `maker_${i + 1}`,
      title: `Maker Object ${i + 1}`,
      unit_code: 'NMAH',
      museum_name: 'National Museum of American History',
      is_cc0: false,
      has_cc0_images: true,
      has_media: true,
    }));
    const topicResults: ObjectSummary[] = Array.from({ length: 5 }, (_, i) => ({
      record_id: `topic_${i + 1}`,
      title: `Topic Object ${i + 1}`,
      unit_code: 'NMNH',
      museum_name: 'National Museum of Natural History',
      is_cc0: true,
      has_cc0_images: true,
      has_media: true,
    }));

    // Each search call returns a different result set based on call order
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: cultureResults, rowCount: 5 })
      .mockResolvedValueOnce({ rows: makerResults, rowCount: 5 })
      .mockResolvedValueOnce({ rows: topicResults, rowCount: 5 })
      .mockResolvedValue({ rows: [], rowCount: 0 });

    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue(anchorSummary),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    // Limit to 6 — with round-robin we expect 2 from each signal (culture, maker, topic)
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 6 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.related.length).toBe(6);

    // Verify each signal contributes at least one result
    const signalsRepresented = new Set(result.related.flatMap((r) => r.similarity_signals));
    expect(signalsRepresented.has('culture: American')).toBe(true);
    expect(signalsRepresented.has('manufacturer: Lockheed')).toBe(true);
    expect(signalsRepresented.has('topic: Aviation')).toBe(true);
  });

  it('returns empty related array when all fan-out searches return only the anchor or no hits', async () => {
    // Design spec: "Returns up to 20 related objects ... empty when no related objects were found."
    // If every fan-out search result only contains the anchor ID (already in seen set),
    // the deduplicated result must be an empty array — not an error.
    const anchorRaw = makeAnchorRaw();
    const anchorSummary = {
      record_id: 'nasm_TEST001',
      title: 'Anchor Object',
      unit_code: 'NASM',
      museum_name: 'National Air and Space Museum',
      is_cc0: true,
      has_cc0_images: true,
      has_media: true,
    };
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue(anchorSummary),
      // Every search returns only the anchor itself — all deduplicated away
      search: vi.fn().mockResolvedValue({
        rows: [{ ...anchorSummary }],
        rowCount: 1,
      }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' });
    const result = await smithsonianFindRelated.handler(input, ctx);

    // Must not throw — empty related is a valid outcome, not an error
    expect(result.related).toHaveLength(0);
    expect(result.anchor.record_id).toBe('nasm_TEST001');
    expect(result.search_signals_used.length).toBeGreaterThan(0);
  });

  it('non-truncated result validates against the effective output schema (issue #13)', async () => {
    // Few related, high limit → related.length >= totalCandidates, so no
    // truncation enrichment is written. The framework validates
    // output.extend(enrichment); required-but-unpopulated enrichment fields
    // (the pre-fix contract) threw on this path.
    const anchorRaw = makeAnchorRaw();
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor Object',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi.fn().mockResolvedValue({ rows: makeRelatedRows(), rowCount: 2 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    const effectiveOutput = smithsonianFindRelated.output.extend(
      smithsonianFindRelated.enrichment!,
    );
    expect(() => effectiveOutput.parse(result)).not.toThrow();
  });

  it('accumulates every similarity signal when an object surfaces under distinct fan-out signals (issue #19)', async () => {
    // Same record_id is returned by the culture fan-out AND the topic fan-out.
    // The merged entry must carry BOTH signals, deduped to one related object.
    const anchorRaw = makeAnchorRaw();
    const shared: ObjectSummary = {
      record_id: 'nmai_SHARED',
      title: 'Shared Object',
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: true,
      has_media: true,
    };
    // Fan-out order for this anchor: culture, maker, topic, period+type.
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: [shared], rowCount: 1 }) // culture: American
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // manufacturer: Lockheed
      .mockResolvedValueOnce({ rows: [shared], rowCount: 1 }) // topic: Aviation
      .mockResolvedValue({ rows: [], rowCount: 0 }); // period + type
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    const sharedEntries = result.related.filter((r) => r.record_id === 'nmai_SHARED');
    expect(sharedEntries).toHaveLength(1); // deduped to a single related object
    const signals = sharedEntries[0]?.similarity_signals ?? [];
    expect(signals).toContain('culture: American');
    expect(signals).toContain('topic: Aviation');
  });

  it('fetches each fan-out from the top with a page-covering row count, not the raw start (issue #18)', async () => {
    // start offsets the MERGED interleave, not the upstream query. Every fan-out must
    // fetch from row 0 with enough rows to cover start+limit (capped at MAX_FETCH_PER_SIGNAL),
    // so the fetched-but-unshown candidates the merge skips are never permanently dropped.
    const anchorRaw = makeAnchorRaw();
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20, start: 10 });
    await smithsonianFindRelated.handler(input, ctx);

    expect(searchFn).toHaveBeenCalled();
    // One extra row covers the anchor when it occurs in the fetched prefix.
    for (const call of searchFn.mock.calls) {
      expect(call[0]).toMatchObject({ start: 0, rows: 31 });
    }
  });

  it('issues a single chunk-of-one call per signal for a shallow default request (issue #18)', async () => {
    // The default page and the extra row fit in one chunk.
    const anchorRaw = makeAnchorRaw();
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    // makeAnchorRaw drives four fan-outs (culture, maker, topic, period+type).
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' });
    await smithsonianFindRelated.handler(input, ctx);

    // Exactly one call per fan-out — no chunking round-trips on a shallow request.
    expect(searchFn).toHaveBeenCalledTimes(4);
    for (const call of searchFn.mock.calls) {
      expect(call[0]).toMatchObject({ start: 0, rows: 11 });
    }
  });

  it('reaches a deep page past the old 100-row per-signal wall (issue #18)', async () => {
    // Regression for the reopened gap: with MAX_FETCH_PER_SIGNAL = 100 a single signal
    // could reach at most ~100 candidates, so start:300 returned []. The chunked fetch
    // targets start+limit rows from the top, so start:300 must return real, contiguous
    // results.
    const anchorRaw = makeAnchorRaw();
    const fullSeq: ObjectSummary[] = Array.from({ length: 400 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    // Only the culture fan-out yields rows; upstream returns a stable top-`rows` prefix
    // from start:0 (the deep fetch never offsets the upstream query for depths ≤ 1 chunk).
    const searchFn = vi
      .fn()
      .mockImplementation((params: { rows: number; start: number; filters?: FacetFilter[] }) =>
        Promise.resolve(
          params.filters?.some((f) => f.field === 'culture')
            ? {
                rows: fullSeq.slice(params.start, params.start + params.rows),
                rowCount: fullSeq.length,
              }
            : { rows: [], rowCount: 0 },
        ),
      );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Museum of the American Indian',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const deep = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20, start: 300 }),
      ctx,
    );
    const next = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20, start: 320 }),
      ctx,
    );

    const deepIds = deep.related.map((r) => r.record_id);
    const nextIds = next.related.map((r) => r.record_id);
    // Real results past row 300 — not the pre-fix empty page.
    expect(deepIds).toEqual(Array.from({ length: 20 }, (_, i) => `culture_${i + 301}`));
    // Advancing continues contiguously, gap-free.
    expect(nextIds).toEqual(Array.from({ length: 20 }, (_, i) => `culture_${i + 321}`));
    expect([...deepIds, ...nextIds]).toEqual(
      Array.from({ length: 40 }, (_, i) => `culture_${i + 301}`),
    );
  });

  it('splits a deep fetch into ≤1000-row chunks and concatenates in order (issue #18)', async () => {
    // A signal with more than 1000 upstream matches, paged deep enough that neededDepth
    // exceeds one chunk (start:1000 + limit:20 + 1 = 1021), must fetch wave 1 at
    // start:0 and a parallel wave 2 at start:1000, concatenated in ascending order — a
    // single call requesting >1000 rows would silently collapse upstream.
    const anchorRaw = makeAnchorRaw();
    const fullSeq: ObjectSummary[] = Array.from({ length: 1500 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    // Slice by BOTH start and rows so wave 2 (start:1000) returns the correct window.
    const searchFn = vi
      .fn()
      .mockImplementation((params: { rows: number; start: number; filters?: FacetFilter[] }) =>
        Promise.resolve(
          params.filters?.some((f) => f.field === 'culture')
            ? {
                rows: fullSeq.slice(params.start, params.start + params.rows),
                rowCount: fullSeq.length,
              }
            : { rows: [], rowCount: 0 },
        ),
      );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Museum of the American Indian',
        is_cc0: false,
        has_cc0_images: false,
        has_media: false,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const result = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20, start: 1000 }),
      ctx,
    );

    // The page at start:1000 is the deep window, concatenated in order across the chunk seam.
    const ids = result.related.map((r) => r.record_id);
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => `culture_${i + 1001}`));

    // The culture signal was fetched in two chunks: wave 1 (start:0, rows:1000) then
    // wave 2 (start:1000, rows:21). Both start values were requested; the >1000-row
    // single call was never issued.
    const cultureCalls = searchFn.mock.calls
      .map((c) => c[0] as { start: number; rows: number; filters?: FacetFilter[] })
      .filter((p) => p.filters?.some((f) => f.field === 'culture'));
    expect(cultureCalls.map((p) => p.start)).toEqual([0, 1000]);
    expect(cultureCalls.find((p) => p.start === 0)?.rows).toBe(1000);
    expect(cultureCalls.find((p) => p.start === 1000)?.rows).toBe(21);
    for (const p of cultureCalls) {
      expect(p.rows).toBeLessThanOrEqual(1000);
    }
  });

  it('caps truncationCeiling at the per-signal reach when a signal exceeds it (issue #18)', async () => {
    // A signal reporting more upstream matches than MAX_FETCH_PER_SIGNAL (5000) can only
    // ever surface the first 5000 through paging, so the disclosed ceiling must be the
    // capped reach (5000), not the raw upstream count — the ceiling stays equal to a
    // position start can actually reach. truncated stays true (more remains upstream).
    const anchorRaw = makeAnchorRaw();
    const cultureRows: ObjectSummary[] = Array.from({ length: 20 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    const searchFn = vi.fn().mockImplementation((params: { filters?: FacetFilter[] }) =>
      Promise.resolve(
        params.filters?.some((f) => f.field === 'culture')
          ? { rows: cultureRows, rowCount: 8000 } // far more upstream than the 5000 reach
          : { rows: [], rowCount: 0 },
      ),
    );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Museum of the American Indian',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.related).toHaveLength(20);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    // Capped reach (5000), NOT the raw 8000 upstream count.
    expect(enrichment.truncationCeiling).toBe(5000);
  });

  it('surfaces truncationCeiling from upstream rowCount when a signal has more upstream (issue #18)', async () => {
    // Culture fan-out returns a full fetched page (20 rows at limit 20) but reports 215
    // total upstream — the disclosure must fire because more matches remain past the
    // fetch, and truncationCeiling must reflect the summed upstream count.
    const anchorRaw = makeAnchorRaw();
    const cultureRows: ObjectSummary[] = Array.from({ length: 20 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: cultureRows, rowCount: 215 }) // culture — more upstream
      .mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.related).toHaveLength(20);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(20);
    expect(enrichment.truncationCeiling).toBe(215);
  });

  it('does not report truncated when a page lands on the exact end of the interleaved sequence (issue #18 regression)', async () => {
    // A single signal has exactly 15 related objects, all fetched (rowCount 15). Paging
    // to start=10 with limit=5 returns the last 5 (merged indices 10-14) — the exact
    // tail. Nothing more is interleaved or fetchable upstream, so truncated must NOT
    // fire. The check compares rowCount to the requested fetch size (not the page-local
    // count), so a trailing page that lands on the end doesn't false-positive.
    const anchorRaw = makeAnchorRaw();
    const fullRows: ObjectSummary[] = Array.from({ length: 15 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    // Model upstream: only the culture fan-out yields rows, returning a stable top-N
    // prefix from start:0 (rowCount is the full 15 — everything is fetchable).
    const searchFn = vi
      .fn()
      .mockImplementation((params: { rows: number; filters?: FacetFilter[] }) =>
        Promise.resolve(
          params.filters?.some((f) => f.field === 'culture')
            ? { rows: fullRows.slice(0, params.rows), rowCount: fullRows.length }
            : { rows: [], rowCount: 0 },
        ),
      );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 5, start: 10 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.related).toHaveLength(5);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBeUndefined();
  });

  it('reconstructs the full sequence — page(start:0) ++ page(start:L) equals page(start:0, limit:2L) (issue #18)', async () => {
    // The load-bearing correctness proof: paging must be gap-free AND overlap-free, so
    // concatenating two half-limit pages must equal one double-limit page fetched from
    // the top — a "distinct next page" check alone passes even when a gap silently drops
    // objects. A single signal exposes a stable ordered sequence upstream; each fan-out
    // fetches from start:0 (the offset is applied to the merged interleave).
    const anchorRaw = makeAnchorRaw();
    const fullSeq: ObjectSummary[] = Array.from({ length: 30 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    // Only the culture fan-out yields rows; upstream returns a stable top-`rows` prefix
    // from row 0, exactly as the real API does when queried with start:0.
    const searchFn = vi
      .fn()
      .mockImplementation((params: { rows: number; filters?: FacetFilter[] }) =>
        Promise.resolve(
          params.filters?.some((f) => f.field === 'culture')
            ? { rows: fullSeq.slice(0, params.rows), rowCount: fullSeq.length }
            : { rows: [], rowCount: 0 },
        ),
      );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const first = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 10 }),
      ctx,
    );
    const second = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 10, start: 10 }),
      ctx,
    );
    const full = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 }),
      ctx,
    );

    const firstIds = first.related.map((r) => r.record_id);
    const secondIds = second.related.map((r) => r.record_id);
    const fullIds = full.related.map((r) => r.record_id);
    // Page 1 is the first 10 of the interleaved sequence; page 2 is the next 10.
    expect(firstIds).toEqual(Array.from({ length: 10 }, (_, i) => `culture_${i + 1}`));
    expect(secondIds).toEqual(Array.from({ length: 10 }, (_, i) => `culture_${i + 11}`));
    // Reconstruction: the two half pages concatenate to exactly the one double page —
    // proves no gap and no overlap at the seam, byte-identical by record_id sequence.
    expect([...firstIds, ...secondIds]).toEqual(fullIds);
    // Every fan-out fetched from the top; start never leaked into the upstream query.
    for (const call of searchFn.mock.calls) {
      expect(call[0].start).toBe(0);
    }
  });

  it('discloses each fan-out signal with its uncapped upstream row_count (issue #18)', async () => {
    // The merged interleave reaches at most MAX_FETCH_PER_SIGNAL (5000) rows per
    // signal, so a broad signal has matches no `start` on this tool can retrieve.
    // row_count is the uncapped truth; truncationCeiling stays the capped reach, and
    // the two must be allowed to disagree.
    const anchorRaw = makeAnchorRaw();
    // Every fan-out returns a distinct row so all four become contributing buckets —
    // the ceiling sums only buckets that surfaced candidates.
    const row = (id: string): ObjectSummary => ({
      record_id: id,
      title: id,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    });
    const searchFn = vi
      .fn()
      .mockImplementation((params: { query: string; filters?: FacetFilter[] }) => {
        if (params.filters?.some((f) => f.field === 'culture'))
          return Promise.resolve({ rows: [row('culture_1')], rowCount: 14662 });
        if (params.query === 'Lockheed')
          return Promise.resolve({ rows: [row('maker_1')], rowCount: 199 });
        if (params.filters?.some((f) => f.field === 'topic'))
          return Promise.resolve({ rows: [row('topic_1')], rowCount: 63 });
        return Promise.resolve({ rows: [row('period_1')], rowCount: 12 });
      });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 });
    const result = await smithsonianFindRelated.handler(input, ctx);

    expect(result.signals.map((s) => s.signal)).toEqual(result.search_signals_used);
    expect(result.signals.map((s) => s.row_count)).toEqual([14662, 199, 63, 12]);
    // The ceiling caps each signal at the 5,000 reach; row_count does not.
    expect(getEnrichment(ctx).truncationCeiling).toBe(5000 + 199 + 63 + 12);
    expect(result.signals[0]?.row_count).toBeGreaterThan(5000);
  });

  it('signal continuations reproduce each fan-out as smithsonian_search_objects input (issue #18)', async () => {
    // Every fan-out query has a 1:1 equivalent in smithsonian_search_objects's query/filters
    // shape — the retrieval path past this tool's per-signal reach. Each of the four
    // signal kinds maps differently, so all four are pinned.
    const anchorRaw = makeAnchorRaw();
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 7 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const input = smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' });
    const result = await smithsonianFindRelated.handler(input, ctx);

    const bySignal = new Map(result.signals.map((s) => [s.signal, s.search_continuation]));
    // culture is a filter-only signal: no free text, one structured filter.
    expect(bySignal.get('culture: American')).toEqual({
      query: '',
      filters: { culture: 'American' },
    });
    // A freetext-sourced named party stays a plain free-text query with no filters,
    // labeled from the entry's own label rather than a hardcoded "maker" (issue #43).
    expect(bySignal.get('manufacturer: Lockheed')).toEqual({ query: 'Lockheed' });
    // topic is an indexed facet, so its fan-out is a filter, not free text (issue #44).
    expect(bySignal.get('topic: Aviation')).toEqual({
      query: '',
      filters: { topic: 'Aviation' },
    });
    // period+type carries both constraints structurally.
    expect(bySignal.get('period: 1960s, type: Aircraft')).toEqual({
      query: '',
      filters: { date: '1960s', object_type: 'Aircraft' },
    });
  });

  it.each([['1000-1099'], ['-2500'], ['BCE 1000s'], ['21st century']])(
    'carries the non-decade period %s structurally in the continuation (issue #36)',
    async (period) => {
      // The `date` filter accepts any indexed date term, so the continuation is the
      // same structured shape whatever the term looks like — no raw-Lucene fallback.
      const anchorRaw = makeAnchorRaw();
      anchorRaw.content!.indexedStructured!.date = [period];
      const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
        toSummary: vi.fn().mockReturnValue({
          record_id: 'nasm_TEST001',
          title: 'Anchor',
          unit_code: 'NASM',
          museum_name: 'National Air and Space Museum',
          is_cc0: true,
          has_cc0_images: true,
          has_media: true,
        }),
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
      const result = await smithsonianFindRelated.handler(
        smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
        ctx,
      );

      const periodSignal = result.signals.find((s) => s.signal.startsWith('period:'));
      expect(periodSignal?.search_continuation).toEqual({
        query: '',
        filters: { date: period, object_type: 'Aircraft' },
      });
      // The continuation must reproduce the fan-out's own upstream call, so the
      // fan-out quotes the date term exactly as the sibling tool would — always,
      // not only when the term contains a space (issue #42).
      const fanOutFilters = searchFn.mock.calls
        .map((call) => (call[0] as { filters: FacetFilter[] }).filters)
        .find((filters) => filters.some((f) => f.field === 'date'));
      expect(fanOutFilters?.map(svcModule.luceneFilter)).toContain(`date:"${period}"`);
      // The whole continuation must parse as smithsonian_search_objects input.
      expect(() =>
        smithsonianSearchObjects.input.parse(periodSignal?.search_continuation),
      ).not.toThrow();
    },
  );

  it('sends the period+type fan-out with the filters in smithsonian_search_objects order', async () => {
    // The continuation replays the fan-out's own search, so it reuses that cached page
    // only when both send the same filters in the same order.
    const anchorRaw = makeAnchorRaw();
    anchorRaw.content!.indexedStructured!.date = ['1960s'];
    anchorRaw.content!.indexedStructured!.object_type = ['Aircraft'];
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const result = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
      createMockContext({ errors: smithsonianFindRelated.errors }),
    );
    const fanOut = searchFn.mock.calls
      .map((call) => (call[0] as { filters: FacetFilter[] }).filters)
      .find((filters) => filters.some((f) => f.field === 'date'));
    const continuation = result.signals.find((s) => s.signal.startsWith('period:'))!;

    searchFn.mockClear();
    await smithsonianSearchObjects.handler(
      smithsonianSearchObjects.input.parse(continuation.search_continuation),
      createMockContext({ errors: smithsonianSearchObjects.errors }),
    );
    const replayed = (searchFn.mock.calls[0]![0] as { filters: FacetFilter[] }).filters;

    expect(fanOut).toEqual([
      { field: 'object_type', value: 'Aircraft' },
      { field: 'date', value: '1960s' },
    ]);
    expect(replayed).toEqual(fanOut);
  });

  it('every signal continuation parses as smithsonian_search_objects input (issue #18)', async () => {
    // The disclosure is only useful if the sibling tool accepts it verbatim.
    const anchorRaw = makeAnchorRaw();
    anchorRaw.content!.indexedStructured!.culture = ['Plains Indian'];
    anchorRaw.content!.indexedStructured!.object_type = ['Crewed spacecraft'];
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 3 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const result = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
      ctx,
    );

    expect(result.signals.length).toBeGreaterThan(0);
    for (const s of result.signals) {
      expect(() => smithsonianSearchObjects.input.parse(s.search_continuation)).not.toThrow();
    }
  });

  it('omits a fan-out whose upstream call failed from signals[] (issue #18)', async () => {
    // A rejected fan-out contributed nothing and has no known row count — disclosing
    // it as zero would understate the signal rather than admit it is unknown.
    const anchorRaw = makeAnchorRaw();
    const searchFn = vi
      .fn()
      .mockImplementation((params: { filters?: FacetFilter[] }) =>
        params.filters?.some((f) => f.field === 'culture')
          ? Promise.reject(new Error('upstream 503'))
          : Promise.resolve({ rows: [], rowCount: 11 }),
      );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const result = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
      ctx,
    );

    expect(result.signals.map((s) => s.signal)).not.toContain('culture: American');
    expect(result.signals.map((s) => s.signal)).toContain('manufacturer: Lockheed');
    // search_signals_used still lists every fan-out attempted.
    expect(result.search_signals_used).toContain('culture: American');
  });

  it('truncation guidance names start and the signal continuation, and survives the enrichment schema (issue #23)', async () => {
    // Two-tier continuation: start pages the merged interleave, signals[] is the only
    // path past a signal's reach. Pre-fix, no `notice` field was declared, so the
    // notice ctx.enrich.truncated() always writes was stripped off the wire entirely.
    const anchorRaw = makeAnchorRaw();
    const cultureRows: ObjectSummary[] = Array.from({ length: 20 }, (_, i) => ({
      record_id: `culture_${i + 1}`,
      title: `Culture Object ${i + 1}`,
      unit_code: 'NMAI',
      museum_name: 'National Museum of the American Indian',
      is_cc0: true,
      has_cc0_images: false,
      has_media: false,
    }));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: vi
        .fn()
        .mockImplementation((params: { filters?: FacetFilter[] }) =>
          Promise.resolve(
            params.filters?.some((f) => f.field === 'culture')
              ? { rows: cultureRows, rowCount: 14662 }
              : { rows: [], rowCount: 0 },
          ),
        ),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    const result = await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001', limit: 20 }),
      ctx,
    );

    const effectiveOutput = smithsonianFindRelated.output.extend(
      smithsonianFindRelated.enrichment!,
    );
    const onTheWire = effectiveOutput.parse({ ...result, ...getEnrichment(ctx) });
    expect(onTheWire.notice).toContain('start');
    expect(onTheWire.notice).toContain('search_continuation');
    expect(onTheWire.notice).not.toBe(
      'Results capped at 20; showing 20. Raise the cap or narrow with filters.',
    );
  });

  describe('named-party signal (issue #43)', () => {
    /**
     * Run the handler against an anchor whose name blocks are set by the caller, and
     * hand back the resulting signals plus every upstream call the fan-out issued.
     * The service is stubbed to a fixed empty result so only signal construction is
     * under test.
     */
    async function signalsFor(anchor: {
      culture?: string[];
      indexedNames?: RawIndexedName[];
      freetextNames?: Array<{ label?: string; content?: string }>;
    }) {
      const anchorRaw = makeAnchorRaw();
      if (anchor.culture) anchorRaw.content!.indexedStructured!.culture = anchor.culture;
      if (anchor.indexedNames) anchorRaw.content!.indexedStructured!.name = anchor.indexedNames;
      anchorRaw.content!.freetext!.name = anchor.freetextNames ?? [];
      const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 4 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
        toSummary: vi.fn().mockReturnValue({
          record_id: 'nasm_TEST001',
          title: 'Anchor',
          unit_code: 'NASM',
          museum_name: 'National Air and Space Museum',
          is_cc0: true,
          has_cc0_images: true,
          has_media: true,
        }),
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
      const result = await smithsonianFindRelated.handler(
        smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
        ctx,
      );
      return {
        result,
        calls: searchFn.mock.calls.map((c) => c[0] as { query: string; filters: FacetFilter[] }),
      };
    }

    it.each([
      ['Collector', 'collector: Krieger, Herbert W.'],
      ['Donor Name', 'donor name: Smithsonian Institution'],
      ['issuing authority', 'issuing authority: United States Post Office'],
    ])('labels a %s entry from its own label, never as a maker', async (label, expected) => {
      // EDAN uses freetext.name for any named party — a collector, a donor, an issuing
      // authority — and maker is a minority of them. The hardcoded label asserted a
      // maker relationship the catalog never claimed.
      const value = expected.slice(expected.indexOf(': ') + 2);
      const { result } = await signalsFor({ freetextNames: [{ label, content: value }] });

      expect(result.search_signals_used).toContain(expected);
      expect(result.search_signals_used.some((s) => s.startsWith('maker:'))).toBe(false);
    });

    it('skips a first entry that duplicates the culture filter and takes the next distinct one', async () => {
      // The NMAI_230201 shape, minus the indexed name: freetext.name[0] is the
      // Culture/People entry, whose value the culture fan-out already runs as a hard
      // filter. Re-running it as free text spends a slot on a duplicate and presents
      // the culture as a named party.
      const donor = 'Major J. A. L. Möller (Jacob A.L. Möller/Monty Möller), Non-Indian, 1883-1957';
      const { result, calls } = await signalsFor({
        culture: ['Dene (Northern Athabascan)'],
        freetextNames: [
          { label: 'Culture/People', content: 'Dene (Northern Athabascan)' },
          { label: 'Previous owner', content: donor },
          { label: 'Donor', content: donor },
        ],
      });

      expect(result.search_signals_used).toContain('culture: Dene (Northern Athabascan)');
      expect(result.search_signals_used).toContain(`previous owner: ${donor}`);
      // The pre-fix output: the culture value relabeled as a maker and re-run as free
      // text, matching 1,604 records against the culture filter's 194.
      expect(result.search_signals_used).not.toContain('maker: Dene (Northern Athabascan)');
      expect(calls.some((c) => c.query === 'Dene (Northern Athabascan)')).toBe(false);
    });

    it('leaves the slot unused when every candidate duplicates the culture filter', async () => {
      // Nothing distinct is left to fan out on, so the signal is dropped rather than
      // emitted as a redundant restatement of the culture filter.
      const { result } = await signalsFor({
        culture: ['Dene (Northern Athabascan)'],
        freetextNames: [
          { label: 'Culture/People', content: 'Dene (Northern Athabascan)' },
          { label: 'Associated Name', content: 'Dene (Northern Athabascan)' },
        ],
      });

      expect(result.search_signals_used).toEqual([
        'culture: Dene (Northern Athabascan)',
        'topic: Aviation',
        'period: 1960s, type: Aircraft',
      ]);
    });

    it('prefers indexedStructured.name as a hard name: filter over the freetext entries', async () => {
      // On NMAI_230201, three freetext entries yield one indexed name from entries [1] and [2].
      const { result, calls } = await signalsFor({
        culture: ['Dene (Northern Athabascan)'],
        indexedNames: ['Möller, Major J. A. L.'],
        freetextNames: [
          { label: 'Culture/People', content: 'Dene (Northern Athabascan)' },
          { label: 'Donor', content: 'Major J. A. L. Möller (…), Non-Indian, 1883-1957' },
        ],
      });

      expect(result.search_signals_used).toContain('name: Möller, Major J. A. L.');
      const nameCall = calls.find((c) => c.filters.some((f) => f.field === 'name'));
      expect(nameCall?.filters.map(svcModule.luceneFilter)).toContain(
        'name:"Möller, Major J. A. L."',
      );
      // A hard filter, not a free-text query.
      expect(nameCall?.query).toBe('');
      expect(calls.some((c) => c.query.includes('Möller'))).toBe(false);
    });

    it('reproduces the indexed-name fan-out through filters.name in the continuation', async () => {
      // filters.name exists on smithsonian_search_objects so this fan-out's
      // search_continuation stays exact — the tool's documented invariant — rather
      // than degrading to a free-text query that matches a different set.
      const { result } = await signalsFor({ indexedNames: ['Warhol, Andy'] });

      const nameSignal = result.signals.find((s) => s.signal.startsWith('name:'));
      expect(nameSignal?.search_continuation).toEqual({
        query: '',
        filters: { name: 'Warhol, Andy' },
      });
      expect(() =>
        smithsonianSearchObjects.input.parse(nameSignal?.search_continuation),
      ).not.toThrow();
    });

    it('reads the wrapped form of an indexed name entry', async () => {
      // Bibliographic and authority records index the name as an object carrying the
      // value under `content` — {type:"author"} on Smithsonian Research Online,
      // {VIAF:"…"} on Libraries authority records — rather than as a bare string.
      // Passed through unread, the object reached luceneField and threw
      // `value.replace is not a function`, failing the whole call.
      const { result, calls } = await signalsFor({
        indexedNames: [{ content: 'Mitchell, Stephanie L.' }, { content: 'Schulkin, Jay' }],
      });

      expect(result.search_signals_used).toContain('name: Mitchell, Stephanie L.');
      const nameCall = calls.find((c) => c.filters.some((f) => f.field === 'name'));
      expect(nameCall?.filters.map(svcModule.luceneFilter)).toContain(
        'name:"Mitchell, Stephanie L."',
      );
      expect(result.signals.find((s) => s.signal.startsWith('name:'))?.search_continuation).toEqual(
        {
          query: '',
          filters: { name: 'Mitchell, Stephanie L.' },
        },
      );
    });

    it('skips a wrapped indexed name with no content and falls back to the freetext block', async () => {
      const { result } = await signalsFor({
        indexedNames: [{}],
        freetextNames: [{ label: 'Collector', content: 'Krieger, Herbert W.' }],
      });

      expect(result.search_signals_used).toContain('collector: Krieger, Herbert W.');
    });

    it.each(['Anonymous Press', 'The Unknown Artist', 'Unidentified (British)', '  Unknown, J.  '])(
      'keeps the complete party value %j in the outgoing query and continuation',
      async (content) => {
        const { result, calls } = await signalsFor({ freetextNames: [{ content }] });
        expect(calls.map((call) => call.query)).toEqual(['', content, '', '']);
        expect(result.signals[1]).toMatchObject({
          signal: `name: ${content}`,
          search_continuation: { query: content },
        });
      },
    );

    it('preserves an indexed Anonymous as a hard filter', async () => {
      const { result, calls } = await signalsFor({
        indexedNames: ['Anonymous'],
        freetextNames: [{ label: 'Publisher', content: 'Anonymous Press' }],
      });
      expect(result.signals[1]?.search_continuation).toEqual({
        query: '',
        filters: { name: 'Anonymous' },
      });
      expect(calls[1]?.filters).toEqual([{ field: 'name', value: 'Anonymous' }]);
    });

    it.each([
      'unknown',
      ' \t[Unidentified?] ',
      '“ANONYMOUS”',
      'maker unknown.',
      'Artist Unknown',
      'not known',
      'Unknown culture',
      'Locality Unknown',
      'Locality Unknown, Locality unknown',
      'Unidentified Man or Men',
      'Unidentified Woman or Women',
      'Unidentified Child or Children',
      ' \t ',
      '???',
    ])('omits the free-text placeholder %j before fan-out', async (content) => {
      const { result, calls } = await signalsFor({ freetextNames: [{ label: 'maker', content }] });
      expect(calls.map((call) => call.query)).toEqual(['', '', '']);
      expect(result.search_signals_used).toEqual([
        'culture: American',
        'topic: Aviation',
        'period: 1960s, type: Aircraft',
      ]);
    });

    it('returns the no-signals notice without searching when only a placeholder remains', async () => {
      const raw = makeAnchorRaw();
      raw.content = { freetext: { name: [{ label: 'maker', content: 'unknown' }] } };
      const service = fanoutService(async () => ({ rows: [], rowCount: 0 }), raw);
      const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });
      expect(service.search).not.toHaveBeenCalled();
      expect(result.structuredContent).toMatchObject({
        signals: [],
        search_signals_used: [],
        related: [],
        notice: expect.stringContaining('no usable metadata signals'),
      });
      expect(textOf(result)).toContain('no usable metadata signals');
      expect(textOf(result)).not.toContain('maker: unknown');
    });

    it('pages the next distinct party with its own role and query after a placeholder', async () => {
      const raw = makeAnchorRaw();
      raw.content = {
        ...raw.content,
        indexedStructured: { culture: ['American'] },
        freetext: {
          name: [
            { label: 'maker', content: 'unknown' },
            { label: 'Culture/People', content: 'American' },
            { label: 'Publisher', content: 'Anonymous Press' },
          ],
        },
      };
      const service = fanoutService(
        async ({ query }) =>
          query ? { rows: makeRelatedRows(), rowCount: 2 } : { rows: [], rowCount: 0 },
        raw,
      );
      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        limit: 1,
        start: 1,
      });
      expect(service.search).toHaveBeenCalledTimes(2);
      expect(service.search).toHaveBeenCalledWith(
        { query: 'Anonymous Press', filters: [], rows: 3, start: 0 },
        expect.anything(),
        expect.anything(),
      );
      const page = smithsonianFindRelated.output.parse(result.structuredContent);
      expect(page.related).toMatchObject([
        { record_id: 'nmah_RELATED002', similarity_signals: ['publisher: Anonymous Press'] },
      ]);
      expect(page.signals[1]?.search_continuation).toEqual({ query: 'Anonymous Press' });
      expect(textOf(result)).toContain('publisher: Anonymous Press');
      expect(textOf(result)).toContain('smithsonian_search_objects { query: "Anonymous Press" }');
      expect(textOf(result)).not.toContain('maker: unknown');
    });

    it('applies the duplicate check to the indexed name too', async () => {
      const { result } = await signalsFor({
        culture: ['Ainu'],
        indexedNames: ['Ainu'],
        freetextNames: [{ label: 'Culture/People', content: 'Ainu' }],
      });

      expect(result.search_signals_used.some((s) => s.startsWith('name:'))).toBe(false);
      expect(result.search_signals_used).toContain('culture: Ainu');
    });
  });

  it('issues the topic fan-out as a hard topic: filter, not free text (issue #44)', async () => {
    const anchorRaw = makeAnchorRaw();
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 1134 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      getContent: vi.fn().mockResolvedValue({ record: anchorRaw }),
      toSummary: vi.fn().mockReturnValue({
        record_id: 'nasm_TEST001',
        title: 'Anchor',
        unit_code: 'NASM',
        museum_name: 'National Air and Space Museum',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      }),
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
    await smithsonianFindRelated.handler(
      smithsonianFindRelated.input.parse({ id: 'nasm_TEST001' }),
      ctx,
    );

    const topicCall = searchFn.mock.calls
      .map((c) => c[0] as { query: string; filters: FacetFilter[] })
      .find((p) => p.filters.some((f) => f.field === 'topic'));
    // Always quoted (issue #42) — 80 of the 133,113 topic terms carry a `"`.
    expect(topicCall?.filters.map(svcModule.luceneFilter)).toEqual(['topic:"Aviation"']);
    expect(topicCall?.query).toBe('');
    expect(searchFn.mock.calls.some((c) => (c[0] as { query: string }).query === 'Aviation')).toBe(
      false,
    );
  });

  it('format renders anchor, related record_ids, and similarity signals', () => {
    const output = {
      anchor: { record_id: 'nasm_TEST001', title: 'Anchor Object', unit_code: 'NASM' },
      related: [
        {
          record_id: 'nasm_RELATED001',
          title: 'Related 1',
          unit_code: 'NASM',
          museum_name: 'National Air and Space Museum',
          is_cc0: true,
          has_cc0_images: true,
          similarity_signals: ['culture: American', 'period: 1960s'],
        },
      ],
      search_signals_used: ['culture: American', 'manufacturer: Lockheed'],
      signals: [
        {
          signal: 'culture: American',
          row_count: 14662,
          search_continuation: { query: '', filters: { culture: 'American' } },
        },
        {
          signal: 'manufacturer: Lockheed',
          row_count: 199,
          search_continuation: { query: 'Lockheed' },
        },
      ],
    };
    const blocks = smithsonianFindRelated.format!(output);
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('nasm_TEST001');
    expect(text).toContain('nasm_RELATED001');
    expect(text).toContain('culture: American');
    expect(text).toContain('manufacturer: Lockheed');
  });

  it('format renders every signal continuation field into content[] (issue #18)', () => {
    // content[]-only clients read format() alone, so the row_count and the exact
    // smithsonian_search_objects arguments must survive the markdown render — a filter key
    // rendered in an exclusive branch would reach structuredContent and nothing else.
    const output = {
      anchor: { record_id: 'nasm_TEST001', title: 'Anchor Object', unit_code: 'NASM' },
      related: [],
      search_signals_used: ['culture: American', 'period: 1960s, type: Aircraft'],
      signals: [
        {
          signal: 'culture: American',
          row_count: 14662,
          search_continuation: { query: '', filters: { culture: 'American' } },
        },
        {
          signal: 'period: 1960s, type: Aircraft',
          row_count: 12,
          search_continuation: {
            query: '',
            filters: { date: '1960s', object_type: 'Aircraft' },
          },
        },
        {
          signal: 'name: Warhol, Andy',
          row_count: 421,
          search_continuation: { query: '', filters: { name: 'Warhol, Andy' } },
        },
        {
          signal: 'topic: Quilts',
          row_count: 1134,
          search_continuation: { query: '', filters: { topic: 'Quilts' } },
        },
      ],
    };
    const text = smithsonianFindRelated.format!(output)
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('');
    expect(text).toContain('14662');
    expect(text).toContain('smithsonian_search_objects');
    expect(text).toContain('culture: "American"');
    // Both filter keys of the same continuation render together, not as alternatives.
    expect(text).toContain('date: "1960s"');
    expect(text).toContain('object_type: "Aircraft"');
    // The two filter keys added for issues #43/#44 reach content[] on the same render.
    expect(text).toContain('name: "Warhol, Andy"');
    expect(text).toContain('topic: "Quilts"');
  });

  it('format renders cleanly when related is empty', () => {
    const output = {
      anchor: { record_id: 'nasm_TEST001', title: 'Anchor Object', unit_code: 'NASM' },
      related: [],
      search_signals_used: ['culture: American'],
      signals: [],
    };
    const blocks = smithsonianFindRelated.format!(output);
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('nasm_TEST001');
    expect(text).toContain('0'); // related count
    expect(blocks).toHaveLength(1);
  });

  describe('upstream markup and entities (issue #49)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it('decodes both the anchor title and every related title, in output and format()', async () => {
      // The real service over a stubbed fetch, dispatched by endpoint: the anchor
      // arrives through getContent/toSummary and the related rows through search,
      // and both projections must decode.
      vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((url: string) => {
          const { pathname } = new URL(url);
          const anchor = pathname.startsWith('/openaccess/api/v1.0/content/');
          if (!anchor && pathname !== '/openaccess/api/v1.0/search') {
            return Promise.reject(new Error('unmocked fetch'));
          }
          const body = anchor
            ? {
                status: 200,
                responseCode: 1,
                response: {
                  id: 'ld1-anchor',
                  title: 'The Sun&#39;s Open Magnetic Flux',
                  unitCode: 'SLA_SRO',
                  url: 'edanmdm:slasro_92924',
                  content: {
                    descriptiveNonRepeating: {
                      record_ID: 'slasro_92924',
                      unit_code: 'SLA_SRO',
                      metadata_usage: { access: 'CC0' },
                    },
                    indexedStructured: { culture: ['American'] },
                  },
                },
              }
            : {
                status: 200,
                responseCode: 1,
                response: {
                  rows: [
                    {
                      id: 'ld1-related',
                      title: 'Pregnant Women&#39;s Concerns Regarding COVID-19',
                      unitCode: 'SLA_SRO',
                      url: 'edanmdm:slasro_171906',
                      content: {
                        descriptiveNonRepeating: {
                          record_ID: 'slasro_171906',
                          unit_code: 'SLA_SRO',
                          metadata_usage: { access: 'CC0' },
                        },
                      },
                    },
                  ],
                  rowCount: 1,
                },
              };
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => body,
            text: async () => JSON.stringify(body),
          });
        }),
      );
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
        new svcModule.SmithsonianService(createInMemoryStorage()),
      );

      const ctx = createMockContext({ errors: smithsonianFindRelated.errors });
      const input = smithsonianFindRelated.input.parse({ id: 'slasro_92924' });
      const result = await smithsonianFindRelated.handler(input, ctx);

      expect(result.anchor.title).toBe("The Sun's Open Magnetic Flux");
      expect(result.related[0]?.title).toBe("Pregnant Women's Concerns Regarding COVID-19");
      const text = smithsonianFindRelated.format!(result)
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('');
      expect(text).toContain("The Sun's Open Magnetic Flux");
      expect(text).toContain("Pregnant Women's Concerns");
      expect(text).not.toContain('&#39;');
    });
  });

  describe('page-size clamp (issue #63)', () => {
    /**
     * Only the culture fan-out matches: `total` objects served the way EDAN pages
     * them, `rows` from `start`, so the requests the tool sends decide what comes back.
     */
    function routeCulture(total: number) {
      const search = vi
        .fn()
        .mockImplementation(
          async ({
            rows,
            start,
            filters,
          }: {
            rows: number;
            start: number;
            filters: FacetFilter[];
          }) =>
            filters[0]?.field === 'culture'
              ? {
                  rows: Array.from(
                    { length: Math.max(0, Math.min(rows, total - start)) },
                    (_, i) => ({ ...makeRelatedRows()[0]!, record_id: `culture_${start + i}` }),
                  ),
                  rowCount: total,
                }
              : { rows: [], rowCount: 0 },
        );
      fanoutService(search);
      return search;
    }

    /** The `limit` property as `tools/list` advertises it, serialized as on the wire. */
    function advertisedLimit(): Record<string, unknown> {
      const schema = smithsonianFindRelated.input['~standard'].jsonSchema.input({
        target: 'draft-2020-12',
      }) as { properties: Record<string, unknown> };
      return JSON.parse(JSON.stringify(schema.properties.limit));
    }

    const CLAMP = 'limit 1500 exceeds the cap of 1000; the page was served with limit 1000.';

    it('serves limit 1500 at 1000: one 1000-row fetch per signal and a 1000-object page', async () => {
      const search = routeCulture(3000);

      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        limit: 1500,
      });

      expect(result.isError).not.toBe(true);
      // Four fan-outs (culture, named party, topic, period+type), each fetched once
      // from the top at the served depth — a 1500-deep fetch would add a second
      // chunk at start 1000 for the culture signal.
      expect(search.mock.calls.map(([params]) => [params.start, params.rows])).toEqual([
        [0, 1000],
        [0, 1000],
        [0, 1000],
        [0, 1000],
      ]);
      const sc = result.structuredContent as {
        related: Array<{ record_id: string }>;
        truncated?: boolean;
        cap?: number;
        notice?: string;
      };
      expect(sc.related).toHaveLength(1000);
      expect(sc.related.at(-1)?.record_id).toBe('culture_999');
      expect(sc).toMatchObject({ truncated: true, cap: 1000 });
      expect(
        sc.notice?.startsWith(
          `${CLAMP} Showing 1000 related objects from offset 0. Advance start to 1000 for the next page.`,
        ),
      ).toBe(true);
      expect(textOf(result)).toContain(CLAMP);
      expect(textOf(result)).toContain('Advance start to 1000 for the next page.');
    });

    it('carries the clamp sentence alone when nothing lies past the clamped page', async () => {
      routeCulture(2);

      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        limit: 1500,
      });

      const sc = result.structuredContent as {
        related: unknown[];
        truncated?: boolean;
        notice?: string;
      };
      expect(sc.related).toHaveLength(2);
      expect(sc.truncated).toBeUndefined();
      expect(sc.notice).toBe(CLAMP);
      expect(textOf(result)).toContain(CLAMP);
    });

    it('serves limit 1000 as asked, with no clamp sentence', async () => {
      const search = routeCulture(3000);

      const result = await runToolContract(smithsonianFindRelated, {
        id: 'nasm_TEST001',
        limit: 1000,
      });

      expect(search.mock.calls.every(([params]) => params.rows === 1000)).toBe(true);
      const sc = result.structuredContent as { related: unknown[]; cap?: number; notice?: string };
      expect(sc.related).toHaveLength(1000);
      expect(sc.cap).toBe(1000);
      expect(sc.notice).toContain('Advance start to 1000 for the next page.');
      expect(sc.notice).not.toContain('exceeds the cap');
    });

    it('advertises limit with no maximum and the clamp wording by default', () => {
      const limit = advertisedLimit();
      expect(limit).toMatchObject({ type: 'integer', minimum: 1, default: 10 });
      expect(limit.maximum).toBeUndefined();
      expect(limit.description).toContain('A value above 1000 is served at 1000 with a notice.');
    });

    describe('with SMITHSONIAN_CLAMP_LIMITS=false', () => {
      beforeEach(() => {
        vi.stubEnv('SMITHSONIAN_CLAMP_LIMITS', 'false');
        loadClampSwitch();
      });
      afterEach(() => {
        vi.unstubAllEnvs();
        loadClampSwitch();
      });

      it('rejects limit 1001 before the anchor fetch and serves limit 1000', async () => {
        const search = routeCulture(3000);
        const service = svcModule.getSmithsonianService();

        const rejected = await runToolContract(smithsonianFindRelated, {
          id: 'nasm_TEST001',
          limit: 1001,
        });
        expect(rejected.isError).toBe(true);
        expect(rejected.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
        });
        expect(textOf(rejected)).toContain('limit');
        expect(service.getContent).not.toHaveBeenCalled();
        expect(search).not.toHaveBeenCalled();

        const served = await runToolContract(smithsonianFindRelated, {
          id: 'nasm_TEST001',
          limit: 1000,
        });
        expect(served.isError).not.toBe(true);
        expect((served.structuredContent as { related: unknown[] }).related).toHaveLength(1000);
      });

      it('advertises maximum 1000 and the strict wording', () => {
        const limit = advertisedLimit();
        expect(limit).toMatchObject({ type: 'integer', maximum: 1000, default: 10 });
        expect(limit.description).toBe(
          'Maximum number of related objects to return (default 10, max 1000).',
        );
      });
    });
  });

  describe('holding_museum_name (issue #64)', () => {
    const HOLDER = 'Smithsonian Astrophysical Observatory';

    it('carries the holder on both surfaces for the related row that has one, and only there', async () => {
      const held: ObjectSummary = {
        record_id: 'dpo_3d_200012',
        title: 'Held Object',
        unit_code: 'OCIO_DPO3D',
        museum_name:
          'Office of the Chief Information Officer - Digitization Program Office (3D digitization)',
        holding_museum_name: HOLDER,
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      };
      fanoutService(
        vi.fn().mockResolvedValue({ rows: [held, makeRelatedRows()[0]!], rowCount: 2 }),
      );

      const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });

      const related = (result.structuredContent as { related: Array<Record<string, unknown>> })
        .related;
      expect(related.map((r) => r.record_id)).toEqual(['dpo_3d_200012', 'nasm_RELATED001']);
      expect(related[0]).toMatchObject({ unit_code: 'OCIO_DPO3D', holding_museum_name: HOLDER });
      // Serialized as the wire carries it: a row without a holder has no such key.
      expect(JSON.parse(JSON.stringify(related[1]))).not.toHaveProperty('holding_museum_name');

      const lines = textOf(result).split('\n');
      const museumLine = lines.findIndex((l) => l.startsWith('**ID:** `dpo_3d_200012` |'));
      expect(lines[museumLine]).toContain('**Museum:** Office of the Chief Information Officer');
      expect(lines[museumLine + 1]).toBe(`**Held by:** ${HOLDER}`);
      expect(lines.filter((l) => l.startsWith('**Held by:**'))).toHaveLength(1);
    });

    it('declares the field optional with its holder description', () => {
      const field = smithsonianFindRelated.output.shape.related.element.shape.holding_museum_name;
      expect(field.isOptional()).toBe(true);
      expect(field.description).toBe(
        "The unit that holds the object, from the record's own data source, when it differs from the unit that indexes it (unit_code). Absent otherwise.",
      );
    });
  });
});

describe('unit_code scope (issue #75)', () => {
  const ANCHOR_ID = 'nasm_A19700102000';

  /** An index row: its summary, the facet values it is indexed under, and its free text. */
  type Doc = { row: ObjectSummary; facets: Partial<Record<string, string>>; text?: string };

  function doc(record_id: string, unit_code: string, facets: Doc['facets'], text?: string): Doc {
    return {
      row: {
        record_id,
        title: record_id,
        unit_code,
        museum_name: unit_code,
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      },
      facets,
      ...(text && { text }),
    };
  }

  /**
   * The Command Module's neighborhood, shaped like the live index: the indexed name is shared
   * by the Command Module Pilot's spoon and by books a namesake wrote, and the topic reaches
   * library records alongside the museum's own spacecraft.
   */
  const CORPUS: Doc[] = [
    doc(ANCHOR_ID, 'NASM', { name: 'Collins, Michael', topic: 'Outer space' }, 'Michael Collins'),
    doc('nasm_A19850143000', 'NASM', { name: 'Collins, Michael' }, 'Michael Collins spoon'),
    ...[1, 2, 3, 4].map((n) =>
      doc(`siris_sil_${n}`, 'SIL', { name: 'Collins, Michael' }, 'Michael Collins design'),
    ),
    doc('siris_sil_poisons', 'SIL', { topic: 'Outer space' }),
    doc('nasm_PIONEER4', 'NASM', { topic: 'Outer space' }),
    doc('nasm_ECHO1', 'NASM', { topic: 'Outer space' }),
    doc('nasm_LRV', 'NASM', { topic: 'Outer space' }),
  ];

  /**
   * The index the service would answer from: every filter matches exactly and case-sensitively,
   * and a free-text query matches a row's text.
   */
  async function corpusSearch(params: Parameters<svcModule.SmithsonianService['search']>[0]) {
    const matches = CORPUS.filter(
      (d) =>
        (params.filters ?? []).every((f) =>
          f.field === 'unit_code'
            ? d.row.unit_code === f.value
            : 'value' in f && d.facets[f.field] === f.value,
        ) &&
        (params.query === '' || params.query === '*' || d.text?.includes(params.query) === true),
    );
    return {
      rows: matches.slice(params.start, params.start + params.rows).map((d) => d.row),
      rowCount: matches.length,
    };
  }
  const search = vi.fn(corpusSearch);

  function anchor(indexed: boolean): RawEDAN {
    return {
      id: 'ld1-anchor',
      title: 'Command Module, Apollo 11',
      unitCode: 'NASM',
      url: `edanmdm:${ANCHOR_ID}`,
      content: {
        descriptiveNonRepeating: { record_ID: ANCHOR_ID, unit_code: 'NASM' },
        indexedStructured: {
          topic: ['Outer space'],
          ...(indexed && { name: ['Collins, Michael'] }),
        },
        freetext: { name: [{ label: 'Astronaut', content: 'Michael Collins' }] },
      },
    };
  }

  function serve(raw = anchor(true)) {
    const service = new svcModule.SmithsonianService(createInMemoryStorage());
    vi.spyOn(service, 'getContent').mockResolvedValue({ record: raw });
    vi.spyOn(service, 'search').mockImplementation(search);
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
  }

  type Output = {
    related: Array<{ record_id: string; unit_code: string; similarity_signals: string[] }>;
    signals: Array<{
      signal: string;
      row_count: number;
      search_continuation: { query: string; filters?: Record<string, string> };
    }>;
    notice?: string;
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    search.mockReset();
    search.mockImplementation(corpusSearch);
  });

  it('keeps every related object, fan-out, and continuation inside the museum', async () => {
    serve();
    const result = await runToolContract(smithsonianFindRelated, {
      id: ANCHOR_ID,
      unit_code: 'NASM',
      limit: 50,
    });
    expect(result.isError).not.toBe(true);
    const out = result.structuredContent as Output;

    expect(out.related.length).toBeGreaterThan(0);
    expect(out.related.every((r) => r.unit_code === 'NASM')).toBe(true);
    expect(out.related.map((r) => r.record_id)).not.toContain(ANCHOR_ID);
    expect(out.related.find((r) => r.record_id === 'nasm_A19850143000')).toMatchObject({
      similarity_signals: ['name: Collins, Michael'],
    });
    // The anchor matches its own signals inside its own museum and is counted, not listed.
    expect(out.signals.map((s) => [s.signal, s.row_count])).toEqual([
      ['name: Collins, Michael', 2],
      ['topic: Outer space', 4],
    ]);
    for (const s of out.signals) expect(s.search_continuation.filters?.unit_code).toBe('NASM');
    // Signal labels are unchanged by the scope.
    for (const call of search.mock.calls) {
      expect(call[0].filters?.[0]).toEqual({ field: 'unit_code', value: 'NASM' });
    }
  });

  it('reproduces each scoped signal through smithsonian_search_objects with the same search', async () => {
    serve();
    const related = await runToolContract(smithsonianFindRelated, {
      id: ANCHOR_ID,
      unit_code: 'NASM',
    });
    const fanOuts = search.mock.calls.map(([p]) => ({ query: p.query, filters: p.filters }));

    for (const s of (related.structuredContent as Output).signals) {
      search.mockClear();
      const continued = await runToolContract(smithsonianSearchObjects, s.search_continuation);
      expect(continued.structuredContent).toMatchObject({ total_count: s.row_count });
      // The same query and filters, in the same order, so the service routes and orders the
      // continuation as it did the fan-out.
      const [params] = search.mock.calls[0]!;
      expect(fanOuts).toContainEqual({ query: params.query, filters: params.filters });
    }
  });

  it('scopes a free-text named-party signal with filters.unit_code beside its query', async () => {
    serve(anchor(false));
    const result = await runToolContract(smithsonianFindRelated, {
      id: ANCHOR_ID,
      unit_code: 'NASM',
    });
    const out = result.structuredContent as Output;

    const party = out.signals.find((s) => s.signal === 'astronaut: Michael Collins');
    expect(party).toMatchObject({
      row_count: 2,
      search_continuation: { query: 'Michael Collins', filters: { unit_code: 'NASM' } },
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'Michael Collins',
        filters: [{ field: 'unit_code', value: 'NASM' }],
      }),
      expect.anything(),
      expect.any(Number),
    );
    expect(textOf(result)).toContain(
      '`smithsonian_search_objects { query: "Michael Collins", filters: { unit_code: "NASM" } }`',
    );
  });

  it.each(['NZP', 'nasm'])(
    'succeeds with no related objects and a notice naming unit_code %s',
    async (unitCode) => {
      serve();
      const result = await runToolContract(smithsonianFindRelated, {
        id: ANCHOR_ID,
        unit_code: unitCode,
      });
      expect(result.isError).not.toBe(true);
      const out = result.structuredContent as Output;
      expect(out.related).toEqual([]);
      expect(out.signals.map((s) => s.row_count)).toEqual([0, 0]);
      expect(out.notice).toBe(
        `No object other than the anchor matches a signal within unit_code "${unitCode}". unit_code matches the indexed code exactly and case-sensitively (smithsonian_list_terms { field: "unit_code" } lists them), so check it, or omit unit_code to search every museum.`,
      );
      expect(textOf(result)).toContain(`within unit_code "${unitCode}"`);
    },
  );

  it.each([
    // Every window held the signal's whole match set, and that set was the anchor alone.
    [1, 'within unit_code "NASM"', 'fetched windows'],
    // A one-row window held only the anchor while the signal has another match past it: the
    // fetched windows were not the whole scope, so naming the scope would overclaim.
    [2, 'fetched windows', 'within unit_code'],
  ])(
    'with only the anchor in each scoped window and %i matches per signal, the notice says %s',
    async (rowCount, says, never) => {
      serve();
      search.mockImplementation(async () => ({ rows: [CORPUS[0]!.row], rowCount }));

      const result = await runToolContract(smithsonianFindRelated, {
        id: ANCHOR_ID,
        unit_code: 'NASM',
        limit: 1,
      });
      const out = result.structuredContent as Output;
      expect(out.related).toEqual([]);
      expect(out.notice).toContain(says);
      expect(out.notice).not.toContain(never);
    },
  );

  it('reads an empty unit_code as omitted, byte for byte', async () => {
    serve();
    const omitted = await runToolContract(smithsonianFindRelated, { id: ANCHOR_ID });
    const omittedCalls = search.mock.calls.map(([p]) => p);
    search.mockClear();
    const empty = await runToolContract(smithsonianFindRelated, { id: ANCHOR_ID, unit_code: '' });

    expect(empty.structuredContent).toEqual(omitted.structuredContent);
    expect(empty.content).toEqual(omitted.content);
    expect(search.mock.calls.map(([p]) => p)).toEqual(omittedCalls);
    for (const [p] of search.mock.calls) {
      expect(p.filters?.some((f) => f.field === 'unit_code')).toBe(false);
    }
    for (const s of (omitted.structuredContent as Output).signals) {
      expect(s.search_continuation.filters).not.toHaveProperty('unit_code');
    }
  });

  it('renders unit_code in every continuation line of content[]', async () => {
    serve();
    const result = await runToolContract(smithsonianFindRelated, {
      id: ANCHOR_ID,
      unit_code: 'NASM',
    });
    const lines = textOf(result)
      .split('\n')
      .filter((line) => line.includes('smithsonian_search_objects {'));
    expect(lines).toEqual([
      '  `smithsonian_search_objects { query: "", filters: { unit_code: "NASM", name: "Collins, Michael" } }`',
      '  `smithsonian_search_objects { query: "", filters: { unit_code: "NASM", topic: "Outer space" } }`',
    ]);
  });

  it('sizes the continuation code span past a backtick in the unit_code, so it reads back whole', () => {
    const text = smithsonianFindRelated.format!({
      anchor: { record_id: ANCHOR_ID, title: 'Command Module', unit_code: 'NASM' },
      related: [],
      search_signals_used: ['topic: Outer space'],
      signals: [
        {
          signal: 'topic: Outer space',
          row_count: 0,
          search_continuation: { query: '', filters: { unit_code: 'NA`SM', topic: 'Outer space' } },
        },
      ],
    })
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('');
    expect(text).toContain(
      '  ``smithsonian_search_objects { query: "", filters: { unit_code: "NA`SM", topic: "Outer space" } }``',
    );
  });

  it('describes unit_code as optional, exact, and case-sensitive', () => {
    const field = smithsonianFindRelated.input.shape.unit_code;
    expect(field.isOptional()).toBe(true);
    expect(field.description).toMatch(/case-sensitive/);
    expect(field.description).toContain('smithsonian_list_terms');
    expect(smithsonianFindRelated.input.safeParse({ id: ANCHOR_ID, unit_code: '' }).success).toBe(
      true,
    );
  });
});

describe('one deadline across the call (issue #68)', () => {
  const ANCHOR_ID = 'nasm_TEST001';
  type Answer = (signal: AbortSignal) => Promise<Response>;

  const ANCHOR_BODY = { status: 200, responseCode: 1, response: makeAnchorRaw(ANCHOR_ID) };
  const RELATED_PAGE = {
    status: 200,
    responseCode: 1,
    response: {
      rows: [
        {
          id: 'ld1-related',
          title: 'Related Aircraft',
          unitCode: 'NMAH',
          url: 'edanmdm:nmah_RELATED001',
          content: { descriptiveNonRepeating: { record_ID: 'nmah_RELATED001', unit_code: 'NMAH' } },
        },
      ],
      rowCount: 1,
    },
  };

  /** An upstream that answers a request still open at `at` (epoch ms), and rejects one whose signal aborts first. */
  function answerAt(at: number, body: unknown): Answer {
    return (signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => resolve(new Response(JSON.stringify(body), { status: 200 })),
          Math.max(0, at - Date.now()),
        );
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true },
        );
      });
  }

  /** An upstream that never answers: only the request signal aborting ends it. */
  const hung: Answer = (signal) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

  /**
   * Run the real service over a fetch stub: `/content` answers by `content`, and each `/search`
   * by the answer `search` picks for its `q`. Returns the signals of the `/search` requests.
   */
  function serve(content: Answer, search: (q: string) => Answer): AbortSignal[] {
    const searches: AbortSignal[] = [];
    vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit) => {
        const url = new URL(input);
        const signal = init.signal as AbortSignal;
        if (url.pathname.includes('/content/')) return content(signal);
        if (!url.pathname.endsWith('/search')) throw new Error('unmocked fetch');
        searches.push(signal);
        return search(url.searchParams.get('q') ?? '')(signal);
      }),
    );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
      new svcModule.SmithsonianService(createInMemoryStorage()),
    );
    return searches;
  }

  /** A pending call's outcome, readable without awaiting it. */
  function track(pending: Promise<unknown>) {
    const state: { settled: boolean; outcome?: unknown } = { settled: false };
    pending.then(
      (value) => Object.assign(state, { settled: true, outcome: value }),
      (error: unknown) => Object.assign(state, { settled: true, outcome: error }),
    );
    return state;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fails Timeout at 50 s when the anchor answers at 40 s and no signal answers', async () => {
    // The anchor's first two attempts each hit the 15 s per-attempt timeout; the third answers.
    const searches = serve(answerAt(Date.now() + 40_000, ANCHOR_BODY), () => hung);

    const result = track(runToolContract(smithsonianFindRelated, { id: ANCHOR_ID }));
    await vi.advanceTimersByTimeAsync(49_999);
    expect(result.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(result.settled).toBe(true);
    expect(result.outcome).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.Timeout } },
    });
    expect(searches).toHaveLength(4);
    expect(searches.every((signal) => signal.aborted)).toBe(true);
  });

  it('returns the signal that answers at 45 s and names every other signal (timeout)', async () => {
    const entry = Date.now();
    serve(answerAt(entry + 40_000, ANCHOR_BODY), (q) =>
      q.includes('culture:"American"') ? answerAt(entry + 45_000, RELATED_PAGE) : hung,
    );

    const result = track(runToolContract(smithsonianFindRelated, { id: ANCHOR_ID }));
    await vi.advanceTimersByTimeAsync(50_000);

    expect(result.settled).toBe(true);
    const { isError, structuredContent } = result.outcome as {
      isError?: boolean;
      structuredContent: { related: Array<{ record_id: string }>; notice: string };
    };
    expect(isError).not.toBe(true);
    expect(structuredContent.related.map((r) => r.record_id)).toEqual(['nmah_RELATED001']);
    for (const signal of [
      'manufacturer: Lockheed',
      'topic: Aviation',
      'period: 1960s, type: Aircraft',
    ]) {
      expect(structuredContent.notice).toContain(`${signal} (timeout)`);
    }
    expect(structuredContent.notice).not.toContain('culture: American (');
  });

  it('passes the deadline it sets at entry to the anchor read and every signal and chunk read', async () => {
    const service = new svcModule.SmithsonianService(createInMemoryStorage());
    const getContent = vi
      .spyOn(service, 'getContent')
      .mockResolvedValue({ record: makeAnchorRaw(ANCHOR_ID) });
    const search = vi.spyOn(service, 'search').mockResolvedValue({ rows: [], rowCount: 5000 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
    const entry = Date.now();

    await runToolContract(smithsonianFindRelated, { id: ANCHOR_ID, limit: 1000, start: 500 });

    expect(search.mock.calls.some(([params]) => params.start === 1000)).toBe(true);
    const deadlines = [getContent.mock.calls[0]?.[2], ...search.mock.calls.map((call) => call[2])];
    expect(new Set(deadlines)).toEqual(new Set([entry + 50_000]));
  });
});

describe('smithsonianFindRelated content[] encoding (issue #70)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the anchor, every row, and every signal back under CommonMark', () => {
    const call = (filters: string) =>
      `smithsonian_search_objects { query: "", filters: { ${filters} } }`;
    const output = {
      anchor: { record_id: 'nmah_680562', title: 'M*A*S*H Signpost ', unit_code: 'NMAH' },
      related: [
        {
          record_id: 'nmah_`1`',
          title: 'Berberin <Frau>\nDC',
          unit_code: 'NMAH',
          museum_name: 'American <History>',
          holding_museum_name: 'Held *here*',
          thumbnail_url: 'https://ids.si.edu/ids/deliveryService?id=NMAH-1&max=150',
          is_cc0: true,
          has_cc0_images: true,
          similarity_signals: ['topic: Korean War, 1950-1953', 'culture: <b>x</b>'],
        },
      ],
      search_signals_used: ['topic: Korean War, 1950-1953', 'culture: <b>x</b>'],
      signals: [
        {
          signal: 'topic: Korean War, 1950-1953',
          row_count: 12,
          search_continuation: { query: '', filters: { topic: 'Korean War, 1950-1953' } },
        },
        {
          signal: 'culture: <b>x</b>',
          row_count: 3,
          search_continuation: { query: '', filters: { culture: '<b>x</b>' } },
        },
      ],
    };
    const text = smithsonianFindRelated.format!(output)
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('');

    expect(text.split('\n')[0]).toBe('# Related: M\\*A\\*S\\*H Signpost&#32;');
    expect(headings(text)).toEqual([
      `Related: ${output.anchor.title}`,
      'Berberin <Frau>\nDC',
      'Signals',
    ]);
    expect(codeSpans(text)).toEqual([
      'nmah_680562',
      'nmah_`1`',
      call('topic: "Korean War, 1950-1953"'),
      call('culture: "<b>x</b>"'),
    ]);
    expect(labelValues(text, 'Museum')).toEqual(['American <History> (NMAH)']);
    expect(labelValues(text, 'Held by')).toEqual(['Held *here*']);
    expect(images(text).map((image) => image.url)).toEqual([output.related[0]?.thumbnail_url]);
    // A signal carries `, ` itself, so each reads back as one item, never split by a join.
    expect(items(text)).toEqual([
      'topic: Korean War, 1950-1953',
      'culture: <b>x</b>',
      'topic: Korean War, 1950-1953',
      'culture: <b>x</b>',
      `topic: Korean War, 1950-1953 — 12 upstream matches\n${call('topic: "Korean War, 1950-1953"')}`,
      `culture: <b>x</b> — 3 upstream matches\n${call('culture: "<b>x</b>"')}`,
    ]);
  });

  it('reads a raw failed-signal label in the notice back to structuredContent.notice', async () => {
    const raw = makeAnchorRaw();
    raw.content!.indexedStructured!.culture = ['Plains *Indian* <b>'];
    const service = new svcModule.SmithsonianService(createInMemoryStorage());
    vi.spyOn(service, 'getContent').mockResolvedValue({ record: raw });
    vi.spyOn(service, 'search').mockImplementation(async ({ filters }) =>
      filters?.[0]?.field === 'culture'
        ? Promise.reject(new Error('down'))
        : { rows: makeRelatedRows(), rowCount: 2 },
    );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);

    const result = await runToolContract(smithsonianFindRelated, { id: 'nasm_TEST001' });

    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('Plains *Indian* <b> (unavailable)');
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(quotes(text)).toEqual([notice]);
    expect(smithsonianFindRelated.enrichmentTrailer?.notice).toBe(noticeTrailer);
  });
});
