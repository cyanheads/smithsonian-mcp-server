/**
 * @fileoverview Local store of the Smithsonian Open Access bulk metadata (the `metadata/edan/`
 * JSON Lines in the public `smithsonian-open-access` S3 bucket) and the read API that object
 * reads and filter-only searches go through. Owns the schema, the stored-document codec, and the
 * facet index; `oa-ingest.ts` fills the store.
 *
 * | Table | Contents |
 * |:--|:--|
 * | `objects` (framework store) | `url` primary key; `doc` = the deflated {@link trimRecord} JSON; `shard` = the `shards.id` the record was last read from |
 * | `terms` | one row per facet value; `n` = how many records carry it |
 * | `facets` | `(term, obj)` pairs, `obj` = `objects.rowid`; its primary key is the index every facet query walks |
 * | `shards` | each applied bucket shard, its ETag, LastModified and writer schema (0 if unknown) |
 *
 * `facets.obj` holds `objects.rowid`, which an upsert keeps and nothing here renumbers; the
 * store is never vacuumed, since a VACUUM is allowed to renumber the rowids of a table without
 * an INTEGER PRIMARY KEY.
 * @module services/smithsonian/oa-mirror
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  type MirrorStore,
  type SqliteHandle,
  sqliteMirrorStore,
} from '@cyanheads/mcp-ts-core/mirror';
import { isRecord } from '@cyanheads/mcp-ts-core/utils';
import { metadataUsage } from './metadata-usage.js';
import { MODEL_PACKAGE_TYPE, type RawEDAN } from './types.js';

/**
 * Maximum size of the rarest term in an intersection. Each entry can require additional
 * primary-key probes. A single term needs only a range walk and has no such budget.
 */
export const SCAN_BUDGET = 100_000;

/** Facets matched by exact, case-sensitive value — the EDAN filter fields of the same names. */
export type ValueFacet =
  | 'unit_code'
  | 'object_type'
  | 'date'
  | 'culture'
  | 'place'
  | 'topic'
  | 'name'
  | 'scientific_name'
  | 'online_media_type';

/**
 * Presence facets: `online_only` marks a record with any `online_media_type` value (EDAN
 * `online_media_type:*`), `cc0` one with a media item whose `usage.access` is `CC0` (EDAN
 * `media_usage:CC0`), and `on_view` one whose `onPhysicalExhibit` includes `"Yes"` (EDAN
 * `onPhysicalExhibit:"Yes"`).
 */
export type FlagFacet = 'online_only' | 'cc0' | 'on_view';

export type FacetField = ValueFacet | FlagFacet;

/** One search constraint. Several are intersected. */
export type FacetFilter = { field: ValueFacet; value: string } | { field: FlagFacet };

/** One indexed facet value of a record. */
export interface FacetTerm {
  field: FacetField;
  value: string;
}

/**
 * A facet search answered from the mirror (`page`), or declined because an intersection
 * exceeds {@link SCAN_BUDGET} (`over_budget`, with the rarest term's size), or
 * because older writers may have left incomplete facets or metadata licenses (`stale`).
 */
export type FacetSearchResult =
  | { kind: 'page'; docs: RawEDAN[]; total: number }
  | { kind: 'over_budget'; entries: number }
  | { kind: 'stale' };

/** The `terms.value` a presence facet is stored under. */
const FLAG_VALUE = 'true';
const MODEL_CATEGORY = '3D Models';

/** `indexedStructured` string arrays indexed as value facets under their own names. */
const ARRAY_FACETS = [
  'object_type',
  'date',
  'culture',
  'place',
  'topic',
  'scientific_name',
  'online_media_type',
] as const satisfies readonly ValueFacet[];

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/** Schema written by this sync. An older stamp forces a re-read even with an unchanged ETag. */
export const SCHEMA_VERSION = 6;

