/**
 * @fileoverview Tests for smithsonian_search_objects tool.
 * @module tests/mcp-server/tools/definitions/smithsonian-search-objects.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadClampSwitch } from '@/config/server-config.js';
import { smithsonianSearchObjects } from '@/mcp-server/tools/definitions/smithsonian-search-objects.tool.js';
import { noticeTrailer } from '@/mcp-server/tools/markdown-encoders.js';
import * as svcModule from '@/services/smithsonian/smithsonian-service.js';
import type { ObjectSummary, TermDescription } from '@/services/smithsonian/types.js';
import { codeSpans, headings, images, labelValues } from '../markdown-read-back.js';
import { handlerFailure, luceneTermsOf, textOf } from './tool-result.js';

/** The error envelope a failed contract call puts on `structuredContent`. */
function errorOf(result: { structuredContent?: unknown }): {
  code?: number;
  data?: { reason?: string; recovery?: { hint?: string } };
} {
  return (
    (result.structuredContent as { error?: ReturnType<typeof errorOf> } | undefined)?.error ?? {}
  );
}

function makeObjectSummary(id = 'nasm_TEST001'): ObjectSummary {
  return {
    record_id: id,
    title: 'Test Object',
    unit_code: 'NASM',
    museum_name: 'National Air and Space Museum',
    object_type: 'Aircraft',
    date: '1960s',
    thumbnail_url: 'https://ids.si.edu/thumb',
    is_cc0: true,
    has_cc0_images: true,
    has_media: true,
  };
}

/**
 * Stand in for the service on the filtered-zero path, where the handler consults the
 * term vocabulary for each routable filter to tell an unresolvable value from a
 * resolvable one (issue #33) and to find a substring that lists other terms
 * (issue #46). `term` is the answer that lookup returns; passing it explicitly keeps
 * every filtered-zero test on a deliberate branch.
 */
function makeFilteredZeroService(
  search: ReturnType<typeof vi.fn>,
  term: TermDescription | Error = { indexed: false },
): svcModule.SmithsonianService {
  const describeTerm =
    term instanceof Error ? vi.fn().mockRejectedValue(term) : vi.fn().mockResolvedValue(term);
  return { search, describeTerm } as unknown as svcModule.SmithsonianService;
}

