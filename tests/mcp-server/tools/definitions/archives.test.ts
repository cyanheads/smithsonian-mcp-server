/**
 * @fileoverview EDAN archive and language requests across the search, detail and object-only tools.
 * @module tests/mcp-server/tools/definitions/archives.test
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { createInMemoryStorage, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { smithsonianFindRelated } from '@/mcp-server/tools/definitions/smithsonian-find-related.tool.js';
import { smithsonianGetMedia } from '@/mcp-server/tools/definitions/smithsonian-get-media.tool.js';
import { smithsonianGetObject as detail } from '@/mcp-server/tools/definitions/smithsonian-get-object.tool.js';
import { smithsonianSearchObjects as search } from '@/mcp-server/tools/definitions/smithsonian-search-objects.tool.js';
import { initSmithsonianService } from '@/services/smithsonian/smithsonian-service.js';
import { items, links, paragraphs } from '../markdown-read-back.js';
import { textOf } from './tool-result.js';

const collection = 'ead_collection:sova-aaa-archanna';
const component = 'ead_component:sova-aaa-archanna-ref4';
const creator = { label: 'Creator', content: 'Archambault, Anna' };
const archive = {
  url: component,
  unitCode: 'AAA',
  title: 'Same title',
  content: {
    collection_id: 'AAA.archanna',
    archival_repository: 'AAA',
    level: 'series',
    record_id: 'AAA.archanna_ref4',
    metadata_usage: { access: 'CC0' },
    guid: 'https://n2t.net/id',
    record_link: 'https://sova.si.edu/record/AAA.archanna',
    language: ['eng', 'fre'],
    digital_assets_available: 'true',
    containedIn: [
      { type: 'Collection', unittitle: 'Same title', url: 'https://sova.si.edu/root' },
      { type: 'Series', unittitle: '*Papers*', url: 'https://sova.si.edu/series' },
      { type: 'Series', unittitle: 'Same title', url: 'https://sova.si.edu/current' },
    ],
    freetext: {
      creator: [creator],
      name: [
        { ...creator, indexedContent: 'Archambault' },
        { ...creator, label: 'Subject' },
      ],
      dataSource: [{ label: 'Archival Repository', content: 'Archives of American Art' }],
      unitdate: [{ label: 'Date', content: 'circa 1880' }],
      physdesc: [{ label: 'Extent', content: '2 reels' }],
      container: [{ label: 'Box', content: 'Box 4' }],
      accessrestrict: [{ label: 'Access', content: 'By appointment' }],
      userestrict: [{ label: 'Rights', content: 'Permission needed' }],
      odd: [
        { label: 'Context', content: 'One' },
        { label: 'Context', content: 'Two' },
      ],
      prefercite: [{ label: 'Citation', content: 'The papers' }],
    },
  },
};
const upstream = vi.fn<(url: string) => Promise<Response>>();
function reply(response: unknown) {
  upstream.mockResolvedValueOnce(Response.json({ status: 200, responseCode: 1, response }));
}
function request(index = 0) {
  return new URL(upstream.mock.calls[index]![0]);
}
beforeEach(() => {
  vi.stubEnv('SMITHSONIAN_API_KEY', 'test-key-12345');
  initSmithsonianService({} as AppConfig, createInMemoryStorage());
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  upstream.mockReset();
});

describe('archive routing', () => {
  it.each([
    ['archive_collections', collection],
    ['archive_components', component],
  ] as const)(
    'uses the complete finding-aid title for %s in search and detail',
    async (record_type, id) => {
      const source = {
        url: id,
        title: 'Papers of the provis...',
        content: { title: 'Papers of the provisional committee &amp; its members' },
      };
      reply({ rows: [source], rowCount: 1 });
      reply(source);
      const page = await runToolContract(search, { query: 'papers', record_type });
      const record = await runToolContract(detail, { id });
      const title = 'Papers of the provisional committee & its members';
      expect(page.structuredContent).toMatchObject({ objects: [{ title }] });
      expect(record.structuredContent).toMatchObject({ title });
      for (const result of [page, record]) {
        expect(textOf(result)).toContain('its members');
        expect(textOf(result)).not.toContain('provis...');
      }
    },
  );

  it.each([
    [true, true],
    ['true', true],
    [false, false],
    ['false', false],
    [undefined, undefined],
    ['', undefined],
    ['unknown', undefined],
  ] as const)(
    'distinguishes the finding aid’s digital flag %j from EDAN media',
    async (flag, expected) => {
      const row = { ...archive, content: { ...archive.content, digital_assets_available: flag } };
      reply({ rows: [row], rowCount: 1 });
      reply(row);
      const page = await runToolContract(search, { query: '', record_type: 'archive_components' });
      const record = await runToolContract(detail, { id: component });
      expect(page.structuredContent).toMatchObject({
        objects: [{ has_media: false, has_cc0_images: false }],
      });
      expect(record.structuredContent).toMatchObject({
        media_summary: { count: 0, has_cc0_images: false },
      });
      expect(textOf(record)).toContain('EDAN media');
      for (const result of [page, record]) {
        if (expected === undefined) {
          expect(JSON.stringify(result.structuredContent)).not.toContain(
            'digital_assets_available',
          );
          expect(textOf(result)).not.toContain('Archive digital assets');
        } else {
          expect(result.structuredContent).toMatchObject(
            result === page
              ? { objects: [{ digital_assets_available: expected }] }
              : { archive: { digital_assets_available: expected } },
          );
          expect(textOf(result)).toContain(`Archive digital assets:** ${expected ? 'Yes' : 'No'}`);
        }
      }
    },
  );

  it.each(['archive_collections', 'archive_components'] as const)(
    'keeps the upstream page and distinguishes phrase hits from membership for %s',
    async (record_type) => {
      const rows = ['Record Unit 46', 'Record Unit 7269'].map((collection_id, i) => ({
        url: `${record_type === 'archive_components' ? 'ead_component' : 'ead_collection'}:sova-${i}`,
        content: { collection_id },
      }));
      reply({ rows, rowCount: 3 });
      const page = await runToolContract(search, {
        query: '',
        filters: { collection_id: 'Record Unit 46' },
        record_type,
        rows: 2,
      });
      expect(page.structuredContent).toMatchObject({
        total_count: 3,
        truncated: true,
        objects: [{ collection_id: 'Record Unit 46' }, { collection_id: 'Record Unit 7269' }],
        notice: expect.stringContaining('collection_id'),
      });
      expect(textOf(page)).toContain('phrase');
      expect(textOf(page)).toContain('next page starts at 2');
      expect(textOf(page)).toContain('Record Unit 7269');
    },
  );

  it.each(['archive_collections', 'archive_components'] as const)(
    'keeps %s recovery inside the selected record family',
    async (record_type) => {
      for (const filters of [{ name: 'Warhol, Andy' }, { collection_id: 'NAA.MS2767' }]) {
        reply({ rows: [], rowCount: 0 });
        const result = await runToolContract(search, { query: '', record_type, filters });
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_filter' } },
        });
        const text = textOf(result);
        expect(text).not.toMatch(/online_media_type|Paintings|date, topic/);
        if (filters.collection_id && record_type === 'archive_components')
          expect(text).toContain('no indexed components');
        if (filters.name) expect(text).toContain('name');
      }
      const combo = await runToolContract(search, {
        query: '',
        record_type,
        filters: { collection_id: 'ABC', date: '1930s', online_only: true },
      });
      expect(textOf(combo)).toContain('remove collection_id');
      expect(textOf(combo)).toContain('online_only');
      expect(upstream).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['date', 'online_media_type', 'scientific_name'])(
    'keeps literal whitespace in an object %s constraint',
    async (field) => {
      reply({ rows: [{ url: 'edanmdm:example' }], rowCount: 1 });
      await runToolContract(search, { query: '', filters: { [field]: ' ', unit_code: 'NASM' } });
      expect(request().searchParams.get('q')).toBe(`unit_code:"NASM" AND ${field}:" "`);
    },
  );

  it('keeps ordinary untyped searches and trimmed object lookups on their original URLs', async () => {
    const object = { url: 'edanmdm:siris_sil_56216' };
    reply({ rows: [object], rowCount: 1 });
    reply(object);
    await runToolContract(search, { query: 'ballooning' });
    for (const id of ['  siris_sil_56216 ', 'edanmdm:siris_sil_56216']) {
      const result = await runToolContract(detail, { id });
      expect(result.structuredContent).toMatchObject({ record_id: 'siris_sil_56216' });
    }
    expect(request().searchParams.has('type')).toBe(false);
    expect(request(1).pathname).toMatch(/content\/edanmdm%3Asiris_sil_56216$/);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('keeps types distinct at matching offsets, including cache hits beyond the end', async () => {
    for (const start of [0, 2]) {
      for (const [record_type, type, row] of [
        ['objects', null, { url: 'edanmdm:test' }],
        ['archive_collections', 'ead_collection', { url: collection }],
        ['archive_components', 'ead_component', archive],
      ] as const) {
        reply({ rows: start ? [] : [row], rowCount: 2 });
        const args = { query: 'papers', record_type, start, rows: 1 };
        const result = await runToolContract<AnyToolDefinition>(search, args);
        expect(result.structuredContent).toMatchObject({
          total_count: 2,
          objects: start ? [] : [{ record_id: row.url.replace('edanmdm:', '') }],
        });
        expect(textOf(result)).toContain('2 total results');
        expect(request(upstream.mock.calls.length - 1).searchParams.get('type')).toBe(type);
        await runToolContract<AnyToolDefinition>(search, args);
      }
    }
    expect(upstream).toHaveBeenCalledTimes(6);
  });

  it('pages components by collection with only active filters and ancestor titles', async () => {
    reply({ rows: [archive], rowCount: 397 });
    const result = await runToolContract<AnyToolDefinition>(search, {
      query: ' ',
      record_type: ' ARCHIVE_COMPONENTS ',
      start: 100,
      rows: 1001,
      filters: {
        collection_id: 'AAA.archanna',
        unit_code: 'AAA',
        date: '',
        online_only: false,
        on_view_only: false,
        cc0_only: false,
        language: ' ',
      },
    });
    expect(result.structuredContent).toMatchObject({
      total_count: 397,
      truncated: true,
      cap: 1000,
      objects: [
        {
          record_id: component,
          collection_id: 'AAA.archanna',
          contained_in: ['Same title', '*Papers*'],
          is_cc0: true,
          has_media: false,
          has_cc0_images: false,
          date_text: 'circa 1880',
        },
      ],
    });
    expect(Object.fromEntries(request().searchParams)).toEqual({
      q: 'unit_code:"AAA" AND collection_id:"AAA.archanna"',
      type: 'ead_component',
      rows: '1000',
      start: '100',
    });
    expect(textOf(result)).toContain(component);
    expect(textOf(result)).toContain('AAA.archanna');
    expect(paragraphs(textOf(result)).join('\n')).toContain('*Papers*');
  });

  it.each([
    'date',
    'online_media_type',
    'scientific_name',
    'language',
    'online_only',
    'cc0_only',
    'on_view_only',
    'collection_id',
  ])('rejects incompatible %s before I/O', async (field) => {
    const result = await runToolContract<AnyToolDefinition>(search, {
      query: '',
      record_type: field === 'collection_id' ? 'objects' : 'archive_collections',
      filters: { [field]: field.endsWith('_only') ? true : 'value' },
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining(field) } },
      },
    });
    expect(textOf(result)).toContain(field);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('harvests archive recovery hints only from the same record type', async () => {
    reply({ rows: [], rowCount: 0 });
    reply({ rows: [archive], rowCount: 1 });
    const result = await runToolContract<AnyToolDefinition>(search, {
      query: 'papers',
      record_type: 'archive_components',
      filters: { unit_code: 'ZZZ', collection_id: 'BAD' },
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining('AAA') } },
      },
    });
    expect(textOf(result)).toContain('collection_id');
    expect(textOf(result)).toContain('AAA');
    expect(request(1).searchParams.get('type')).toBe('ead_component');
    expect(request(1).searchParams.get('q')).toBe('papers');
  });

  it.each([true, false])(
    'preserves repeated labels, distinct roles, links and hierarchy with include_notes=%s',
    async (include_notes) => {
      reply(archive);
      const result = await runToolContract<AnyToolDefinition>(detail, {
        [include_notes ? 'id' : 'record_id']: `  ${component} `,
        include_notes,
      });
      expect(result.structuredContent).toMatchObject({
        record_id: component,
        is_cc0: true,
        museum_name: 'Archives of American Art',
        languages: [],
        archive: {
          level: 'series',
          collection_id: 'AAA.archanna',
          repository: 'AAA',
          finding_aid_url: 'https://sova.si.edu/current',
          language_codes: ['eng', 'fre'],
          contained_in: [
            { level: 'Collection', title: 'Same title', url: 'https://sova.si.edu/root' },
            { level: 'Series', title: '*Papers*', url: 'https://sova.si.edu/series' },
          ],
        },
        dates: [{ label: 'Date', value: 'circa 1880' }],
        physical_description: [
          { label: 'Extent', value: '2 reels' },
          { label: 'Box', value: 'Box 4' },
        ],
        makers: [
          { role: 'Creator', name: 'Archambault, Anna' },
          { role: 'Subject', name: 'Archambault, Anna' },
        ],
        object_rights: 'By appointment; Permission needed',
        ...(include_notes
          ? {
              notes: [
                { label: 'Context', content: 'One' },
                { label: 'Context', content: 'Two' },
                { label: 'Citation', content: 'The papers' },
              ],
            }
          : { notes: [], omitted_notes_count: 3 }),
      });
      expect(request().pathname).toMatch(/content\/ead_component%3Asova-aaa-archanna-ref4$/);
      const text = textOf(result);
      expect(text).not.toContain('smithsonian_get_media');
      expect(text.includes('Context: Two')).toBe(include_notes);
      for (const value of [
        'AAA.archanna',
        'series',
        'eng',
        'fre',
        '2 reels',
        'Box 4',
        'circa 1880',
        'By appointment',
        'Permission needed',
        'Subject: Archambault, Anna',
      ])
        expect(text).toContain(value);
      expect(links(text).map((link) => link.url)).toEqual(
        expect.arrayContaining([
          'https://sova.si.edu/root',
          'https://sova.si.edu/series',
          'https://n2t.net/id',
          'https://sova.si.edu/record/AAA.archanna',
        ]),
      );
      expect(links(text).filter((link) => link.url === 'https://sova.si.edu/current')).toHaveLength(
        1,
      );
    },
  );

  it('keeps sparse collection identity distinct from its non-resolvable local ID', async () => {
    reply({
      url: collection,
      content: {
        record_id: 'AAA.archanna',
        containedIn: [{ type: 'Collection', unittitle: 'Papers' }],
      },
    });
    const result = await runToolContract(detail, { id: ` ${collection} ` });
    expect(request().pathname).toMatch(/content\/ead_collection%3Asova-aaa-archanna$/);
    expect(result.structuredContent).toMatchObject({
      record_id: collection,
      archive: { contained_in: [] },
    });
    expect(textOf(result)).toContain(collection);
  });

  it.each([component, collection])(
    'reports missing %s and keeps archive IDs out of object-only calls',
    async (id) => {
      upstream.mockResolvedValueOnce(Response.json({}, { status: 404 }));
      for (const tool of [smithsonianGetMedia, smithsonianFindRelated]) {
        const result = await runToolContract<AnyToolDefinition>(tool, {
          record_id: ` ${id} `,
        });
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'invalid_id',
              recovery: { hint: expect.stringContaining('smithsonian_get_object') },
            },
          },
        });
        expect(textOf(result)).toContain('smithsonian_get_object');
      }
      expect(upstream).not.toHaveBeenCalled();
      const result = await runToolContract(detail, { id });
      expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'not_found' } } });
      expect(textOf(result)).toContain(id);
    },
  );
});

describe('catalog languages', () => {
  it.each([true, false])('keeps names in order with include_notes=%s', async (include_notes) => {
    reply({
      url: 'edanmdm:siris_sil_1056646',
      content: {
        indexedStructured: {
          language: ['English language', '|||', 'French language', '日本語', '123'],
        },
      },
    });
    const result = await runToolContract(detail, { id: 'siris_sil_1056646', include_notes });
    expect(result.structuredContent).toMatchObject({
      languages: ['English language', 'French language', '日本語'],
    });
    expect(items(textOf(result))).toEqual(['English language', 'French language', '日本語']);
  });

  it.each([0, 1, 2])('preserves phrase escaping and EDAN totals at offset %i', async (start) => {
    reply({
      rows:
        start < 2
          ? [
              {
                url: 'edanmdm:siris_sil_56216',
                content: { indexedStructured: { language: ['English language'] } },
              },
            ]
          : [],
      rowCount: 2,
    });
    const result = await runToolContract<AnyToolDefinition>(search, {
      query: 'ballooning',
      filters: { unit_code: 'SIL', language: 'Fr"en\\ch' },
      rows: 1,
      start,
    });
    expect(result.structuredContent).toMatchObject({
      total_count: 2,
      objects: start < 2 ? [{ record_id: 'siris_sil_56216' }] : [],
    });
    expect(textOf(result)).toContain('2 total results');
    expect(request().searchParams.get('q')).toBe(
      String.raw`ballooning AND unit_code:"SIL" AND language:"Fr\"en\\ch"`,
    );
    expect(request().searchParams.get('start')).toBe(String(start));
  });

  it('combines language guidance with existing filter recovery without a language terms lookup', async () => {
    reply({ rows: [], rowCount: 0 });
    reply({ terms: ['Japan'] });
    const result = await runToolContract<AnyToolDefinition>(search, {
      query: '',
      filters: { language: 'Français', place: 'Paris' },
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining('English') } },
      },
    });
    expect(textOf(result)).toContain('English');
    expect(textOf(result)).toContain('place');
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(request(1).pathname).toContain('/terms/place');
  });
});
