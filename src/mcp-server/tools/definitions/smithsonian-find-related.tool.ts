/**
 * @fileoverview smithsonian_find_related tool — discover related objects across Smithsonian collections.
 * @module mcp-server/tools/definitions/smithsonian-find-related.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdown, markdownImage } from '@cyanheads/mcp-ts-core/utils';
import { discoveryMedia } from '@/mcp-server/tools/discovery-media.js';
import { headingText, noticeTrailer } from '@/mcp-server/tools/markdown-encoders.js';
import {
  enrichPageNotice,
  pageSizeInput,
  pageSizeMeta,
  servePageSize,
} from '@/mcp-server/tools/page-size.js';
import {
  enrichProvenance,
  mirrorOrderNotice,
  provenanceEnrichment,
  provenanceTrailer,
} from '@/mcp-server/tools/provenance.js';
import { isArchiveId } from '@/services/smithsonian/archives.js';
import type { FacetFilter } from '@/services/smithsonian/oa-mirror.js';
import {
  API_KEY_REJECTED_ERROR,
  getSmithsonianService,
  REQUEST_REJECTED_ERROR,
  startCallDeadline,
  toPlainText,
} from '@/services/smithsonian/smithsonian-service.js';
import type { ObjectSummary, Provenance } from '@/services/smithsonian/types.js';

/**
 * Maximum prefix per signal. The merged sequence can be longer. Search each
 * signal separately for the matches beyond this prefix.
 */
const MAX_FETCH_PER_SIGNAL = 5000;

/**
 * Hard upstream ceiling on `rows` for a single `/search` call. The EDAN API
 * silently returns a 10-row default page (HTTP 200, no error) when `rows` exceeds
 * 1000 rather than clamping, so a deeper per-signal fetch must be split into
 * chunks of at most this many rows.
 */
const MAX_ROWS_PER_UPSTREAM_CALL = 1000;

// Only whole free-text placeholders. Qualified values such as "Unidentified (British)"
// carry catalog information, and an indexed name is always an exact facet.
const PLACEHOLDER_PARTY =
  /^[\s\p{P}]*(?:$|(?:unknown|unidentified|anonymous|maker unknown|artist unknown|not known|unknown culture|locality unknown(?:, locality unknown)?|unidentified man or men|unidentified woman or women|unidentified child or children)[\s\p{P}]*$)/iu;

/**
 * Visit original row ranks in order. Skipping an anchor or duplicate leaves a hole
 * at that rank, so extending any prefix can only append to the existing order.
 */
function mergeByRank(windows: readonly { items: ObjectSummary[] }[], anchorId: string) {
  const merged = new Map<string, ObjectSummary>();
  const depth = Math.max(0, ...windows.map(({ items }) => items.length));
  for (let rank = 0; rank < depth; rank++) {
    for (const { items } of windows) {
      const item = items[rank];
      if (!item || item.record_id === anchorId || merged.has(item.record_id)) continue;
      merged.set(item.record_id, item);
    }
  }
  return [...merged.values()];
}

const RelatedObjectSchema = z
  .object({
    record_id: z
      .string()
      .describe('Object identifier — pass to smithsonian_get_object or smithsonian_get_media.'),
    title: z.string().describe('Object title.'),
    unit_code: z.string().describe('Museum unit code.'),
    museum_name: z
      .string()
      .describe(
        'Full museum name. A few rarely-indexed archive sub-unit codes have no mapped name and fall back to the raw unit code.',
      ),
    holding_museum_name: z
      .string()
      .optional()
      .describe(
        "The unit that holds the object, from the record's own data source, when it differs from the unit that indexes it (unit_code). Absent otherwise.",
      ),
    thumbnail_url: z.string().optional().describe('Thumbnail URL (~150px) if available.'),
    ...discoveryMedia,
    similarity_signals: z
      .array(
        z
          .string()
          .describe(
            'A metadata signal that connected this object to the anchor (e.g. "culture: Plains Indian").',
          ),
      )
      .describe('Metadata terms that connected this object to the anchor.'),
  })
  .describe('A related object with its connecting metadata signals.');

