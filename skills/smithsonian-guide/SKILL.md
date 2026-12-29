---
name: smithsonian-guide
description: Use with smithsonian_* tools before tracing archive contents, choosing media for reuse, filtering by language, person, museum, place, taxon or display status, or reporting a Smithsonian count, date, comparison or absence. Covers search syntax, collection statistics, catalog dates, indexed names, genus searches and mirror snapshots.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

The Smithsonian Open Access catalog through the EDAN API. Museum objects, natural-history specimens, and Smithsonian Libraries and Archives records can appear together in object results, so library records sit beside objects in the same search: the `name` filter `Warhol, Andy` opens on Smithsonian Libraries books (unit `SIL`). Scope a question about objects with a `unit_code` or `object_type` filter. The tools expose exact terms with no category hierarchy. Archival collections and their components have separate searches.

## Identifiers

| Identifier | Comes from | Goes to |
|:--|:--|:--|
| Object `record_id` | Rows of smithsonian_search_objects, smithsonian_browse_category, smithsonian_find_related; the `edanmdm:`-prefixed form also works | smithsonian_get_object, smithsonian_get_media, smithsonian_find_related |
| Archive `record_id` | Archive search results, including the `ead_collection:` or `ead_component:` prefix | smithsonian_get_object only |
| `collection_id` | An archive search row or the detail’s `archive` section | `filters.collection_id` in an archive search |
| Indexed name (`Warhol, Andy`) | smithsonian_get_object `indexed.name`, on a record that carries one (Workflows below) | The `name` filter, which matches the whole indexed string: `Warhol` alone and the `makers[]` form `Warhol, Andy 1928-1987` both match nothing |
| Scientific name | smithsonian_get_object `scientific_names` | Use `taxonomic_names` to quote the catalog’s labels and any extra ranks. The `scientific_name` filter also takes a bare genus. `Crotalus` covers several species, including `Crotalus horridus`. |
| `holding_museum_name` | Search and related rows; smithsonian_get_object | Nothing. It names the holding unit when that differs from `unit_code` (the 3D scans below) and is never a filter value |

## Gates

**Choose the count that answers the question.** For the Smithsonian’s published collection and CC0 figures, use smithsonian_list_terms with `field` set to `unit_code` and cite `stats_as_of`. A missing unit figure is unknown. For all units, cite `totals` directly. The individual figures may add up to a different number. Count records with CC0 media separately from the files themselves. For matching search records, use smithsonian_search_objects with `rows` set to 1 and read `total_count`. A unit can have published holdings even when a search finds nothing. Use only codes from `terms` as filters, never codes from `stats_only`.

**Check the date label before dating an object.** A search row’s `date` is an index term. A book indexed under `1920s` can carry `2003` in `date_text`. Read `date_label` alongside the text since it can say “date cataloged”. When the label is missing or the record spans multiple dates, check `dates` in smithsonian_get_object before choosing a year.

**Choose how words must match.** Adding a word can widen a plain search. For example, `Wright Flyer Kitty Hawk` can return more matches than `Wright Flyer Kitty`. Use `Wright AND Flyer AND Kitty AND Hawk` to require all four in any order, or `"Wright Flyer"` for a phrase. `totem pole` returns about a third of what `totem` does, and a quoted phrase narrows it slightly further. A final question mark is punctuation. Keep a `?` inside a word for a single-character wildcard, as in `wom?n quilt`.

**`OR` never widens a search.** `quilt OR coverlet`, `(quilt OR coverlet)` and `quilt coverlet` return the same records. Field clauses joined by `OR` can return nothing even when both codes are valid (`unit_code:"NMNHBIRDS" OR unit_code:"NMNHPALEO"`). `NOT` excludes matches, with or without filters. To count records matching A or B once each, add the totals of `A` and `B NOT A`.

**A museum can span several codes.** The National Museum of Natural History has no unit code of its own. Its records sit under 11 division codes (`NMNHANTHRO`, `NMNHPALEO`, …), which smithsonian_list_terms lists for field `unit_code` with `contains` `NMNH`; `contains` `Natural History` or the official name resolves to the same 11 codes. Codes can't be joined with `OR`, so cover a museum with one search per code. The 3D digitization office's own scans are indexed under its code, `OCIO_DPO3D`, not under the unit that holds the scanned object: `"Homo erectus"` returns nothing under `NMNHANTHRO` and finds scans under `OCIO_DPO3D`. Add `OCIO_DPO3D` to a museum-wide search and keep the rows whose `holding_museum_name` names that museum.