describe('smithsonianSearchObjects', () => {
  it.each([
    [{ indexed: false }, 'smithsonian_list_terms'],
    [{ indexed: true }, 'exact term'],
  ])('routes media-type zero results using vocabulary membership: %j', async (term, expected) => {
    const search = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const service = makeFilteredZeroService(search, term);
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
    const result = await runToolContract(smithsonianSearchObjects, {
      query: 'moon',
      filters: { online_media_type: 'Sound recordings' },
    });
    expect(service.describeTerm).toHaveBeenCalledWith(
      'online_media_type',
      'Sound recordings',
      expect.anything(),
      expect.any(Number),
    );
    expect(result.structuredContent).toMatchObject({
      error: {
        data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining(expected) } },
      },
    });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining(expected) }),
      ]),
    );
  });

  it('combines exact media types with existing availability filters without promising delivery', async () => {
    const search = vi.fn().mockResolvedValue({
      rows: [{ ...makeObjectSummary(), has_cc0_images: false, has_media: false }],
      rowCount: 1,
    });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search,
    } as unknown as svcModule.SmithsonianService);
    const result = await runToolContract(smithsonianSearchObjects, {
      query: 'moon',
      filters: { online_media_type: 'Images "special"\\value', online_only: true, cc0_only: true },
    });
    expect(luceneTermsOf(search)).toEqual([
      'online_media_type:"Images \\"special\\"\\\\value"',
      'online_media_type:*',
      'media_usage:CC0',
    ]);
    expect(result.structuredContent).toMatchObject({ objects: [{ has_media: false }] });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('**Has media:** No') }),
      ]),
    );
  });
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns usable indexed terms and distinguishes media from CC0 images', async () => {
    const service = new svcModule.SmithsonianService(createInMemoryStorage());
    const rows = ['Images', 'Scanned books'].map((type) =>
      service.toSummary({
        url: `edanmdm:${type}`,
        content: {
          indexedStructured: { date: ['', '1900s'], object_type: ['', '*'] },
          descriptiveNonRepeating: {
            online_media: { media: [{ type, idsId: 'ID', usage: { access: 'CC0' } }] },
          },
        },
      }),
    );
    vi.spyOn(service, 'search').mockResolvedValue({ rows, rowCount: 2 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
    const result = await runToolContract(smithsonianSearchObjects, { query: '' });
    expect(result.structuredContent).toMatchObject({
      objects: [
        { date: '1900s', object_type: '*', has_media: true, has_cc0_images: true },
        { date: '1900s', object_type: '*', has_media: true, has_cc0_images: false },
      ],
    });
    expect(textOf(result)).toContain('**CC0 images:** Yes');
    expect(textOf(result)).toContain('**CC0 images:** No');
  });

  it('returns results for a valid query', async () => {
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 100 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'aircraft' });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    expect(result.objects).toHaveLength(1);
    expect(result.objects[0]?.record_id).toBe('nasm_TEST001');
    expect(result.total_count).toBe(100);
  });

  it('returns up to `rows` objects directly when rows exceeds 20', async () => {
    const many = Array.from({ length: 25 }, (_, i) => makeObjectSummary(`nasm_TEST${i}`));
    const searchFn = vi.fn().mockResolvedValue({ rows: many, rowCount: 5000 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'quilt', rows: 25 });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    expect(result.objects).toHaveLength(25);
    expect(searchFn.mock.calls[0]?.[0]).toMatchObject({ rows: 25 });
  });

  it('throws no_results with the declared recovery hint on the wire (issue #14)', async () => {
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    } as unknown as svcModule.SmithsonianService);

    const result = await runToolContract(smithsonianSearchObjects, {
      query: 'xyzzy_no_results_ever',
    });
    // The declared contract recovery must reach the wire as data.recovery.hint.
    const expectedHint = smithsonianSearchObjects.errors?.find(
      (e) => e.reason === 'no_results',
    )?.recovery;
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'no_results', recovery: { hint: expectedHint } } },
    });
  });

  it('returns a successful terminal page when start is past the end (issue #29)', async () => {
    // rowCount > 0 with an empty page means the offset walked off the end of a real
    // result set — normal pagination completion. The pre-fix guard read the page-local
    // length and threw no_results, telling a caller with 400 real matches to check
    // their spelling.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 400 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'Apollo 11',
      start: 10000,
      rows: 10,
    });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    expect(result.objects).toEqual([]);
    expect(result.total_count).toBe(400);
  });

  it('still throws no_results when the query genuinely matches nothing at any offset (issue #29)', async () => {
    // The complement of the fix: rowCount === 0 is a real zero-match query, so the
    // spelling/broadening recovery is the correct advice even at a deep start.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'xyzzy_no_such_thing',
      start: 500,
    });
    await expect(smithsonianSearchObjects.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_results' },
    });
  });

  it('does not report truncated on a past-the-end page (issue #29)', async () => {
    // The page-local trigger reported truncated: true, shown: 0 on a page that
    // withholds nothing — the same defect #30 fixes in smithsonian_list_terms,
    // newly reachable here once the guard stopped throwing.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 400 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'Apollo 11',
      start: 10000,
      rows: 10,
    });
    await smithsonianSearchObjects.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBeUndefined();
  });

  it('does not report truncated on the exact last page (issue #29)', async () => {
    // start(20) + shown(5) === rowCount(25): nothing remains past this page.
    const tail = Array.from({ length: 5 }, (_, i) => makeObjectSummary(`nasm_TAIL${i}`));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: tail, rowCount: 25 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'quilt', start: 20, rows: 10 });
    await smithsonianSearchObjects.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBeUndefined();
  });

  it('still reports truncated when objects remain past the page (issue #29)', async () => {
    const page = Array.from({ length: 10 }, (_, i) => makeObjectSummary(`nasm_MID${i}`));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: page, rowCount: 400 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'Apollo 11', start: 20, rows: 10 });
    await smithsonianSearchObjects.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(10);
    expect(enrichment.truncationCeiling).toBe(400);
  });

  it('truncation guidance names start and survives the enrichment schema (issue #23)', async () => {
    // Two failure modes, one test. ctx.enrich.truncated() always writes a notice, but
    // the generic default names no continuation input — and with no `notice` field
    // declared, output.extend(enrichment) stripped it off the wire entirely.
    const page = Array.from({ length: 10 }, (_, i) => makeObjectSummary(`nasm_G${i}`));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: page, rowCount: 400 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'Apollo 11', rows: 10 });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    const effectiveOutput = smithsonianSearchObjects.output.extend(
      smithsonianSearchObjects.enrichment!,
    );
    const onTheWire = effectiveOutput.parse({ ...result, ...getEnrichment(ctx) });
    expect(onTheWire.notice).toContain('start');
    expect(onTheWire.notice).not.toBe(
      'Results capped at 10; showing 10. Raise the cap or narrow with filters.',
    );
  });

  it('harvests valid object_type/unit_code terms into the recovery hint on a filtered-zero (issue #15)', async () => {
    // First (filtered) search returns nothing; the unfiltered harvest re-query
    // returns rows whose distinct object_type/unit_code values are named in the hint,
    // turning a 2-hop "call list_terms" recovery into "retry with one of these".
    const harvestRows: ObjectSummary[] = [
      {
        record_id: 'a',
        title: 'A',
        unit_code: 'SIL',
        museum_name: 'Smithsonian Libraries and Archives',
        object_type: 'Books',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      },
      {
        record_id: 'b',
        title: 'B',
        unit_code: 'SIL',
        museum_name: 'Smithsonian Libraries and Archives',
        object_type: 'Manuscripts',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      },
      {
        record_id: 'c',
        title: 'C',
        unit_code: 'NMNH',
        museum_name: 'National Museum of Natural History',
        object_type: 'Books',
        is_cc0: false,
        has_cc0_images: false,
        has_media: false,
      },
    ];
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: harvestRows, rowCount: harvestRows.length });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'Greek',
      filters: { object_type: 'Painting' },
    });
    const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

    expect(err.data?.reason).toBe('invalid_filter');
    const hint = err.data?.recovery?.hint as string;
    // Distinct harvested values (deduped) appear in the hint, not just the count.
    expect(hint).toContain('Books');
    expect(hint).toContain('Manuscripts');
    expect(hint).toContain('SIL');
    expect(hint).toContain('NMNH');
    // Exactly one extra re-query, and it drops the failing filters.
    expect(searchFn).toHaveBeenCalledTimes(2);
    expect(searchFn.mock.calls[1]?.[0]).toMatchObject({ query: 'Greek', filters: [] });
  });

  it('falls back to the static contract hint when the harvest re-query is empty (issue #15)', async () => {
    // object_type is harvest-relevant, so the unfiltered re-query runs; when it also
    // returns nothing, the hint degrades to the declared contract recovery — no crash,
    // no empty term list.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    } as unknown as svcModule.SmithsonianService);

    const result = await runToolContract(smithsonianSearchObjects, {
      query: 'quilt',
      filters: { object_type: 'Painting' },
    });
    const expectedHint = smithsonianSearchObjects.errors?.find(
      (e) => e.reason === 'invalid_filter',
    )?.recovery;
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter', recovery: { hint: expectedHint } } },
    });
  });

  it('falls back to the static contract hint when the harvest re-query throws (issue #15)', async () => {
    // The unfiltered harvest re-query errors — harvesting is best-effort and must
    // not turn the invalid_filter error into a crash; the static hint stands.
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockRejectedValueOnce(new Error('upstream 503'));
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const result = await runToolContract(smithsonianSearchObjects, {
      query: 'quilt',
      filters: { object_type: 'Painting' },
    });
    const expectedHint = smithsonianSearchObjects.errors?.find(
      (e) => e.reason === 'invalid_filter',
    )?.recovery;
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter', recovery: { hint: expectedHint } } },
    });
  });

  it('routes a bad culture filter to smithsonian_list_terms with contains, no harvest re-query (issue #21)', async () => {
    // culture is absent from ObjectSummary, so a result harvest can't resolve it — the
    // hint routes to the vocabulary endpoint with a contains substring, and no
    // unfiltered harvest re-query runs for a routable-only filter.
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(makeFilteredZeroService(searchFn));

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'sculpture',
      filters: { culture: 'Ancient Greek' },
    });
    const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

    expect(err.data?.reason).toBe('invalid_filter');
    const hint = err.data?.recovery?.hint as string;
    expect(hint).toContain('culture filter "Ancient Greek"');
    expect(hint).toContain(
      'smithsonian_list_terms { field: "culture", contains: "Ancient Greek" }',
    );
    // Only the filtered search runs — no object_type/unit_code harvest for a
    // routable-only filter.
    expect(searchFn).toHaveBeenCalledTimes(1);
  });

  it('routes a bad place filter to smithsonian_list_terms field "place" (issue #21)', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(makeFilteredZeroService(searchFn));

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'mask',
      filters: { place: 'Nigeria' },
    });
    const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

    expect(err.data?.reason).toBe('invalid_filter');
    const hint = err.data?.recovery?.hint as string;
    expect(hint).toContain('place filter "Nigeria"');
    expect(hint).toContain('field: "place", contains: "Nigeria"');
    expect(searchFn).toHaveBeenCalledTimes(1);
  });

  it('routes a bad date filter to the list_terms "date" field (issue #21)', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(makeFilteredZeroService(searchFn));

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'car',
      filters: { date: '1820s' },
    });
    const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

    expect(err.data?.reason).toBe('invalid_filter');
    const hint = err.data?.recovery?.hint as string;
    expect(hint).toContain('date filter "1820s"');
    expect(hint).toContain('field: "date", contains: "1820s"');
  });

  it('routes culture and still harvests object_type when both filters are set (issue #21)', async () => {
    // culture routes to list_terms; object_type (harvest-relevant) triggers the
    // unfiltered re-query, so the hint carries BOTH the routing and the harvest.
    const harvestRows: ObjectSummary[] = [
      {
        record_id: 'a',
        title: 'A',
        unit_code: 'SAAM',
        museum_name: 'Smithsonian American Art Museum',
        object_type: 'Paintings',
        is_cc0: true,
        has_cc0_images: false,
        has_media: false,
      },
    ];
    const searchFn = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: harvestRows, rowCount: harvestRows.length });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(makeFilteredZeroService(searchFn));

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'portrait',
      filters: { culture: 'Ancient Greek', object_type: 'Painting' },
    });
    const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

    const hint = err.data?.recovery?.hint as string;
    expect(hint).toContain('field: "culture", contains: "Ancient Greek"');
    expect(hint).toContain('object_type: Paintings');
    // The harvest re-query runs because object_type is set.
    expect(searchFn).toHaveBeenCalledTimes(2);
  });

  describe('indexed-but-empty filter values (issue #33)', () => {
    /**
     * The two branches of the same filtered zero, per routable filter. `indexed: true`
     * is a value the vocabulary enumerates: `smithsonian_list_terms { contains }`
     * returns it verbatim, so a hint routing there loops the caller through the
     * identical failing search. Only culture, place, date, and topic route to
     * list_terms — unit_code and object_type resolve through the result harvest, and
     * name is neither enumerable nor present in summaries.
     */
    it.each([
      ['culture', { culture: 'Guiana' }, 'culture', 'Guiana'],
      ['place', { place: 'Nigeria' }, 'place', 'Nigeria'],
      ['date', { date: '1210s' }, 'date', '1210s'],
      ['topic', { topic: 'Quilts' }, 'topic', 'Quilts'],
    ] as const)(
      '%s: an indexed value is named as exact, not as unresolved',
      async (filter, filters, field, value) => {
        const describeTerm = vi.fn().mockResolvedValue({ indexed: true });
        vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
          search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
          describeTerm,
        } as unknown as svcModule.SmithsonianService);

        const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
        const input = smithsonianSearchObjects.input.parse({ query: 'basket', filters });
        const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

        expect(err.data?.reason).toBe('invalid_filter');
        const hint = err.data?.recovery?.hint as string;
        expect(hint).toContain(`${filter} filter "${value}" is an exact term`);
        expect(hint).toContain('resolving it again returns the same value');
        // The dead-end the old hint produced for every zero match.
        expect(hint).not.toContain('matched nothing — resolve it to an exact term');
        // No substring lists a different term, so the hint offers no list_terms
        // route rather than one that returns the failing value (issue #46).
        expect(hint).not.toContain('contains:');
        // The dropped-clause sentence claims only what the search establishes.
        // MAX_NEIGHBOR_PROBES can stop it with fragments untried, so a universal over
        // the value's fragments would be an overclaim (issue #47); and a fragment
        // over MAX_NEIGHBOR_TERMS is discarded, so a value can reach this branch
        // having found one and had it rejected as too broad (issue #48). Claiming no
        // different term was found would be false for that value.
        expect(hint).toContain(
          `A bounded search of its fragments found no narrow set of other ${field} terms to browse`,
        );
        expect(hint).not.toMatch(/no fragment of it/i);
        expect(hint).not.toMatch(/found no different/i);
        expect(hint).toContain('drop the filter and search on the query alone');
        expect(describeTerm).toHaveBeenCalledWith(field, value, ctx, expect.any(Number));
      },
    );

    it.each([
      ['culture', 'Guiana, French', { contains: 'Guiana', count: 17 }, '17 other culture terms'],
      [
        'topic',
        'Bell UH-1H Iroquois "Huey" Smokey III',
        { contains: 'Bell UH-1', count: 2 },
        '2 other topic terms',
      ],
      ['place', 'Nigeria, Kano', { contains: 'Nigeria', count: 1 }, 'the one other place term'],
    ] as const)(
      '%s: an indexed value with neighbors names the proven substring (issue #46)',
      async (field, value, neighbors, claim) => {
        vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
          makeFilteredZeroService(vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }), {
            indexed: true,
            neighbors,
          }),
        );

        const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
        const input = smithsonianSearchObjects.input.parse({
          query: 'basket',
          filters: { [field]: value },
        });
        const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

        const hint = err.data?.recovery?.hint as string;
        expect(hint).toContain(claim);
        expect(hint).toContain(
          `smithsonian_list_terms { field: "${field}", contains: "${neighbors.contains}" }`,
        );
        // The substring is the service's, never the failing value echoed back.
        expect(hint).not.toContain(`contains: "${value}"`);
      },
    );

    it('keeps the resolve-it hint for a value outside the vocabulary', async () => {
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
        makeFilteredZeroService(vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }), {
          indexed: false,
        }),
      );

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({
        query: 'basket',
        filters: { culture: 'Guianaa' },
      });
      const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

      const hint = err.data?.recovery?.hint as string;
      expect(hint).toContain('culture filter "Guianaa" matched nothing');
      expect(hint).not.toContain('is an exact term');
    });

    it('branches each routable filter independently', async () => {
      // One indexed value and one unindexed value in the same failing call: the hint
      // must carry both statements, not collapse to whichever was checked first.
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        describeTerm: vi
          .fn()
          .mockImplementation((field: string) => Promise.resolve({ indexed: field === 'culture' })),
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({
        query: 'basket',
        filters: { culture: 'Guiana', place: 'Nowherestan' },
      });
      const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

      const hint = err.data?.recovery?.hint as string;
      expect(hint).toContain('culture filter "Guiana" is an exact term');
      expect(hint).toContain('place filter "Nowherestan" matched nothing');
    });

    it('falls back to the resolve-it hint when the vocabulary lookup throws', async () => {
      // Best-effort and failure-path only — an unreachable /terms must not turn a
      // clean invalid_filter into a crash.
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
        makeFilteredZeroService(
          vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
          new Error('EDAN unavailable'),
        ),
      );

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({
        query: 'basket',
        filters: { culture: 'Guiana' },
      });
      const err = await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

      expect(err.data?.reason).toBe('invalid_filter');
      expect(err.data?.recovery?.hint as string).toContain(
        'culture filter "Guiana" matched nothing',
      );
    });

    it('never consults the vocabulary for unit_code or object_type', async () => {
      // Those two resolve through the unfiltered result harvest, not list_terms, so
      // they have no routable entry to check.
      const describeTerm = vi.fn().mockResolvedValue({ indexed: true });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        describeTerm,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({
        query: 'basket',
        filters: { unit_code: 'FSA', object_type: 'Painting' },
      });
      await handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));

      expect(describeTerm).not.toHaveBeenCalled();
    });

    it('never consults the vocabulary for name, keeping the static contract hint', async () => {
      // `name` is not enumerable through smithsonian_list_terms and is absent from
      // ObjectSummary, so it has neither a routable entry nor a harvest. The static
      // contract recovery stands, and it names where exact values do come from.
      const describeTerm = vi.fn().mockResolvedValue({ indexed: true });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        describeTerm,
      } as unknown as svcModule.SmithsonianService);

      const result = await runToolContract(smithsonianSearchObjects, {
        query: 'soup can',
        filters: { name: 'Warhol, Andrew' },
      });

      expect(describeTerm).not.toHaveBeenCalled();
      const expectedHint = smithsonianSearchObjects.errors?.find(
        (e) => e.reason === 'invalid_filter',
      )?.recovery;
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_filter', recovery: { hint: expectedHint } } },
      });
      // The reliable source is smithsonian_get_object indexed — it carries every indexed
      // name verbatim (issue #73). makers is the free-text form of the same parties,
      // written differently often enough that pointing there alone dead-ends the caller.
      expect(expectedHint).toContain('smithsonian_get_object indexed');
      expect(expectedHint).toContain('makers');
      expect(expectedHint).not.toContain('smithsonian_find_related');
    });
  });

  it('non-truncated result validates against the effective output schema (issue #13)', async () => {
    // Narrow result: objects.length === rowCount, so no truncation enrichment is
    // written. The framework validates output.extend(enrichment); required-but-
    // unpopulated enrichment fields (the pre-fix contract) threw on this path.
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 }),
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'phlogiston', rows: 100 });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    const effectiveOutput = smithsonianSearchObjects.output.extend(
      smithsonianSearchObjects.enrichment!,
    );
    expect(() => effectiveOutput.parse(result)).not.toThrow();
  });

  it('builds filter queries embedded in q for all filter fields', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'test',
      filters: {
        unit_code: 'NASM',
        object_type: 'Aircraft',
        cc0_only: true,
        online_only: true,
      },
    });
    await smithsonianSearchObjects.handler(input, ctx);

    const terms = luceneTermsOf(searchFn);
    // Filters are passed as Lucene terms to embed in q — not as separate fq params
    expect(terms).toContain('unit_code:"NASM"');
    expect(terms).toContain('object_type:"Aircraft"');
    // Not luceneField calls — these two are intentional wildcards and stay unquoted.
    expect(terms).toContain('media_usage:CC0');
    expect(terms).toContain('online_media_type:*');
  });

  it('embeds topic and name as hard Lucene field terms', async () => {
    // Both indexed facets narrow the result set compared with free text.
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    await smithsonianSearchObjects.handler(
      smithsonianSearchObjects.input.parse({
        query: '',
        filters: { topic: 'Quilts', name: 'Warhol, Andy' },
      }),
      ctx,
    );

    expect(luceneTermsOf(searchFn)).toEqual(['topic:"Quilts"', 'name:"Warhol, Andy"']);
  });

  it('online_only matches the index field, so a result may report has_media false (issue #28)', async () => {
    // online_media_type (what the filter matches) and descriptiveNonRepeating.online_media
    // (what has_media reports) are two distinct upstream signals: a scanned book carries
    // an online_media_type with no deliverable media. The two are allowed to disagree —
    // has_media stays the accurate predictor of a smithsonian_get_media outcome, and
    // re-deriving it from the filter's signal would make it lie about that call.
    const surrogate: ObjectSummary = {
      ...makeObjectSummary('siris_sil_813668'),
      unit_code: 'SIL',
      museum_name: 'Smithsonian Libraries',
      has_cc0_images: false,
      has_media: false,
    };
    const searchFn = vi.fn().mockResolvedValue({ rows: [surrogate], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'dinosaur',
      filters: { online_only: true },
    });
    const result = await smithsonianSearchObjects.handler(input, ctx);

    expect(luceneTermsOf(searchFn)).toEqual(['online_media_type:*']);
    expect(result.objects[0]?.record_id).toBe('siris_sil_813668');
    expect(result.objects[0]?.has_media).toBe(false);
  });

  it('online_only names the index field it matches rather than promising media (issue #28)', () => {
    // The advertised description is the whole fix here — no code path changed. Assert
    // the substantive claim, not the exact prose: it must name online_media_type and
    // must not restate the old "objects that have any online media" promise.
    const jsonSchema = z
      .object({
        properties: z.object({
          filters: z.object({
            properties: z.object({ online_only: z.object({ description: z.string() }) }),
          }),
        }),
      })
      .parse(z.toJSONSchema(smithsonianSearchObjects.input));
    const description = jsonSchema.properties.filters.properties.online_only.description ?? '';
    expect(description).toContain('online_media_type');
    expect(description).not.toMatch(/objects that have any online media/i);
  });

  it('distinguishes plain words, phrases and explicit operators in query guidance', () => {
    const guidance = smithsonianSearchObjects.input.shape.query.description;
    expect(guidance).not.toMatch(/every word is required/i);
    expect(guidance).toMatch(/some words|subset of|fewer than all/i);
    expect(guidance).toMatch(/phrase/);
    for (const operator of ['AND', 'OR', 'NOT']) expect(guidance).toContain(operator);
  });

  it('cc0_only describes itself as a media-presence filter, not a license filter (issue #40)', () => {
    // media_usage:CC0 marks a record as HAVING CC0 media, not as being CC0-licensed —
    // the records it excludes are CC0 too, just undigitized. The advertised description
    // is the whole fix here; assert the substantive claim, not the exact prose.
    const jsonSchema = z
      .object({
        properties: z.object({
          filters: z.object({
            properties: z.object({ cc0_only: z.object({ description: z.string() }) }),
          }),
        }),
      })
      .parse(z.toJSONSchema(smithsonianSearchObjects.input));
    const description = jsonSchema.properties.filters.properties.cc0_only.description ?? '';
    expect(description).not.toMatch(/Lucene|media_usage/);
    expect(description).toContain('CC0-licensed media');
    expect(description).toContain('CC0 metadata alone does not qualify');
    expect(description).toContain('has_cc0_images');
    expect(description).toContain('has_media');
    expect(description).not.toMatch(/restrict to CC0 open-access objects/i);
  });

  it('points name, topic, and object_type at smithsonian_get_object indexed values (issue #73)', () => {
    // topics[] mixes free-text subject strings in with the indexed terms, and makers[] is
    // the free-text form of the indexed names, so neither is a reliable filter source.
    const filters = (
      z.toJSONSchema(smithsonianSearchObjects.input) as unknown as {
        properties: { filters: { properties: Record<string, { description?: string }> } };
      }
    ).properties.filters.properties;
    expect(filters.name?.description).toContain('smithsonian_get_object indexed.name');
    expect(filters.name?.description).not.toContain('smithsonian_find_related');
    expect(filters.topic?.description).toContain('indexed.topic');
    expect(filters.topic?.description).not.toMatch(/Matches the topics\[\] values/);
    expect(filters.object_type?.description).toContain('indexed.object_type');
  });

  it('describes on_view_only as the catalog flag, with no off-view counterpart (issue #74)', () => {
    // Most records carry no flag, so an unflagged object may still be on display, and
    // onPhysicalExhibit:"No" upstream matches flagged-Yes records, so no off-view filter exists.
    const description =
      (
        z.toJSONSchema(smithsonianSearchObjects.input) as unknown as {
          properties: { filters: { properties: Record<string, { description?: string }> } };
        }
      ).properties.filters.properties.on_view_only?.description ?? '';
    expect(description).not.toContain('onPhysicalExhibit');
    expect(description).toContain('catalog flags as on physical display');
    expect(description).toContain('current_exhibitions');
    expect(description).toMatch(/unflagged object may still be on view/);
    expect(description).toMatch(/no off-view filter/);
    expect(smithsonianSearchObjects.description).toContain('objects on display now');
  });

  it('quotes multi-word filter values in Lucene terms', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'test',
      filters: {
        culture: 'Plains Indian',
        place: 'United States of America',
      },
    });
    await smithsonianSearchObjects.handler(input, ctx);

    const terms = luceneTermsOf(searchFn);
    expect(terms).toContain('culture:"Plains Indian"');
    expect(terms).toContain('place:"United States of America"');
  });

  it('quotes a multi-word unit_code so it cannot leak into free text (issue #32)', async () => {
    // An unquoted unit_code term ends the field constraint at the first space, so
    // the trailing words rejoin q as free text and the result set comes back
    // effectively unfiltered — reported to the caller as the museum's total_count.
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({
      query: 'flight',
      filters: { unit_code: 'National Air and Space Museum' },
    });
    await smithsonianSearchObjects.handler(input, ctx);

    const terms = luceneTermsOf(searchFn);
    expect(terms).toContain('unit_code:"National Air and Space Museum"');
    expect(terms).not.toContain('unit_code:National Air and Space Museum');
  });

  it('defaults rows to 20 and start to 0', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'test' });
    await smithsonianSearchObjects.handler(input, ctx);

    const calledParams = searchFn.mock.calls[0]?.[0] as { rows: number; start: number };
    expect(calledParams.rows).toBe(20);
    expect(calledParams.start).toBe(0);
  });

  it('serves rows above the cap at 1,000 instead of rejecting them (issue #63)', async () => {
    const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
      search: searchFn,
    } as unknown as svcModule.SmithsonianService);

    const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
    const input = smithsonianSearchObjects.input.parse({ query: 'test', rows: 1001 });
    await smithsonianSearchObjects.handler(input, ctx);

    expect(searchFn.mock.calls[0]?.[0]).toMatchObject({ rows: 1000 });
  });

  it.each([0, 2.5, -1])('still rejects rows %s at the schema', (rows) => {
    expect(() => smithsonianSearchObjects.input.parse({ query: 'test', rows })).toThrow();
  });

  describe('date filter accepts the whole indexed vocabulary (issue #36)', () => {
    /**
     * 128 of the 201 terms `smithsonian_list_terms { field: "date" }` enumerates are
     * not decade-shaped, so every one of these is a real, matchable value the former
     * `"NNNNs"` gate refused at the schema boundary.
     */
    it.each(['-2500', '500-1500', 'BCE 1000s', '21st century', '999-700 BC', '300s'])(
      'passes the non-decade term %s through to the upstream query',
      async (date) => {
        const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
        vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
          search: searchFn,
        } as unknown as svcModule.SmithsonianService);

        const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
        const input = smithsonianSearchObjects.input.parse({ query: 'test', filters: { date } });
        await smithsonianSearchObjects.handler(input, ctx);

        // Always quoted (issue #42) — an unquoted single-token value is parsed for
        // Lucene syntax, so quoting is not conditional on the value containing a space.
        expect(luceneTermsOf(searchFn)).toContain(`date:"${date}"`);
      },
    );

    it('still accepts a decade term', () => {
      expect(() =>
        smithsonianSearchObjects.input.parse({ query: 'test', filters: { date: '1920s' } }),
      ).not.toThrow();
    });
  });

  describe('empty query (issue #39)', () => {
    it('substitutes the match-all term when there is no query and no filters', async () => {
      // An entirely empty q is the one input EDAN answers with a raw 400. `*` is the
      // match-all the API accepts, so "everything" resolves instead of failing at the
      // transport layer.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 14 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({ query: '', rows: 3 });
      await smithsonianSearchObjects.handler(input, ctx);

      const calledParams = searchFn.mock.calls[0]?.[0] as { query: string; filters: string[] };
      expect(calledParams.query).toBe('*');
      expect(calledParams.filters).toEqual([]);
    });

    it('leaves an empty query with filters on the filters-only path', async () => {
      // Filters alone already assemble a non-empty q upstream, so this call works
      // today — the substitution must not reach it and turn the filtered browse into
      // a match-all ANDed with the filters.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 5 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({
        query: '',
        filters: { unit_code: 'NASM' },
      });
      await smithsonianSearchObjects.handler(input, ctx);

      const calledParams = searchFn.mock.calls[0]?.[0] as { query: string };
      expect(calledParams.query).toBe('');
      expect(luceneTermsOf(searchFn)).toEqual(['unit_code:"NASM"']);
    });

    it('substitutes match-all for an unfiltered whitespace-only query', async () => {
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({ query: '   ' });
      const result = await smithsonianSearchObjects.handler(input, ctx);

      const calledParams = searchFn.mock.calls[0]?.[0] as { query: string };
      expect(calledParams.query).toBe('*');
      expect(result.total_count).toBe(1);
    });
  });

  it('format renders record_id, title, museum, and CC0 status', () => {
    const output = {
      objects: [makeObjectSummary()],
      total_count: 100,
    };
    const blocks = smithsonianSearchObjects.format!(output);
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('nasm_TEST001');
    expect(text).toContain('Test Object');
    expect(text).toContain('NASM');
    expect(text).toContain('100');
    expect(text).toContain('CC0');
  });

  it('distinguishes indexed dates and the first meaningful catalog entry without detail reads', async () => {
    const rows = [
      {
        content: {
          indexedStructured: { date: ['1920s', '2000s'] },
          freetext: {
            date: [
              { label: 'Date', content: '2003' },
              { label: 'Date', content: 'C2003' },
            ],
          },
        },
      },
      {
        content: {
          freetext: {
            date: [
              null,
              {},
              { label: 'wrong', content: ' ' },
              { label: 'date *cataloged*', content: '[1958] <January>' },
            ],
          },
        },
      },
      { content: { freetext: { date: [{ content: 'unknown' }] } } },
      {
        content: {
          indexedStructured: { date: ['1970s'] },
          freetext: { date: [{ label: 'unused', content: '' }] },
        },
      },
      {},
    ];
    const fetch = vi.fn(async () => Response.json({ response: { rows, rowCount: 5 } }));
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('SMITHSONIAN_API_KEY', 'test');
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
      new svcModule.SmithsonianService(createInMemoryStorage()),
    );
    try {
      const result = await runToolContract(smithsonianSearchObjects, { query: 'book' });
      expect(result.structuredContent).toMatchObject({
        objects: [
          { date: '1920s', date_text: '2003', date_label: 'Date' },
          { date_text: '[1958] <January>', date_label: 'date *cataloged*' },
          { date_text: 'unknown' },
          { date: '1970s' },
          {},
        ],
      });
      for (const key of [
        '1.date',
        '2.date_label',
        '3.date_text',
        '3.date_label',
        '4.date',
        '4.date_label',
        '4.date_text',
      ])
        expect(result.structuredContent).not.toHaveProperty(`objects.${key}`);
      const text = textOf(result);
      expect(labelValues(text, 'Indexed date term')).toEqual(['1920s', '1970s']);
      expect(labelValues(text, 'Date')).toEqual(['2003']);
      expect(labelValues(text, 'date *cataloged*')).toEqual(['[1958] <January>']);
      expect(labelValues(text, 'Catalog date text')).toEqual(['unknown']);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('format renders the object date when present (issue #20)', () => {
    const output = { objects: [makeObjectSummary()], total_count: 1 };
    const blocks = smithsonianSearchObjects.format!(output);
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    // The indexed term is a filter, even when the record has no catalog date.
    expect(text).toContain('**Indexed date term:** 1960s');
    expect(text).not.toContain('**Date:**');
  });

  it('format omits the date line for a date-less object (issue #20)', () => {
    // Sparse upstream row with no indexed date — the Date line must be absent,
    // not rendered as an empty or fabricated value.
    const dateless: ObjectSummary = {
      record_id: 'nmnh_NODATE',
      title: 'Undated Object',
      unit_code: 'NMNH',
      museum_name: 'National Museum of Natural History',
      is_cc0: false,
      has_cc0_images: false,
      has_media: false,
    };
    const output = { objects: [dateless], total_count: 1 };
    const blocks = smithsonianSearchObjects.format!(output);
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).not.toContain('**Date:**');
    expect(text).not.toContain('**Indexed date term:**');
    expect(text).toContain('nmnh_NODATE');
  });

  describe('filter values are quoted and escaped (issue #42)', () => {
    it('escapes a quote-bearing culture term instead of truncating the phrase', async () => {
      // `smithsonian_list_terms { field: "culture", contains: "Tomb Age" }` returns this
      // term verbatim as a pass-through-ready value. Unescaped, the inner quote closes
      // the phrase early, EDAN matches nothing, and the caller is told a term with 3
      // retrievable objects has none.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 3 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({
          query: '',
          filters: { culture: 'Early Iron Age, "Tomb Age"' },
        }),
        ctx,
      );

      expect(luceneTermsOf(searchFn)).toEqual(['culture:"Early Iron Age, \\"Tomb Age\\""']);
    });

    it('escapes a quote-bearing name value instead of truncating the phrase', async () => {
      // A named party can carry a quoted alias ('Smith, John "Jack"'). Unescaped, the
      // inner quote closes the phrase early and the trailing words leak back out as
      // free text, so the filter stops being a hard constraint on `name`.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 2 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({
          query: '',
          filters: { name: 'Smith, John "Jack"' },
        }),
        ctx,
      );

      expect(luceneTermsOf(searchFn)).toEqual(['name:"Smith, John \\"Jack\\""']);
    });

    it('escapes a quote-bearing topic term — 80 of the 133k topic terms carry one', async () => {
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 5 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({
          query: '',
          filters: { topic: 'Operation "Overlord"' },
        }),
        ctx,
      );

      expect(luceneTermsOf(searchFn)).toEqual(['topic:"Operation \\"Overlord\\""']);
    });

    it('quotes a bare wildcard place term so it stays one literal term', async () => {
      // `*` is a literal term in the `place` vocabulary. Emitted unquoted as `place:*`
      // it becomes a wildcard over every record carrying a place — 12.4M hits reported
      // as the total for a term that has 124.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 124 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({ query: '', filters: { place: '*' } }),
        ctx,
      );

      const terms = luceneTermsOf(searchFn);
      expect(terms).toEqual(['place:"*"']);
      expect(terms).not.toContain('place:*');
    });

    it('leaves the two intentional wildcard literals unquoted', async () => {
      // online_media_type:* and media_usage:CC0 are built as string literals, not via
      // luceneField — the wildcard there is deliberate and must survive the fix.
      const searchFn = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: searchFn,
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({
          query: 'aircraft',
          filters: { online_only: true, cc0_only: true },
        }),
        ctx,
      );

      expect(luceneTermsOf(searchFn)).toEqual(['online_media_type:*', 'media_usage:CC0']);
    });
  });

  describe('live service projections', () => {
    // These run the real service over a stubbed fetch. The stand-in used
    // everywhere else returns already-normalized summaries, so it cannot show
    // what the upstream payload turns into.
    function useLiveService(fetchImpl: ReturnType<typeof vi.fn>) {
      vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
      vi.stubGlobal('fetch', fetchImpl);
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
        new svcModule.SmithsonianService(createInMemoryStorage()),
      );
    }

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it('decodes entities in every result title, in output and format() alike (issue #49)', async () => {
      useLiveService(
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            responseCode: 1,
            response: {
              rows: [
                {
                  id: 'ld1-markup',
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
          }),
        }),
      );

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({ query: 'covid' });
      const result = await smithsonianSearchObjects.handler(input, ctx);

      expect(result.objects[0]?.title).toBe("Pregnant Women's Concerns Regarding COVID-19");
      const text = smithsonianSearchObjects.format!(result)
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('');
      expect(text).toContain("Pregnant Women's Concerns");
      expect(text).not.toContain('&#39;');
    });

    it('reports a host-level 404 as an outage, never as no_results (issue #51)', async () => {
      // Every path 404s — the edge is not routing, so no query change can succeed.
      // no_results would send the caller off to fix spelling that was already fine.
      useLiveService(
        vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          headers: { get: () => null },
          text: async () => "404 Not Found: Requested route ('api.si.edu') does not exist.",
        }),
      );

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      const input = smithsonianSearchObjects.input.parse({ query: 'aircraft' });

      vi.useFakeTimers();
      const promise = handlerFailure(() => smithsonianSearchObjects.handler(input, ctx));
      await vi.runAllTimersAsync();
      const err = (await promise) as { code: number; data?: Record<string, unknown> };
      vi.useRealTimers();

      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(err.data?.reason).toBe('upstream_unavailable');
      expect(err.data?.reason).not.toBe('no_results');
    });
  });

  describe('requests sent through the live service (issues #61, #63, #67)', () => {
    const SEARCH_PATH = '/openaccess/api/v1.0/search';

    /** One raw EDAN `/search` row whose indexed and record unit codes agree. */
    function edanRow(i: number) {
      return {
        id: `ld1-${i}`,
        title: `Quilt ${i}`,
        unitCode: 'NMAH',
        url: `edanmdm:nmah_Q${i}`,
        content: {
          descriptiveNonRepeating: {
            record_ID: `nmah_Q${i}`,
            unit_code: 'NMAH',
            metadata_usage: { access: 'CC0' },
          },
          indexedStructured: { object_type: ['Quilts'] },
        },
      };
    }

    /** A `/search` responder over a corpus of `total` rows, sliced by the request's own paging. */
    function corpus(total: number) {
      return (params: URLSearchParams) => {
        const start = Number(params.get('start'));
        const count = Math.max(0, Math.min(Number(params.get('rows')), total - start));
        return {
          rows: Array.from({ length: count }, (_, i) => edanRow(start + i)),
          rowCount: total,
        };
      };
    }

    /**
     * Run the real service over a fetch stub that answers `/search` by pathname and
     * rejects every other request as unmocked. Returns the query params of each
     * `/search` request, in order.
     */
    function routeSearch(
      respond: (params: URLSearchParams) => { rows: unknown[]; rowCount: number },
    ): URLSearchParams[] {
      const sent: URLSearchParams[] = [];
      const fetchMock = vi.fn(async (request: string | URL | Request) => {
        const url = new URL(request instanceof Request ? request.url : String(request));
        if (url.pathname !== SEARCH_PATH) throw new Error('unmocked fetch');
        sent.push(url.searchParams);
        return new Response(
          JSON.stringify({ status: 200, responseCode: 1, response: respond(url.searchParams) }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });
      vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
        new svcModule.SmithsonianService(createInMemoryStorage()),
      );
      return sent;
    }

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    describe('blank filter values keep the form-client contract (issue #61)', () => {
      it.each([
        [{ unit_code: 'NMAH' }, 'unit_code:"NMAH"'],
        [{ unit_code: '' }, '*'],
      ] as const)('treats whitespace as empty with filters %j', async (filters, expected) => {
        const sent = routeSearch(corpus(1));
        const result = await runToolContract(smithsonianSearchObjects, { query: ' \t\n', filters });
        expect(sent.map((params) => params.get('q'))).toEqual([expected]);
        expect(result.structuredContent).toMatchObject({
          total_count: 1,
          objects: [{ record_id: 'nmah_Q0' }],
        });
        expect(result.content).toContainEqual(
          expect.objectContaining({ text: expect.stringContaining('nmah_Q0') }),
        );
      });

      it.each([
        ['a blank unit_code', { query: 'quilt', filters: { unit_code: '' }, rows: 3 }, 'quilt'],
        ['an omitted filters object', { query: 'quilt', rows: 3 }, 'quilt'],
        [
          'a blank query with a unit_code',
          { query: '', filters: { unit_code: 'NMAH' }, rows: 3 },
          'unit_code:"NMAH"',
        ],
      ] as const)('sends the same q for %s', async (_label, input, q) => {
        const sent = routeSearch(() => ({ rows: [edanRow(0)], rowCount: 1 }));

        const result = await runToolContract(smithsonianSearchObjects, input);

        expect(result.isError).toBeFalsy();
        expect(sent.map((p) => p.get('q'))).toEqual([q]);
      });
    });

    describe('on_view_only (issue #74)', () => {
      it.each([
        [
          'true after unit_code',
          { unit_code: 'NASM', on_view_only: true },
          'unit_code:"NASM" AND onPhysicalExhibit:"Yes"',
        ],
        [
          'false, the same as omitting it',
          { unit_code: 'NASM', on_view_only: false },
          'unit_code:"NASM"',
        ],
        ['omitted', { unit_code: 'NASM' }, 'unit_code:"NASM"'],
        ['true alone', { on_view_only: true }, 'onPhysicalExhibit:"Yes"'],
      ] as const)('sends the q for on_view_only %s', async (_label, filters, q) => {
        const sent = routeSearch(() => ({ rows: [edanRow(0)], rowCount: 1 }));

        const result = await runToolContract(smithsonianSearchObjects, { query: '', filters });

        expect(result.isError).toBeFalsy();
        expect(sent.map((p) => p.get('q'))).toEqual([q]);
      });

      it('ANDs the flag after a free-text query', async () => {
        const sent = routeSearch(() => ({ rows: [edanRow(0)], rowCount: 1 }));

        await runToolContract(smithsonianSearchObjects, {
          query: 'apollo',
          filters: { on_view_only: true },
        });

        expect(sent.map((p) => p.get('q'))).toEqual(['apollo AND onPhysicalExhibit:"Yes"']);
      });
    });

    it('returns the thumbnail resource of an IDS row as thumbnail_url on both surfaces', async () => {
      // As a live /search row carries nasm_A19700102000's first media item (2026-11-15):
      // `thumbnail` repeats the full-size `content` URL.
      const fullSize = 'https://ids.si.edu/ids/deliveryService?id=NASM-NASM2022-05013-000003';
      const thumb = 'https://ids.si.edu/ids/download?id=NASM-NASM2022-05013-000003_thumb';
      const row = edanRow(0);
      routeSearch(() => ({
        rows: [
          {
            ...row,
            content: {
              ...row.content,
              descriptiveNonRepeating: {
                ...row.content.descriptiveNonRepeating,
                online_media: {
                  mediaCount: 1,
                  media: [
                    {
                      type: 'Images',
                      content: fullSize,
                      thumbnail: fullSize,
                      resources: [
                        { label: 'Thumbnail Image', url: thumb },
                        { label: 'Screen Image', url: `${thumb.slice(0, -6)}_screen` },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
        rowCount: 1,
      }));

      const result = await runToolContract(smithsonianSearchObjects, { query: 'apollo' });

      expect(result.structuredContent).toMatchObject({ objects: [{ thumbnail_url: thumb }] });
      expect(textOf(result)).toContain(`**Thumbnail:** ![Thumbnail](<${thumb}>)`);
      expect(textOf(result)).not.toContain(fullSize);
    });

    describe('page size served at its cap (issue #63)', () => {
      it('serves rows 1500 at 1,000 with the clamp and the continuation in one notice', async () => {
        const sent = routeSearch(corpus(2694));

        const result = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          rows: 1500,
        });

        expect(sent.map((p) => p.get('rows'))).toEqual(['1000']);
        const sc = result.structuredContent as { objects: unknown[]; notice?: string };
        expect(sc.objects).toHaveLength(1000);
        expect(sc).toMatchObject({
          truncated: true,
          shown: 1000,
          cap: 1000,
          truncationCeiling: 2694,
        });
        for (const surface of [sc.notice ?? '', textOf(result)]) {
          expect(surface).toContain(
            'rows 1500 exceeds the cap of 1000; the page was served with rows 1000.',
          );
          expect(surface).toContain('2694 objects match');
          expect(surface).toContain('the next page starts at 1000');
        }
      });

      it('carries the clamp sentence alone when the clamped page withholds nothing', async () => {
        const sent = routeSearch(corpus(2));

        const result = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          rows: 5000,
        });

        expect(sent.map((p) => p.get('rows'))).toEqual(['1000']);
        const sc = result.structuredContent as { truncated?: boolean; notice?: string };
        expect(sc.truncated).toBeUndefined();
        expect(sc.notice).toBe(
          'rows 5000 exceeds the cap of 1000; the page was served with rows 1000.',
        );
        expect(textOf(result)).toContain(
          'rows 5000 exceeds the cap of 1000; the page was served with rows 1000.',
        );
      });

      it('serves rows 1000 as asked, with no clamp sentence', async () => {
        const sent = routeSearch(corpus(2694));

        const result = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          rows: 1000,
        });

        expect(sent.map((p) => p.get('rows'))).toEqual(['1000']);
        const sc = result.structuredContent as { notice?: string };
        expect(sc).toMatchObject({ truncated: true, cap: 1000 });
        expect(sc.notice).toContain('2694 objects match');
        expect(sc.notice).not.toContain('exceeds the cap');
      });

      it('pages every match exactly once at rows 1000, following the named next start', async () => {
        const total = 2694;
        const sent = routeSearch(corpus(total));
        const seen: string[] = [];
        let start = 0;
        for (let page = 0; page < 5; page++) {
          const result = await runToolContract(smithsonianSearchObjects, {
            query: 'quilt',
            rows: 1000,
            start,
          });
          const sc = result.structuredContent as {
            objects: Array<{ record_id: string }>;
            truncated?: boolean;
            notice?: string;
          };
          seen.push(...sc.objects.map((o) => o.record_id));
          if (!sc.truncated) break;
          const next = start + sc.objects.length;
          expect(sc.notice).toContain(`the next page starts at ${next}`);
          start = next;
        }

        expect(seen).toHaveLength(total);
        expect(new Set(seen).size).toBe(total);
        expect(sent.map((p) => p.get('start'))).toEqual(['0', '1000', '2000']);
        expect(sent.map((p) => p.get('rows'))).toEqual(['1000', '1000', '1000']);
      });
    });

    describe('invalid_filter harvest (issue #67)', () => {
      it.each([
        ['an empty query', ''],
        ['a whitespace-only query', '   '],
      ])('skips the harvest re-query for %s', async (_label, query) => {
        const sent = routeSearch(() => ({ rows: [], rowCount: 0 }));

        const result = await runToolContract(smithsonianSearchObjects, {
          query,
          filters: { unit_code: 'SAO' },
          rows: 1,
        });

        expect(errorOf(result).data?.reason).toBe('invalid_filter');
        expect(errorOf(result).data?.recovery?.hint).toBe(
          smithsonianSearchObjects.errors?.find((e) => e.reason === 'invalid_filter')?.recovery,
        );
        expect(textOf(result)).toContain('archive_collections');
        expect(sent).toHaveLength(1);
        expect(sent[0]!.get('q')).toContain('unit_code:"SAO"');
      });

      it('still harvests for a non-blank query', async () => {
        const sent = routeSearch((params) =>
          params.get('q') === 'quilt'
            ? { rows: [edanRow(0)], rowCount: 2694 }
            : { rows: [], rowCount: 0 },
        );

        const result = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          filters: { unit_code: 'SAO' },
        });

        expect(errorOf(result).data?.reason).toBe('invalid_filter');
        expect(sent.map((p) => p.get('q'))).toEqual(['quilt AND unit_code:"SAO"', 'quilt']);
        expect(errorOf(result).data?.recovery?.hint).toContain('unit_code: NMAH');
        expect(errorOf(result).data?.recovery?.hint).toContain('archive_components');
      });
    });
  });

  describe('page-size clamp wiring (issue #63)', () => {
    it.each([
      [1500, 1],
      [1000, 0],
    ])('rows %s writes %s clamp log record(s)', async (rows, records) => {
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 }),
      } as unknown as svcModule.SmithsonianService);

      const ctx = createMockContext({ errors: smithsonianSearchObjects.errors });
      await smithsonianSearchObjects.handler(
        smithsonianSearchObjects.input.parse({ query: 'quilt', rows }),
        ctx,
      );

      const clampLogs = (
        ctx.log as unknown as { calls: Array<{ msg: string; data?: unknown }> }
      ).calls.filter((c) => c.msg === 'Served rows at its cap');
      expect(clampLogs).toHaveLength(records);
      if (records > 0) {
        expect(clampLogs[0]!.data).toMatchObject({
          tool: 'smithsonian_search_objects',
          input: 'rows',
          requested: 1500,
          served: 1000,
        });
      }
    });

    describe('with SMITHSONIAN_CLAMP_LIMITS=false', () => {
      afterEach(() => {
        vi.unstubAllEnvs();
        loadClampSwitch();
      });

      it('rejects rows past 1,000 before the upstream call and serves rows 1000', async () => {
        vi.stubEnv('SMITHSONIAN_CLAMP_LIMITS', 'false');
        loadClampSwitch();
        const search = vi.fn().mockResolvedValue({ rows: [makeObjectSummary()], rowCount: 1 });
        vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
          search,
        } as unknown as svcModule.SmithsonianService);

        const rejected = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          rows: 1001,
        });
        expect(errorOf(rejected)).toMatchObject({
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_arguments' },
        });
        expect(search).not.toHaveBeenCalled();

        const served = await runToolContract(smithsonianSearchObjects, {
          query: 'quilt',
          rows: 1000,
        });
        expect(served.isError).toBeFalsy();
        expect(search.mock.calls[0]?.[0]).toMatchObject({ rows: 1000 });
      });
    });
  });

  describe('holding_museum_name (issue #64)', () => {
    const HOLDER = 'Smithsonian Astrophysical Observatory';
    const held = {
      ...makeObjectSummary('dpo_3d_200012'),
      unit_code: 'OCIO_DPO3D',
      museum_name:
        'Office of the Chief Information Officer - Digitization Program Office (3D digitization)',
      holding_museum_name: HOLDER,
    };
    const plain = makeObjectSummary('nasm_TEST002');

    it('carries the holder on both surfaces for the row that has one, and only there', async () => {
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search: vi.fn().mockResolvedValue({ rows: [held, plain], rowCount: 2 }),
      } as unknown as svcModule.SmithsonianService);

      const result = await runToolContract(smithsonianSearchObjects, {
        query: '',
        filters: { unit_code: 'OCIO_DPO3D' },
      });

      const objects = (result.structuredContent as { objects: Array<Record<string, unknown>> })
        .objects;
      expect(objects).toHaveLength(2);
      expect(objects[0]).toMatchObject({ unit_code: 'OCIO_DPO3D', holding_museum_name: HOLDER });
      expect(objects[1]).not.toHaveProperty('holding_museum_name');

      const lines = textOf(result).split('\n');
      const museumLine = lines.findIndex(
        (l) => l.includes('**ID:** `dpo_3d_200012`') && l.includes('**Museum:**'),
      );
      expect(museumLine).toBeGreaterThanOrEqual(0);
      expect(lines[museumLine + 1]).toBe(`**Held by:** ${HOLDER}`);
      expect(lines.filter((l) => l.startsWith('**Held by:**'))).toHaveLength(1);
    });

    it('declares the field optional with its holder description', () => {
      const schema = z.toJSONSchema(smithsonianSearchObjects.output) as unknown as {
        properties: {
          objects: {
            items: {
              properties: Record<string, { description?: string }>;
              required?: string[];
            };
          };
        };
      };
      const item = schema.properties.objects.items;
      expect(item.properties.holding_museum_name?.description).toBe(
        "The unit that holds the object, from the record's own data source, when it differs from the unit that indexes it (unit_code). Absent otherwise.",
      );
      expect(item.required).not.toContain('holding_museum_name');
    });
  });
});