/**
 * The `smithsonian_search_objects` call that reproduces one fan-out exactly. Every query
 * this tool builds has a 1:1 equivalent in that tool's `query`/`filters` input,
 * and `smithsonian_search_objects` applies `start` straight to the upstream offset with
 * no per-signal depth cap — so this is the retrieval path for a signal's matches
 * beyond the merged interleave's per-signal reach.
 */
const SearchContinuationSchema = z
  .object({
    query: z
      .string()
      .describe(
        "Pass verbatim as smithsonian_search_objects's query. Empty when the signal is expressed entirely through filters.",
      ),
    filters: z
      .object({
        unit_code: z
          .string()
          .optional()
          .describe(
            'smithsonian_search_objects filters.unit_code value. Present when this call was scoped with unit_code.',
          ),
        culture: z
          .string()
          .optional()
          .describe('smithsonian_search_objects filters.culture value.'),
        object_type: z
          .string()
          .optional()
          .describe('smithsonian_search_objects filters.object_type value.'),
        date: z.string().optional().describe('smithsonian_search_objects filters.date value.'),
        name: z.string().optional().describe('smithsonian_search_objects filters.name value.'),
        topic: z.string().optional().describe('smithsonian_search_objects filters.topic value.'),
      })
      .optional()
      .describe(
        "Pass verbatim as smithsonian_search_objects's filters. Omitted when the signal's constraint is already carried entirely by query.",
      ),
  })
  .describe(
    "Exact smithsonian_search_objects input that reproduces this signal's full match set, at any depth.",
  );

/** The order of both the live search constraints and the rendered continuation. */
const CONTINUATION_FILTER_KEYS = [
  'unit_code',
  'culture',
  'object_type',
  'date',
  'name',
  'topic',
] as const satisfies ReadonlyArray<
  keyof NonNullable<z.infer<typeof SearchContinuationSchema>['filters']>
>;

