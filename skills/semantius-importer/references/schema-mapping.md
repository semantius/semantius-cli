# Schema Mapping Reference

How to turn a `get_csvschema` result into a Semantius field plan: the introspection contract, the format mapping, the review rules (enums, reserved columns, FK candidates, label column), the empty-cell policy, and the change-classification rules for existing entities.

## Contents

- [1. The csvschema contract](#1-the-csvschema-contract)
- [2. Format mapping](#2-format-mapping)
- [3. Enum review (mandatory for every `enum` column)](#3-enum-review-mandatory-for-every-enum-column)
- [4. Field names and reserved columns](#4-field-names-and-reserved-columns)
- [5. FK candidates](#5-fk-candidates)
- [6. Label column and mandatoriness](#6-label-column-and-mandatoriness)
- [7. Empty-cell policy](#7-empty-cell-policy)
- [8. The mapping artifact (`mapping.json`)](#8-the-mapping-artifact-mappingjson)
- [9. Existing entities: field diff and change classification](#9-existing-entities-field-diff-and-change-classification)

This file is the importer's rulebook. The mechanics of every CLI call it names (`create_field` payload shapes, nullability, `--single` reads) live in `use-semantius` and win on any conflict.

---

## 1. The csvschema contract

The `semantius` CLI ships a built-in local `utils` MCP server (no server connection, paths resolve relative to the current working directory):

```bash
semantius call utils/get_csvschema '{"path": "c:/data/products.csv"}'
semantius call utils/get_csvschema '{"path": "./products.csv", "maxRecords": 10000}'
```

| Input | Meaning |
|---|---|
| `path` | CSV file path, absolute or relative to cwd. Required. |
| `maxRecords` | Data records to inspect. `-1` (default) reads the whole file. The parser streams, so full-file inspection works on very large files; pass a positive number only when a quick partial scan is explicitly wanted. |

On success the tool returns `{outputPath, schema}` inline **and** writes the same `schema` JSON to `<file>.csvschema.json` next to the CSV. Keep the file; the import script reads it. On failure nothing is written and the result is an error envelope:

```json
{"error": {"code": "FILE_NOT_FOUND", "message": "...", "path": "..."}}
```

Codes: `FILE_NOT_FOUND`, `NOT_A_FILE`, `PERMISSION_DENIED`, `EMPTY_FILE`, `NO_HEADER_ROW`, `PARSE_ERROR`, `READ_ERROR`, `WRITE_ERROR`, `INVALID_ARGUMENT`, `INVALID_OPTION`, `UNKNOWN_ERROR`. Surface the message and stop; there is nothing to continue with.

### Output shape

`schema` is a wrapper object, not a bare array:

```json
{
  "id_mode": "id",
  "record_count": 110,
  "fields": [
    {
      "header": "List Price",
      "field_name": "list_price",
      "col_no": 4,
      "format": "number",
      "precision": 2,
      "required": true,
      "input_type": "required",
      "sample_values": [19.99, 24.5, 8]
    }
  ]
}
```

Top level:

| Property | Meaning |
|---|---|
| `id_mode` | How to reach a primary key: `"id"` (the file carries a usable integer `id` column), `"move"` (the first column is an integer `*id` column whose data should move into `id`), or `"none"`. Drives the id policy in section 4. |
| `id_move_column` | Raw header of the column to move into `id`. Present **only** when `id_mode` is `"move"`. |
| `record_count` | Data records actually inspected. Below the file's row count when `maxRecords` capped the scan. On a full scan this is the import's expected parsed-row count (section 9). |
| `fields` | One entry per column, in column order. |

Per field:

| Property | Meaning |
|---|---|
| `header` | The raw CSV header, verbatim. The import script keys rows by this. |
| `field_name` | Normalized snake_case suggestion, unique within the file: lowercase, non-alphanumerics collapsed to `_`, leading/trailing `_` trimmed; an empty header becomes `field_<col_no>`; collisions get numeric suffixes (`_2`, `_3`); names that would end in the reserved `_id_label` suffix are suffixed away from it. A **suggestion**: the skill still verifies it (sections 3 and 4) and the user can override. Note: a header like `2024 Revenue` yields the digit-leading `2024_revenue`, which is mechanically valid here but worth a rename in review (e.g. `revenue_2024`). |
| `col_no` | 1-based column position. |
| `format` | The Semantius-aligned field format. Values: `integer`, `number`, `date`, `date-time`, `email`, `url`, `string`, `boolean`, `enum`. The set is **open**: the skill passes any other value through (section 2 fallback rule), so an unknown value is never an error. |
| `precision` | Max decimal places seen; `0` for every non-numeric base format. |
| `required` | `true` = no empty cell was seen in any inspected row; `false` = at least one exists. A statement about the CSV with **no `create_field` counterpart** — never send it. |
| `input_type` | `"required"`, present **only** when `required` is `true`. The derived property that IS sendable to `create_field`; treated as a proposal the user can downgrade (section 6). |
| `enum_values` | Present only for `format: "enum"`: the distinct values, **always strings** in the introspection output. (A live field's `enum_values` may also hold `{"value", "label"}` objects with an optional `description`, `color` and `icon`; see section 3.) |
| `sample_values` | Present for every non-enum format: the distinct values seen, capped at 11. JSON numbers for numeric formats, verbatim strings otherwise (so `007` keeps its leading zeros). These are unique values, not the first N rows. |

### Detection quirks you cannot see in the output

These rules are baked into the introspector and are load-bearing for the review steps below. They are not inferable from any single file's output.

1. **Enum overrides at low cardinality.** Any column with 10 or fewer distinct non-empty values is reported `enum`, even when every value is an integer, a number, or a date. A numeric status code column, a 1-to-5 rating, or a small FK id column will arrive as `enum` with string `enum_values`. Section 3 exists because of this (it offers `rating` for a rating column).
2. **Boolean detection is exact-pair.** `boolean` fires only when the column's distinct values are exactly one of these pairs (case-insensitive): `0|1`, `f|t`, `false|true`, `n|y`, `no|yes`. The raw pair is preserved in `sample_values`; the import script needs it for coercion.
3. **Identifier heuristic.** Numeric-looking columns with leading zeros (`007`) or a uniform fixed length (zip codes, SKU codes) are deliberately kept `string`. Never "upgrade" them to `integer`; the leading zeros are data. The verdict is authoritative: if you believe the column is genuinely numeric rather than an identifier, propose the change as a question to the user per the section 2 format-override rule — do not silently send `integer` (or any other override) into the mapping or `create_field`. This applies whether or not the sampled values carry leading zeros; a uniform-length id column is still an identifier by default.
4. **`date` vs `date-time`.** Values must be ISO (`YYYY-MM-DD` prefix). A column is `date` only when every value carries the identical time-of-day signature (plain dates, or all midnight); otherwise `date-time`.
5. **Semantic formats refine strings and beat enum.** `email` / `url` are detected by elimination (one invalid non-empty value disqualifies the column; empties only clear `required`). They only ever refine a would-be `string` column, and a detected semantic format **wins over the boolean/enum checks**: a column of five distinct addresses stays `email` with `sample_values`, never `enum` with `enum_values`. A bare `www.example.com` is not a `url` (no protocol); `mailto:` links are not urls (no host).
6. **`required: false` only means an empty was seen.** With `maxRecords` limited, a column can scan `required: true` while later rows contain empties. When in doubt, introspect the whole file (the default).
7. **Capped scans degrade everything — id detection included.** `id_mode` is computed from the *finalized* fields, resolved in order: `"id"` (some field is `integer` named exactly `id`) beats `"move"` (the **first** field is `integer` with a name ending in `id` — `customer_id`, `uid`); otherwise `"none"`. Because quirks 1 and 3 run first, a small scan can enum-ify or string-ify a real id column and silently suppress detection (verified: a 5-record scan of a file whose full scan yields `id_mode: "id"` reports `"none"` and all-enum fields). Full-file scans are the default for a reason.

Source of truth for this contract: `semantius-cli/src/local-tools/csv-schema.d.ts` (and the vendored `csv-schema.js` next to it). If output from a live run disagrees with this section, trust the live run and flag the drift.

---

## 2. Format mapping

> **Ledger note (sections 2-7).** Every user question these sections describe (a format override, an ambiguous enum, the unique-key question, the reserved-column collisions, an FK candidate, the label column, a zero-for-empty or enum-empty rule) is an entry in the question ledger (`questions` in `mapping.json`, section 8) in the Stage 2 review loop: enumerated all at once, asked in batches of up to four, and answered in the same edit that puts the answer in the mapping. Templates and sequence: SKILL.md writing convention 7 and Stage 2. Nothing here is asked outside that loop.

The vocabulary is aligned, so most formats pass straight into `create_field`:

| csvschema `format` | Semantius `format` | Extras on `create_field` | Script coercion (section 7 for empties) |
|---|---|---|---|
| `integer` | `integer` | | parse as integer |
| `number` | `number` | `precision: <precision>` | parse as float |
| `date` | `date` | | pass ISO string through |
| `date-time` | `date-time` | | pass ISO string through |
| `boolean` | `boolean` | | map the detected raw pair to `true`/`false` |
| `string` | `string`, or `multiline` when the field name matches the multiline heuristic (`description`, `notes`, `body`, `comment`, `summary`, `details`, `rationale`). Text from a file is plain text, so a CSV column never becomes `markdown` | `searchable` (sent on every field: `true` for a column people search by, such as names and notes; `false` otherwise, since a searchable text field added to a table with records rebuilds its search index) | pass through |
| `enum` | reviewed first, see section 3 | `enum_values: [...]` when confirmed | pass through |
| (chosen in section 3, or the format of an existing target field) | `rating` | | parse as integer; a value outside 0–5 fails the row |
| (the format of an existing target field) | `color`, `icon` | | pass through |

**Fallback rule: any `format` not in the table passes through verbatim.** The table documents the formats whose handling has nuances; it is guidance, never an allowlist. A format without a row (`email`, `url`, any other value) is sent to `create_field` as-is (together with `precision`, `enum_values`, and `input_type` when present), passed through untouched by the import script's coercion, and gets the empty-cell default of its PostgreSQL type (section 7; types: the format → type table in `use-semantius/references/data-modeling.md`) unless the platform's nullability rule marks it NULL-capable. An unlisted format never breaks or blocks the skill.

**The introspection verdict is gold — default to it, and never override it silently.** Every `format` (and `precision`, `enum_values`, `input_type`, and the boolean pair) in the csvschema output is a deliberate decision produced by the detection rules of section 1, not an accident. Pass it through to `create_field` unchanged unless there is a genuine, domain-level reason to change it. If you are confident the verdict is wrong for the data (e.g. a heuristic `string` id column that is really a numeric measurement, or an enum that is really an integer), that override is a **user decision, not a mapping edit**: raise it in the mapping review as an `AskUserQuestion` that states the introspected format, the proposed override, and the reason, and defaults to the introspected format. The enum review is the one place where the default is the other way round: there the question defaults to the format section 3 gives by meaning, and to `enum` only when the meaning is unclear. Silently changing a column's format in the mapping is editorializing the source's declared type — the exact mistake this rule exists to prevent. A mapping that differs from the csvschema verdict without a recorded user decision is a defect. The one exception: an `enum` verdict on dates, real numbers or an amount is corrected without a question (section 3).

Additional `create_field` properties per column: `title` (Title Case of the field name unless the raw header is already a better human title), `width: "default"`, and the util's `input_type` when present (section 6). **No `field_order`**: the platform appends each new field after the entity's existing ones in array order, and the array follows the mapping's column order, so the CSV order becomes the display order. Add `field_order` to a column only when the user asks for a specific position, after reading the entity's live `field_order` values (the label field sits at 20; a tie renders in an unpredictable order without any error). Field creation goes out as **one bulk `create_field` call** (an array of all the field objects) through the copied `create-fields.ts` runner (import-script-template.md) instead of one call per column.

Monetary columns (price, cost, amount, total): always `number` with `precision`, per `use-semantius` data-modeling rules.

**Never send `required` to `create_field`.** There is no such column; the platform models mandatoriness as `input_type: "required"` (which the util already derives, section 6) and computes nullability from `format`.

---

## 3. Enum review (mandatory for every `enum` column)

Because of quirk 1, treat every `enum` verdict as a claim to verify, not a fact. Re-derive the base type from `enum_values`.

**A date, a real number or an amount never becomes an enum**, and is not asked about: set its format and drop `enum_values`. `create-fields.ts` refuses such a column, in the dry run too, so the gate is never reached with one.

| All `enum_values` are... | Verdict |
|---|---|
| a recognized boolean pair (quirk 2 list) | `boolean` |
| integer strings in a column whose name says it holds an amount (`amount`, `price`, `cost`, `total`, `fee`, `balance`, `tax`, a currency code) | `number` with `precision`, never an enum |
| other integer strings (`"1"`, `"42"`) | `integer`, `rating` or genuine enum, decided by meaning: quantities and measurements are `integer`; a person's judgment on a 1–5 or star scale (values within 0–5, a header like `rating`, `stars`, `score`) is `rating` (drop the introspected `enum_values`); codes are a genuine enum. Ask the fixed-list question (SKILL.md writing convention 7) with the format the meaning gives as the default, and with `Fixed list` as the default when the meaning is unclear |
| numeric strings with decimals | `number` (with `precision` re-derived from the values), never an enum |
| ISO dates / datetimes | `date` / `date-time`, never an enum |
| a handful of short lowercase tokens (`draft`, `active`, `archived`) | genuine `enum`; keep the values (sorted, deduped), each with a label, a color and an icon (see "Values and labels" below) |
| readable labels (`On hold`, `Key account`) | genuine `enum`: propose snake_case values with the file's text as the label, `{"value": "on_hold", "label": "On hold", "color": "#f59e0b", "icon": "circle-pause"}`; records store the value and the import translates each cell (the `coerce` enum branch matches a value, then a label, case-insensitively) |
| longer free text, names, or values that clearly continue beyond the sample | `string`; the low cardinality is an artifact of a small file |

**Values and labels.** An `enum_values` entry is an object with a `value`, a `label`, a `color`, an `icon` and an optional `description`; records, `default_value` and comparisons always use the value. An enum field the import creates gets every entry as such an object, by the rules in `../../use-semantius/references/fields.md` → "Enum values and labels" and "Enum colors": an `icon` that fits its meaning, or `"none"` when no Lucide icon fits, and a color from "Enum colors", or `"none"` on every entry of an enum of more than six entries that are not states or levels. `create-fields.ts` refuses, in the dry run too, a plain value and an entry without a label, an icon or a color, and leaves each `"none"` out of the payload it sends. Check each icon with `bun "<skill-folder>/../use-semantius/references/lucide-icon-checker.ts" <name…>`. Against an existing field, compare by value: a file holding the labels of a live field's entries is not a mismatch (the import translates them), and a difference in labels or hints is cosmetic.

Genuine enum extras: consider whether the CSV plausibly contains every lifecycle value. A 30-row export may miss states. When the user knows more values exist, add them to `enum_values` now; adding later is also possible via `update_field`.

Columns whose values look like ids of another table are FK candidates, not enums (section 5).

---

## 4. Field names and reserved columns

The util's `field_name` suggestions are mechanically valid. The skill still verifies two things per column:

**Semantic quality.** `qty` might be better as `quantity`; a header like `Cust.` deserves a human decision. Present the full mapping table and let the user rename anything before writes.

**Digit-leading names.** The normalizer can produce names like `2024_revenue` (from `2024 Revenue`). Mechanically valid, but propose a rename in the review (`revenue_2024`) — some downstream tooling rejects unquoted digit-leading identifiers.

**The primary-key policy.** Every entity has a primary key column named by its **`id_column`** property — platform default `id`, customizable per entity. The two target paths differ:

**New entity (create path)** — this is where `id_mode` applies: the wrapper tells you whether the file brings a usable primary key. **Report** the detection ("this file carries a usable primary key; the platform assigns new ids, and the column is kept as a field of its own") and apply the classic policy. Entities this skill creates keep the platform default `id_column` of `id`.

**Existing entity (reuse path)** — `id_mode` is **ignored**: the entity already has its primary key. Read the actual `id_column` from `read_entity` (never assume `id`) and apply the collision policy plus the payload guard. **The key type decides whether the file maps to `id` at all** (read `id_type` with it):

| `id_type` | Map a column to `id`? |
|---|---|
| `bigint`, `text` | Yes: the caller supplies the key; every row needs one |
| `typenumber` | Only a column whose every value is the entity's prefix, `-` and a number at its digits (`INC-42`, or `INC-0000042` with `type_digits` 7, read from `read_entity` with `type_prefix,type_digits`): it maps to `id`, `mapping.json` gets `typed_number: {"prefix": "INC", "digits": 0}`, and the import script moves the entity's counter past the imported keys (`fix_id_sequence`) after the load. A row whose key does not match fails on its own. Any other column is not mapped, and the platform numbers the records |
| `auto_increment`, `uuid`, `typeid`, `is_a` | No: the database generates it |
| `has_a` | Only when the file holds the ids of existing base records to attach to; without it, each row creates a base record too |

| Column | Default resolution | Alternatives (one question for all collisions) |
|---|---|---|
| a CSV column whose field name equals the target's primary key column (`id` on a new entity, the live `id_column` on an existing one) | rename to `external_id`, offer to **mark it unique** (`unique_value: true`; becomes the `natural_key` the import dedupes on, so re-runs skip rows already present) | skip the column |
| `id_move_column` (new entity, `id_mode: "move"`) | keep as its own `integer` field, offer to mark it unique (same as above) | skip |

**The unique-key question (user-facing wording).** Any column that identifies a row in the source (an id, a code, a reference number) is a candidate. Ask once, in plain words: *"`<Header>` looks like a unique id from the source. Mark `<field>` as unique so re-running this import skips rows that are already there?"* Options: **Unique** (Recommended) — `unique_value: true` goes on the field, `natural_key` in `mapping.json` names it, the import skips rows whose value already exists; **Not unique** — plain insert, re-running the file inserts every row again. The phrase "natural key" is internal (`mapping.json`) and never appears in a question or a plan; the user decides about **uniqueness**. There is no "update existing rows" option: the import is insert-only.

**Other reserved-name collisions.** `label`, the `<label_column>` field, `created_at`, `updated_at`, `created_by` and `updated_by` are auto-created; `_label` and `<fk>_label` are read-time projections. None may be targeted by `create_field`:

| Normalized field name | Default resolution | Alternatives (present all collisions in one question) |
|---|---|---|
| `created_at`, `updated_at` | skip (platform-owned timestamps; the platform sets its own) | rename to `source_created_at` / `source_updated_at` when the historical values matter |
| `created_by`, `updated_by` | skip (the platform records the importing user in both and replaces any value an import sends, so the source system's users never land there) | none: the column is not imported |
| `label` | rename to `source_label` | skip; or choose it as the label column (section 6), which makes it the auto-created field |
| anything ending `_id_label` or starting `_` | already avoided by the util's normalizer; if a manual rename reintroduces it, reject the rename | |

**Manual renames to reserved names are rejected in the review loop**: the target entity's `id_column` (default `id`, read from the live entity — never assumed), `label`, `created_at`, `updated_at`, `created_by`, `updated_by`, and the chosen label column are never valid `field_name` targets. As a second line of defense the import script **silently strips the entity's primary key column from every payload**, so a mapping mistake cannot send an explicit id (import-script-template.md design rule 2; the script reads `id_column` from mapping.json, filled from the live entity).

Record every decision in the mapping (section 8); renamed columns keep their raw `header` key so the script can still find them in the CSV.

---

## 5. FK candidates

A column is an FK candidate when its field name ends in `_id`, or matches an existing `table_name` (singular or plural) from a catalog sweep (`read_entity '{}'`), and its values look like identifiers of that table.

Offer `format: "reference"` + `reference_table` (with `reference_delete_mode: "restrict"` unless the user says otherwise) only when **both** hold:

1. The target entity exists in the live catalog.
2. The user confirms the CSV values are that table's actual `id` values.

Otherwise keep the column scalar (`integer` or `string` as introspected) and note in the mapping that it can be converted to a reference later. Looking up target ids from display values (e.g. the CSV holds category *names*, not ids) is out of scope for this skill's import script; flag it and keep the column scalar, or let the user pre-process the CSV.

`format: "parent"` (composition, cascade delete) is almost never right for an imported flat file; suggest it only when the user describes the relationship as ownership. On an `is_a` entity a `parent` or `reference` field never cascades (`90249`): use `restrict` or `clear`.

---

## 6. Label column and mandatoriness

**Label column.** Every new entity needs `label_column`. Ranking for the proposal:

1. A column named `name`, `title`, or `*_name` / `*_title`.
2. Otherwise the required `string` column with the highest uniqueness in `sample_values`.
3. Otherwise ask (`Which column should name each row?`, `multiSelect: false`): any human-identifying string column works, so the options are the string columns ranked by uniqueness, **2 to 4 of them** (the tool rejects a 1-option or 5-option question). Exactly 1 string column: no question, it is the label column. No string column at all: no question; propose the most unique column of any format and flag it in the mapping review. More than 4: list the 4 best and end the question text with ` The 4 best candidates are listed; type another header if you prefer.` (the tool adds its own free-text slot; never list an "Other" option).

The user confirms (or picks another column) in the mapping review. Mechanics for a new entity:

- Pass the chosen field name as `label_column` on `create_entity`. The platform **auto-creates** that field (plus a computed `label` field reading from it).
- Therefore **exclude the label column from the `create_field` list** and **keep it in the import mapping**; the script writes to it like any other column.
- `create_entity` titles the auto-created label field: the label column in words without the entity's singular at its start (`product_name` on `products` → "Name", `license_plate` on `cars` → "License Plate"; a column ending in `_number`, `_no`, `_id` or `_code` keeps the entity's word). When the CSV header implies a better title, pass it as `label_column_label` in the `create_entity` payload, so no `update_field` follows (use-semantius `data-modeling.md` → "Customizing the label field's title"). `singular_label` itself stays the bare symmetric noun.

**Mandatoriness.** The util already derives `input_type: "required"` (present only on columns with no empty cells). Treat it as the **proposal**: default to sending it through, but let the user downgrade any column to `"default"` in the review — a full-file scan can still be a lucky sample, and a later import of a sparser file would start failing. Columns without the property get `input_type: "default"`. Never send `required` itself.

---

## 7. Empty-cell policy

The platform computes nullability from `format`: only `reference`, `date`, `time`, `date-time` and `uuid` columns accept NULL; every other format is NOT NULL with an auto-default. The import script must therefore send, for an empty CSV cell:

| Target format | Empty cell sends | Note |
|---|---|---|
| `date`, `time`, `date-time`, `uuid`, `reference` | `null` | |
| `string`, `multiline`, `color`, `icon` | `""` | |
| `integer`, `number` | `0` | When the column has empties and zero would be a lie (a missing measurement is not a zero), surface it once during mapping review with the empty-cell question (SKILL.md writing convention 7): keep `0`, store the column as `string` so the empties stay blank, or drop the column. A blank is never possible in the number field itself |
| `boolean` | `false` | Same caveat and the same question as numbers when absence differs from "no" |
| `rating` | `0` | `0` means not rated, so an empty cell is honest. A required rating needs 1–5: when the column has empties, surface it once during mapping review (make the field optional, or drop the column) |
| `enum` | ask during review: add an explicit `"unknown"`-style value to `enum_values`, send `""`, or drop the column | |

**Uniform keys.** Every object in a batch POST carries **every** mapped key, with empties filled per this table, never omitted. PostgREST rejects heterogeneous arrays with the misleading `PGRST102 Empty or invalid json`.

---

## 8. The mapping artifact (`mapping.json`)

The review loop's output and the **single runtime input** for every script in the run folder: `render-plan.ts` renders the mapping table, plan facts and open questions from it, `create-fields.ts` creates fields from it, `import.ts` imports by it. One entry per CSV column plus the shared config — nothing about the run is stated anywhere else, so the rendered plan and what actually executes can never disagree.

```json
{
  "table": "products",
  "id_column": "id",
  "natural_key": "external_id",
  "expected_records": 110,
  "batch_size": 250,
  "columns": [
    {
      "header": "id",
      "field_name": "external_id",
      "format": "integer",
      "title": "External ID",
      "unique_value": true,
      "empty_value": 0,
      "disposition": "create"
    },
    {
      "header": "Product Code",
      "field_name": "product_code",
      "format": "string",
      "title": "Product Code",
      "input_type": "required",
      "empty_value": "",
      "disposition": "label"
    },
    {
      "header": "Is Active",
      "field_name": "is_active",
      "format": "boolean",
      "title": "Is Active",
      "bool_pair": {"true": "Yes", "false": "No"},
      "empty_value": false,
      "disposition": "create"
    },
    {
      "header": "created_at",
      "field_name": null,
      "disposition": "skip",
      "reason": "platform-owned column"
    }
  ],
  "questions": [
    {
      "stage": 2,
      "header": "Unique key",
      "question": "Mark External ID as unique so re-running this import skips rows that are already there?",
      "options": ["Unique (Recommended)", "Not unique"],
      "decides": "unique_value on external_id, natural_key",
      "answer": "Unique (Recommended)"
    }
  ]
}
```

Top-level keys:

| Key | Meaning |
|---|---|
| `table` | Target `table_name`. |
| `id_column` | Copied from the target entity's live `id_column` property (`read_entity`; `id` for entities this skill just created). The import script's payload guard keys on it. |
| `typed_number` | Only for an existing target with `id_type` `typenumber` whose key column the file carries (section 4): `{"prefix": "<type_prefix>", "digits": <type_digits>}` from `read_entity`. The script then keeps each key that matches and calls `fix_id_sequence` after the load; without it, the key column is stripped like any other. |
| `natural_key` | Optional. Names the **field** (not header) the user chose to mark unique (`unique_value: true` on that column). The import skips rows whose value already exists in the table; existing rows are never modified. Absent/null: plain insert, re-running duplicates rows. Internal name only — user-facing wording is "unique key" / "marked unique". |
| `on_exists` | Not a key of the mapping: the import is insert-only. `render-plan.ts` warns about any value but `"insert"`, and `import.ts` refuses to run with one; do not write the key. |
| `expected_records` | The introspection wrapper's `record_count` on a full scan; `null` when the scan was capped. The import verifies `parsed` against it (section 9). |
| `batch_size` | Optional insert batch size (default 250, sane range 200–500). |
| `questions` | The question ledger (SKILL.md writing convention 7): one entry per question Stages 2–4 ask, with `stage`, `header`, `question` (the exact text), `options` (the labels, "(Recommended)" on the default) and `decides` (what the answer sets in this file). `answer` stays absent until the user answers, then holds the chosen label, an array of labels for a multi-select, or the user's own text. `render-plan.ts` lists every entry without an answer; `create-fields.ts` (its dry run too) and `import.ts` refuse to run while one is open. |

Per column:

| Key | Meaning |
|---|---|
| `header` | Always the raw CSV header — the import script keys rows by it, so renamed columns keep their raw `header`. |
| `field_name` | The Semantius field name (payload key); `null` on skipped columns. |
| `disposition` | `"create"` (needs `create_field`) / `"exists"` (targets a live field) / `"label"` (the label column: auto-created by `create_entity`, imported, never `create_field`) / `"skip"` (not imported; the entry stays in the file with a `reason`, so a re-run shows the same picture). |
| `format` | The format the import coerces into: the csvschema verdict, or the **live** field's format when the diff chose coerce-into-live (section 9). |
| `empty_value` | The section 7 resolution, sent for empty cells. |
| `bool_pair` | On `boolean` columns: the raw values (original casing) that map to `true`/`false`. |
| `title`, `precision`, `enum_values`, `input_type`, `unique_value`, `searchable`, `default_value`, `reference_table`, `reference_delete_mode` | The full `create_field` payload data, carried per column so `create-fields.ts` can build the exact call. Required on `create` columns; harmless elsewhere. |
| `field_order` | Absent by default (the platform appends new fields in column order, section 2). Only on a column the user asked to place at a specific position; sent verbatim. |

---

## 9. Existing entities: field diff and change classification

When the target entity already exists, diff the approved mapping against the live fields (`read_field '{"filters": "table_name=eq.<table>"}'`). **For an `is_a` / `has_a` entity the fields are the family's**: `read_field` lists only the fields the entity owns, so walk `id_refentity` up with `read_entity` and read every level at once (`table_name=in.(<entity>,<base>,…)`); a column may map to an inherited field like to an own one (platform facts: `../../use-semantius/references/entity-families.md`). Such an entity is imported with plain inserts (never an upsert, `42P10`). Never target live fields with `input_type` `readonly` or `disabled`, never the `_label` / `<fk>_label` projections, and never a field of format `filter` (computed), `multi-reference` (its values are records of a junction), `file` (a file is uploaded, `upload_file`) or `reference-polymorph` (`attached_to`): a CSV column that matches one by name is dropped and named in the change report. A live `reference_table` may carry a filter after a colon (`users:is_active`): the target entity is the part before it.

Four diff buckets:

| Bucket | Meaning | Import impact |
|---|---|---|
| **Matched** | Name matches, format identical or script-coercible into the live format | import targets it |
| **Missing live** | CSV column has no live field | needs `create_field`, or the column is dropped |
| **Mismatched** | Name matches, format differs | classified below |
| **Extra live** | Live field with no CSV column | fine when nullable or auto-defaulted; a live `input_type: "required"` field absent from the CSV is a **blocker** (constant value, drop requirement, or abort) |

**The user is always shown the classified change report before anything is written.** Every needed change is labeled possible or impossible:

### Possible (executable on request)

| Change | Mechanism |
|---|---|
| Add a field | `create_field` |
| Make a field required / optional | `update_field` with `input_type: "required"` / `"default"` |
| Change `precision` on a `number` field | `update_field` |
| Add values to `enum_values` | `update_field` (extend, never silently remove values that live rows may use). `enum_values` is replaced as a whole, so send every live entry back with all of its keys (`label`, `description`, `color`, `icon`) plus the new values |
| Format change within the same PostgreSQL type (the format → type table in `use-semantius/references/fields.md`) | `update_field`, e.g. `string` ↔ `multiline` ↔ `markdown` ↔ `html` ↔ `code` (all text) |
| Retitle a field, adjust `field_order` / `width` | `update_field` |

`update_field` is keyed by the composite id: `{"id": "<table>.<field>", "data": {...}}`, and the payload carries **only** the changing keys.

### Impossible (never attempt; offer the alternatives)

| Change | Why | Alternatives |
|---|---|---|
| Format change across Postgres primitives (`string` → `date`, `integer` → `string`, `number` → `boolean`, ...), or into or out of `reference` / `parent` (`90289`) | The platform rejects it; existing data cannot be retyped in place | coerce in the import script into the **live** format when lossless (e.g. CSV `integer` into live `string`); drop the column; report only; or abort and let the user remodel (abort is never a listed option on the mismatch question: the user types "stop" into its free-text slot) |
| Removing `enum_values` in use (compared by value) | Would orphan existing rows | leave the value; treat the CSV's smaller set as a subset |
| Touching auto-generated fields (`id`, `label`, `<label_column>` structure, `created_at`, `updated_at`, `created_by`, `updated_by`) | Platform-owned | section 4 renames on the CSV side instead |

Coercion direction matters: a CSV `integer` column imports losslessly into a live `string` field; a CSV `string` column does **not** import into a live `integer` field unless every value parses. When the user picks coerce-in-script, the script validates per row and routes failures to the failed-rows capture rather than aborting the batch.

In compare-only mode this classified report is the deliverable: render it and stop, zero writes.

When a unique key is set, the report also states how existing rows will be treated: rows whose key value already exists are skipped (never modified), rows only in the CSV are inserted. Without a unique key it says plainly that every row will be inserted, existing or not.

**Row-count expectation.** On a full scan, the wrapper's `record_count` is the number of data records the import should parse; the verification stage checks `parsed === record_count` and treats a mismatch as a parsing defect to surface (delimiter trouble, embedded newlines), not as noise.
