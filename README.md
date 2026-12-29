<div align="center">
  <h1>@cyanheads/smithsonian-mcp-server</h1>
  <p><b>Search 14.5M Smithsonian Open Access objects across 20+ museums via MCP. Find CC0 images and 3D models among 5.2M records with CC0 media. STDIO or Streamable HTTP.</b>
  <div>6 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.6.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/smithsonian-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/smithsonian-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/smithsonian-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/smithsonian-mcp-server/releases/latest/download/smithsonian-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22smithsonian-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fsmithsonian-mcp-server%22%5D%2C%22env%22%3A%7B%22MCP_TRANSPORT_TYPE%22%3A%22stdio%22%2C%22SMITHSONIAN_API_KEY%22%3A%22your-api-key%22%7D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://smithsonian.caseyjhand.com/mcp](https://smithsonian.caseyjhand.com/mcp)

</div>

---

## Overview

Search the Smithsonian’s 14.5 million Open Access objects by text or category. Search archival collections separately and follow a collection into its series, folders and items. Browse collections across 20+ museums and find related objects. The 5.2 million records with CC0 media include scanned books, images and 3D models.

### Tools

| Tool | Description |
|:---|:---|
| `smithsonian_search_objects` | Search objects, archival collections or archival components by text query with optional filters (museum, type, date term, culture, place, topic, name, scientific name, language, collection ID, media type, online-only, CC0, on view now). Returns curated summaries with total count. |
| `smithsonian_list_terms` | Look up exact filter terms for `unit_code`, `culture`, `place`, `date`, `online_media_type` and `topic`. Use `contains` to narrow the list. Museum codes include names and, where available, object and CC0 counts. |
| `smithsonian_get_object` | Fetch a normalized catalog metadata projection for an object or archive record by ID, including archive hierarchy, languages, title, dates, the labeled physical description, the indexed values usable as search filters, current display, the sets the catalog files it under, credit line, and identifiers. |
| `smithsonian_get_media` | Return an object's CC0-licensed images in catalog order at multiple resolutions (thumbnail, screen, full-size JPEG, archival TIFF), with the object's `cc0_image_count`; with `media: "3d"`, its CC0 3D model packages and their downloadable files, with `cc0_model_count`. Page a long list with `start` and `limit`. Check the record and item `usage_text` for restrictions and credits. An object with none fails with a distinct error reason: nothing digitized, no media of the requested kind, or only restricted media. |
| `smithsonian_browse_category` | Browse objects within one exact category (museum, culture, period, medium, topic) with total count, a page of objects, and museum breakdown. Requires an exact indexed category term. |
| `smithsonian_find_related` | Discover cross-collection objects related to an anchor, matched on shared culture, named-party, topic, and period signals. |

### Skill

| Skill | Description |
|:---|:---|
| `smithsonian-guide` | Gates for agents querying the catalog: archive identifiers, language matches, media reuse, query syntax (`OR` never widens a search), counting holdings, interpreting catalog dates, reading a person's indexed name, what an on-view flag does and doesn't say, genus-level scientific names, and mirror-served pages |

Ships in `skills/` for plugin installs, the npm package, the Docker image, and the `.mcpb` bundle, and is served over MCP as `skill://smithsonian-guide/SKILL.md`.

---

## Capability reference

### `smithsonian_search_objects` <sub>tool</sub>

