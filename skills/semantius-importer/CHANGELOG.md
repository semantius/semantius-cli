# semantius-importer CHANGELOG

This file is history, not contract: it is **not** loaded into context at runtime. The body of `SKILL.md` is always the current contract. Newest entries first.

## An import says what its records are, and that imported tasks get a table of their own

2026-12-31. Asked for by Martin Amm, with the use-semantius change of the same day: `call-file.ts` refuses a new operational entity until `asks-to-act.json` beside the payload says why its records do not exist to get someone to act.

- `SKILL.md` Stage 4 and `importer-essentials.md`: the import writes that file. When the rows are tasks, the plan before the first write says that they become a table of their own, since the import never loads into the platform's tasks, and the user's yes is the recorded reason.
- `SKILL.md` Stage 3: a `platform entity` line of the matcher is no table to load into.

## Enum entries carry a label, a color and an icon, with "none" where nothing fits

2026-12-21. Asked for by Martin Amm, with the use-semantius change of the same day: `create-fields.ts` sent `enum_values` as the mapping held them, so a CSV enum could reach the platform as plain values.

- `create-fields.ts` refuses, in the dry run too, an enum column with a plain value, an entry without a label, an icon or a color, a color that is neither a lowercase hex nor `"none"`, two entries with one color, or the color `"none"` on a `workflow_state`, on an enum of six or fewer entries or beside a color, and leaves each `"none"` out of the payload it sends and prints.
- `schema-mapping.md` section 3 and `importer-essentials.md` (the example payload): the entries an import writes. `SKILL.md` Stage 4 and `importer-essentials.md`: an entity that no icon fits takes `"none"`, since `call-file.ts` refuses an entity without `icon_name`.
- Tests: `scripts/create-fields.test.ts`.

## Typed Number keys, fields with no column, and the colon of reference_table

2026-12-07. Asked for by Martin Amm, with the platform changes of Semantius core 0.5.0 that use-semantius follows from the same day.

- `schema-mapping.md` section 4 and `import.template.ts`: a CSV column of Typed Number keys (`INC-42`) maps to `id` of an existing `typenumber` entity when every key carries its prefix and digits (`mapping.json` → `typed_number`), and the script moves the entity's counter past them with `fix_id_sequence` after the load (Martin Amm's decision); any other key column is stripped as before.
- `schema-mapping.md` section 9: a CSV column that matches a filter, multi-reference, file or `attached_to` field is dropped; a `reference_table` may carry a filter after a colon; a change into or out of `reference` / `parent` is impossible (`90289`). Section 2: CSV text is never `markdown`, and `searchable` is sent on every field. `importer-essentials.md` says the same of the colon.
- `create-fields.ts` sends `searchable` on every field; `render-plan.ts` shows a filtered reference as its entity and its filter.
- `SKILL.md` and `importer-essentials.md` point at use-semantius's `fields.md` and `response-handling.md`; the two references over 100 lines open with a contents list. The file format is unchanged; `version` stays `3.1`.

## created_by and updated_by are reserved columns

2026-11-29. Asked for by Martin Amm, with the platform change that use-semantius follows from the same day: every entity has the audit fields `created_by` and `updated_by`, which the database records, so an import names the importing user in them whatever it sends.

- `SKILL.md` (the reserved-column resolutions), `importer-essentials.md` (the fields `create_entity` makes) and `import-script-template.md` (the `mapping.json` checklist) name `created_by` and `updated_by` with `created_at` and `updated_at`.
- `schema-mapping.md` section 4: a CSV column named `created_by` or `updated_by` is skipped, with no rename offered (Martin Amm's decision: the source system's users are not imported); neither may be a manual rename's target. The "Impossible" table names them among the auto-generated fields.
- `importer-essentials.md` → `field_order`: the audit fields sit from 999990 to 999998.
- No script changes. The file format is unchanged; `version` stays `3.1`.

## The skill states what it does today, with no postponed or planned features

2026-11-21. Asked for by Martin Amm: a skill describes current behavior only, so every note about a postponed, disabled, deferred or planned feature, an earlier version or a CLI version is gone, and each limit is stated as what the skill does.

