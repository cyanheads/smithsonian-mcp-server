/**
 * @fileoverview smithsonian_list_terms tool — enumerate valid filter vocabulary for an indexed field.
 * @module mcp-server/tools/definitions/smithsonian-list-terms.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';
import { noticeTrailer } from '@/mcp-server/tools/markdown-encoders.js';
import {
  enrichPageNotice,
  PAGE_CAPS,
  pageSizeInput,
  pageSizeMeta,
  servePageSize,
} from '@/mcp-server/tools/page-size.js';
import {
  API_KEY_REJECTED_ERROR,
  getSmithsonianService,
  startCallDeadline,
} from '@/services/smithsonian/smithsonian-service.js';

const unitCounts = z.object({
  total_objects: z
    .int()
    .nonnegative()
    .describe('Objects reported by the Open Access statistics snapshot.'),
  cc0_records: z.int().nonnegative().describe('CC0 records reported in the snapshot.'),
  cc0_records_with_media: z
    .int()
    .nonnegative()
    .describe('CC0 records with CC0 media, as published even when greater than cc0_records.'),
});

function describeCounts(value: z.infer<typeof unitCounts>) {
  return `${value.total_objects} objects, ${value.cc0_records} CC0 records, ${value.cc0_records_with_media} CC0 records with CC0 media`;
}

export const smithsonianListTerms = tool('smithsonian_list_terms', {
  title: 'List Valid Filter Terms',
  description:
    'Enumerate nonempty filter terms for an indexed Smithsonian filter field (unit_code, culture, place, date, online_media_type, topic). Terms are a controlled vocabulary — often plural or qualified (e.g. "Paintings", not "Painting") — so guessed filter values tend to return nothing. Returns a page of the field\'s distinct term values; large vocabularies (topic has 133k terms, place 114k) page via start and rows. For unit_code, contains matches museum names and codes. Results include available museum names and Open Access statistics for objects, CC0 records and media. Only codes in terms are filter values.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    field: z
      .enum(['unit_code', 'culture', 'place', 'date', 'online_media_type', 'topic'])
      .describe(
        'Indexed field to enumerate. Choices: unit_code (museum codes like "NASM"), culture (e.g. "Aztecs"), place (geographic terms), date (decade/era values like "1920s"), online_media_type (media formats like "Images", "3D Models"), topic (subject terms like "Quilts" — 133k terms, so pair it with contains).',
      ),
    start: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Pagination offset (0-indexed). Use with rows to page through large vocabularies.'),
    rows: pageSizeInput('smithsonian_list_terms', 'rows')
      .default(50)
      .meta(
        pageSizeMeta('smithsonian_list_terms', (clamped, cap) =>
          clamped
            ? `Number of terms to return per page (default 50). A value above ${cap} is served at ${cap} with a notice.`
            : `Number of terms to return per page (default 50, max ${cap}).`,
        ),
      ),
    contains: z
      .string()
      .optional()
      .describe(
        'Case-insensitive substring. Except for unit_code, ignore diacritics and treat curly quotes and apostrophes as straight ones and en/em dashes as hyphens. A marks-only query matches literally. Use the returned spelling for exact filters. For unit_code it also matches each code\'s museum name and the names a unit also goes by (National Museum of Natural History for the NMNH divisions, Freer Gallery of Art and Arthur M. Sackler Gallery for NMAA, Cooper-Hewitt, National Design Museum for CHNDM and CHSDM), ignoring a leading "Smithsonian", "&" versus "and", apostrophe style, and hyphens versus spaces, so "Smithsonian National Air & Space Museum" resolves to "NASM".',
      ),
  }),

  output: z.object({
    field: z.string().describe('The enumerated field, as provided in the request.'),
    terms: z
      .array(
        z
          .string()
          .describe(
            'A nonempty term for the corresponding smithsonian_search_objects filter. online_media_type values feed search only; browse_category supports museum (unit_code), culture, period (date), medium (object_type), and topic, with no media-type or place mode.',
          ),
      )
      .describe(
        "The field's distinct term values for this page, in the Smithsonian index's native order.",
      ),
    total: z
      .number()
      .describe(
        'Number of distinct nonempty terms matching contains before paging, or the full vocabulary size without contains.',
      ),
    stats: z
      .record(z.string(), unitCounts)
      .optional()
      .describe(
        'Open Access counts for unit codes on this page. Missing entries have unknown counts. These figures can differ from search results.',
      ),
    stats_only: z
      .record(z.string(), unitCounts)
      .optional()
      .describe(
        'Counts for codes outside the unit_code vocabulary, only on the first unfiltered page. Never use these codes as filters.',
      ),
    totals: unitCounts
      .extend({ cc0_media: z.int().nonnegative().describe('Number of CC0 media files.') })
      .optional()
      .describe(
        'Published totals across all units, independent of filtering and paging. They can differ from summed unit counts.',
      ),
    stats_as_of: z
      .string()
      .optional()
      .describe('Reporting period from the Open Access statistics snapshot.'),
    labels: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        'Museum name for each unit_code on this page that has one — present only when field is "unit_code". A few rarely-indexed archive sub-unit codes have no mapped name and are absent from this map; their term is still returned in terms.',
      ),
  }),

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when matching terms remain past this page. Absent on the last page and past the end.',
      ),
    shown: z.number().optional().describe('Number of terms returned in this page.'),
    cap: z
      .number()
      .optional()
      .describe('The page size served: rows as requested, or its cap when rows exceeded it.'),
    truncationCeiling: z
      .number()
      .optional()
      .describe(
        'Distinct terms available for this query (the full vocabulary, or the contains-match count) — upper bound for omitted items.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance naming the input that retrieves the terms this page omitted, or how to broaden a contains filter that matched nothing. Opens with the page size served when rows exceeded its cap. Also reports unavailable unit statistics.',
      ),
  },
  enrichmentTrailer: { notice: noticeTrailer },

  errors: [
    {
      reason: 'no_terms',
      code: JsonRpcErrorCode.NotFound,
      when: 'The field returned no nonempty indexed terms.',
      recovery:
        'Try a different field name. Valid fields: unit_code, culture, place, date, online_media_type, topic.',
    },
    API_KEY_REJECTED_ERROR,
  ],

  async handler(input, ctx) {
    const deadline = startCallDeadline();
    const svc = getSmithsonianService();
    const pageSize = servePageSize('smithsonian_list_terms', 'rows', input.rows, ctx);

    ctx.log.info('Listing Smithsonian terms', {
      field: input.field,
      start: input.start,
      rows: pageSize.value,
    });

    const page = await svc.listTerms(
      {
        field: input.field,
        start: input.start,
        rows: pageSize.value,
        ...(input.contains !== undefined && { contains: input.contains }),
      },
      ctx,
      deadline,
    );

    const { terms, total } = page;
    // no_terms means the field itself has no indexed vocabulary — only meaningful
    // when enumerating unfiltered. With a contains filter, a zero result is a
    // successful "no term matches" (absence confirmation), surfaced as a notice below.
    if (total === 0 && !input.contains) {
      throw ctx.fail('no_terms', `No nonempty terms indexed for field "${input.field}".`, {
        field: input.field,
      });
    }

    ctx.log.info('Terms listed', { field: input.field, count: terms.length, total });

    // Enrichment `notice` is last-wins, so every sentence for this call — the clamp,
    // the filtered-empty confirmation, the paging guidance — composes into one string.
    // `contains` stays raw here; the notice trailer escapes the whole notice for content[].
    const notices = pageSize.notice ? [pageSize.notice] : [];
    if (input.field === 'unit_code' && !page.stats) {
      notices.push(
        'Open Access statistics unavailable. Retry later for unit and collection counts.',
      );
    }
    if (input.contains && total === 0) {
      notices.push(
        `No term in the "${input.field}" vocabulary contains "${input.contains}". Broaden or re-spell the substring, or omit contains to browse the full vocabulary.`,
      );
    }

    // Account for the offset already consumed — terms remaining BEYOND this page,
    // not merely a page smaller than the vocabulary. The page-local comparison
    // reported truncated with shown: 0 on a past-the-end page (issue #30). The
    // guidance names the next start outright: after a clamp, advancing by the
    // requested rows would skip everything between the cap and that value.
    enrichPageNotice(ctx, {
      leading: notices,
      truncation:
        input.start + terms.length < total
          ? {
              shown: terms.length,
              cap: pageSize.value,
              ceiling: total,
              guidance: `${total} terms match; this page shows ${terms.length} from offset ${input.start}. Retrieve the rest with start: ${input.start + terms.length} (a page holds at most ${PAGE_CAPS.smithsonian_list_terms} rows), or narrow the vocabulary with contains.`,
            }
          : undefined,
    });

    return { field: input.field, ...page };
  },

  format: (result) => {
    const labels = result.labels ?? {};
    const code = (value: string) => markdown().inlineCode(value).build();
    const lines: string[] = [
      `**Field:** ${code(result.field)} — ${result.total.toLocaleString()} distinct terms, showing ${result.terms.length}\n`,
    ];
    if (result.stats_as_of)
      lines.push(
        `**Open Access statistics:** ${escapeMarkdownInline(result.stats_as_of)} (counts may differ from search results)`,
      );
    if (result.totals)
      lines.push(
        `**All units:** ${describeCounts(result.totals)}, ${result.totals.cc0_media} CC0 media files\n`,
      );
    const stats = result.stats ?? {};
    // The page determines order. Include every map key, checking own properties for upstream terms.
    for (const term of new Set([...result.terms, ...Object.keys(labels), ...Object.keys(stats)])) {
      const name = Object.hasOwn(labels, term) ? labels[term] : undefined;
      const counts = Object.hasOwn(stats, term) ? stats[term] : undefined;
      lines.push(
        `- ${code(term)}${name ? ` — ${escapeMarkdownInline(name)}` : ''}${counts ? ` — ${describeCounts(counts)}` : ''}`,
      );
    }
    if (result.stats_only && Object.keys(result.stats_only).length) {
      lines.push('\n**Statistics only (unavailable as filters)**\n');
      for (const [term, counts] of Object.entries(result.stats_only))
        lines.push(`- ${code(term)} — ${describeCounts(counts)}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