- Free-text search over 14.5M objects from 20+ museums. A blank `query` applies only the filters, or matches all records of the selected type without filters. Longer queries can match a subset of the words. Use `AND` between required words or double quotes for a phrase. Outside quotes, `*` and a `?` followed by a letter or digit are wildcards. A trailing `?` is punctuation, so `Wright Flyer?` finds the same records as `Wright Flyer`.
- Choose `record_type` to search `objects` (default), `archive_collections` or `archive_components`. For example, search with `{"query":"","record_type":"archive_collections","filters":{"unit_code":"AAA"}}`. Use a returned `collection_id` in a component search, for example `{"query":"","record_type":"archive_components","filters":{"collection_id":"AAA.archanna"}}`, to page through matches. EDAN treats `collection_id` as a phrase. Check each row’s ID before counting members. `contained_in` lists the ancestor titles.
- For archival material, use `unit_code`, `collection_id`, `name`, `topic`, `place`, `culture` or `object_type`. A date, language, scientific name, media or display filter applies only to objects. An incompatible filter returns `invalid_filter`.
- Filters append hard `AND` constraints. Plain words and quoted phrases keep their matching semantics; active Lucene expressions are grouped to preserve Boolean precedence.
- On objects, `filters.language` searches an English language name such as `French`. Check `smithsonian_get_object.languages` on each hit. A translation can match even when the indexed language differs.
- `filters.online_media_type` accepts exact `smithsonian_list_terms` categories such as `Images`, `3D Models`, and `Sound recordings`. These categories feed search only. Even `Images` can match a record without a downloadable image.
- Object filters include museum unit code, object type, indexed date term (`1920s`, `500-1500`, `21st century`, `-2500`), culture, geographic place, subject topic, named party (`name`), scientific name (`scientific_name`), language, indexed media category (`online_media_type`), online-only, CC0-only, on view now (`on_view_only`)
- `topic` and `name` match indexed terms. Use `topic: "Quilts"` or `name: "Warhol, Andy"` to exclude records that only mention the words in free text.
- Each summary includes `record_id`, title, museum, metadata license (`is_cc0`), media presence (`has_media`) and image availability (`has_cc0_images`). The object type and thumbnail URL appear when available. `holding_museum_name` identifies a holder different from the indexed `unit_code`.
- Search, browse and related rows all report `has_cc0_images`. A true value means the catalog record behind the row has at least one CC0 image eligible for `smithsonian_get_media` in its default mode. Search and media calls can read different snapshots because they cache results separately or use different sources. Available resolutions vary. A thumbnail, `has_media` or `cc0_only` can also describe a scanned book or 3D model.
- `date` and `object_type` give the first nonempty indexed term for each filter. `date_text` and its `date_label`, when available, give the first date in the catalog record. Check the label before interpreting it as a creation or publication date.
- `filters.on_view_only: true` selects objects the catalog flags as on physical display now (about 13,000 records from 13 museums). Most records carry no flag, so an unflagged object may still be on view, and there is no off-view filter.
- An unknown `filters` key is rejected by name
- Use `start` + `rows` for standard pagination (offset-based, default 20, up to 1,000 per page — a larger `rows` is served at 1,000 with a notice). When objects remain, the notice names the next `start`

---

### `smithsonian_list_terms` <sub>tool</sub>

- Fields: `unit_code`, `culture`, `place`, `date`, `online_media_type`, `topic` — a controlled vocabulary, often plural (e.g. `Paintings`, not `Painting`); ground filter values here before searching or browsing
- The vocabulary omits the empty string because an empty optional search filter leaves that field unconstrained. Pass every other term verbatim, including whitespace.
- `contains` matches a substring regardless of case. Outside `unit_code`, it also ignores diacritics, matches curly quotes and apostrophes with straight ones, and treats en and em dashes as hyphens. `Montreal` finds both `Montreal` and `Montréal` in catalog order. A query of combining marks alone matches literally. Copy the returned spelling into filters.
- For `unit_code`, `contains` also matches museum names (`National Air and Space` → `NASM`) and the names a unit also goes by: National Museum of Natural History for the NMNH divisions, Freer Gallery of Art and Arthur M. Sackler Gallery for `NMAA`, Cooper-Hewitt, National Design Museum for `CHNDM` and `CHSDM`. Name matching ignores case, surrounding whitespace, a leading "Smithsonian" or "Smithsonian's", `&` versus "and", apostrophe style, and hyphens versus spaces; code matching is a plain case-insensitive substring. Each `unit_code` term comes back with a `labels` map of its museum name
- Paginate with `start` + `rows` (default 50, up to 40,000 per page — a larger `rows` is served at 40,000 with a notice); `topic` (133k terms) and `place` (114k) are large enough to pair with `contains`
- `total` counts matching terms before paging. For `unit_code`, `stats` gives each matched unit on the page its object, CC0 record and CC0 media-bearing record counts where available. `totals` covers all units even on filtered pages, and `stats_as_of` dates the figures.
- The first unfiltered page lists units absent from the vocabulary in `stats_only`. Only `terms` supplies filter values. If statistics are unavailable, the page still returns with a notice.
- Each field's vocabulary is cached for `SMITHSONIAN_TERMS_CACHE_TTL_SECONDS` (default 3600 seconds, `0` disables the cache and the sharing of concurrent cold reads) — upstream ignores paging and returns the whole set on every call, so paging a large vocabulary uncached re-downloads it each time. Concurrent cold reads of one field share one `/terms` request
- `object_type` is not enumerable here — take it from `smithsonian_get_object` `indexed.object_type` for a known object, or harvest it from the `object_type` field in `smithsonian_search_objects` results