/** The original auxiliary tables. */
const AUXILIARY_TABLES = [
  'CREATE TABLE IF NOT EXISTS terms (id INTEGER PRIMARY KEY, field TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, UNIQUE (field, value))',
  'CREATE TABLE IF NOT EXISTS facets (term INTEGER NOT NULL, obj INTEGER NOT NULL, PRIMARY KEY (term, obj)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS shards (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, etag TEXT, last_modified TEXT)',
];

/** Versions 2 and 3 forced re-reads by clearing ETags, before shards had writer stamps. */
const REREAD_EVERY_SHARD = 'UPDATE shards SET etag = NULL';

/** Whether any shard still awaits its re-read after a schema change. */
const STALE_SHARD_PROBE =
  'SELECT 1 FROM shards WHERE etag IS NULL UNION ALL SELECT 1 FROM shards WHERE writer_version < ? LIMIT 1';

/** The key index bounds the check to the Archives directory. */
const STALE_ARCHIVES_PROBE =
  "SELECT 1 FROM shards WHERE key GLOB 'metadata/edan/sia/*' AND (etag IS NULL OR writer_version < 6) LIMIT 1";

/**
 * The mirror's SQLite store at `path`, created on first use. Opening it needs `bun:sqlite` on
 * Bun or the optional `better-sqlite3` peer on Node.
 */