- `README.md` keeps "What it does" and "Layout". The "Postponed", "Disabled this iteration", "Deferred design" and "Pending platform/tooling work (roadmap)" sections are removed; the id-preservation design they held stays in git history. Two bullets state the limits: the import is insert-only, and the platform assigns the primary key.
- `SKILL.md`: the id line says the import never writes source ids into a new entity's primary key; the unique-key question and "Insert-only" no longer point at the README.
- `schema-mapping.md`: the user is told "the platform assigns new ids, and the column is kept as a field of its own", no longer that preservation comes later; "Why deferred" is removed; the output shape and the format set carry no CLI version; `on_exists` is described as not a key of the mapping; the payload guard no longer names `PATCH`, which the script never sends.
- `import-script-template.md` and `importer-essentials.md`: no roadmap; the tool has no `prefer` input, so there is no batched upsert.
- `import.template.ts` and `render-plan.ts`: comments and the `on_exists` messages say the import is insert-only and never modifies existing rows.

## A time or uuid column takes null

2026-11-16. Asked for by Martin Amm, with the platform update that use-semantius follows from the same day (pg_semantius 0.5.0). `SKILL.md` (the nullability row), `importer-essentials.md` and `schema-mapping.md` section 7: `reference`, `date`, `time`, `date-time` and `uuid` accept NULL, so an empty cell of a `time` or `uuid` column sends `null`; a `duration` defaults to no time and a `binary` to no bytes. No script changes: an empty cell takes the column's `empty_value` from `mapping.json`. The file format is unchanged; `version` stays `3.1`.

## The enum review defaults to the format the meaning gives

2026-11-13. Asked for by Martin Amm, after a Haiku test import asked "Frames was read as enum. Keep enum, or change it?" and recommended changing it. `schema-mapping.md` section 2 said a format override defaults to the introspected format, while section 3 decides an enum verdict on whole numbers by meaning (a count is `integer`, a judgment on a 1–5 scale is `rating`, codes are an enum). The enum review is now the one place where the question defaults to the format section 3 gives, and to the fixed list only when the meaning is unclear. Every enum review uses the fixed-list template, which now names that format in plain words: `<Header>: keep it as a fixed list of choices, or store it as <kind>?`, where `<kind>` is free text, a whole number or a rating from 0 to 5. Files: `SKILL.md` (writing convention 7, Stage 2), `schema-mapping.md` (sections 2 and 3). The file format is unchanged; `version` stays `3.1`.

## The empty-cell question names its real choices

2026-11-13. Asked for by Martin Amm, after a Haiku test import recommended "leave them blank" for the empty cells of a weight column, which would have made it a text field. A number or yes/no field cannot hold a blank, so the question now names what each choice does: `Empty cells in <Header>: store <zero>, store the column as text so they stay blank, or drop the column?`, with `no` in place of zero for a yes/no column. These are the choices `schema-mapping.md` section 7 already gave. Files: `SKILL.md` (writing convention 7), `schema-mapping.md` (section 7). The file format is unchanged; `version` stays `3.1`.

## The question ledger lives in `mapping.json`

2026-11-13. Asked for by Martin Amm: the importer no longer uses the harness task tools. The `Import ›` stage tasks are gone; they tied the importer into the `semantius-admin` pipeline, and the per-stage command checklist stays as the completeness gate without its Task subject column. The `Q:` tasks are replaced by `questions` in `mapping.json`, one entry per question with `stage`, `header`, `question`, `options`, `decides` and `answer`. `render-plan.ts` prints `open questions: <n>` and lists every unanswered entry, and the diff report, the dry runs, the pre-write gate and every write wait for `open questions: 0`. `create-fields.ts` (its dry run too) and `import.ts` refuse to run while a question is open, naming each one, and exit 1. An answer is applied to the mapping and recorded on its question in one edit. The question templates lose their `Q: ` prefix and are otherwise unchanged. The motivation is cost: a run spent about 40 of 149 tool calls on task bookkeeping, and every answer already lands in `mapping.json`. Files: `SKILL.md` (writing conventions 6 and 7, Step 0, the checklist, Stages 2–4), `schema-mapping.md` (the ledger note, section 6, section 8), `import-script-template.md` (design rule 12, the field-creation runner, the mapping checklist), `render-plan.ts`, `create-fields.ts`, `import.template.ts`, and `commands/import.md`; tests in `scripts/render-plan.test.ts`, `scripts/create-fields.test.ts` and `scripts/import-template.test.ts`. The blueprint and spec file format is unchanged; `version` stays `3.1`.