---

### `smithsonian_get_object` <sub>tool</sub>

- Input: `id`, the `record_id` from `smithsonian_search_objects` — do not construct IDs manually. `record_id` is also accepted as the key; sending both fails `invalid_arguments`
- Pass the complete `ead_collection:` or `ead_component:` ID for an archive. `archive` gives the catalog level, collection ID, repository and ancestor links where supplied. The media and related tools accept object IDs only. Follow `archive.finding_aid_url` to the current entry. `digital_assets_available` on a search row and in `archive` flags digital assets in the finding aid, independently of attached EDAN media. If omitted, availability is unknown.
- `object_types` includes labeled type status and citations. `alternate_titles` and `culture_details` preserve catalog wording beyond the main title and indexed culture. Display text decodes character references. Use the exact indexed spelling when searching.
- Returns the exposed catalog fields: title, dates (all labeled), makers (with roles), `physical_description`, place associations, culture terms, topic/subject terms, free-text exhibition history (rarely filled, so `[]` does not mean never exhibited), `sets`, accession identifiers, credit line, rights statement
- `physical_description` is `[{ label, value }]`: every catalog entry under its own label (`Medium`, `Dimensions`, `Length - Total`, `Sex`, `Preparation`, `Physical Location`), in catalog order with repeated labels kept. Nothing is sorted by label, since a label can't separate materials from measurements, specimen attributes, or storage locations. `[]` when the record has none
- `object_rights` joins every `objectRights` entry, then every `objectRight` entry, with `; `
- `indexed` holds the `name`, `place`, `object_type`, `date`, and `topic` values the record is indexed under, each passable verbatim to the `smithsonian_search_objects` filter of the same name; the free-text `makers`, `place`, `dates`, and `topics` often differ from them
- Current display for objects the catalog flags: `on_view` (`true` or `false`, absent when the record carries no flag) and `current_exhibitions`, each `{ building?, room?, title? }` where `building` is a building code, not a `unit_code`
- `sets` is `[{ label, value }]` from the catalog's set names, always present (`[]` when the record lists none): the collections and departments an object is filed under and, for a displayed object, the gallery, hangar, or exhibition (`See more items in`, `Location`, `Exhibition`, `On View`). It is catalog text, not a second display flag: a National Portrait Gallery record can read `Location: Currently not on view` with no `on_view`. Venue text comes from here
- For objects, a media summary is included — call `smithsonian_get_media` for full image URLs, or with `media: "3d"` for the model files of a 3D package. `media_summary.non_image_media[]` lists every media item that is not an image (3D models, scanned books, documents) as `{ type, url?, is_cc0, usage_text? }`, in catalog order; a 3D item's `url` is its viewer page, not a file
- `holding_museum_name` names the holding unit when it differs from `unit_code`, the code the record is indexed under (the 3D digitization scans); the text output renders it as `Held by`
- All nonempty notes retain their catalog labels and source order. `description` selects recognized prose labels and excludes administrative notes. Set `include_notes: false` to keep the description and return `notes: []`. If any notes were withheld, `omitted_notes_count` and `notes_hint` tell you how many and how to retrieve them.
- `persistent_url` carries the catalog’s persistent identifier link when present. Use it when the museum supplies no `record_link`. A record can have either link, both or neither.
- `scientific_names` contains the indexed terms for `filters.scientific_name`. EDAN also matches a genus or phrase within longer names. `smithsonian_list_terms` cannot enumerate this field. `taxonomic_names` preserves the catalog’s labeled text, including repeated labels and ranks beyond those in `taxonomy`. When the catalog lists several distinct scientific names under `publisher`, the matching labels can distinguish published and accepted names.
- `taxonomy` reports only the supplied indexed ranks. `coordinates` contains valid decimal collection points with their own locality when present. Missing lists are empty and absent ranks are omitted. The server infers no accepted name, location or accuracy.