export function oaMirrorStore(path: string): MirrorStore {
  return sqliteMirrorStore({
    path,
    table: 'objects',
    primaryKey: 'url',
    columns: { url: 'TEXT', doc: 'BLOB NOT NULL', shard: 'INTEGER NOT NULL' },
    indexes: [{ columns: ['shard'] }],
    version: SCHEMA_VERSION,
    migrations: [
      {
        version: 1,
        up(handle: SqliteHandle) {
          for (const sql of AUXILIARY_TABLES) handle.exec(sql);
        },
      },
      {
        // Stores `onPhysicalExhibit` and `exhibition`, and derives the `on_view` facet from them.
        version: 2,
        up(handle: SqliteHandle) {
          handle.exec(REREAD_EVERY_SHARD);
          // Answers the stale-shard probe without a scan.
          handle.exec('CREATE INDEX IF NOT EXISTS shards_etag ON shards(etag)');
        },
      },
      {
        // Stores `freetext.setName`, `freetext.objectRight`, and each 3D file's keys.
        version: 3,
        up(handle: SqliteHandle) {
          handle.exec(REREAD_EVERY_SHARD);
        },
      },
      {
        // Voyager records gain a 3D category. No earlier shard can prove which schema wrote it.
        version: 4,
        up(handle: SqliteHandle) {
          handle.exec('ALTER TABLE shards ADD COLUMN writer_version INTEGER NOT NULL DEFAULT 0');
          handle.exec('CREATE INDEX shards_writer_version ON shards(writer_version)');
          // Every released writer marks the ETag last. Only aware ones re-stamp after that write.
          handle.exec(
            'CREATE TRIGGER invalidate_writer AFTER UPDATE OF etag ON shards BEGIN UPDATE shards SET writer_version = 0 WHERE id = NEW.id; END',
          );
        },
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Stored document
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

const RECORD_KEYS = ['url', 'title', 'unitCode'];
const DESCRIPTIVE_KEYS = ['unit_code', 'record_ID', 'record_link', 'data_source', 'guid'];
const MEDIA_KEYS = [
  'type',
  'id',
  'idsId',
  'thumbnail',
  'content',
  'altTextAccessibility',
  'caption',
  'extDescrAccessibility',
];
/** An image rendition's label and size, and a 3D file's category and filename; both have a url. */
const RESOURCE_KEYS = ['label', 'url', 'width', 'height', 'category', 'filename'];
/** The keys a 3D file's `attributes[]` entries carry that `smithsonian_get_media` reads. */
const RESOURCE_ATTRIBUTE_KEYS = [
  'UNITS',
  'FILE_TYPE',
  'MODEL_FILE_TYPE',
  'DRACO_COMPRESSED',
  'FILE_SIZE',
];
const FREETEXT_FIELDS = [
  'date',
  'notes',
  'name',
  'physicalDescription',
  'place',
  'topic',
  'exhibitionHistory',
  'creditLine',
  'identifier',
  'objectRights',
  'objectRight',
  'setName',
  'taxonomicName',
  'objectType',
  'type',
  'title',
  'culture',
  'publisher',
];
const INDEXED_KEYS = [
  ...ARRAY_FACETS,
  'language',
  'tax_kingdom',
  'tax_phylum',
  'tax_class',
  'tax_order',
  'tax_family',
  'onPhysicalExhibit',
];
const EXHIBITION_KEYS = ['building', 'room', 'exhibitionTitle'];

/** Copy the named keys that are set. Values pass through exactly as upstream wrote them. */
function pick(source: Fields, keys: readonly string[]): Fields {
  const out: Fields = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

function isEmpty(fields: Fields): boolean {
  return Object.keys(fields).length === 0;
}

/**
 * A media resource's {@link RESOURCE_KEYS}, and for a 3D file its `attributes[]` in upstream
 * layout: every entry keeps its place and its {@link RESOURCE_ATTRIBUTE_KEYS} only, so the keys
 * sit in one entry, `FILE_SIZE` in a second, or one per entry, as the upstream lists them.
 */
function trimResource(resource: Fields): Fields {
  const out = pick(resource, RESOURCE_KEYS);
  if (Array.isArray(resource.attributes)) {
    out.attributes = resource.attributes
      .filter(isRecord)
      .map((entry) => pick(entry, RESOURCE_ATTRIBUTE_KEYS));
  }
  return out;
}

/** Both types of usage statement are independent of the access flag. */
function trimUsage(usage: Fields): Fields | undefined {
  const out = pick(usage, ['access']);
  if (typeof usage.text === 'string' && usage.text.trim()) out.text = usage.text;
  return isEmpty(out) ? undefined : out;
}

/** A media item's {@link MEDIA_KEYS}, usage and resources ({@link trimResource}). */
function trimMedia(item: Fields): Fields {
  const out = pick(item, MEDIA_KEYS);
  if (isRecord(item.usage)) {
    const usage = trimUsage(item.usage);
    if (usage) out.usage = usage;
  }
  if (Array.isArray(item.resources)) {
    out.resources = item.resources.filter(isRecord).map(trimResource);
  }
  return out;
}

function trimDescriptive(descriptive: Fields): Fields {
  const out = pick(descriptive, DESCRIPTIVE_KEYS);
  const usage = metadataUsage(descriptive.metadata_usage);
  if (usage) {
    const metadata = trimUsage(usage);
    if (metadata) out.metadata_usage = metadata;
  }
  const online = descriptive.online_media;
  if (isRecord(online)) {
    const media = pick(online, ['mediaCount']);
    if (Array.isArray(online.media)) media.media = online.media.filter(isRecord).map(trimMedia);
    out.online_media = media;
  }
  return out;
}

/**
 * The label and content of each {@link FREETEXT_FIELDS} entry. Entries without content are
 * dropped: every reader skips an entry lacking it.
 */
function trimFreetext(freetext: Fields): Fields {
  const out: Fields = {};
  for (const field of FREETEXT_FIELDS) {
    const entries = freetext[field];
    if (!Array.isArray(entries)) continue;
    const kept = entries
      .filter((entry): entry is Fields => isRecord(entry) && Boolean(entry.content))
      .map((entry) => pick(entry, ['label', 'content']));
    if (kept.length > 0) out[field] = kept;
  }
  return out;
}

function trimLocation(location: Fields): Fields {
  const out: Fields = {};
  const points = location.points;
  if (isRecord(points) && isRecord(points.point)) {
    out.points = { point: pick(points.point, ['latitude', 'longitude']) };
  }
  if (isRecord(location.Other)) out.Other = pick(location.Other, ['type', 'content']);
  return out;
}

function trimIndexed(indexed: Fields): Fields {
  const out = pick(indexed, INDEXED_KEYS);
  if (Array.isArray(indexed.name)) {
    const names = indexed.name.flatMap((entry): unknown[] =>
      typeof entry === 'string'
        ? [entry]
        : isRecord(entry) && entry.content !== undefined
          ? [{ content: entry.content }]
          : [],
    );
    if (names.length > 0) out.name = names;
  }
  if (Array.isArray(indexed.geoLocation)) {
    const locations = indexed.geoLocation
      .filter(isRecord)
      .map(trimLocation)
      .filter((l) => !isEmpty(l));
    if (locations.length > 0) out.geoLocation = locations;
  }
  if (Array.isArray(indexed.exhibition)) {
    const exhibitions = indexed.exhibition
      .filter(isRecord)
      .map((e) => pick(e, EXHIBITION_KEYS))
      .filter((e) => !isEmpty(e));
    if (exhibitions.length > 0) out.exhibition = exhibitions;
  }
  return out;
}

/**
 * The subset of a bulk `edanmdm` line the mirror stores: every field `toFullObject`,
 * `toSummary`, `toImageItems`, smithsonian_get_media, and smithsonian_find_related read, plus
 * every facet source, under upstream key names so the normalizers run on it unchanged.
 *
 * Containers are checked as they are walked; leaf values are copied exactly as upstream wrote
 * them, the same trust the live `/content` path gives a response.
 *
 * Bump {@link SCHEMA_VERSION} when changing the stored subset so the next sync re-reads
 * shards even when the upstream bytes haven't changed.
 */
export function trimRecord(line: Fields): RawEDAN {
  const content = isRecord(line.content) ? line.content : {};
  const trimmed: Fields = {};
  if (isRecord(content.descriptiveNonRepeating)) {
    trimmed.descriptiveNonRepeating = trimDescriptive(content.descriptiveNonRepeating);
  }
  if (isRecord(content.freetext)) {
    const freetext = trimFreetext(content.freetext);
    if (!isEmpty(freetext)) trimmed.freetext = freetext;
  }
  const indexed = isRecord(content.indexedStructured) ? trimIndexed(content.indexedStructured) : {};
  const doc = { ...pick(line, RECORD_KEYS), content: trimmed } as RawEDAN;
  /**
   * EDAN matches Voyager packages even when the bulk categories omit 3D Models. Store the
   * term here so a previous doc still describes precisely the postings to remove on refresh.
   */
  if (
    doc.content?.descriptiveNonRepeating?.online_media?.media?.some(
      (item) => item.type === MODEL_PACKAGE_TYPE,
    )
  ) {
    const types = arrayOf(indexed.online_media_type);
    if (!types.includes(MODEL_CATEGORY)) indexed.online_media_type = [...types, MODEL_CATEGORY];
  }
  if (!isEmpty(indexed)) trimmed.indexedStructured = indexed;
  return doc;
}

/** The stored form of a trimmed doc: its JSON, raw-deflated. */
export function encodeDoc(doc: RawEDAN): Buffer {
  return deflateRawSync(JSON.stringify(doc));
}

/** Read a stored doc back into the record shape the normalizers take. */
export function decodeDoc(blob: Uint8Array): RawEDAN {
  // The mirror's own encodeDoc output, not upstream input.
  return JSON.parse(inflateRawSync(blob).toString('utf8')) as RawEDAN;
}

/**
 * Whether two stored docs hold the same JSON. Equal bytes settle it; otherwise both are
 * inflated, because Bun and Node deflate the same text to different bytes, and a store built
 * under one runtime is refreshed under either.
 */
export function sameDoc(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.compare(a, b) === 0 || inflateRawSync(a).equals(inflateRawSync(b));
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * The facet values a doc is indexed under, keyed `field\u0000value`: top-level `unitCode` as
 * `unit_code`; the `indexedStructured` arrays of the same names; `indexedStructured.name`
 * entries (a string, or an object's `content`) as `name`; and the presence flags `online_only`,
 * `cc0`, and `on_view`. Values match exactly; empty strings are not indexed.
 *
 * A facet added later must derive only from keys the docs stored before it never held. A sync
 * unindexes a changed doc under the terms this derives from its old copy, and leaves an
 * unchanged doc's facets alone, so a new facet read from an existing key would unindex terms
 * never written and never reach the unchanged docs. `on_view` reads `onPhysicalExhibit`, which
 * schema version 2 first stored.
 */
export function facetTerms(doc: RawEDAN): Map<string, FacetTerm> {
  const terms = new Map<string, FacetTerm>();
  const add = (field: FacetField, value: unknown) => {
    if (typeof value === 'string' && value) terms.set(`${field}\u0000${value}`, { field, value });
  };
  add('unit_code', doc.unitCode);
  const indexed = doc.content?.indexedStructured;
  for (const field of ARRAY_FACETS) {
    for (const value of arrayOf(indexed?.[field])) add(field, value);
  }
  for (const entry of arrayOf(indexed?.name)) {
    add('name', isRecord(entry) ? entry.content : entry);
  }
  if (arrayOf(indexed?.online_media_type).some((v) => typeof v === 'string' && v)) {
    add('online_only', FLAG_VALUE);
  }
  const media = arrayOf(doc.content?.descriptiveNonRepeating?.online_media?.media);
  if (media.some((m) => isRecord(m) && isRecord(m.usage) && m.usage.access === 'CC0')) {
    add('cc0', FLAG_VALUE);
  }
  if (arrayOf(indexed?.onPhysicalExhibit).includes('Yes')) add('on_view', FLAG_VALUE);
  return terms;
}

// ---------------------------------------------------------------------------
// Read API
// ---------------------------------------------------------------------------

/**
 * `FROM` and `WHERE` of an intersection of `count` terms: the first (rarest) term's range is
 * walked, and each other term is probed by primary key for the same object.
 */
function intersection(count: number): string {
  let sql = 'FROM facets f0 WHERE f0.term = ?';
  for (let i = 1; i < count; i++) {
    sql += ` AND EXISTS (SELECT 1 FROM facets f${i} WHERE f${i}.term = ? AND f${i}.obj = f0.obj)`;
  }
  return sql;
}

/** Read access to a mirror store. Every method opens the store on first use. */
export class OaMirror {
  constructor(private readonly store: MirrorStore) {}

  /**
   * True once a sync has ever completed. A refresh in progress, or one that failed, leaves the
   * last completed dataset in place, so the mirror stays ready through both.
   */
  async ready(): Promise<boolean> {
    return (await this.store.readState()).completedAt !== undefined;
  }

  /**
   * When the bucket content the mirror last completed a sync against was published: the newest
   * shard LastModified in that listing, ISO 8601. Undefined until a sync completes.
   */
  async snapshot(): Promise<string | undefined> {
    const state = await this.store.readState();
    return state.completedAt === undefined ? undefined : state.checkpoint;
  }

  /**
   * The stored doc for a record `url` (`edanmdm:<record_ID>`), or undefined when it is not
   * mirrored or its shard awaits a re-read after a schema change ({@link hasStaleShards}): that
   * doc predates the schema and may lack fields the normalizers read.
   */
  async getDoc(url: string): Promise<RawEDAN | undefined> {
    const handle = await this.store.raw();
    const row = handle
      .prepare<{ doc: Uint8Array }>(
        'SELECT o.doc FROM objects o JOIN shards s ON s.id = o.shard WHERE o.url = ? AND s.etag IS NOT NULL AND s.writer_version >= ?',
      )
      .get(url, SCHEMA_VERSION);
    return row ? decodeDoc(row.doc) : undefined;
  }

  /**
   * True while any shard has no ETag or was applied by an unknown or older writer.
   */
  async hasStaleShards(): Promise<boolean> {
    const handle = await this.store.raw();
    return handle.prepare(STALE_SHARD_PROBE).get(SCHEMA_VERSION) !== undefined;
  }

  /**
   * The records matching every filter, ordered by `objects.rowid` (ingest order), from `start`,
   * at most `rows` of them, with the total match count. Requires at least one facet.
   * One filter takes its total from `terms.n`. An intersection that would walk more than
   * {@link SCAN_BUDGET} index entries returns `over_budget` without walking them, and one that
   * needs incomplete postings or Archives metadata returns `stale` at every offset.
   *
   * Reads run in one transaction, so the page and its total come from one snapshot even while
   * a sync is committing shards. Call only once {@link ready} is true.
   */
  async searchFacets(
    filters: readonly FacetFilter[],
    start: number,
    rows: number,
  ): Promise<FacetSearchResult> {
    const handle = await this.store.raw();
    const wanted = new Map<string, FacetTerm>();
    for (const filter of filters) {
      const value = 'value' in filter ? filter.value : FLAG_VALUE;
      wanted.set(`${filter.field}\u0000${value}`, { field: filter.field, value });
    }

    return handle.transaction((): FacetSearchResult => {
      // Older writers may omit on_view and Voyager's 3D Models and online_only postings.
      if (
        filters.some(
          (f) =>
            f.field === 'on_view' ||
            f.field === 'online_only' ||
            (f.field === 'online_media_type' && f.value === MODEL_CATEGORY),
        ) &&
        handle.prepare(STALE_SHARD_PROBE).get(4) !== undefined
      ) {
        return { kind: 'stale' };
      }
      // Decide for the whole query before looking at the page. Earlier writers lost SIA licenses.
      if (
        !filters.some((f) => f.field === 'unit_code' && f.value !== 'SIA') &&
        handle.prepare(STALE_ARCHIVES_PROBE).get() !== undefined
      ) {
        return { kind: 'stale' };
      }

      const lookup = handle.prepare<{ id: number; n: number }>(
        'SELECT id, n FROM terms WHERE field = ? AND value = ?',
      );
      const terms: Array<{ id: number; n: number }> = [];
      for (const { field, value } of wanted.values()) {
        const term = lookup.get(field, value);
        if (!term || term.n === 0) return { kind: 'page', docs: [], total: 0 };
        terms.push(term);
      }
      terms.sort((a, b) => a.n - b.n);
      const rarest = terms[0];
      if (!rarest) throw new TypeError('Mirror searches require at least one facet.');
      if (terms.length > 1 && rarest.n > SCAN_BUDGET) {
        return { kind: 'over_budget', entries: rarest.n };
      }
      const ids = terms.map((t) => t.id);
      const from = intersection(ids.length);
      let total = rarest.n;
      if (ids.length > 1) {
        const count = handle.prepare<{ n: number }>(`SELECT COUNT(*) AS n ${from}`).get(...ids);
        if (!count) throw new Error('Mirror intersection returned no count.');
        total = count.n;
      }
      if (start >= total) return { kind: 'page', docs: [], total };

      // Skip the shorter prefix or suffix, then restore ingest order for a backwards walk.
      const take = Math.min(rows, total - start);
      const tail = total - start - take;
      const reverse = tail < start;
      const direction = reverse ? 'DESC' : 'ASC';
      const objs = handle
        .prepare<{ obj: number }>(
          `SELECT f0.obj AS obj ${from} ORDER BY f0.obj ${direction} LIMIT ? OFFSET ?`,
        )
        .all(...ids, take, reverse ? tail : start);
      if (reverse) objs.reverse();
      return { kind: 'page', docs: this.docs(handle, objs), total };
    });
  }

  /** Close the store. */
  close(): Promise<void> {
    return this.store.close();
  }

  private docs(handle: SqliteHandle, objs: Array<{ obj: number }>): RawEDAN[] {
    const byRowid = handle.prepare<{ doc: Uint8Array }>('SELECT doc FROM objects WHERE rowid = ?');
    return objs.map(({ obj }) => {
      const row = byRowid.get(obj);
      // Facets and objects are written in the same transaction, and this read runs in one.
      if (!row) throw new Error(`Mirror facet index references missing object row ${obj}.`);
      return decodeDoc(row.doc);
    });
  }
}