## The label field's title goes in the entity payload

2026-11-12. Asked for by Martin Amm, once CR 2 shipped: `create_entity` titles the label field itself. `SKILL.md`, `importer-essentials.md` and `schema-mapping.md` said the title defaults to `singular_label` and is changed with `update_field`; the platform had titled it "Name". They now give the platform's default (the label column in words without the entity's singular at its start; a column ending in `_number`, `_no`, `_id` or `_code` keeps it) and pass a better title from the CSV as `label_column_label` in the `create_entity` payload, so no `update_field` follows. The file format is unchanged; `version` stays `3.1`.

## A date, a real number or an amount never becomes an enum

2026-11-10. Asked for by Martin Amm, after a test import of a 6-row file created a date column and a weight column as enums. `get_csvschema` reports any column with 10 or fewer distinct values as `enum`; the enum review in `schema-mapping.md` now sets dates, real numbers and amounts to their own format without asking, and `create-fields.ts` refuses such an enum in its dry run, before the gate, naming the format to set. An integer column counts as an amount when its name says so (`amount`, `price`, `cost`, `total`, `fee`, a currency code). The file format is unchanged; `version` stays `3.1`.

## An import creates a module the way a build does

2026-11-09. Asked for by Martin Amm, after finding that a module created by an import had permissions but no roles, grants or hierarchy, so only Administrators could reach it. Stage 4 runs `use-semantius/references/module-rbac-setup.ts` for a new module, previews it with `--dry-run` for the gate, and checks it again with `--slug` after the catalog writes. The gate now comes before "Creation order", and the importer keeps no module-creation steps of its own. A new entity gets an `icon_name` from the same finder call. The file format is unchanged; `version` stays `3.1`.

## A module description is at most 60 characters

2026-11-09. Asked for by Martin Amm: `importer-essentials.md` follows the 60-character limit in `use-semantius`. The file format is unchanged; `version` stays `3.1`.

## The name sweep also compares synonyms

2026-11-08. Asked for by Martin Amm: Stage 3 finds existing entities with `entity-match-checker.ts` from `use-semantius`, so a file of vendors offers an existing Suppliers table even when their fields do not overlap. The file format is unchanged; `version` stays `3.1`.

## Every enum entry gets an icon that fits

2026-11-07. Asked for by Martin Amm: `schema-mapping.md` says an enum field the import creates gets an icon on every entry that has a fitting one, by `use-semantius` "Enum values and labels". The file format is unchanged; `version` stays `3.1`.

## Imported entities are classified and permissioned through use-semantius

2026-11-06. Asked for by Martin Amm: a created module gets `<slug>:read`, `<slug>:manage` and `<slug>:admin` with `access_scope: advanced`, and a created entity carries `entity_type`, `view_permission` and `edit_permission` as `use-semantius` gives them. The class is chosen without a question and named in the summary. The file format is unchanged; `version` stays `3.1`.

## Tool schemas are read with `semantius tools`

2026-11-06. Asked for by Martin Amm: the skill reads a tool's parameters with `semantius tools <server> [<tool>]`, which prints the description and compact input schema without the server instructions, and no longer uses `semantius info`. The file format is unchanged; `version` stays `3.1`. The essentials file and the setup check (`semantius tools utils` lists `get_csvschema`) use the new command.

## Shared preflight and question files live in use-semantius

2026-11-04. Asked for by Martin Amm: the pipeline skills consume shared files from `use-semantius` and no longer provide them to the generic skills, so a generic skill never depends on a pipeline skill. The file format is unchanged; `version` stays `3.1`. The checks are `use-semantius/references/preflight.md`, without yq or the customizations path, which this skill never used. It no longer names the pipeline skills; its stage tasks block an in-progress unprefixed task when `TaskList` shows one.

## "Relationship" replaces "edge" and "connect" for data relationships

2026-11-03. Paired with the analyst's entry of the same name. The `Q:` template is now `Q: <Header> looks like a relationship to <Table>. Add the relationship?`. The file format is unchanged; `version` stays `3.1`.

## "Relationship" replaces "link" for data relationships

2026-11-03. Paired with the analyst's entry of the same name. The `Q:` template is now `Q: <Header> looks like a relationship to <Table>. Add the relationship?`. Deep links keep the word.