---

### `smithsonian_get_media` <sub>tool</sub>

- Returns items marked CC0 in catalog order. Omit `media` or send `media: ""` to use `"images"`. A whitespace-only selector fails validation. Images mode returns `images[]` with `cc0_image_count`, the same count as `smithsonian_get_object`'s `media_summary.cc0_image_count`. With `media: "3d"`, the tool returns `models[]` with `cc0_model_count`. The `images` array is empty and `cc0_image_count` still counts the record's CC0 images.
- Read top-level `usage_text` on detail and media results for the record statement. An image or model can carry its own `usage_text`, including a restriction or credit, even when `is_cc0` is true. Images can also carry a `caption`.
- **Reading image text in 0.6.0.** Use `image.alt_text ?? result.shared_alt_text` and `image.description ?? result.shared_description`. When two or more eligible images all have the same nonblank value, that field appears once at the top of every page, including an empty page past the end. Each field is compared independently across the whole record.
- `start` and `limit` page the image list, or with `media: "3d"` the model packages: omit `limit` to get everything from `start`; `limit` is capped at 1,000 and a larger value is served at the cap with a notice. A `start` at or past the count returns an empty list
- The tool checks the whole record before paging. `no_media` means no online media. In images mode, `no_images` means there is no usable image ID, even if the catalog lists an image. For 3D packages use `media: "3d"` (`no_models` if none are identified). For scanned books, documents and other non-image media, check `smithsonian_get_object` for links in `media_summary.non_image_media`. `not_cc0` (Forbidden) means none of the identified items of the requested kind are marked CC0.
- Each image entry includes a thumbnail (~150px), a screen-size image (~1,200px on the long edge), a full-size JPEG (the catalog's high-resolution JPEG with pixel dimensions, or the image's full-size delivery URL without them when none is listed), and an archival TIFF when one exists
- Each 3D package entry carries `media_id`, its Voyager `viewer_url` (a web page, not a file), a `thumbnail_url`, and `files[]`: each file's `url` and, as the catalog spells them, `filename`, `category` (resolution tier such as `Low resolution`, `Full resolution`, `iOS AR model`, `Watertight`), `file_type`, `model_file_type`, `units`, `draco_compressed`, and `size_bytes`. `files` is `[]` when the catalog lists none
- Choose rows with `has_cc0_images: true` for images. For 3D packages, search with `filters.online_media_type: "3D Models"` and request `media: "3d"`.

---

### `smithsonian_browse_category` <sub>tool</sub>

- Five modes: `museum` (by unit code, e.g. `"NASM"` — matched exactly, not by museum name), `culture` (e.g. `"Aztecs"`), `period` (indexed date term, e.g. `"1940s"` or `"500-1500"`), `medium` (object type, e.g. `"Paintings"`), `topic` (subject term, e.g. `"Quilts"`)
- `value` must be an exact indexed category term — resolve `museum`, `culture`, `period`, and `topic` vocabulary with `smithsonian_list_terms` first; `object_type` is not enumerable there, so take it from `smithsonian_get_object` `indexed.object_type` for a known object, or harvest it from `smithsonian_search_objects` results
- Only `topic` accepts `value: ""`. It browses records with a literal empty topic in EDAN. Other modes require a nonempty value.
- `total_count` covers the category. `museum_breakdown` counts every `unit_code` on the current page in descending count order. It is empty for museum mode or an empty page.
- Use `start` + `rows` for standard pagination (offset-based, default 10, up to 1,000 per page — a larger `rows` is served at 1,000 with a notice). When objects remain, the notice names the next `start` — adjacent pages retrieve the objects a capped sample omits
- A category value that matches nothing throws `invalid_category` with a mode-specific recovery hint: a value outside the vocabulary gets the exact `smithsonian_list_terms` call that resolves it, and a value the index enumerates but that matches no objects is named as such and routed elsewhere. When the vocabulary read fails or the call's time runs out, membership is unknown: the hint names the `smithsonian_list_terms { field, contains: value }` lookup that settles it (for `unit_code` it matches museum names as well as codes), claims neither membership nor non-membership, and says what to do with either answer. The call still fails `invalid_category`
- For open-ended or topic discovery, use `smithsonian_search_objects` instead — this tool requires an exact category value

