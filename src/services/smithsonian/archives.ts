/**
 * @fileoverview EDAN finding aids use a different hierarchy, field vocabulary and ID space.
 * @module services/smithsonian/archives
 */

import type { RawContent, RawFreetext, RawFreetextEntry } from './types.js';

/** Only archive searches send an explicit type. EDAN selects objects by default. */
export const ARCHIVE_TYPES = {
  archive_collections: 'ead_collection',
  archive_components: 'ead_component',
} as const;

/** EDAN's type parameter and the prefix used by the content endpoint. */
export type ArchiveType = (typeof ARCHIVE_TYPES)[keyof typeof ARCHIVE_TYPES];

/** Archive IDs are complete, including the prefix, unlike a bare object record_ID. */
export function isArchiveId(id: string): boolean {
  return id.startsWith('ead_collection:') || id.startsWith('ead_component:');
}

/** EDAN supplies the archive's flag as a boolean or its string spelling. */
export function archiveAssets(content: RawContent) {
  const flag = content.digital_assets_available;
  if (flag === true || flag === 'true') return { digital_assets_available: true };
  if (flag === false || flag === 'false') return { digital_assets_available: false };
  return {};
}

/** EDAN's final path element is the record itself. An earlier title can be identical. */
export function ancestors(content: RawContent, plainText: (value: string) => string) {
  return (content.containedIn ?? []).slice(0, -1).flatMap((entry) => {
    if (!entry?.type && !entry?.unittitle && !entry?.url) return [];
    return [
      {
        ...(entry.type && { level: entry.type }),
        ...(entry.unittitle && { title: plainText(entry.unittitle) }),
        ...(entry.url && { url: entry.url }),
      },
    ];
  });
}

/** A creator can recur under name with an indexed spelling, or again in a different role. */
function parties(text: RawFreetext) {
  const seen = new Set<string>();
  return [...(text.creator ?? []), ...(text.name ?? [])].filter((entry) => {
    if (!entry?.content) return false;
    const key = JSON.stringify([entry.label ?? 'Name', entry.content]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Preserve labeled finding-aid fields outside the catalog's dedicated detail fields. */
const mapped = new Set([
  'unitdate',
  'creator',
  'name',
  'physdesc',
  'container',
  'accessrestrict',
  'userestrict',
  'setName',
  'identifier',
  'topic',
  'place',
  'dataSource',
  'culture',
  'objectType',
  'title',
  'type',
  'publisher',
  'creditLine',
  'exhibitionHistory',
  'objectRight',
  'taxonomicName',
]);

/** Reuse the catalog's labeled-field and note projection without synthesizing an object ID. */
export function archiveFields(content: RawContent, plainText: (value: string) => string) {
  const text = content.freetext ?? {};
  const findingAid = content.containedIn?.at(-1)?.url;
  const notes: RawFreetextEntry[] = [];
  const fields: [string, RawFreetextEntry[] | undefined][] = Object.entries(text);
  for (const [key, entries] of fields) {
    if (mapped.has(key) || !Array.isArray(entries)) continue;
    for (const entry of entries) if (entry?.content) notes.push(entry);
  }
  const indexed = (entries?: RawFreetextEntry[]) =>
    (entries ?? []).flatMap((entry) => (entry?.indexedContent ? [entry.indexedContent] : []));
  return {
    archive: {
      ...archiveAssets(content),
      ...(findingAid && { finding_aid_url: findingAid }),
      ...(content.level && { level: content.level }),
      ...(content.collection_id && { collection_id: content.collection_id }),
      ...(content.archival_repository && { repository: content.archival_repository }),
      ...(content.language?.length && { language_codes: content.language }),
      contained_in: ancestors(content, plainText),
    },
    freetext: {
      ...text,
      date: text.unitdate ?? [],
      name: parties(text),
      physicalDescription: [...(text.physdesc ?? []), ...(text.container ?? [])],
      objectRights: [...(text.accessrestrict ?? []), ...(text.userestrict ?? [])],
      notes,
    },
    indexed: {
      name: indexed(text.name),
      object_type: indexed(text.objectType),
      topic: indexed(text.topic),
      place: indexed(text.place),
      culture: indexed(text.culture),
    },
  };
}