## `Required` is enforced by the platform

2026-11-02. Paired with the modeler's entry of the same name. `references/importer-essentials.md` described `input_type: "required"` as mandatory in the UI. The platform enforces it.

## The import never edits .gitignore

2026-10-30. Paired with the modeler's entry of the same name. The skill told the agent to add `.tmp_import/` to the user's `.gitignore`, an edit to a shared, committed file nobody asked for.

- `SKILL.md`, Stage 4 run workspace, and `references/import-script-template.md`, Workspace layout: the agent does not add, change or create a `.gitignore` entry for the run folder.
- The run folder is described as scratch, with no claim about whether it is ignored or committed. The rule never to copy `.env` into it now rests on the folder possibly being committed or shared.

## A clean file write is never narrated as an error

2026-10-27. Paired with the architect and analyst entries of the same name and the modeler's entry of the same date.

- `SKILL.md`, writing convention 4: a write is an error only when a tool call failed; a file saved cleanly through a shell heredoc or a script is not one. On success nothing is said about how it was written; on a real failure the tool's error is quoted verbatim and the run stops.

## enum entries get a label and a color

2026-10-15. Paired with the analyst entry of the same name.

- `schema-mapping.md`: an enum field the import creates gets every entry as an object with a `label` and a `color`, and an `icon` where a Lucide icon fits, by `use-semantius/references/data-modeling.md` → "Enum values and labels" and "Enum colors"; each icon passes `lucide-icons.ts check`.

## `rating`, `color` and `icon` formats; enum entry hints

2026-10-15. The platform added the `color`, `icon` and `rating` formats and optional `description`, `color` and `icon` keys on enum entries.

- `coerce` gains a `rating` branch: an integer from 0 to 5, anything else fails the row with a reason; `color` / `icon` pass through.
- `enum_values` typings in `import.template.ts`, `create-fields.ts` and `render-plan.ts` take `{value, label, description?, color?, icon?}` (`label` required, as the platform requires); the plan shows `0–5` for a rating.
- `schema-mapping.md`: rows for `rating` and `color` / `icon`; empty cells (`rating` → `0`, `color` / `icon` → `""`); the enum review offers `rating` for a 1–5 judgment column; entries compare by value (a label or hint difference is cosmetic); extending `enum_values` sends the live entries back with all their keys; same-primitive changes point to the type table in `data-modeling.md`.

## `field_order` left to the platform

2026-09-28. The platform appends each new field after the entity's existing ones in array order, so explicit `field_order` values are no longer written by default. Hand-picked values had caused a silent tie with the auto-created label field (20), which renders the tied fields in an unpredictable order without any error.

- `mapping.json` `create` columns carry no `field_order`; the array follows the mapping's column order, so the CSV order is the display order. A column gets `field_order` only when the user asks for a specific position, after reading the entity's live values; `create-fields.ts` sends it verbatim.
- `render-plan.ts` no longer warns on a missing `field_order`; it now lists any explicit one so the reviewer confirms it was requested and does not tie with a live field.
- Same rule in `use-semantius` (Golden Rule 3, the data-modeling examples and property table, the cli-usage bulk example) and in the modeler's Stage 4d, whose "`field_order` is explicit anyway" was wrong: the modeler never sent it.

## description under the 1024-character limit

2026-09-28. The description was 1191 characters; the mechanism detail (introspection util, field-by-field diff wording) was shortened, every trigger phrase and exclusion kept. Now 992.

## enum labels and entity families