---

### `smithsonian_find_related` <sub>tool</sub>

- The server searches by culture, named party, topic and period with object type, in that order. Each indexed field contributes its first nonempty value. Results can span museums.
- The named-party signal prefers an indexed `name` as an exact filter. If there is no indexed name, it skips blank names and placeholders such as `unknown` and uses the first remaining free-text name with its catalog role (`maker`, `collector`, `donor`, `issuing authority`, …). A name that repeats the culture signal is skipped.
- The topic signal is a hard `topic:` filter, so every object it tags carries that subject term rather than merely mentioning the word
- With stable results from the same signals, the first occurrence of each record in rank order fixes its position. `similarity_signals` lists all its matches found so far. A deeper search can add a label without moving the record.
- `start` is a zero-based offset into the merged results. `limit` defaults to 10 and caps at 1,000 with a notice. Follow the next `start` in the notice, which advances by the number returned. A merged result can exceed 5,000 rows because the 5,000 limit applies to each signal separately.
- The server normally reads one row beyond the requested window per signal, in chunks of up to 1,000. At a chunk boundary it fetches the extra row only if the page would stall. `truncationCeiling` bounds the reachable pool before duplicates and the anchor are removed. At the end of the merge, use each outstanding signal’s `search_continuation` with `smithsonian_search_objects` and `start: 5000`. If the notice reports incomplete signal pages, merged offsets can skip matches. Search each signal separately from `start: 0` instead.
- `unit_code` scopes every signal to one museum: the indexed code a result row reports (matched exactly and case-sensitively, not checked against the vocabulary), never a `holding_museum_name`. It keeps related objects inside the anchor's museum, or, with another code, finds related objects held elsewhere. Each `search_continuation` carries it as `filters.unit_code`. A scoped call whose signals all come back with no match beyond the anchor says so in its notice and suggests omitting `unit_code`. Omit it, or pass an empty string, to search every museum
- `signals[]` breaks the fan-out down per signal: `row_count` is that signal's true upstream size (uncapped, so it can exceed the 5,000 reach) and `search_continuation` is the exact `smithsonian_search_objects` input that retrieves the signal's full match set at any depth — the retrieval path past this tool's per-signal reach
- Partial failures name the failed signals with safe categories in the same notice as paging guidance; a signal still pending when the call's 50 s deadline passes is named `(timeout)` beside the ones that finished. Empty successes distinguish missing anchor signals, no non-anchor matches, and exhausted pages. All-failed searches reject with the first signal failure; caller cancellation always rejects. Rephrase a `request_rejected` signal in `smithsonian_search_objects`. Only successful signals have continuations.

---

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Smithsonian-specific:

