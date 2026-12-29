/**
 * @fileoverview smithsonian_search_objects tool — full-text search across 14.5M Smithsonian objects.
 * @module mcp-server/tools/definitions/smithsonian-search-objects.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdown, markdownImage } from '@cyanheads/mcp-ts-core/utils';
import { discoveryMedia } from '@/mcp-server/tools/discovery-media.js';
import { headingText, noticeTrailer } from '@/mcp-server/tools/markdown-encoders.js';
import {
  enrichPageNotice,
  PAGE_CAPS,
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
import { ARCHIVE_TYPES } from '@/services/smithsonian/archives.js';
import {
  API_KEY_REJECTED_ERROR,
  getSmithsonianService,
  REQUEST_REJECTED_ERROR,
  type SearchFilter,
  startCallDeadline,
} from '@/services/smithsonian/smithsonian-service.js';
import type { TermDescription } from '@/services/smithsonian/types.js';

/**
 * Collect distinct, defined string values in first-seen order, capped so the
 * harvested recovery hint stays bounded. Used on the filtered-zero error path
 * to gather controlled-vocabulary values from an unfiltered re-query.
 */
function distinctValues(values: Array<string | undefined>, cap = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Compose the filtered-zero recovery hint. culture/place/date values route to
 * smithsonian_list_terms with a `contains` substring (their vocabulary isn't in result
 * summaries); object_type/unit_code values ARE in summaries, so they're named from the
 * unfiltered harvest. Returns '' when neither applies, so the caller keeps the static
 * contract hint.
 *
 * Each routable filter carries its {@link TermDescription}. `indexed` splits the
 * two zero matches: sending a caller to resolve a value the index already
 * enumerates dead-ends them on the same value and the same failure (issue #33),
 * so an indexed value gets told what its zero match actually means instead.
 * `neighbors` then decides whether that branch can name a substitute term —
 * passing the failing value as the `contains` substring lists only itself on the
 * long, fully-qualified end of the vocabulary, so the clause is dropped unless the
 * service found a substring that lists something else (issue #46), and the one it
 * names is the tightest such substring rather than the first that works at all
 * (issue #47). A substring too broad to narrow the field is discarded the same way
 * (issue #48), so a value can reach the dropped-clause branch having found a
 * fragment — which is why that branch says no NARROW set was found rather than
 * that no fragment resolved at all.
 *
 * A value whose membership is unknown (the vocabulary read failed) takes the
 * resolve-it clause too: "matched nothing" is true either way, and the clause makes
 * no claim about the vocabulary (issue #72).
 */
function composeFilterHint(
  routableFilters: Array<{ field: string; value: string } & TermDescription>,
  objectTypes: string[],
  unitCodes: string[],
): string {
  const parts: string[] = [];
  for (const filter of routableFilters) {
    const { field, value } = filter;
    if (filter.indexed !== true) {
      parts.push(
        `Your ${field} filter "${value}" matched nothing — resolve it to an exact term with ` +
          `smithsonian_list_terms { field: "${field}", contains: "${value}" }.`,
      );
      continue;
    }
    const { neighbors } = filter;
    const indexedEmpty = `Your ${field} filter "${value}" is an exact term in the "${field}" vocabulary, so resolving it again returns the same value — it either has no retrievable objects at all or does not overlap your query and other filters.`;
    parts.push(
      neighbors
        ? `${indexedEmpty} Drop it, or pick ${
            neighbors.count === 1
              ? `the one other ${field} term`
              : `one of the ${neighbors.count} other ${field} terms`
          } from smithsonian_list_terms { field: "${field}", contains: "${neighbors.contains}" }.`
        : `${indexedEmpty} A bounded search of its fragments found no narrow set of other ${field} terms to browse, so drop the filter and search on the query alone.`,
    );
  }
  const harvested: string[] = [];
  if (objectTypes.length > 0) harvested.push(`object_type: ${objectTypes.join(', ')}`);
  if (unitCodes.length > 0) harvested.push(`unit_code: ${unitCodes.join(', ')}`);
  if (harvested.length > 0) {
    parts.push(
      `Values present for this query — ${harvested.join('; ')}. ` +
        `Retry with one of these exact terms (object_type is commonly plural, e.g. "Paintings"). ` +
        `object_type matches case-sensitively and indexes casing variants as separate categories, ` +
        `so if a harvested value returns far fewer objects than the concept should, retry its other casings.`,
    );
  }
  return parts.join(' ');
}

const ObjectSummarySchema = z
  .object({
    record_id: z
      .string()
      .describe(
        'Pass the full record_id to smithsonian_get_object. Only object IDs work with smithsonian_get_media and smithsonian_find_related.',
      ),
    title: z.string().describe('Record title from the catalog.'),
    collection_id: z
      .string()
      .optional()
      .describe('Archive collection identifier for filters.collection_id.'),
    digital_assets_available: z
      .boolean()
      .optional()
      .describe(
        'Digital assets flagged in the finding aid, separate from media attached to EDAN. Omitted when unknown.',
      ),
    contained_in: z
      .array(z.string().describe('Ancestor title.'))
      .optional()
      .describe('Archive ancestor titles in order from the collection to the parent.'),
    unit_code: z
      .string()
      .describe(
        'Museum unit code (e.g. "NASM", "SAAM", "NMNHBIRDS"). Use as a filter in future searches.',
      ),
    museum_name: z
      .string()
      .describe(
        'Full museum name for the unit code. A few rarely-indexed archive sub-unit codes have no mapped name and fall back to the raw unit code.',
      ),
    holding_museum_name: z
      .string()
      .optional()
      .describe(
        "The unit that holds the object, from the record's own data source, when it differs from the unit that indexes it (unit_code). Absent otherwise.",
      ),
    object_type: z
      .string()
      .optional()
      .describe(
        'Object type term (e.g. "Aircraft", "Paintings", "Photographs"). Harvest it here to filter a later search, but it is case-sensitive and casing variants are separate categories upstream — this row carries one casing of the concept, not all of it.',
      ),
    date: z
      .string()
      .optional()
      .describe(
        'First nonempty indexed date term for filters.date — commonly a decade ("1960s"), but the vocabulary also carries year ranges ("500-1500"), century terms ("21st century"), and BCE forms ("-2500", "BCE 1000s"). Sparse — omitted when the record has no indexed date. See smithsonian_get_object indexed.date for all terms.',
      ),
    date_text: z
      .string()
      .optional()
      .describe(
        'First nonblank date in the catalog text. Check date_label for its meaning, which can include cataloging or collection.',
      ),
    date_label: z
      .string()
      .optional()
      .describe('Catalog label supplied with date_text, such as "Date" or "date cataloged".'),
    thumbnail_url: z
      .string()
      .optional()
      .describe('Thumbnail image URL (~150px) if the object has online media.'),
    ...discoveryMedia,
    has_media: z
      .boolean()
      .describe(
        'True for online media attached to this EDAN record, including scanned books and 3D packages. Check has_cc0_images for images and digital_assets_available for archival assets.',
      ),
  })
  .describe('One object, archive collection or component.');

export const smithsonianSearchObjects = tool('smithsonian_search_objects', {
  title: 'Search Smithsonian Objects',
  description:
    'Search Smithsonian objects (default), archival collections or their components. Use free text or filters such as museum, type, subject, name and place. Objects also support language phrases, dates, scientific names, media availability and objects on display now. Empty filters are unset. Each page returns summaries and a total. Pass record_id to smithsonian_get_object for details. Only objects support smithsonian_find_related and smithsonian_get_media. For a single object category use smithsonian_browse_category.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    record_type: z
      .enum(['objects', 'archive_collections', 'archive_components'])
      .default('objects')
      .describe(
        'Search objects by default. Choose archive_collections for finding aids or archive_components for their contents. Archives support unit_code, object_type, culture, place, topic, name and collection_id.',
      ),
    query: z
      .string()
      .describe(
        'Free-text search. A blank query applies only the filters, or matches everything without filters. Longer queries can match a subset of the words. Use AND between required words or double quotes for a phrase. OR does not widen a search, while NOT excludes. Outside quotes, * and a ? followed by a letter or digit are wildcards. A final ? is punctuation. Use specific terms for precision ("Tlingit totem pole") or broad terms for browsing ("quilt").',
      ),
    filters: z
      .object({
        unit_code: z
          .string()
          .optional()
          .describe(
            'Museum unit code (e.g. "NASM", "SAAM", "NMAH", "NMAAHC", "NMAI", "NPG", "CHNDM", "SIL"); the National Museum of Natural History is indexed under discipline sub-units like "NMNHBIRDS" and "NMNHPALEO", not a bare "NMNH". The full set is enumerable via smithsonian_list_terms (field "unit_code").',
          ),
        object_type: z
          .string()
          .optional()
          .describe(
            'Object type term from Smithsonian\'s controlled vocabulary — commonly plural (e.g. "Paintings", "Photographs", "Aircraft"). Singular everyday forms like "Painting" usually return nothing. This field is not enumerable via smithsonian_list_terms; harvest valid values from the object_type field in smithsonian_search_objects results or from smithsonian_get_object indexed.object_type. Matched exactly and case-sensitively, and casing variants are indexed as SEPARATE categories — "button" and "Button" each hold their own records, and neither casing is reliably the larger — so probe a harvested value\'s other casings rather than assuming one covers the concept.',
          ),
        date: z
          .string()
          .optional()
          .describe(
            'Indexed date term. Decades ("1920s", "1960s") are the most common form, but the vocabulary also carries year ranges ("500-1500"), century terms ("21st century"), and BCE forms ("-2500", "BCE 1000s"). The value must be an exact term — the full set is enumerable via smithsonian_list_terms (field "date").',
          ),
        culture: z
          .string()
          .optional()
          .describe(
            'Culture term from the controlled vocabulary — often plural or qualified (e.g. "Aztecs", "Plains Indian"). The vocabulary is enumerable via smithsonian_list_terms (field "culture").',
          ),
        place: z
          .string()
          .optional()
          .describe(
            'Geographic place term, matched exactly (e.g. "United States"). Variants are separate terms with no hierarchy — "United States of America" is a different, far smaller term, and a record filed under a state alone carries no country term. The full set is enumerable via smithsonian_list_terms (field "place").',
          ),
        topic: z
          .string()
          .optional()
          .describe(
            'Subject term from the controlled vocabulary (e.g. "Quilts", "Aviation"). Matches the indexed.topic values smithsonian_get_object returns; its topics[] also carries free-text subject strings ("Quilts--History") that match nothing here. A hard constraint — topic "Quilts" matches fewer records than the word as free text. The full set is enumerable via smithsonian_list_terms (field "topic").',
          ),
        name: z
          .string()
          .optional()
          .describe(
            'Indexed named party — maker, collector, donor, issuing authority, or any other role the catalog records. Often written surname-first (e.g. "Warhol, Andy"). This field is not enumerable via smithsonian_list_terms. Take the exact value from smithsonian_get_object indexed.name, which lists every party a record is indexed under; its makers[] is the free-text form of the same parties and is often written differently ("Neil A. Armstrong" for the indexed "Armstrong, Neil A."), and a differently written name matches nothing here.',
          ),
        online_only: z
          .boolean()
          .optional()
          .describe(
            'When true, restrict to records carrying an indexed online_media_type value. That vocabulary covers digitized surrogates — finding aids, catalog cards, scanned books, full text, electronic resources — alongside images, 3D models, and video, and the surrogate types often have no deliverable media attached, so a match can still report has_media: false. Check has_cc0_images on each result for CC0 images.',
          ),
        scientific_name: z
          .string()
          .optional()
          .describe(
            'Scientific name phrase from smithsonian_get_object.scientific_names, e.g. "Crotalus horridus"; a bare genus ("Crotalus") also matches, across its species. Not enumerable via smithsonian_list_terms.',
          ),
        online_media_type: z
          .string()
          .optional()
          .describe(
            'Exact indexed media category from smithsonian_list_terms { field: "online_media_type" }, e.g. "Images", "3D Models", "Sound recordings". Even Images does not guarantee attached or CC0 images; check has_cc0_images on each result.',
          ),
        cc0_only: z
          .boolean()
          .optional()
          .describe(
            'When true, restrict to records that have CC0-licensed media attached. Like has_media, this includes books and 3D models. CC0 metadata alone does not qualify. Check has_cc0_images on each result for CC0 images.',
          ),
        on_view_only: z
          .boolean()
          .optional()
          .describe(
            'When true, restrict to objects the catalog flags as on physical display now (about 13,000 records from 13 museums). smithsonian_get_object current_exhibitions names where. Most records carry no flag at all, so an unflagged object may still be on view, and there is no off-view filter. false or omitted adds nothing.',
          ),
        language: z
          .string()
          .trim()
          .optional()
          .describe(
            'Objects only. Use an English name such as French or Japanese. The phrase can match more than the reported languages. Confirm each hit with smithsonian_get_object.languages.',
          ),
        collection_id: z
          .string()
          .trim()
          .optional()
          .describe(
            'Archives only. Copy a collection_id such as AAA.archanna. EDAN searches it as a phrase, so check each result’s collection_id before counting members.',
          ),
      })
      .strict()
      .optional()
      .describe(
        'Optional structured filters to narrow the search. A key outside this set is rejected by name.',
      ),
    rows: pageSizeInput('smithsonian_search_objects', 'rows')
      .default(20)
      .meta(
        pageSizeMeta('smithsonian_search_objects', (clamped, cap) =>
          clamped
            ? `Page size (default 20). A value above ${cap} is served at ${cap} with a notice.`
            : `Page size (default 20, max ${cap}).`,
        ),
      ),
    start: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Pagination offset — 0-indexed. Use with rows for paging through large result sets.',
      ),
  }),

  output: z.object({
    objects: z.array(ObjectSummarySchema).describe('Record summaries for the current page.'),
    total_count: z
      .number()
      .describe('Total matching records of the selected type before pagination.'),
  }),

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when matching objects remain past this page. Absent on the last page and past the end.',
      ),
    shown: z.number().optional().describe('Number of objects returned in this page.'),
    cap: z.number().optional().describe('The rows cap that was applied.'),
    truncationCeiling: z
      .number()
      .optional()
      .describe('Total matching objects (upper bound for omitted items).'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance naming the input that retrieves the objects this page omitted. Opens with the page size served when rows exceeded its cap.',
      ),
    ...provenanceEnrichment,
  },
  enrichmentTrailer: { ...provenanceTrailer, notice: noticeTrailer },

  errors: [
    {
      reason: 'no_results',
      code: JsonRpcErrorCode.NotFound,
      when: 'An unfiltered query matched no records.',
      recovery: 'Broaden the query or check spelling and try again.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A filter is incompatible with record_type or the filtered search matched nothing.',
      recovery:
        'Call smithsonian_list_terms with the relevant field (unit_code, culture, place, date, topic, online_media_type) and a contains substring to resolve a filter value to an exact vocabulary term, then retry. Note object_type and name are not enumerable — harvest object_type from search results, and take name, object_type, place, date, and topic values verbatim from smithsonian_get_object indexed on a record that carries them (its makers, place, dates, and topics fields are free-text forms and are often written differently). A harvested object_type is case-sensitive and its casing variants are separate categories, so retry the other casings before concluding the concept is empty. If a unit has no matching objects, retry with record_type archive_collections or archive_components.',
    },
    API_KEY_REJECTED_ERROR,
    REQUEST_REJECTED_ERROR,
  ],

  async handler(input, ctx) {
    // One deadline for the search and, on a filtered zero match, its recovery lookups (issue #68).
    const deadline = startCallDeadline();
    const svc = getSmithsonianService();

    // Exact facet constraints, in the order the live query ANDs them. The service matches
    // them in the mirror or turns each into a quoted Lucene term for the live API.
    const filters: SearchFilter[] = [];
    const f = input.filters;
    const archiveType =
      input.record_type === 'objects' ? undefined : ARCHIVE_TYPES[input.record_type];
    const records = archiveType ? 'archive records' : 'objects';
    if (archiveType && f) {
      const incompatible = (
        [
          'date',
          'online_media_type',
          'online_only',
          'cc0_only',
          'on_view_only',
          'scientific_name',
          'language',
        ] as const
      ).filter((key) => f[key]);
      if (incompatible.length) {
        const names = incompatible.join(', ');
        throw ctx.fail('invalid_filter', `Object-only filters cannot search archives: ${names}.`, {
          recovery: {
            hint: `Remove ${names} to search archives. To search objects, set record_type to objects${f.collection_id ? ' and remove collection_id' : ''}.`,
          },
        });
      }
    } else if (f?.collection_id) {
      throw ctx.fail('invalid_filter', 'collection_id applies only to archives.', {
        recovery: {
          hint: 'Remove collection_id to search objects. To search by collection_id, use archive_collections or archive_components with only archive filters.',
        },
      });
    }
    if (f?.unit_code) filters.push({ field: 'unit_code', value: f.unit_code });
    if (f?.object_type) filters.push({ field: 'object_type', value: f.object_type });
    if (f?.date) filters.push({ field: 'date', value: f.date });
    if (f?.culture) filters.push({ field: 'culture', value: f.culture });
    if (f?.place) filters.push({ field: 'place', value: f.place });
    if (f?.topic) filters.push({ field: 'topic', value: f.topic });
    if (f?.name) filters.push({ field: 'name', value: f.name });
    if (f?.scientific_name) filters.push({ field: 'scientific_name', value: f.scientific_name });
    if (f?.online_media_type) {
      filters.push({ field: 'online_media_type', value: f.online_media_type });
    }
    if (f?.online_only) filters.push({ field: 'online_only' });
    if (f?.cc0_only) filters.push({ field: 'cc0' });
    if (f?.on_view_only) filters.push({ field: 'on_view' });
    if (f?.language) filters.push({ field: 'language', value: f.language });
    if (f?.collection_id) filters.push({ field: 'collection_id', value: f.collection_id });

    // Filters alone form a valid search. Without either, EDAN needs the match-all term.
    const query = input.query.trim() ? input.query : filters.length === 0 ? '*' : '';

    const served = servePageSize('smithsonian_search_objects', 'rows', input.rows, ctx);
    const rows = served.value;
    ctx.log.info('Searching Smithsonian', {
      query,
      rows,
      start: input.start,
      filters,
    });

    const {
      rows: objects,
      rowCount,
      provenance,
    } = await svc.search({ query, rows, start: input.start, filters, archiveType }, ctx, deadline);

    // Guard on the TRUE match count, not the page-local length. A deep `start`
    // past the end of a real result set returns an empty page with rowCount > 0 —
    // normal pagination completion, not a query that matched nothing. Firing
    // no_results there tells a caller with hundreds of real matches to check
    // their spelling (issue #29).
    if (rowCount === 0) {
      // A filtered zero-result is most often a filter value outside the
      // controlled vocabulary — surface the actionable invalid_filter reason
      // (recovery points at smithsonian_list_terms) rather than generic no_results.
      if (filters.length > 0) {
        // Summaries lack culture/place/topic and show only the first nonempty indexed date.
        // Route these filters to smithsonian_list_terms with a
        // `contains` substring instead (each filter's name is also its list_terms
        // field). object_type/unit_code ARE in summaries, so those are harvested from
        // one unfiltered re-query and named in the hint. Both lookups are best-effort and
        // failure-path only, and run at once on what the call's deadline leaves: one that
        // fails, or is cut short or skipped by the deadline, claims no membership and
        // harvests nothing, so it never turns a clean invalid_filter into a crash or a
        // Timeout. Caller cancellation is the exception, rethrown rather than reported as
        // a zero match. `name` is neither enumerable upstream nor carried in summaries, so
        // it takes the static hint, which names where its exact values do come from.
        const routable: Array<{ field: string; value: string }> = [];
        if (!archiveType) {
          for (const field of ['culture', 'place', 'date', 'topic', 'online_media_type'] as const) {
            const value = f?.[field];
            if (value) routable.push({ field, value });
          }
        }

        // Where each routable value sits in its vocabulary, which decides between
        // "resolve it" and "it resolves to itself" (issue #33), plus the substring
        // that lists neighbors when one exists (issue #46). Resolved here because
        // composeFilterHint is synchronous. A throwing lookup leaves membership unknown,
        // which keeps the resolve-it hint that predates the check (issue #72).
        const describing = Promise.all(
          routable.map(async (r) => ({
            ...r,
            ...(await svc
              .describeTerm(r.field, r.value, ctx, deadline)
              .catch((): TermDescription => {
                ctx.signal?.throwIfAborted();
                return { indexed: 'unknown' };
              })),
          })),
        );

        // Harvest only when object_type/unit_code is the culprit — those are the only
        // filters whose exact values an unfiltered re-query can surface — and only for
        // a non-blank query: without one the re-query has nothing to sample against,
        // and EDAN answers its empty q with a 400 (issue #67). A failed harvest falls
        // back to the static contract hint.
        const harvesting =
          (f?.object_type || f?.unit_code) && query
            ? svc
                .search({ query, rows: 100, start: 0, filters: [], archiveType }, ctx, deadline)
                .then(
                  ({ rows: sample }) => sample,
                  () => {
                    ctx.signal?.throwIfAborted();
                    return [];
                  },
                )
            : [];

        const [routableFilters, sample] = await Promise.all([describing, harvesting]);
        const objectTypes = distinctValues(sample.map((o) => o.object_type));
        const unitCodes = distinctValues(sample.map((o) => o.unit_code));

        const guidance = [
          archiveType
            ? [
                objectTypes.length && `object_type: ${objectTypes.join(', ')}`,
                unitCodes.length && `unit_code: ${unitCodes.join(', ')}`,
              ]
                .filter(Boolean)
                .join('; ')
            : composeFilterHint(routableFilters, objectTypes, unitCodes),
          archiveType && !f?.collection_id
            ? 'Remove filters to broaden this archive search. Try a name in the query instead of the name filter, or check unit_code with smithsonian_list_terms.'
            : '',
          f?.language
            ? 'Try an English language name such as French or Japanese, or remove the language filter.'
            : '',
          f?.collection_id
            ? archiveType === 'ead_component'
              ? 'Check collection_id in archive_collections. A collection can have no indexed components. Clear the query and other filters to look for all its components.'
              : 'Remove collection_id and search archive_collections by name or unit_code to find the identifier.'
            : '',
          f?.scientific_name
            ? 'Use a scientific_name phrase from smithsonian_get_object.scientific_names; this field is not enumerable via smithsonian_list_terms. Drop the filter if it does not overlap your query or other filters.'
            : '',
        ]
          .filter(Boolean)
          .join(' ');

        const hint =
          guidance && f?.unit_code && !archiveType
            ? `${guidance} For archival holdings try record_type archive_collections or archive_components with the unit_code.`
            : guidance;
        throw ctx.fail(
          'invalid_filter',
          `No Smithsonian ${records} matched query "${input.query}" with the given filters. A filter value may not be an exact controlled-vocabulary term, or the query and filters may legitimately have no overlap.`,
          { ...(hint && { recovery: { hint } }), query: input.query, filters: input.filters },
        );
      }
      throw ctx.fail('no_results', `No Smithsonian ${records} matched query "${input.query}".`, {
        query: input.query,
      });
    }

    ctx.log.info('Search complete', { count: objects.length, total: rowCount });

    // Account for the offset already consumed: a page is incomplete only when
    // objects remain BEYOND it. Comparing the page-local length against the total
    // reports truncated on every page past the first, including the terminal and
    // past-the-end pages the rowCount guard above now lets through. The next start
    // is named outright: after a clamp, start = page × rows would skip the objects
    // between the served page and the rows the caller asked for. Enrichment notice
    // is last-wins, so the clamp sentence opens the one composed string and the
    // mirror-order sentence closes it.
    const next = input.start + objects.length;
    enrichPageNotice(ctx, {
      leading: [
        served.notice,
        f?.collection_id
          ? 'EDAN searches collection_id as a phrase. Check each row’s collection_id before counting members. The total counts search hits.'
          : undefined,
      ],
      trailing: mirrorOrderNotice([provenance]),
      truncation:
        next < rowCount
          ? {
              shown: objects.length,
              cap: rows,
              ceiling: rowCount,
              guidance: `${rowCount} ${records} match; this page shows ${objects.length} from offset ${input.start}. Retrieve the rest by advancing start (the next page starts at ${next}; a page holds at most ${PAGE_CAPS.smithsonian_search_objects} ${records}), or narrow with filters.`,
            }
          : undefined,
    });
    enrichProvenance(ctx, [provenance]);

    return { objects, total_count: rowCount };
  },

  format: (result) => {
    const lines: string[] = [
      `**${result.total_count.toLocaleString()} total results** — showing ${result.objects.length}\n`,
    ];
    for (const obj of result.objects) {
      lines.push(`### ${headingText(obj.title)}`);
      lines.push(
        `**ID:** ${markdown().inlineCode(obj.record_id).build()} | **Museum:** ${escapeMarkdownInline(obj.museum_name)} (${escapeMarkdownInline(obj.unit_code)})`,
      );
      if (obj.holding_museum_name) {
        lines.push(`**Held by:** ${escapeMarkdownInline(obj.holding_museum_name)}`);
      }
      if (obj.object_type) lines.push(`**Type:** ${escapeMarkdownInline(obj.object_type)}`);
      if (obj.collection_id)
        lines.push(`**Collection ID:** ${escapeMarkdownInline(obj.collection_id)}`);
      if (obj.digital_assets_available !== undefined) {
        lines.push(`**Archive digital assets:** ${obj.digital_assets_available ? 'Yes' : 'No'}`);
      }
      for (const title of obj.contained_in ?? [])
        lines.push(`**Contained in:** ${escapeMarkdownInline(title)}`);
      if (obj.date) lines.push(`**Indexed date term:** ${escapeMarkdownInline(obj.date)}`);
      if (obj.date_text)
        lines.push(
          `**${escapeMarkdownInline(obj.date_label ?? 'Catalog date text')}:** ${escapeMarkdownInline(obj.date_text)}`,
        );
      lines.push(
        `**CC0:** ${obj.is_cc0 ? 'Yes' : 'No'} | **${obj.contained_in ? 'Has EDAN media' : 'Has media'}:** ${obj.has_media ? 'Yes' : 'No'} | **CC0 images:** ${obj.has_cc0_images ? 'Yes' : 'No'}`,
      );
      if (obj.thumbnail_url) {
        lines.push(`**Thumbnail:** ${markdownImage('Thumbnail', obj.thumbnail_url)}`);
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