2026-09-28. The platform added `{"value", "label"}` enum entries and `is_a` / `has_a` entities (sharing their base's key through `id_refentity`).

- `enum_values` typings accept pairs in `import.template.ts`, `render-plan.ts` and `create-fields.ts` (sent verbatim); the plan renders values.
- `coerce` gains an `enum` branch: a cell matches a value exactly, then a value or label case-insensitively, and imports the **value**; anything else fails the row with a reason instead of reaching the platform.
- `schema-mapping.md`: readable labels become snake_case values with the text as label; existing fields compare by value (a label-only difference is cosmetic); the key type decides whether a column maps to `id` (`bigint` / `text` yes; `has_a` only to attach to existing base records; generated otherwise); an `is_a` / `has_a` target diffs against the family's fields (every level via `id_refentity`) and is never upserted (42P10); no cascade on an `is_a` entity's FKs.

## routing boundary with semantius-transfer; `fix_id_sequence` premise corrected

Description and docs only, no contract change (2026-09-26).

- The description names CSV in every trigger and excludes JSON transfer files, moves between hosts, backups and restores, which now belong to the new `semantius-transfer` skill. Three should-not-trigger evals added ("export the crm module from staging and import it into prod", "restore crm.json into the test host", "export the orders table to another host"); "export the orders table to CSV" stays a positive.
- "Exporting back out" is now "Download as CSV", with a pointer to `export_entities` for anything that must be re-importable.
- The `fix_id_sequence` RPC is no longer described as missing: it ships with current platform databases and the CLI's transfer import calls it. Id preservation stays deferred; re-enabling it is a separate planning item (README roadmap, `schema-mapping.md` section 4, SKILL.md Stage 2).

## task-tool call economy

Guidance only, no contract change (2026-08-19). Task tracking: one `TaskUpdate` per task carries chain relationship, parent relationship and status together; question gates are set in one call on the stage task (`addBlockedBy: [Q: ids]`). Same graph, ~⅓ fewer task calls per stage entry, N→1 for a question enumeration. Canonical text: `../semantius-admin/references/task-tracking.md` (§1 relations, §2 rule 1, §3 E and the gate; `TaskList` row corrected: returns `blockedBy` only, not `blocks`). Files: SKILL.md (writing convention 7 "Stage tasks" and "Ledger stages"; Stage 2 review-loop step 1, E). Motivated by a 2026-08-19 run that spent ~40 of 149 tool calls on task bookkeeping.

## helpers run from `<cwd>` by path, never from inside the run folder

Fix (2026-08-18). The workspace setup block ended with `cd "<cwd>/.tmp_import/run-<ts>" && bun add csv-parse` and every helper was documented as "run inside the run folder", contradicting shared preflight check 1 (never `cd`: the CLI reads `.env` from cwd). `create-fields.ts` and `import.ts` spawn `semantius call crud …`, and a child inherits the shell's cwd, so from inside the run folder the CLI looked for `.env` where none exists; on an API-key install every field create and every batch insert fails with exit 5 (an auth error that reads like a CLI bug). It went unnoticed only because the test harness authenticated by JWT injection.

- The scripts never needed the run folder as cwd: `mapping.json`, `import-summary.json`, and `failed-batches.json` resolve via `import.meta.url`, `csv-parse` via Bun's upward `node_modules` lookup from the script file (verified: run by path from a parent directory, both resolve; the spawned child inherits the parent's cwd). So the fix is the modeler's shape: `bun run <run-folder>/<helper>` from `<cwd>`, and the dependency install becomes `bun add --cwd <run-folder> csv-parse` (the one step that needs the run folder as its working directory; `--cwd` is a `bun add` flag). No `.env` hunting in the scripts, no carve-out in check 1, no `.env` copied into gitignored scratch.
- Docs: import-script-template.md (setup block, a "Never `cd` into the run folder" paragraph, run commands by path); SKILL.md (a Preflight paragraph binding check 1 to the helpers, the mandatory-commands table and every `bun run` site now `bun run <run-folder>/…`, Stage 2 / 4 / 5 notes); shared `preflight.md` check 1 now states explicitly that it covers the staged Bun scripts under `.tmp_deploy/` / `.tmp_import/` / `.tmp_admin/`, the by-path invocation, `bun add --cwd`, and never copying `.env` into a scratch folder.
- Scripts: header comments give the by-path invocation; `create-fields.ts` and `import.template.ts` print an `AUTH_HINT` on exit 5 (the CLI's `.env` cwd and the by-path form), so a run started from the wrong directory names its likely cause instead of looking like a CLI bug. `render-plan.ts` header only (offline). All three pass `bun build`.

## task tracking and the question ledger

Guidance only, no contract change (2026-08-18). The importer now uses the harness task tools (`TaskCreate` / `TaskUpdate` / `TaskList` / `TaskGet`; canonical rules in `../semantius-admin/references/task-tracking.md`; ordering via `blocks` / `blockedBy`: stage tasks chained, pointed at the admin pipeline task when orchestrated, and every `Q:` task blocking its stage task): new writing convention 7; the Workflow table gains a Task subject column (five `Import ›` stage tasks, created at Step 0 for the operating mode) and `TaskList` as a mandatory command of Stages 2-4; Stages 2, 3, and 4 are ledger stages: every open decision becomes a `Q:` task before the first widget (subject = the exact question text, from a fixed template list), questions are asked in batches of up to four per `AskUserQuestion` call, and a task is completed only after its answer is in `mapping.json`; the pre-write gate and the diff report require `TaskList` clean of open `Q:` tasks. Standalone (unchanged): the mode question, the previous-run-folder question, the pre-write gate. Motivated by the 4-questions-per-call cap: reviews with more open decisions than that had no durable record of what was still unasked. `schema-mapping.md` §2 carries a one-paragraph pointer.

## `AskUserQuestion` mechanics

`AskUserQuestion` mechanics (guidance only, no contract change): call the widget alone in its own response after mapping edits and re-renders; answers arrive as a `<user_answers>` input block; there is no `user_answers` tool. New writing convention 6, plus sequencing sentences in the Stage 2 review loop and the Stage 4 pre-write gate. Motivated by a 2026-08-17 copilot run where `edit` + `AskUserQuestion` in one tool batch canceled the pause.

## update mode postponed; "mark this field unique?" question

2026-08-17. Update mode postponed; the "natural key" wording replaced by a plain "mark this field unique?" question.

- **Insert-only.** The `insert` / `update` write-mode question is gone, and with it `on_exists` from `mapping.json`. `import.template.ts` no longer preloads mapped fields, diffs, or `PATCH`es; it preloads only the key values and skips rows already present (`skipped`), and exits 4 if a mapping still carries `on_exists: "update"`. Summary shape is now `parsed / inserted / skipped / failed`. `render-plan.ts` warns on a stale `on_exists` and on a `natural_key` column that lacks `unique_value: true`.
- **User-facing wording.** Semantius has no "natural key" concept; the user's decision is whether the identifying column is **unique** (`unique_value: true`). SKILL.md Stage 2 and schema-mapping.md section 4 now prescribe the exact question ("Mark `<field>` as unique so re-running this import skips rows that are already there?" — Unique (Recommended) / Not unique). `natural_key` stays as the internal `mapping.json` name for the field the script dedupes on and never appears in a question or plan; the plan line reads "unique key: …".
- README: update mode moved from "Works today" to a new "Postponed" section with the re-enable prerequisite (batched upsert); the 1.1 update-mode design lives in git history.

## bulk field creation in one `create_field` call

2026-08-17. Bulk field creation: one `create_field` call instead of one per column.

- The crud server (postgrest-mcp "array inserts") and the CLI ("add array support") now take `data` on every typed `create_*` as one object **or an array** (items may have different keys — the server sends `?columns=<union>` with `Prefer: missing=default`; one request, one transaction, all-or-nothing; the response is always an array), and `id` / `table_name` on `update_*` / `delete_*` as a value or an array. `--single` is rejected (`SINGLE_ARRAY_INPUT`) with any array argument. Platform golden rule: more than one record of the same kind pending → ONE call.
- `references/create-fields.ts` rewritten around that: every `disposition: "create"` column goes into **one bulk `create_field` call** (up to 100 per call; the pool-of-5 concurrency runner is gone). Kept: `mapping.json` in, `--dry-run` (now prints the exact `{ "data": [ … ] }` payload per call), read-before-create idempotency, exit-3 retry with 1s/3s/9s backoff (now per call, and re-reading the live fields before each retry so rows that landed despite a lost response are never resent), fail-fast on exit 4/5, the `ok / failed / skipped-exists / not-run` result table, exit codes 0/1/5. New: after the calls succeed the live fields are re-read and every requested name must be present; a failed call is reported as "nothing from this call landed" (one transaction) with the platform's first stderr line, and there is deliberately no per-field fallback loop. Verified live: 6 heterogeneous fields in one call, re-run issues zero calls.
- Both baseline permissions of a new module go out in one `create_permission` call (SKILL.md Stage 4 step 1, importer-essentials.md module block).
- Docs aligned: SKILL.md Stage 4 step 3 and the safety-net table (new "Several records of one kind" row; the `postgrestRequest` row now says the typed tools take mixed-key arrays while the raw path still needs uniform keys or `?columns=` with NULL for omitted keys), import-script-template.md (runner contract, design rule 4), importer-essentials.md (response shapes, order line, fields example as an array), schema-mapping.md section 2 ("one bulk call" instead of "concurrently"), README.

## run workspace moved out of the OS temp directory

2026-08-12. Run workspace moved out of the OS temp directory.

- The run workspace is now `<cwd>/.tmp_import/run-<ts>/` (gitignored; same scratch-folder family as the modeler's `.tmp_deploy/` and the admin's `.tmp_admin/`) instead of `<os-tmpdir>/semantius-import/run-<ts>/`. Sandboxes can wipe the OS temp directory when they restart mid-run, which lost the approved `mapping.json` and the `failed-batches.json` history; cwd survives a restart and stays inspectable by path. The `bun -e 'os.tmpdir()'` resolution step is gone.
- Retention unchanged: run folders persist after the run (re-run reuse, failure history in one place); the user manages cleanup. The three run scripts needed no changes — they resolve `mapping.json` and their outputs relative to their own location.
- The use-semantius webhook-import pure-shell variant likewise dropped its literal `/tmp/wh_response` for a cwd-relative `wh_response.tmp` (also fixes the fixed-filename collision across concurrent runs).
- `field_order` for created fields now starts at 30 (30, 40, 50, ...) instead of 10 — positions 10 and 20 are already occupied by every entity's auto-created fields. `render-plan.ts` warns on `create` columns with `field_order` below 30.
- Four fixes from a live test run (each failure observed once, now structural):
  - Workspace setup is one canonical block at Stage 2: mkdir plus all four copies under their **final names** — including `import.template.ts` → `import.ts` — plus `bun add csv-parse`. Previously the `import.ts` rename was documented only in Stage 5 while setup ran in Stage 2, so the copy kept the template name and Stage 5 failed with "Module not found".
  - `create-fields.ts` retries exit 3 (transport) per field up to 3 times with 1s/3s/9s backoff, matching `import.template.ts`; fail-fast is reserved for exit 4 (validation, where continuing is pointless) and exit 5 (auth). One transient `SERVER_CONNECTION_FAILED` no longer kills a 30-field run.
  - New per-stage command checklist at the top of the SKILL.md workflow: a stage counts as run only when its listed commands ran; substituting a variant call (a bare `read_entity '{}'` for Stage 3's `--single` read + field-overlap sweep) is skipping the stage. The Stage 3 sweep is what prevents duplicate entities on a populated instance.
  - Stage 6 spot-reads select `<id_column>,<label_column>,<sample fields>`, never `select=label` — the computed `label` is a read-time projection, not a PostgREST column, and the probe fails with `42703` (verified live; also noted in importer-essentials.md). New rule: probe errors are findings — an errored verification probe goes into the report verbatim as failed/not-verified, never reasoned away into a pass.

## determinism and throughput: shipped import script, `render-plan.ts`, `create-fields.ts`

2026-08-12. Determinism and throughput rev, driven by a real HubSpot-leads import: no more hand-transcribed scripts, no more prose arithmetic, no more serial field creation, plus the "introspection verdict is gold" rule.

- Verdict is gold: the `get_csvschema` output is the authoritative default for every `format` (and `precision`, `enum_values`, `input_type`, boolean pair). Overrides are user decisions raised via `AskUserQuestion` (defaulting to the introspected format), never silent mapping edits; a mapping that deviates without a recorded user answer is a defect (schema-mapping.md section 2, quirk 3, SKILL.md Stage 2).
- The import script ships as a real file, `references/import.template.ts`, copied byte-for-byte into the run folder; it reads all run configuration from `./mapping.json` at startup. The fenced markdown template and its generation-time placeholder filling are gone (transcription was a standing escaping/divergence risk; a nested-template-literal failure burned a cycle in the field).
- mapping.json contract v2 (section 8): per-column `disposition` (`create` / `exists` / `label` / `skip`) replaces the `skip` boolean; columns carry the full `create_field` payload data (`title`, `precision`, `enum_values`, `input_type`, `unique_value`, `reference_*`, `default_value`); new top-level `expected_records` and optional `batch_size`. The artifact is the single runtime input for all three scripts.
- New helper `references/render-plan.ts`: renders the Stage 2 mapping table and every plan/report count straight from mapping.json. The skill pastes its output instead of restating numbers in prose ("35 → 33 → created 34" can no longer happen).
- New helper `references/create-fields.ts`: parallel field creation (concurrency 5) with explicit `field_order` in increments of 10 — the platform preserves explicit order, which removes the old "create serially in CSV column order, no field_order" constraint (34 serial creates took 158s, about two thirds of the run's wall time). Idempotent via read-before-create, fail-fast, per-field exit code and stderr in a result table (the ad-hoc bash loop it replaces swallowed errors), `--dry-run` feeds the pre-write gate.
- Step 0 hard gate trimmed: reads the new `references/importer-essentials.md` (a ~150-line distillation) instead of ~2100 lines of use-semantius up front; the full references are consulted on demand and still win on conflict. The run workspace is now created at the start of Stage 2 so mapping.json and the helpers live together from the first review round.
- Writing conventions inlined into SKILL.md (US English, no em-dashes in chat, plain language, narration restraint, data fidelity) — the old cross-skill pointer to the modeler sat outside the hard gate and was never read.
- The deferred id-preservation design (Status banner, two DEFERRED comment blocks) moved wholesale into the README's "Deferred design" section, out of the runtime contract.
- Shared preflight (in `semantius-admin`): a successful `getCurrentUser` probe now ends credential handling regardless of auth mechanism (API key, JWT preauth); only explicit auth evidence (exit 5 / 401 / 403) triggers the API-key path, and transient errors re-probe once instead of touching `.env`.

## csv-schema wrapper contract, update write mode, id preservation deferred

2026-08-09. Updated for semantius-cli v0.8.3 (vendored csv-schema 2.0.0), added the update write mode, and deferred id preservation. A `README.md` now carries the skill's visible status: what works, what is disabled and why, and the roadmap (MCP `prefer` passthrough for batched upsert; platform `fix_id_sequence` RPC).

- Contract: `get_csvschema` now returns a wrapper `{id_mode, id_move_column?, record_count, fields}`; per-field `input_type` ("required", present only when no empties were seen) is passed through to `create_field` as the proposal; the format set is documented as open (`email` / `url` arrived) with a passthrough fallback rule — unlisted formats go to `create_field` and through the script verbatim.
- Write mode: with a natural key, the mapping review now asks `on_exists` — `insert` (existing keys skipped) or `update` (default offer): existing records are synchronized via diff-then-PATCH (unchanged rows untouched, changed rows updated, new rows batch-inserted); requires a unique key field. Batched upsert replaces the PATCH path once the MCP passes the `prefer` header through (today the server strips it — earlier `prefer` payload keys were silently ignored, now removed from the template).
- id handling: preservation of source ids into the platform primary key (`id_mode` "id"/"move") was implemented, then **deferred**: explicit-id imports leave the id sequence behind and the first platform-side insert collides (verified live). The design is kept under marked DEFERRED blocks and returns once the `fix_id_sequence` RPC (SQL in the README) is installed. Active policy: id-named columns rename to `external_id` (offered as the unique natural key); an `id_move_column` stays an ordinary integer field.
- Detection: when no matching table exists, the skill now asks whether to create the derived entity or target an existing one (candidates ranked by name similarity and field overlap) instead of silently creating.
- Verification: `parsed` is checked against the wrapper's `record_count` on full scans (script `EXPECTED_RECORDS`); capped scans are warned against (they degrade formats and suppress id detection).

## initial release

2026-08-08. Initial release.

- Workflow: introspect (`utils/get_csvschema`) → map & review → detect & diff → decide & create → batched import → verify.
- Three operating modes: full import, schema-only (create the entity, import nothing), compare-only (classified diff report, zero writes).
- Assumes the aligned csvschema vocabulary (CLI ≥ the version that emits `header` + normalized `field_name`, `precision`, `boolean`, `date` / `date-time`).
- Import script: Bun + `csv-parse`, streaming, uniform-key batches of 250 via stdin-piped `postgrestRequest`, exit-code-aware retries, `failed-batches.json` capture, optional natural-key dedupe, built-in count verify.
- Change classification for existing entities: possible (`create_field`, `input_type`, `precision`, enum-value additions, same-primitive format changes) vs impossible (cross-primitive format changes; alternatives: coerce-in-script, drop, abort).