- Wraps the [Smithsonian Open Access API](https://edan.si.edu/openaccess/apidocs/) (14.5M objects across 20+ museums, 5.2M carrying CC0 media) with a free `api.data.gov` key
- `smithsonian_get_media` checks each image or package for the catalog’s CC0 flag. Read `usage_text` for restrictions and credits.
- Graceful degradation in `smithsonian_find_related` — a failure in one metadata signal doesn't abort the rest
- Response normalization across heterogeneous museum metadata schemas
- Repeated identical searches share a cached response. `get_object`, `get_media` and `find_related` share the record lookup for one ID. Related searches make separate requests for their signals. Concurrent cold reads of one field’s term vocabulary share one request.
- Optional local mirror of the Open Access bulk metadata ([below](#optional-open-access-mirror)) — object reads and filter-only searches answer from disk instead of spending API requests

Agent-friendly output:

- Check `has_cc0_images` for image availability. `has_media` covers any medium, and `is_cc0` describes the metadata.
- Typed error reasons (`no_results`, `invalid_filter`, `no_terms`, `invalid_category`, `not_found`, `no_media`, `no_images`, `no_models`, `not_cc0`, `invalid_id`, `api_key_rejected`, `request_rejected`) with recovery hints for each case. When the web firewall explicitly rejects a request, rephrase the query or check the ID.
- `similarity_signals` on related-object results let agents explain why objects were surfaced
- `total_count` on all search responses enables agents to communicate result scope before paginating
- Over-cap page sizes are served at the cap with a notice instead of rejected, and paging notices name the next `start` outright
- `sources` and `mirror_snapshot` on the five object-reading tools, set only when a mirror is configured, say where an answer came from

---

## Getting started

### Public Hosted Instance

A public instance is available at `https://smithsonian.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "smithsonian-mcp-server": {
      "type": "streamable-http",
      "url": "https://smithsonian.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

> **Requires a free `api.data.gov` API key** — register at [https://api.data.gov/signup](https://api.data.gov/signup) and set `SMITHSONIAN_API_KEY` in your config.

Add the following to your MCP client configuration file:

```json
{
  "mcpServers": {
    "smithsonian-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/smithsonian-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info",
        "SMITHSONIAN_API_KEY": "your-api-key"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "smithsonian-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/smithsonian-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info",
        "SMITHSONIAN_API_KEY": "your-api-key"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "smithsonian-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-e", "MCP_TRANSPORT_TYPE=stdio",
        "-e", "SMITHSONIAN_API_KEY=your-api-key",
        "ghcr.io/cyanheads/smithsonian-mcp-server:latest"
      ]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 SMITHSONIAN_API_KEY=your-api-key bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).
- A free `api.data.gov` API key — register at [https://api.data.gov/signup](https://api.data.gov/signup). Approval is instant.
- Optional: about 17 GB of disk for the full [Open Access mirror](#optional-open-access-mirror), and `better-sqlite3` on Node.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/smithsonian-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd smithsonian-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment:**

```sh
cp .env.example .env
# Edit .env and set SMITHSONIAN_API_KEY
```

---

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `SMITHSONIAN_API_KEY` | **Required.** Free API key from [api.data.gov/signup](https://api.data.gov/signup). | — |
| `SMITHSONIAN_BASE_URL` | Smithsonian Open Access API base URL. | `https://api.si.edu/openaccess/api/v1.0` |
| `SMITHSONIAN_TERMS_CACHE_TTL_SECONDS` | Seconds to cache each indexed field's term vocabulary. `0` disables the cache and the sharing of concurrent cold reads of one field. | `3600` |
| `SMITHSONIAN_SEARCH_CACHE_TTL_SECONDS` | Seconds to cache each search page in memory. `0` disables the cache and the sharing of concurrent identical requests. | `3600` |
| `SMITHSONIAN_CONTENT_CACHE_TTL_SECONDS` | Seconds to cache each object record in memory. `0` disables the cache and the sharing of concurrent identical requests. | `86400` |
| `SMITHSONIAN_CLAMP_LIMITS` | Serve an over-cap `rows` or `limit` at its cap with a notice. `false` rejects it instead and advertises each cap as the schema `maximum`. | `true` |
| `SMITHSONIAN_MIRROR_PATH` | SQLite file path of the [Open Access mirror](#optional-open-access-mirror). Empty or unset turns the mirror off. | — |
| `SMITHSONIAN_MIRROR_REFRESH_CRON` | Cron expression, in server local time, on which an HTTP server refreshes the mirror. Empty turns the in-server refresh off. Checked at startup when the mirror is on. | `0 12 * * *` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_SESSION_MODE` | Session mode: `auto`, `stateful`, or `stateless`. The server declares `stateless` in code; set this only to override it. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.


### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

---

## Optional Open Access mirror

By default every read goes to the live Smithsonian API, whose key allows 1,000 requests per hour. The server can instead keep a local SQLite copy of the Smithsonian Open Access bulk metadata and answer from it, so a heavy deployment spends far fewer requests. The mirror is off unless `SMITHSONIAN_MIRROR_PATH` names a file; a default install behaves as described above.

**What it serves**

- Object reads (`smithsonian_get_object`, `smithsonian_get_media`, and the anchor of `smithsonian_find_related`) come from the mirror once it is built, and go live on a miss or a store error.
- With an empty or `*` query, a single eligible filter stays on the mirror at every offset. Multiple filters use the mirror when the rarest matches at most 100,000 records. The same routing applies to category browsing.
- Free text, unfiltered searches, larger intersections, archive reads, `language` and `scientific_name` searches, literal empty-topic browsing and `smithsonian_list_terms` use the live API.
- `filters.on_view_only`, `filters.online_only` and `filters.online_media_type: "3D Models"` use the live API when any shard lacks an ETag or predates writer 4. If a Smithsonian Institution Archives shard needs its schema 6 upgrade, searches that can include SIA use the live API at every offset. The mirror counts Voyager packages as `3D Models` even when the bulk record lists only other media categories or none.
- Mirror pages run in mirror order, not the live API's, and their notice says so.

**Provenance.** Every tool except `smithsonian_list_terms` gains two optional fields when a mirror is configured: `sources` (`oa_mirror`, `edan_api`, or both) and, when part of the answer came from the mirror, `mirror_snapshot` (the ISO date of the bulk publish).

**Build and refresh**

```sh
bun run build
SMITHSONIAN_MIRROR_PATH=./smithsonian-oa.sqlite bun run mirror:init     # one-time build; resumable
SMITHSONIAN_MIRROR_PATH=./smithsonian-oa.sqlite bun run mirror:refresh  # bring it up to date with the bucket
SMITHSONIAN_MIRROR_PATH=./smithsonian-oa.sqlite bun run mirror:status   # print the sync state
```

The `mirror:*` scripts run `dist/mirror/cli.js`. On the HTTP transport the server refreshes the mirror on `SMITHSONIAN_MIRROR_REFRESH_CRON` by running `mirror:refresh` in a child process, so a refresh never stalls requests; on stdio, run `mirror:refresh` yourself. One sync runs on a store at a time: a `mirror:init` or `mirror:refresh` that finds another process syncing the store exits 75 without syncing, and a scheduled refresh that meets one skips that tick. Only `mirror:init` starts a build: a refresh of a store that holds nothing fails and asks for `mirror:init`, and a server whose store has no completed build logs a warning and answers every read live. The store holds the whole corpus, so it needs substantial disk. Never `VACUUM` it: the facet index stores row ids that `VACUUM` may renumber.

On Node, the mirror needs the optional peer dependency `better-sqlite3`; Bun uses its built-in SQLite.

**Upgrading a store.** The first sync under schema 6 re-reads all shards once to store metadata access and usage statements, image captions, languages and additional labeled catalog fields. If an older release later writes to the store, the next sync under schema 6 repairs just the shards it wrote, even when the upstream ETags match. Individual records in those shards come from the live API until repaired.

An HTTP server with a refresh schedule starts the repair as soon as it opens the store. On stdio or with an empty `SMITHSONIAN_MIRROR_REFRESH_CRON`, run `mirror:refresh`. Only [older releases](docs/design.md#open-access-mirror) need manual ETag clearing after a rollback across schema versions.

**Docker.** The image creates `/var/lib/smithsonian-mcp-server`, owned by the runtime user. Mount a volume there, point `SMITHSONIAN_MIRROR_PATH` at a file inside it, and build once:

```sh
docker exec <container> bun run mirror:init
```

---

## Running the server

### Local development

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker build -t smithsonian-mcp-server .
docker run --rm -e SMITHSONIAN_API_KEY=your-api-key -p 3010:3010 smithsonian-mcp-server
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/smithsonian-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

---

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools and the published skill, and initializes the Smithsonian service and the optional mirror. |
| `src/config` | Server-specific environment variable parsing (`SMITHSONIAN_*`: API key, base URL, cache lifetimes, page-size clamp, mirror path and refresh schedule). |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`), shared media flags, page-size limits and mirror provenance fields. |
| `src/services/smithsonian` | Smithsonian Open Access API client, in-memory response cache, Open Access mirror store and ingest, normalization, and type definitions. |
| `src/mirror` | Mirror CLI (`init`, `refresh`, `status`) and the in-server refresh schedule. |
| `skills/smithsonian-guide` | Agent skill published to agents that install the server, and served over MCP as `skill://smithsonian-guide/SKILL.md`. |
| `tests/` | Unit and integration tests. |
| `docs/` | Design document and directory tree. |

---

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) / [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools in the `tools` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

---

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

---

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