describe('invalid_filter recovery under the call deadline (issue #68)', () => {
  /** A zero-match search on `culture` and `unit_code`, which both recovery lookups serve. */
  const INPUT = { query: 'lunar', filters: { culture: 'Aztecs', unit_code: 'NASM' } };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fails invalid_filter at 50 s, claiming nothing, when the lookups never answer', async () => {
    // The real service over a fetch stub: the filtered search answers zero rows at once, and
    // the unfiltered harvest search and the /terms read never answer.
    const lookups: Array<{ path: string; signal: AbortSignal }> = [];
    vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit) => {
        const url = new URL(input);
        const signal = init.signal as AbortSignal;
        if (url.pathname.endsWith('/search') && url.searchParams.get('q') !== INPUT.query) {
          return new Response(
            JSON.stringify({ status: 200, responseCode: 1, response: { rows: [], rowCount: 0 } }),
            { status: 200 },
          );
        }
        lookups.push({ path: url.pathname.split('/').slice(-2).join('/'), signal });
        return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }),
    );
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(
      new svcModule.SmithsonianService(createInMemoryStorage()),
    );
    vi.useFakeTimers();
    let settled = false;

    // A tenant lets the vocabulary read reach its storage cache and then the upstream.
    const pending = runToolContract(smithsonianSearchObjects, INPUT, {
      context: { tenantId: 'test-tenant' },
    }).finally(() => {
      settled = true;
    });
    // Backoff jitter can end a lookup's ladder up to a second early, so the bound is "by 50 s".
    await vi.advanceTimersByTimeAsync(50_000);

    expect(settled).toBe(true);
    const error = errorOf(await pending);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_filter');
    expect(error.data?.recovery?.hint).toContain(
      'resolve it to an exact term with smithsonian_list_terms { field: "culture", contains: "Aztecs" }',
    );
    expect(error.data?.recovery?.hint).not.toContain('Values present');
    // Both lookups ran at once, each retrying after its 15 s attempt timeouts, and none
    // is left running.
    expect(new Set(lookups.map((l) => l.path))).toEqual(new Set(['terms/culture', 'v1.0/search']));
    expect(lookups.every((l) => l.signal.aborted)).toBe(true);
  });

  it('passes the deadline it sets at entry to the search, the vocabulary lookup, and the harvest', async () => {
    vi.useFakeTimers();
    const search = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const service = makeFilteredZeroService(search);
    vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue(service);
    const entry = Date.now();

    await runToolContract(smithsonianSearchObjects, INPUT);

    expect(search).toHaveBeenCalledTimes(2);
    const deadlines = [
      ...search.mock.calls.map((call) => call[2]),
      vi.mocked(service.describeTerm).mock.calls[0]?.[3],
    ];
    expect(deadlines).toEqual([entry + 50_000, entry + 50_000, entry + 50_000]);
  });

  it.each(['vocabulary lookup', 'harvest'] as const)(
    'rethrows a caller cancellation that lands during the %s',
    async (during) => {
      let controller = new AbortController();
      /** Abort the call from inside the lookup in flight, then fail it as the read would. */
      const cancel = () => {
        controller.abort();
        throw new Error('SECRET aborted read');
      };
      const search = vi.fn(async (params: { filters: unknown[] }) => {
        if (params.filters.length > 0) return { rows: [], rowCount: 0 };
        if (during === 'harvest') cancel();
        return { rows: [makeObjectSummary()], rowCount: 1 };
      });
      const describeTerm = vi.fn(async (): Promise<TermDescription> => {
        if (during === 'vocabulary lookup') cancel();
        return { indexed: false };
      });
      vi.spyOn(svcModule, 'getSmithsonianService').mockReturnValue({
        search,
        describeTerm,
      } as unknown as svcModule.SmithsonianService);

      const direct = await Promise.try(() =>
        smithsonianSearchObjects.handler(
          smithsonianSearchObjects.input.parse(INPUT),
          createMockContext({ errors: smithsonianSearchObjects.errors, signal: controller.signal }),
        ),
      ).catch((error: unknown) => error);
      expect((direct as Error).name).toBe('AbortError');

      controller = new AbortController();
      const result = await runToolContract(smithsonianSearchObjects, INPUT, {
        context: { signal: controller.signal },
      });
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
    },
  );
});