export const smithsonianFindRelated = tool('smithsonian_find_related', {
  title: 'Find Related Smithsonian Objects',
  description:
    'Discover objects across Smithsonian collections related to a given anchor object, matched on shared metadata signals — culture, period, object type, named parties, and topic terms. Each indexed signal uses the first nonempty term in its field. Each related object is tagged with the signals that connected it to the anchor; a named-party signal carries the catalog\'s own role for that party (maker, Collector, Donor, issuing authority, …), not a fixed "maker" label. Matches surface across museums — an NASM aerospace anchor can pull related objects from NMNHPALEO, SAAM, and NMAH, and library and archive records that share a name or topic. Pass unit_code to keep every signal inside one museum.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    id: z
      .string()
      .describe(
        'record_id of the anchor object (e.g. "nasm_A19670093000") from smithsonian_search_objects or smithsonian_get_object. Use smithsonian_get_object for archive IDs.',
      ),
    limit: pageSizeInput('smithsonian_find_related', 'limit')
      .default(10)
      .meta(
        pageSizeMeta('smithsonian_find_related', (clamped, cap) =>
          clamped
            ? `Maximum number of related objects to return (default 10). A value above ${cap} is served at ${cap} with a notice.`
            : `Maximum number of related objects to return (default 10, max ${cap}).`,
        ),
      ),
    start: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        `Zero-based offset into the merged results. Follow the next start in notice, which advances by the number returned. The merge can exceed ${MAX_FETCH_PER_SIGNAL} objects but includes only the first ${MAX_FETCH_PER_SIGNAL} matches per signal. Use signals[].search_continuation for any remaining matches once the merge ends.`,
      ),
    unit_code: z
      .string()
      .optional()
      .describe(
        'Scope every signal to one museum: the indexed unit code a result row\'s unit_code reports (e.g. "NASM"; the 3D scans are "OCIO_DPO3D"), never a holding_museum_name. Matched exactly and case-sensitively and not checked against the vocabulary — smithsonian_list_terms { field: "unit_code" } lists the codes. The anchor\'s own code keeps related objects in its museum; another code finds related objects held elsewhere. Omit it, or pass an empty string, to search every museum.',
      ),
  }),
  // Results name the object `record_id`; a call passing that key reaches `id`.
  inputAliases: { record_id: 'id' },

  output: z.object({
    anchor: z
      .object({
        record_id: z.string().describe('Smithsonian catalog record ID for the input object.'),
        title: z.string().describe('Title of the input object from the catalog.'),
        unit_code: z.string().describe('Museum unit code for the input object (e.g. "NASM").'),
      })
      .describe('Summary of the anchor object the related-object searches start from.'),
    related: z
      .array(RelatedObjectSchema)
      .describe(
        'Distinct objects in original match rank order, with ties in search_signals_used order. Excludes the anchor. Empty if no objects remain at this offset.',
      ),
    search_signals_used: z
      .array(z.string().describe('A metadata signal used to find related objects.'))
      .describe('Metadata fields that drove the related-object searches.'),
    signals: z
      .array(
        z
          .object({
            signal: z
              .string()
              .describe(
                'Matches an entry in search_signals_used and in related[].similarity_signals.',
              ),
            row_count: z
              .number()
              .describe(
                `True match count for this signal, uncapped — it can exceed the ${MAX_FETCH_PER_SIGNAL}-per-signal depth this tool's own paging reaches.`,
              ),
            search_continuation: SearchContinuationSchema,
          })
          .describe('One signal with its true size and its retrieval path.'),
      )
      .describe(
        `Per-signal breakdown of every signal that returned a page. Use search_continuation with smithsonian_search_objects to retrieve a signal's matches past this tool's ${MAX_FETCH_PER_SIGNAL}-per-signal reach. A signal whose search failed is omitted.`,
      ),
  }),

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when more merged results or additional signal matches remain, or a signal returned an incomplete page. Follow notice for the next offset or the signal searches that reach beyond the merge.',
      ),
    shown: z.number().optional().describe('Number of related objects returned.'),
    cap: z
      .number()
      .optional()
      .describe('The page size served: limit as requested, or its cap when limit exceeded it.'),
    truncationCeiling: z
      .number()
      .optional()
      .describe(
        "Upper bound on the related objects reachable by paging with start. Cross-signal overlaps are not subtracted, so it can overcount. Signals larger than this tool's per-signal reach are counted at that reach — see signals[].row_count for their true size.",
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Page-size, partial-failure, empty-result and paging guidance. Names the next start while the merge can advance, or directs you to smithsonian_search_objects for outstanding matches or incomplete signal pages.',
      ),
    ...provenanceEnrichment,
  },
  enrichmentTrailer: { ...provenanceTrailer, notice: noticeTrailer },

  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The anchor object ID does not exist in the Smithsonian catalog.',
      recovery:
        'Verify the ID via smithsonian_search_objects and use the record_id from search results.',
      // Raised by SmithsonianService.getContent, which resolves this hint itself.
      thrownBy: 'service',
    },
    {
      reason: 'invalid_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The ID is blank or identifies an archival collection or component.',
      recovery:
        'Use record_id values directly from smithsonian_search_objects results — do not construct IDs manually.',
    },
    API_KEY_REJECTED_ERROR,
    REQUEST_REJECTED_ERROR,
  ],

  async handler(input, ctx) {
    // One deadline for the anchor, every fan-out, and every deeper chunk (issue #68).
    const deadline = startCallDeadline();
    if (isArchiveId(input.id.trim())) {
      throw ctx.fail('invalid_id', 'Archive IDs identify finding aids.', {
        recovery: { hint: 'Use smithsonian_get_object with this archive record_id.' },
      });
    }
    if (!input.id.trim()) {
      throw ctx.fail('invalid_id', 'Anchor object ID must not be empty.', { id: input.id });
    }

    ctx.signal?.throwIfAborted();
    const svc = getSmithsonianService();
    const pageSize = servePageSize('smithsonian_find_related', 'limit', input.limit, ctx);
    const limit = pageSize.value;
    // An empty string reads as omitted, as smithsonian_search_objects' filters.unit_code does.
    const unitCode = input.unit_code || undefined;
    ctx.log.info('Finding related objects', { id: input.id, limit, unit_code: unitCode });

    // Step 1: fetch anchor
    const { record: anchorRaw, provenance: anchorProvenance } = await svc.getContent(
      input.id,
      ctx,
      deadline,
    );
    const anchorSummary = svc.toSummary(anchorRaw);

    const indexed = anchorRaw.content?.indexedStructured;
    const freetext = anchorRaw.content?.freetext;

    // Extract metadata signals for fan-out — each slot takes the anchor's first nonempty
    // indexed value for its field.
    const culture0 = indexed?.culture?.find(Boolean);
    const topic0 = indexed?.topic?.find(Boolean);
    const objType = indexed?.object_type?.find(Boolean);
    const period = indexed?.date?.find(Boolean);

    /**
     * Candidates for the single named-party slot, in preference order.
     *
     * `indexedStructured.name` is the indexed, hard-filterable counterpart of the
     * freetext block. When present, its first nonempty value takes the slot
     * as a `name:` filter. The two blocks carry no positional correspondence and no
     * shared formatting: a record with three freetext entries can index one name,
     * drawn from a different entry and written differently ("Möller, Major J. A. L."
     * against "Major J. A. L. Möller (…), Non-Indian, 1883-1957"), so neither index
     * position nor string equality pairs them up and no pairing is attempted.
     *
     * Otherwise the freetext entries are the candidates, each labeled from its own
     * `label`. EDAN uses that block for any named party — Collector, Donor, issuing
     * authority, Culture/People — and maker is a minority of them, so a fixed `maker`
     * label asserts a relationship the catalog never claimed.
     */
    const indexedName = (indexed?.name ?? [])
      .map((entry) => (typeof entry === 'string' ? entry : entry.content))
      .find(Boolean);

    // Build fan-out queries: culture, named party, topic, period+type.
    // Field constraints are exact facet filters. `continuation` is the equivalent
    // smithsonian_search_objects input, captured here where the raw signal values are still
    // in hand (issue #18); the service routes it exactly as it routes the fan-out, so the
    // continuation pages the same match set from the same source, in the same order.
    type FanOut = {
      query: string;
      filters: FacetFilter[];
      signal: string;
      continuation: z.infer<typeof SearchContinuationSchema>;
    };
    type ContinuationFilters = NonNullable<FanOut['continuation']['filters']>;
    const fanOuts: FanOut[] = [];

    /**
     * Add one fan-out, scoped to `unitCode` when one is set (issue #75). The unit_code
     * filter leads, where smithsonian_search_objects puts it, so the continuation sends
     * the same filters in the same order and lands on the same request. A continuation
     * with no filter at all — an unscoped free-text signal — omits `filters`.
     */
    const addFanOut = (signal: string, query: string, named: ContinuationFilters) => {
      const continuationFilters = unitCode ? { unit_code: unitCode, ...named } : named;
      const filters: FacetFilter[] = [];
      for (const field of CONTINUATION_FILTER_KEYS) {
        const value = continuationFilters[field];
        if (value) filters.push({ field, value });
      }
      fanOuts.push({
        query,
        filters,
        signal,
        continuation: filters.length ? { query, filters: continuationFilters } : { query },
      });
    };

    if (culture0) {
      addFanOut(`culture: ${culture0}`, '', { culture: culture0 });
    }
    // Culture/People often repeats the culture filter. An indexed duplicate still
    // owns the slot, so only fall back to free text when there is no indexed name.
    if (indexedName) {
      if (indexedName !== culture0)
        addFanOut(`name: ${toPlainText(indexedName)}`, '', { name: indexedName });
    } else {
      for (const { content, label } of freetext?.name ?? []) {
        if (!content || content === culture0 || PLACEHOLDER_PARTY.test(content)) continue;
        addFanOut(
          `${toPlainText(label ?? 'name').toLowerCase()}: ${toPlainText(content)}`,
          content,
          {},
        );
        break;
      }
    }
    // A free-text match can mention a topic the catalog never assigned to the record.
    if (topic0) {
      addFanOut(`topic: ${topic0}`, '', { topic: topic0 });
    }
    if (period || objType) {
      const signal = [period && `period: ${period}`, objType && `type: ${objType}`]
        .filter(Boolean)
        .join(', ');
      // smithsonian_search_objects's `date` filter accepts any indexed date term — the
      // year ranges, century, and BCE forms EDAN indexes alongside decades — so the
      // structured filter carries every period this fan-out can produce and the
      // continuation is the same shape regardless of the term's shape.
      addFanOut(signal, '', {
        ...(period && { date: period }),
        ...(objType && { object_type: objType }),
      });
    }

    const searchSignalsUsed = fanOuts.map((f) => f.signal);
    ctx.log.info('Fan-out searches', { signals: searchSignalsUsed });

    /**
     * Fetch prefixes so the offset applies to the merged sequence. The first chunk
     * reveals the real total before the remaining chunks run in parallel. Allow one
     * row for the anchor, deferring it when it alone would open another chunk.
     */
    const pageEnd = input.start + limit;
    const deferExtra = pageEnd < MAX_FETCH_PER_SIGNAL && pageEnd % MAX_ROWS_PER_UPSTREAM_CALL === 0;
    let neededDepth = Math.min(deferExtra ? pageEnd : pageEnd + 1, MAX_FETCH_PER_SIGNAL);
    const fetchSignal = async (fo: FanOut) => {
      const wave1 = await svc.search(
        {
          query: fo.query,
          rows: Math.min(neededDepth, MAX_ROWS_PER_UPSTREAM_CALL),
          start: 0,
          filters: fo.filters,
        },
        ctx,
        deadline,
      );
      const items = [...wave1.rows];
      const reads: Array<Provenance | undefined> = [wave1.provenance];
      const reachable = Math.min(neededDepth, wave1.rowCount);
      if (reachable > MAX_ROWS_PER_UPSTREAM_CALL) {
        const starts: number[] = [];
        for (let s = MAX_ROWS_PER_UPSTREAM_CALL; s < reachable; s += MAX_ROWS_PER_UPSTREAM_CALL) {
          starts.push(s);
        }
        const laterChunks = await Promise.all(
          starts.map((start) =>
            svc.search(
              {
                query: fo.query,
                rows: Math.min(MAX_ROWS_PER_UPSTREAM_CALL, reachable - start),
                start,
                filters: fo.filters,
              },
              ctx,
              deadline,
            ),
          ),
        );
        for (const chunk of laterChunks) {
          items.push(...chunk.rows);
          reads.push(chunk.provenance);
        }
      }
      return { ...fo, items, rowCount: wave1.rowCount, reads };
    };
    /** A missing chunk invalidates the whole signal. Retain input order for
     * both the merge and the first error if all signals failed. */
    type SignalWindow = Awaited<ReturnType<typeof fetchSignal>>;
    const settle = async (requests: Promise<SignalWindow>[]) => {
      const results = await Promise.allSettled(requests);
      ctx.signal?.throwIfAborted();
      const windows = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      const failures = fanOuts.flatMap(({ signal }, index) => {
        const result = results[index];
        if (result?.status !== 'rejected') return [];
        const error: unknown = result.reason;
        if (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled) {
          throw error;
        }
        return [{ signal, error }];
      });
      if (failures[0] && !windows.length) throw failures[0].error;
      return { results, windows, failures };
    };

    let batch = await settle(fanOuts.map(fetchSignal));
    let merged = mergeByRank(batch.windows, anchorSummary.record_id);
    if (
      deferExtra &&
      merged.length <= input.start &&
      batch.windows.some((w) => w.rowCount > pageEnd)
    ) {
      // A short page can advance. An empty one needs the deferred row.
      neededDepth++;
      batch = await settle(
        batch.results.map(async (result) => {
          if (result.status === 'rejected') throw result.reason;
          const window = result.value;
          if (window.rowCount > pageEnd) {
            const extra = await svc.search(
              { query: window.query, filters: window.filters, start: pageEnd, rows: 1 },
              ctx,
              deadline,
            );
            window.items.push(...extra.rows);
            window.reads.push(extra.provenance);
          }
          return window;
        }),
      );
      merged = mergeByRank(batch.windows, anchorSummary.record_id);
    }
    const { windows, failures } = batch;

    /** Count every successful signal, even a prefix entirely shared with another. */
    const signals = windows.map(({ signal, rowCount, continuation }) => ({
      signal,
      row_count: rowCount,
      search_continuation: continuation,
    }));

    /** Labels follow signal order, even when an earlier signal first finds the
     * object at a deeper rank. Keep accumulators only for objects on this page. */
    const page = merged
      .slice(input.start, pageEnd)
      .map((item) => ({ item, signals: new Set<string>() }));
    const labels = new Map(page.map(({ item, signals }) => [item.record_id, signals]));
    // A repeated ID within one signal can hide a gap. Overlap across signals is expected.
    const incomplete: string[] = [];
    for (const { items, signal, rowCount } of windows) {
      const seen = new Set<string>();
      for (const item of items) {
        seen.add(item.record_id);
        labels.get(item.record_id)?.add(signal);
      }
      if (seen.size < Math.min(rowCount, neededDepth)) incomplete.push(signal);
    }
    const related = page.map(({ item, signals }) => ({
      record_id: item.record_id,
      title: item.title,
      unit_code: item.unit_code,
      museum_name: item.museum_name,
      holding_museum_name: item.holding_museum_name,
      thumbnail_url: item.thumbnail_url,
      is_cc0: item.is_cc0,
      has_cc0_images: item.has_cc0_images,
      similarity_signals: [...signals],
    }));

    ctx.log.info('Related search complete', {
      anchor: anchorSummary.record_id,
      related_count: related.length,
    });

    const ceiling = windows.reduce((sum, w) => sum + Math.min(w.rowCount, MAX_FETCH_PER_SIGNAL), 0);
    const canExtend = windows.some((w) => Math.min(w.rowCount, MAX_FETCH_PER_SIGNAL) > neededDepth);
    const next = input.start + related.length;
    const hasNext = related.length > 0 && (merged.length > next || canExtend);
    const tails = windows.filter((w) => w.rowCount > MAX_FETCH_PER_SIGNAL);

    // Enrichment `notice` is last-wins, so the clamp sentence leads the one composed
    // string. It carries signal labels and the scoped unit_code raw, as structuredContent
    // carries every other catalog string; the content[] render escapes the notice.
    const notices = pageSize.notice ? [pageSize.notice] : [];
    if (failures.length > 0) {
      const recoveries = new Set<string>();
      const failedSignals = failures.map(({ signal, error }) => {
        const reason = error instanceof McpError ? error.data?.reason : undefined;
        let category: string;
        if (reason === REQUEST_REJECTED_ERROR.reason) {
          category = reason;
          recoveries.add(
            'For request_rejected, rephrase the refused signal as a query in smithsonian_search_objects.',
          );
        } else if (reason === API_KEY_REJECTED_ERROR.reason) {
          category = reason;
          recoveries.add(API_KEY_REJECTED_ERROR.recovery);
        } else {
          category =
            error instanceof McpError && error.code === JsonRpcErrorCode.Timeout
              ? 'timeout'
              : error instanceof McpError && error.code === JsonRpcErrorCode.RateLimited
                ? 'rate limited'
                : 'unavailable';
          recoveries.add(
            'Retry this call for temporarily unavailable, timed out or rate limited signals.',
          );
        }
        return `${signal.slice(0, 120).replace(/\s+/g, ' ')} (${category})`;
      });
      notices.push(
        `Partial results: signal searches failed for ${failedSignals.join('; ')}.`,
        ...recoveries,
      );
    }
    if (!incomplete.length && related.length === 0 && tails.length === 0) {
      // At offset zero a complete prefix includes at least two distinct IDs when
      // the signal has that many hits. Only the anchor can disappear from the merge.
      notices.push(
        fanOuts.length === 0
          ? 'The anchor has no usable metadata signals. Try another anchor or smithsonian_search_objects with a topic.'
          : merged.length > 0 || input.start > 0
            ? `No related objects at offset ${input.start}. Try another anchor or smithsonian_search_objects.`
            : failures.length > 0
              ? 'The successful searches returned no other objects. The failed signals may still have matches.'
              : unitCode
                ? `No object other than the anchor matches a signal within unit_code "${unitCode}". unit_code matches the indexed code exactly and case-sensitively (smithsonian_list_terms { field: "unit_code" } lists them), so check it, or omit unit_code to search every museum.`
                : 'The fetched windows contained no non-anchor matches. Try signals[].search_continuation with smithsonian_search_objects for a signal with more rows, or another anchor.',
      );
    }
    // The mirror-order sentence closes the notice whenever a signal page came from the mirror.
    const pageReads = windows.flatMap((w) => w.reads);
    const guidance = incomplete.length
      ? `The fetched windows are incomplete for ${incomplete.join('; ')}. Merged offsets may skip matches. Use each signal’s search_continuation from signals[] with smithsonian_search_objects at start: 0.`
      : hasNext
        ? `Showing ${related.length} related objects from offset ${input.start}. Advance start to ${next} for the next page. Each signal is reachable to ${MAX_FETCH_PER_SIGNAL} objects this way — see signals[].row_count for a signal's true size, and pass its search_continuation to smithsonian_search_objects to retrieve the rest.`
        : tails.length > 0
          ? `The merged results end here. Use signals[].search_continuation with smithsonian_search_objects at start: ${MAX_FETCH_PER_SIGNAL} for ${tails.map((w) => w.signal).join('; ')}.`
          : undefined;
    enrichPageNotice(ctx, {
      leading: notices,
      trailing: mirrorOrderNotice(pageReads),
      truncation: guidance ? { shown: related.length, cap: limit, ceiling, guidance } : undefined,
    });
    enrichProvenance(ctx, [anchorProvenance, ...pageReads]);

    ctx.signal?.throwIfAborted();

    return {
      anchor: {
        record_id: anchorSummary.record_id,
        title: anchorSummary.title,
        unit_code: anchorSummary.unit_code,
      },
      related,
      search_signals_used: searchSignalsUsed,
      signals,
    };
  },

  format: (result) => {
    const esc = escapeMarkdownInline;
    const code = (value: string) => markdown().inlineCode(value).build();
    /** One item per signal: a signal carries `, ` itself, so a join would not read back. */
    const signalItems = (signals: string[]) => signals.map((signal) => `- ${esc(signal)}`);
    const lines: string[] = [
      `# Related: ${headingText(result.anchor.title)}`,
      `**Anchor:** ${code(result.anchor.record_id)} (${esc(result.anchor.unit_code)})`,
      `**Related objects:** ${result.related.length}`,
    ];
    if (result.search_signals_used.length > 0) {
      lines.push('', '**Signals used:**', ...signalItems(result.search_signals_used));
    }
    for (const obj of result.related) {
      lines.push('', `### ${headingText(obj.title)}`);
      lines.push(
        `**ID:** ${code(obj.record_id)} | **Museum:** ${esc(obj.museum_name)} (${esc(obj.unit_code)})`,
      );
      if (obj.holding_museum_name) lines.push(`**Held by:** ${esc(obj.holding_museum_name)}`);
      lines.push(`**CC0:** ${obj.is_cc0 ? 'Yes' : 'No'}`);
      lines.push(`**CC0 images:** ${obj.has_cc0_images ? 'Yes' : 'No'}`);
      if (obj.thumbnail_url) {
        lines.push(`**Thumbnail:** ${markdownImage('Thumbnail', obj.thumbnail_url)}`);
      }
      // Last in the row: a label line after the list would join its final item.
      lines.push('**Connected by:**', ...signalItems(obj.similarity_signals));
    }
    if (result.signals.length > 0) {
      lines.push('', '## Signals');
      lines.push("Retrieve a signal past this tool's reach with smithsonian_search_objects:\n");
      for (const s of result.signals) {
        const c = s.search_continuation;
        // Each filter key renders in its own block, never as exclusive branches —
        // every field must reach content[] on the same render.
        const filterArgs = CONTINUATION_FILTER_KEYS.flatMap((key) => {
          const value = c.filters?.[key];
          return value ? [`${key}: ${JSON.stringify(value)}`] : [];
        });
        const filterArg = filterArgs.length > 0 ? `, filters: { ${filterArgs.join(', ')} }` : '';
        lines.push(`- **${esc(s.signal)}** — ${s.row_count} upstream matches`);
        // The span's fence is sized past any backtick run in the values, so the call reads
        // back whole.
        lines.push(
          `  ${code(`smithsonian_search_objects { query: ${JSON.stringify(c.query)}${filterArg} }`)}`,
        );
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