**Place terms are separate strings, not a hierarchy.** `United States` and `United States of America` are distinct terms, and a `Kentucky` result can also carry `United States`. Before counting by place, list the variants with smithsonian_list_terms (field `place` with a `contains` substring), search each one you mean, check for overlapping records before adding counts, and report which terms you counted.

**The `name` filter matches every role.** It matches a party as Author, Subject, Collector, Donor, or maker alike, so `Warhol, Andy` returns library books about Warhol beside his works. Before calling a record someone's work, check the role in smithsonian_get_object `makers[]`, or narrow the search with a museum's `unit_code` or an `object_type`. To keep related discovery inside one museum, pass `unit_code` to smithsonian_find_related: it scopes every signal, and each `search_continuation` carries it.

**On view is a flag, not a census.** `filters.on_view_only` selects records flagged "Yes" for physical display. A record with no flag says nothing about display, so an unflagged object may be on view, and there is no off-view filter: `on_view` is false only where the catalog flags "No". Report an on-view count as flagged objects, per unit, never as everything on display. smithsonian_get_object `current_exhibitions` names where a flagged object is shown; read `building` as the exhibition’s building code even if it looks like a `unit_code`. `exhibitions` is a rarely filled free-text history, and `[]` there doesn't mean the object was never exhibited. For venue text, read `sets`: its `On View`, `Location`, `Exhibition`, or `Hangar` entries name the gallery, floor, or exhibition. That is catalog text, not a second display flag. A National Portrait Gallery record can read `Location: Currently not on view` in `sets` and carry no `on_view`, so don't read a `sets` entry as an on-view count or a "No" flag.

**Mirror-served pages.** A deployment can answer record reads and filter-only searches from a snapshot of the Open Access bulk metadata. Check `sources` (`oa_mirror`, `edan_api`) on each page and cite `mirror_snapshot` beside a count drawn from the mirror. A single eligible filter stays on the mirror even deep into a collection. Archive reads and unfiltered, `language` and `scientific_name` searches use EDAN. For several filters, the mirror needs at least one that matches 100,000 records or fewer. The two sources order records differently. If the source or snapshot changes during a walk, restart from the first page before combining results.

**Check a language match.** Use the English name in `filters.language` on objects. A search for ballooning in French can include an English translation whose title mentions French. Read `languages` on the detail before counting it. An empty list leaves the language unknown.

**Check the statement attached to each file.** A record’s CC0 flag applies to its metadata. Even an image marked CC0 can carry a restriction in its own `usage_text`. Read the record and item statements separately, and check the caption for a credit. For accessibility text, fall back from each image’s `alt_text` and `description` to `shared_alt_text` and `shared_description` independently.

## Workflows

**From a finding aid to its folders.** Search `archive_collections` for the person or organization. Copy the collection ID, switch to `archive_components`, clear the query and set `filters.collection_id`. Check each hit’s collection ID before counting it. A search for `Record Unit 46` can also match `Record Unit 45`. Keeping a person’s name in the query can hide a folder titled only with a date. Follow `contained_in` from the collection down, then open the component’s full record ID for container details and access restrictions. A series can have the same title as its parent. The finding aid can flag digital assets even with zero attached EDAN media. Check `archive.digital_assets_available` and follow `archive.finding_aid_url` for the current entry.

**A person's indexed name.** The `name` filter needs the exact indexed string. smithsonian_get_object lists it in `indexed.name`; its `makers[]` is the catalog's free-text form of the same parties and often differs.

1. Search the person's name as free text and pick a record they made.
2. Call smithsonian_get_object on that `record_id` and read `indexed.name`, which lists every party the record is indexed under. Copy the entry as written. Some names use surname-first order (`Warhol, Andy`). Others use a different order (`Mrs. Peachey`). An empty array means the record indexes no name, so try another record.
3. Search with that `name` filter, narrowed per the role gate above.

The same holds for the other filters: `indexed.place`, `indexed.object_type`, `indexed.date`, and `indexed.topic` hold the values a record is indexed under, each passable verbatim to the filter of that name. `topics[]` also carries free-text subject strings (`Quilts--History`) that match nothing as a `topic` filter.