describe('smithsonianSearchObjects content[] encoding (issue #70)', () => {
  const render = (objects: ObjectSummary[]) =>
    smithsonianSearchObjects.format!({ objects, total_count: objects.length })
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('');

  it('renders titles as headings that keep edge spaces and line breaks', () => {
    const text = render([
      { ...makeObjectSummary('nmah_1'), title: 'Samuel Peck & Co. ' },
      { ...makeObjectSummary('nmah_2'), title: 'Trees and Flowers in Washington, \nDC' },
    ]);
    const lines = text.split('\n');
    expect(lines).toContain('### Samuel Peck & Co.&#32;');
    expect(lines).toContain('### Trees and Flowers in Washington,&#32;&#10;DC');
    expect(headings(text)).toEqual(['Samuel Peck & Co. ', 'Trees and Flowers in Washington, \nDC']);
  });

  it('reads every row back to its structuredContent value under CommonMark', () => {
    const rows: ObjectSummary[] = [
      {
        record_id: 'siris_sil_1155821',
        title: 'Berberin <Frau> *1*',
        unit_code: 'SIL',
        museum_name: 'Smithsonian <Libraries>',
        holding_museum_name: 'Held _by_ [someone]',
        object_type: 'Books ',
        date: '1980s *',
        thumbnail_url: 'https://ids.si.edu/ids/deliveryService?id=SIL-1&max=150',
        is_cc0: true,
        has_cc0_images: true,
        has_media: true,
      },
      { ...makeObjectSummary('nmah_`tick`'), title: '# M*A*S*H' },
    ];
    const text = render(rows);
    expect(headings(text)).toEqual(rows.map((row) => row.title));
    expect(codeSpans(text)).toEqual(rows.map((row) => row.record_id));
    expect(labelValues(text, 'Museum')).toEqual(
      rows.map((row) => `${row.museum_name} (${row.unit_code})`),
    );
    expect(labelValues(text, 'Held by')).toEqual([rows[0]?.holding_museum_name]);
    expect(labelValues(text, 'Type')).toEqual(rows.map((row) => row.object_type));
    expect(labelValues(text, 'Indexed date term')).toEqual(rows.map((row) => row.date));
    expect(images(text).map((image) => image.url)).toEqual(rows.map((row) => row.thumbnail_url));
  });

  it('renders its notice through the escaping trailer', () => {
    expect(smithsonianSearchObjects.enrichmentTrailer?.notice).toBe(noticeTrailer);
  });
});
