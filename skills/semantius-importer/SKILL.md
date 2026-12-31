---
name: semantius-importer
description: >-
  Imports a CSV into Semantius: maps its columns to field formats, diffs them
  against an existing entity, optionally creates the entity (and its module),
  and bulk-loads the rows with a Bun script. Also schema-only runs (no rows)
  and compare-only runs (no writes). Trigger on "import this CSV", "load this
  CSV into semantius", "create an entity from this CSV / spreadsheet export",
  "introspect this CSV", "bulk load these CSV rows", "does this CSV match our
  table?", "export the orders table to CSV", or asking what entity shape a CSV
  implies. Do NOT trigger for JSON transfer files (from `export_entities` /
  `export_module`), moving modules or tables between hosts, backups or
  restores (semantius-transfer), modeling more than one entity, or CSV work
  with no Semantius target.
  For xlsx, ask for a CSV export first; CSV-only.
---

# semantius-importer Skill

## Execution context (mandatory, read before anything else)

**This skill is interactive and MUST run in the conversation the user is in.**

- Do NOT start this skill, or any of its stages, in an agent that another agent started to run on its own (a background worker, subagent, executor, or Task). Those agents cannot ask the user questions, so they cannot run this skill correctly. Running in the cloud is fine when the user is talking to that agent directly.
- Do NOT write a delegation prompt that tells another agent to run this skill, "build and deploy end to end", or "make the decisions yourself".
- If you cannot call a tool that asks the user a question and waits for the answer, STOP at once. Make no writes. Report back: "This skill is interactive and must be run in the user's conversation." Muse chat is the exception: there you ask in chat text and the tap picker, so do not stop; follow the question-format step of the shared preflight. For dot, OpenAI's personal assistant, and other similarly limited tools without a supported interactive question tool, do not stop: read `../use-semantius/references/dot-questions.md`, ask questions in chat, and wait for the user's reply before continuing.
- An agent's general habit of delegating long or multi-step work does not apply here. This rule overrides it.

**What may be delegated:** only steps that ask nothing and change nothing the user has not confirmed.

The front door for getting a **file** into Semantius. One CSV in, one entity out (created or reused), rows loaded in batches. This skill deliberately does lightweight, single-entity creation driven by what a file actually contains.

Division of responsibility:

- **This skill** owns the workflow: introspect → map → detect → decide → import → verify, and the decision points along the way.
- **use-semantius** owns every low-level operation (CLI syntax, payload shapes, response contracts, Golden Rules). Loaded at Step 0; it wins on any conflict.

## Operating modes

Pick from the user's phrasing; ask once when ambiguous.

| Mode | Runs | Writes |
|---|---|---|
| **Full import** (default) | Stages 1–6 | catalog (as decided) + data |
| **Schema-only** — "just create the entity from this file" | Stages 1–4, stops after catalog writes | catalog only |
| **Compare-only** — "does this file match our entity?" | Stages 1–3, renders the classified diff report | **zero writes** |

In every mode, each decision branch that would modify an existing entity carries an explicit **"report only, do not update"** option. Comparing never forces updating.

## Writing conventions (apply to every user-facing output)

Self-contained — no other skill file needs to be read for these. They govern chat output, `AskUserQuestion` text, plans, and reports; they never apply to data payloads bound for Semantius.

1. **US English spellings, always**: optimize, behavior, customize, organization, analyze — never the British forms.
2. **No em-dashes (`—`) in chat output.** Use a comma, parentheses, a semicolon, or two sentences instead. (Skill and reference files may use them; the ban is on what the user reads in chat.)
3. **Plain language.** Say "table", "field", "row", "the file" — never internal jargon (csvschema verdict, disposition, mapping artifact) without a plain-English gloss.
4. **Narration restraint.** Never announce what you are about to do ("Let me read...", "Now let me check..."). Do the work; render only the decision points and the final report. Play-by-play between tool calls is noise. A file write is an error only when a tool call failed: a file saved cleanly through a shell heredoc or a script is not one. On success, say nothing about how the file was written; on a real failure, quote the tool's error verbatim and stop.
5. **Data is sacred.** CSV values travel into Semantius byte-for-byte except for the coercions the mapping explicitly declares; house style (spelling, dash policy) is never applied to payloads, titles, or enum values derived from the file.

6. **`AskUserQuestion` fires alone.** Apply mapping edits and re-renders first, in earlier steps, then call `AskUserQuestion` as the only tool call of its response; a sibling tool call in the same response cancels the pause and the run continues before the user has answered. The answers arrive as a `<user_answers>` input block keyed by question text; there is no `user_answers` tool, never call one.
   **Option count is 2 to 4 per question object, never 1 and never 5**; the tool rejects the whole call otherwise, including every other question in it. When the options come from data (one per column, candidate table, module), shape the list before firing: a single-select pick list shows at most the 3 best candidates (2 when two fixed options must stay) plus the stage's fixed alternative ("Create new", "Skip"), and the question text says another can be written in (the tool always adds its own free-text slot, so never list an "Other" option); a multiSelect with more than 4 items becomes several question objects with the same header and the text suffixed ` (<i> of <N>)`, each holding 2 to 4 items (5 → 3 + 2, never 4 + 1); exactly 1 item with no fixed alternative means no question (the one item counts as chosen). Never pad with a filler option, never merge two items into one option. The tool has no pre-checked option; "(Recommended)" on one label is the only default marker.
7. **The question ledger.** A wide file can raise more open decisions than one `AskUserQuestion` call holds (four), so Stages 2, 3 and 4 keep every question they ask in `mapping.json` under `questions` (schema-mapping.md section 8), and `bun run <run-folder>/render-plan.ts` lists the ones still open:
   - **Ledger stages: 2, 3, 4.** Every question those stages ask is an entry in `questions` first (`stage`; `header`; `question` = the exact question text; `options` = the option labels, with "(Recommended)" on the default; `decides` = what the answer sets in `mapping.json`; no `answer` yet), one entry per question object, all written in one edit at the start of the stage (E), asked in batches of up to four per call (B then A), and answered in the same edit that applies the answer to the mapping (R). Standalone, outside the ledger: the mode question (Operating modes), the previous-run-folder question (Stage 2), the single pre-write gate (Stage 4). `render-plan.ts` printing `open questions: 0` is a mandatory command of Stages 2, 3, and 4 (checklist below); no dry run, diff report, pre-write gate or write happens while it lists an open question, and `create-fields.ts` (its dry run too) and `import.ts` refuse to run while one is open.
   - **Question templates** (fill the placeholders, never reword): `Mark <Field> as unique so re-running this import skips rows that are already there?`; `<Header>: keep it as a fixed list of choices, or store it as <kind>?` (`<kind>` is `free text`, `a whole number` or `a rating from 0 to 5`, the format the enum review gives by meaning, schema-mapping.md section 3; options `Fixed list` and `Free text` / `Whole number` / `Rating`, "(Recommended)" on the one section 3 gives); `<Header> was read as <format>. Keep <format>, or change it?`; `Empty cells in <Header>: store <zero>, store the column as text so they stay blank, or drop the column?` (`<zero>` is `zero` for a number column and `no` for a yes/no column; options `Store <zero>`, `Store as text`, `Drop the column`); `These columns clash with names the platform reserves: <list>. Rename them, or skip them?`; `Which column should name each row?` (options: the 2 to 4 best-ranked string columns; when more than 4 qualify the text ends with ` The 4 best candidates are listed; type another header if you prefer.`); `<Header> looks like a relationship to <Table>. Add the relationship?`; `Create a new table <name>, or load into an existing one?` (options: `Create a new table <name>` plus at most 3 existing candidates, label `Load into <Plural Label> in <Module>`; when more than 3 were found the text ends with ` The 3 closest are listed; type another table's name if you prefer.`; with zero candidates the question does not fire and the create path is taken); `<Table> is missing <N> of the file's fields. Add them, drop those columns, report only, or stop?`; `<Field> in <Table> does not match the file (<live> vs <file>). Change the field, convert while loading, drop the column, or report only?` (4 options, 3 when changing the field is classified impossible; to abort the run the user types "stop" into the free-text slot, which halts exactly like a "stop" option); `<Field> is required in <Table> but not in the file. Fill a constant for every row, make it optional, or stop?`; `Which module should <Table> live in?` (options: at most 3 existing modules, the ones whose names are closest to the table or the file, plus `Create a new module called <name>`; when more modules exist the text ends with ` The 3 closest are listed; type another module's name if you prefer.`; with zero existing modules the question does not fire and the module is created).

---

## Preflight (before Step 0, every invocation)

The shared environment checks live in **[`../use-semantius/references/preflight.md`](../use-semantius/references/preflight.md)**; do not duplicate them. In brief: install the toolchain if missing, probe `getCurrentUser` to confirm the CLI is authenticated. This skill runs from wherever the user's CSV work happens; it needs no repository and makes no assumptions about one. This skill critically needs **Bun** (the import script runs with `bun run`); `jq` is convenient but optional.

Preflight check 1 (**never `cd`**) binds this skill's helper scripts too, not only bare `semantius` commands: `create-fields.ts` and `import.ts` spawn `semantius call crud …`, a child process inherits the shell's cwd, and the CLI reads `.env` from that cwd. So every helper is run **from `<cwd>` by path** — `bun run <run-folder>/<helper>` with `<run-folder>` = `.tmp_import/run-<ts>` — never from inside the run folder; the one step that needs the run folder as its working directory is the dependency install, done as `bun add --cwd <run-folder> csv-parse`. Run from inside the run folder, the CLI never reads the session's `.env`: every field create and batch insert either fails with an auth error (exit 5) that reads like a CLI bug, or, worse, lands with whatever the global `.env` or the current host supplies. Mechanics and rationale: import-script-template.md → Workspace layout.

Also confirm the CLI ships the introspection util: `semantius tools utils` must list `get_csvschema`. If it is missing, re-run the installer first.

## Step 0 (hard gate): load the essentials

**Blocking prerequisite, not a suggestion.** Do not issue a single `create_*` / `update_*` and do not start the import until you have read:

```
Read: references/importer-essentials.md
```

That file is the distilled subset of `use-semantius` this workflow needs: CLI forms, exit codes, response shapes, the three catalog writes, `postgrestRequest`, deep links. It is a distillation, not the authority — **use-semantius wins on any conflict** — and the full references are consulted **on demand**, not up front: `../use-semantius/references/data-modeling.md` for FK modeling depth or schema-evolution risk; `../use-semantius/references/rbac.md` for permissions and roles beyond what `module-rbac-setup.ts` creates; `../use-semantius/references/crud-tools.md` for PostgREST syntax beyond the essentials; `../use-semantius/references/cli-usage.md` for exotic CLI forms and chaining.

### Safety-net cheat table (a backstop, never a substitute; use-semantius wins)

| Trap | Right behavior | Authoritative source |
|---|---|---|
| Read response shape | `crud` reads return a JSON **array**; exit `0` + `[]` means "found nothing". Pass `--single` on unique-key reads: bare object, exit `1` = none, `2` = ambiguous | use-semantius references/response-handling.md |
| Mandatory fields | There is **no `required` column**: mandatory = `input_type: "required"`, unique = `unique_value: true`. Never send `is_nullable` | fields.md → All Field Properties |
| Nullability | Computed from `format`: only `reference`, `date`, `time`, `date-time` and `uuid` accept NULL; everything else is NOT NULL with an auto-default. Drives the empty-cell policy | fields.md → `default_value` |
| `postgrestRequest` payload | The record field is **`body`**, not `data`. Bulk insert = array body where **every object has the same keys** (else `PGRST102`; raw PostgREST, no `missing=default`). The typed `create_*` tools have no such constraint | crud-tools.md → Bulk insert / Bulk operations |
| Several records of one kind | **One call, never a loop**: every typed `create_*` takes `data` as an array (items may differ in keys; one transaction, all-or-nothing; the response is always an array), `update_*` / `delete_*` take an `id` array. Every new field in one `create_field` (the copied runner does this). `--single` is rejected with an array | use-semantius SKILL.md → Golden Rules (batching); crud-tools.md → Bulk operations |
| Create response ids | Never read the new row's id off the create response; re-read by the identifying field (`table_name`, `field_name`, ...) | use-semantius SKILL.md |
| `update_field` identifier | Composite id string: `{"id": "<table>.<field>", "data": {...}}`; payload carries only the changing keys | data-modeling.md → Updating and Deleting |
| `update_entity` identifier | Keyed by `table_name` at top level, not numeric id | data-modeling.md |
| Big payloads | Pipe JSON via stdin (`... | semantius call crud postgrestRequest`); the CLI reads stdin when no JSON argument is given. The "always pass inline JSON" warning is about interactive shells with an empty stdin, not scripts that pipe | cli-usage.md → Passing Arguments |
| Format vocabulary | `enum` (with `enum_values`), never `select`; monetary values are `number` + `precision`; a 0–5 judgment is `rating`; CSV text is `string` or `multiline`, never `markdown` | fields.md → Field Format Quick Reference |

---

## Workflow

```
1. Introspect → 2. Map & review → 3. Detect & diff → 4. Decide & create → 5. Run import → 6. Verify & report
```

Read **[`references/schema-mapping.md`](references/schema-mapping.md)** and **[`references/import-script-template.md`](references/import-script-template.md)** (workspace and helper mechanics) before Stage 2.

**Per-stage command checklist.** The prose below governs the details; this table is the completeness gate. A stage counts as run only when its listed commands actually ran — substituting a variant call (e.g. a bare `read_entity '{}'` in place of Stage 3's `--single` read plus the overlap sweep) is skipping the stage, not running it. Every `bun run` below is issued from `<cwd>` with the helper's path (`<run-folder>` = `.tmp_import/run-<ts>`), never after a `cd` into the run folder (Preflight). `<skill-folder>` in a command is the directory this `SKILL.md` was read from, as an absolute path.

| Stage | Mandatory commands |
|---|---|
| 1 Introspect + 2 Map & review | `semantius call utils/get_csvschema '{"path": "<csv>"}'`; the canonical setup block (import-script-template.md → Workspace layout): mkdir + all four copies under **final names** (`import.template.ts` → `import.ts`) + `bun add --cwd <run-folder> csv-parse`; the ledger: every open mapping question written to `questions` in `mapping.json` (E), then batches of `bun run <run-folder>/render-plan.ts` + `AskUserQuestion` (B / A / R) after every mapping-edit round; finally `render-plan.ts` printing `open questions: 0` |
| 3 Detect & diff | `read_entity --single '{"filters":"table_name=eq.<table>"}'` + `read_field '{"filters":"table_name=eq.<table>"}'`; on absent entity additionally `bun "<skill-folder>/../use-semantius/references/entity-match-checker.ts" --batch -` (name and synonym sweep; exit 1 means candidates, not a failure) **and** `read_field '{"filters":"field_name=in.(<mapped field names>)"}'` (overlap sweep), then the create-vs-reuse question in the ledger; `render-plan.ts` printing `open questions: 0` before the diff report |
| 4 Decide & create | the decision-table questions in the ledger; `render-plan.ts` printing `open questions: 0`; for a new entity, the icon finder and checker; for a new module, `module-rbac-setup.ts --dry-run`; `bun run <run-folder>/create-fields.ts --dry-run`; the pre-write gate; only after approval, the catalog writes per decision: for a new module `module-rbac-setup.ts` with the same flags, then `create_entity`, then `bun run <run-folder>/create-fields.ts` (one bulk `create_field` call), then for a new module `module-rbac-setup.ts --slug <module-slug>`, which must end `Nothing created or changed.` |
| 5 Run import | `bun run <run-folder>/import.ts <absolute-csv-path>` (`import.ts` exists since the Stage 2 setup block) |
| 6 Verify & report | spot-read `postgrestRequest` GET with `select=<id_column>,<label_column>,<sample fields>` — never `select=label`; every probe result, including errors, goes into the report |

### Stage 1 — Introspect

```bash
semantius call utils/get_csvschema '{"path": "<csv-path>"}'
```

Default `maxRecords: -1` scans the whole file (streaming; large files are fine). **Do not cap the scan** unless the user insists: a capped scan degrades format verdicts (low-cardinality columns collapse to `enum`) *and* silently suppresses id detection. The result returns the schema inline and writes `<file>.csvschema.json` next to the CSV — keep it, the import workspace copies it. On an error envelope (`FILE_NOT_FOUND`, `EMPTY_FILE`, `NO_HEADER_ROW`, `PARSE_ERROR`, ...), surface the message and stop.

The schema is a wrapper: `{id_mode, id_move_column?, record_count, fields}`. Record three things: `record_count` (the import's expected parsed-row count on a full scan), `id_mode` (drives the id decision in Stage 2), and each column's verdict from `fields`. The full output contract and its detection quirks are in schema-mapping.md section 1.

### Stage 2 — Map and review

First create the run workspace with the **canonical setup block** (import-script-template.md → Workspace layout): `<cwd>/.tmp_import/run-<timestamp>/` (a scratch folder under the current working directory — never `$TMPDIR` / `/tmp/` / `$env:TEMP`, which a sandbox restart can wipe mid-run), then all four copies under their **final names** — the `.csvschema.json`, `render-plan.ts`, `create-fields.ts`, and `references/import.template.ts` copied **as `import.ts`** (the rename happens here at setup, never in Stage 5) — and `bun add --cwd <run-folder> csv-parse`. The shell stays in `<cwd>` throughout; the run folder is only ever addressed by path (Preflight, check 1). If a previous run folder for the same table exists, offer to reuse and reconfigure it instead. The mapping lives in that folder as `mapping.json` from the first proposal on.

Apply schema-mapping.md sections 2–7 to produce the proposed mapping:

- format passthrough (the CLI vocabulary is aligned; unlisted formats flow through verbatim per the fallback rule) plus the `multiline` naming heuristic;
- **enum review** for every `enum` verdict (low-cardinality columns masquerade as enums; a count or measurement is offered as `integer` and a 1–5 rating column as `rating`; a date, a real number or an amount is never an enum and is not asked about);
- **the id line** (schema-mapping.md section 4): `id_mode` applies to the **new-entity path only** — report the detection ("this file carries a usable primary key" / "the first column is an id candidate"), then apply the **classic policy**: id-named column renamed to `external_id` (offered as the unique key, below), an `id_move_column` kept as its own integer field. The import never writes source ids into a new entity's primary key: the platform assigns them. For an **existing target entity**, `id_mode` is ignored; the live `id_column` drives the collision policy and the payload guard;
- **the unique-key question** (schema-mapping.md section 4): when the file carries a column that identifies each row (a source system id, a code, an external reference), ask **once**, in plain words, whether to **mark that field unique** so re-imports cannot create duplicates: *"`<Header>` looks like a unique id from the source. Mark `<field>` as unique so re-running this import skips rows that are already there?"* with two options — **Unique** (Recommended: `unique_value: true` on the field; the import skips rows whose value already exists) / **Not unique** (plain insert; re-running the file inserts every row again). Never say "natural key" to the user; that is only the internal `mapping.json` name (`natural_key`) for the field the script dedupes on. Never offer an "update existing rows" option: the import is insert-only;
- field-name verification, digit-leading renames, and **reserved-column resolutions** (`created_at`, `updated_at`, `created_by`, `updated_by`, `label`);
- **FK candidates** (only with a live target and user confirmation);
- **label column** proposal (new entities);
- empty-cell policy per column; the util's `input_type` proposals (downgradeable).

Write the proposal as `mapping.json` (schema-mapping.md section 8) and render it with the helper: `bun run <run-folder>/render-plan.ts` prints the mapping table (raw header → field → format → extras → empty-cell rule → disposition → notes), a facts block with every count, and the open questions. **Paste the helper's output; never restate a number in prose that the helper did not print** — the artifact is the single source of truth for the table, the plan, and what executes, so counts can never drift between what was said and what was done. Add the id-handling line beside it.

Then run the **review loop through the question ledger** (writing convention 7):

1. **Enumerate (E).** Walk the proposal once and write an entry in `questions` for every open decision, in the same write as the proposal or in one edit right after it, using the templates in convention 7: the unique-key question; one per `enum` verdict that needs review (the fixed-list template, with the format section 3 gives as the default); one per other proposed format deviation from the csvschema verdict (introspected format as the default; there should be none unless the user asked); the zero-for-empty question per affected column or one for all when the rule is the same; ONE question listing every reserved-column collision; the label-column question (new entities); one per FK candidate (only with a live target). One question per **open decision**: a column with nothing to decide gets no question, the reserved-column collisions are always grouped into one, and there is never a blanket "confirm this column" pass over every column. Self-check: the number of entries in `questions` equals the number of open decisions you enumerated.
2. **Batch (B).** Run `bun run <run-folder>/render-plan.ts` and paste its output; take up to four of the open questions it lists, in its order.
3. **Ask (A).** `AskUserQuestion` alone in its own response (never in the same response as an `edit` or `bash` call), with each question's `header`, `question` and `options` exactly as the ledger holds them.
4. **Record (R).** For each answer, one edit of `mapping.json`: apply the answer to the columns or config it decides and set that question's `answer` to the chosen label (an array for a multi-select, or the user's own text). A free-form request in the reply (rename a field, drop a column, change the id decision, pick a different label column) is applied to `mapping.json` directly; if it opens a new decision, it becomes a new entry in `questions`. Then the next B: while `render-plan.ts` lists an open question, keep looping; at `open questions: 0`, Stage 2 is complete when that render draws no further edit request.

Format is **not** free to change silently: every deviation from the introspected csvschema verdict (schema-mapping.md section 2) is a question in the ledger, never folded into the mapping on the skill's own judgment. Its default is the introspected format, except in the enum review, where it is the format section 3 gives by meaning. If the approved mapping ends up differing from the csvschema verdict on any `format`, that decision must trace to an answered question in `questions`, not skill inference.

The approved `mapping.json` is final: every later stage (pre-write plan, field creation, import) executes exactly what it says, nothing more.

### Stage 3 — Detect and diff

Derive the candidate `table_name` (plural snake_case) from the user's phrasing or the file name; when ambiguous, confirm it through the ledger (this stage is a ledger stage). Then:

```bash
semantius call crud read_entity --single '{"filters": "table_name=eq.<table>"}'
semantius call crud read_field '{"filters": "table_name=eq.<table>"}'
```

- **Entity absent** (exit 1): do **not** silently take the create path. Sweep for plausible existing targets two ways: name and synonym similarity with `entity-match-checker.ts` (give it, on stdin, the derived table name mapped to the other words people use for that thing, at least one, as in `{"vendors":["suppliers","providers"]}`; it compares table names, labels and those words with every entity, and also read the `Existing entities:` line it prints), and **field overlap** in one query — `read_field '{"filters":"field_name=in.(<mapped field names>)"}'` grouped by `table_name` and ranked by overlap count. Then the create-vs-reuse question (`Create a new table <name>, or load into an existing one?`; `multiSelect: false`; options: **`Create a new table <derived table>`** plus **at most 3 existing candidates** (label `Load into <Plural Label> in <Module>`, description = the overlap count and the matching field names), so 2 to 4 options; when more than 3 candidates were found the question text ends with ` The 3 closest are listed; type another table's name if you prefer.`; mark "(Recommended)" on the top-ranked candidate when its overlap covers more than half of the mapped columns, otherwise on the create option; the user types any other table's name into the tool's free-text slot, never list an "Other" option), asked and recorded per the ledger sequence. When the sweep finds **zero** candidates the question does not fire (a 1-option question is rejected by the tool): take the create path; the Stage 4 pre-write gate still shows the new table before anything is written. A `platform entity` line is no candidate: the import never loads into the platform's `tasks`, `files` or `comments`. Choosing an existing entity continues below as "entity exists"; choosing create marks the Stage 4 create path.
- **Entity exists** (or an existing target was chosen): capture the entity's **`id_column`** from the `read_entity` result (default `id`, but customizable — it drives the reserved-name rules and the script's payload guard; never assume the literal `id`), then diff the approved mapping against the live fields into the four buckets of schema-mapping.md section 9 (matched / missing live / mismatched / extra live), classify every needed change as **possible** or **impossible**, and render the classified change report. Never target the `id_column` field, live fields with `input_type` `readonly` / `disabled`, nor `_label` / `<fk>_label`.

**Compare-only mode ends here**: the classified report is the deliverable, zero writes (`render-plan.ts` printing `open questions: 0` before the report).

### Stage 4 — Decide and create

The "Decision" column below is the ledger for this stage: at the start of Stage 4, write every row that applies into `questions` in one edit (convention 7 templates: missing fields, mismatched fields, required-but-absent fields, module pick), ask them in batches of up to four, record each answer in `mapping.json` (dispositions, coercions, constants) in the same edit that sets its `answer`, and only when `render-plan.ts` prints `open questions: 0` move on to the pre-write gate and the writes. Rows marked "confirmation gate only" ask nothing here.

| Live state | Default plan | Decision |
|---|---|---|
| Entity exists, everything matched | reuse as-is, import only | confirmation gate only |
| Entity exists, missing fields | add them via `create_field` | ask: add fields / drop those columns / report only / abort |
| Entity exists, mismatched fields | per the possible-vs-impossible classification | ask per report: `update_field` (only when classified possible) / coerce-in-script into the live format / drop / report only (4 options at most; "stop" is written into the free-text slot and aborts) |
| Entity exists, extra live **required** fields not in the CSV | blocker | ask: constant value for all rows / make the field optional / abort |
| Entity absent, target module known | create the entity there | confirmation gate only |
| Entity absent, no module | create the module first | ask: at most 3 existing modules from `read_module '{}'` (closest names to the table or file) / create a new one (2 to 4 options; another module is written into the free-text slot; zero existing modules: no question, create it) |

**When the import creates an entity**, first find its icon, in one call with the module's when the module is new too. Take the first hit that fits; when none fits, a module uses `box` and the entity's `icon_name` is `"none"`. Then check the entity's icon, when one fits. Neither command writes anything:

```bash
echo '{"<Module Name>":["<query>","<query>"],"<Plural Label>":["<query>","<query>"]}' | bun "<skill-folder>/../use-semantius/references/lucide-icon-finder.ts" --batch -
bun "<skill-folder>/../use-semantius/references/lucide-icon-checker.ts" <entity-icon-name>
```

**When the import needs a new module**, preview it. This writes nothing, and the description is at most 60 characters:

```bash
bun "<skill-folder>/../use-semantius/references/module-rbac-setup.ts" --name "<Module Name>" --slug <module-slug> --description "<at most 60 characters>" --icon <icon-name> --dry-run
```

**One pre-write confirmation gate** (`AskUserQuestion`, never a y/n asked in chat text; a standalone question, outside the ledger): render the complete numbered plan — module ops, entity, each field, planned alterations, then the import (rows and batches) — and get one approval before the first write. Precondition: `render-plan.ts` prints `open questions: 0` (every Stage 2-4 decision recorded); an open one means back to the ledger, not to the gate. Run the helpers in an earlier step; the gate's `AskUserQuestion` is the only tool call of its response. Every number, module and field line in the plan comes from the helpers, not from prose arithmetic: `bun run <run-folder>/render-plan.ts` for the mapping table and counts, `bun run <run-folder>/create-fields.ts --dry-run` for the exact `create_field` payloads, and the `--dry-run` above for a new module's icon, color, permissions, hierarchy and roles. The per-topic decisions above happen during analysis; the gate is a single yes. When the rows of the file exist to get someone to act (`../use-semantius/SKILL.md` → "What someone must act on is a task"), the plan says so beside the new table: the import cannot load into the platform's tasks, so these records become a table of their own and appear in nobody's task list. The yes to the gate is the user's choice of that table.

Creation order, **only after the gate is approved** (mechanics in data-modeling.md, `read_*` before every `create_*` so a re-run never double-creates):

1. Module (when needed), with the command the gate previewed, without `--dry-run`. It is the same command an explicit build runs and it creates the permissions, hierarchy, roles, grants and default roles too; never create any of these with `create_*` calls. Take `module_id` from the first line of its output. On a non-zero exit, do what the last line it prints says; exit 1 means stop and tell the user, and only exit 3, a write the platform keeps refusing, can end in manual calls, after telling the user.

   ```bash
   bun "<skill-folder>/../use-semantius/references/module-rbac-setup.ts" --name "<Module Name>" --slug <module-slug> --description "<at most 60 characters>" --icon <icon-name>
   ```

2. Entity: write the JSON to `<run-folder>/entity.json` and, beside it, `<run-folder>/asks-to-act.json`, `{ "<table_name>": "<one line>" }`: what its records are when nobody is asked to act on them, or `the user chose a table of its own for the imported tasks` (`call-file.ts` refuses an operational entity without it). Then run `bun "<skill-folder>/../use-semantius/references/call-file.ts" create_entity <run-folder>/entity.json`, with `table_name`, symmetric `singular_label` / `plural_label`, description, `icon_name` (the icon found above, or `"none"` when none fits: `call-file.ts` refuses an entity without one, and leaves `"none"` out of what it sends), **`label_column`** (the platform auto-creates that field and the computed `label` field), `module_id`, and the `entity_type`, `view_permission` and `edit_permission` that `use-semantius` gives the entity (`data-modeling.md` → "Classifying an entity", `rbac.md` → "Choosing an entity's permissions"); classify without asking and state the class in the summary.
3. Fields: run `bun run <run-folder>/create-fields.ts` from `<cwd>` (by path, never after a `cd`; the runner spawns `semantius call` and the CLI must keep reading the session's `.env`) — it creates every `disposition: "create"` column from `mapping.json` in **one bulk `create_field` call** (`data` is an array of all the field objects; up to 100 per call, so a wide file is at most a few calls; items may differ in keys — `enum_values` here, `precision` there — the typed tool handles that) in the mapping's column order and without `field_order` (the platform appends new fields in array order, so the CSV order is the display order; `field_order` goes on a column only when the user asks for a specific position, never as a default, since a hand-picked value can tie with the label field at 20), skips field names that already exist live (read-before-create, so a re-run never double-creates), **retries transient failures** (exit 3: up to 3 retries per call with 1s/3s/9s backoff, re-reading the live fields before each retry so rows that landed are never resent), and **fails fast and loud on real errors** (exit 4 validation / exit 5 auth, never retried): a bulk call is one transaction, so a failed call landed nothing — every field of it is reported `failed` with the platform's first stderr line, later calls are `not-run`, non-zero exit; on success it re-reads the live fields and asserts every requested name is present. Never hand-roll a shell loop for field creation — ad-hoc loops swallow errors, and one call per field is against the platform's batching rule anyway. The label column (`disposition: "label"`) and skipped columns are never created. When the label field deserves another title than the platform's default, it goes in the entity payload as `label_column_label`, so no `update_field` follows (importer-essentials.md).
4. When this run created a module: `bun "<skill-folder>/../use-semantius/references/module-rbac-setup.ts" --slug <module-slug>` must end `Nothing created or changed.` If it filled anything, it is repaired now; name it in the final report.

**Insert-only.** The import never modifies existing rows, and updating existing records from a re-import is never offered, planned or reported. With a unique key set (`natural_key` in `mapping.json`, `unique_value: true` on that field), rows whose key value already exists are skipped; without one, every run inserts every row. On an existing target entity whose chosen key field is not unique live, say so plainly and offer making it unique via the possible-change classification (`update_field` with `unique_value: true`, which fails loudly when live duplicates exist) or import without a unique key.

**Schema-only mode ends here** after the catalog writes, reporting what was created plus the deep link.

Payload hygiene: any payload carrying free text from the CSV or the user (descriptions, titles, enum values) goes through a Bun script or stdin pipe, never inline shell-quoted JSON.

### Stage 5 — Run the import

The workspace, mapping, and dependencies already exist from Stage 2. Per **[`references/import-script-template.md`](references/import-script-template.md)**:

1. `import.ts` already sits in the run folder — the Stage 2 setup block copied `references/import.template.ts` to that final name, **byte-for-byte, never retyped or edited per run** (no placeholders; it reads all run configuration from `./mapping.json` at startup). If it is missing, re-run that one copy line; never re-author the file.
2. `bun run <run-folder>/import.ts <absolute-csv-path>`, issued from `<cwd>` (the script spawns `semantius call` per batch; run from inside the run folder, it misses the session's `.env`, see Preflight): streaming parse, coercion per mapping, uniform-key batches via stdin-piped `postgrestRequest`, exit-code-aware retries, `failed-batches.json` capture, unique-key dedupe (rows already present are skipped; existing rows are never modified), built-in count verify.

### Stage 6 — Verify and report

The script already count-verifies and emits `import-summary.json`. The skill then:

1. Checks `parsed` against the introspection's `record_count` (full-scan runs): a mismatch is a parsing defect to surface (delimiter trouble, embedded newlines), not noise.
2. Spot-reads 2–3 imported rows (`postgrestRequest` GET with `select=<id_column>,<label_column>,<a few mapped fields>`) and eyeballs the coercions: booleans are `true`/`false`, dates are dates, enums carry expected values, the **label column field** carries the expected values. **Never `select=label`**: the computed `label` field is a read-time projection, not a PostgREST column — that probe fails with `42703` (verified live).
3. Renders the final report: parsed / inserted / skipped / failed, the count-verify verdict, the path to `failed-batches.json` when failures exist (with the first error quoted verbatim), and what was created in the catalog.
4. Closes with a clickable deep link to the entity list: `[Open <Plural Label> in Semantius →](<ui_baseurl>/<module_slug>)` — read `ui_baseurl` as a discrete field from `getCurrentUser`, never derive it from `api_baseurl`.

**Probe errors are findings.** A verification probe that returns an error — any non-zero exit or error body — goes into the final report verbatim, with that check marked **failed** or **not verified**. It is never reasoned away, and no prose may claim a check passed whose probe errored: a check either ran and passed, or its error is quoted. ("The probe failed but it's probably fine" is exactly the failure this rule exists to prevent.)

A failed batch is loud: the run is reported as incomplete with the re-run instruction (fix the cause and re-run; with a unique key set, rows that already landed are skipped, otherwise a re-run duplicates them). Never render a success-shaped summary over a partial import.

---

## Download as CSV

For a spreadsheet copy of a table; a CSV is not re-importable with its ids, references and schema. Anything that must be restored or moved to another host is a JSON transfer file from `utils/export_entities` (the `semantius-transfer` skill). PostgREST serves CSV directly. `postgrestRequest` has no header override, so for a CSV download use the raw endpoint with the CLI's token, or simply deliver JSON-to-CSV via a few lines of Bun:

```bash
semantius call crud postgrestRequest '{"method":"GET","path":"/products?select=product_code,list_price&order=product_code"}' \
  | bun -e 'const r=await new Response(Bun.stdin.stream()).json();const k=Object.keys(r[0]??{});console.log([k.join(","),...r.map(o=>k.map(c=>JSON.stringify(o[c]??"")).join(","))].join("\n"))' > products.csv
```

Filters, column selection, and pagination follow the normal PostgREST syntax from crud-tools.md.

## This skill never

- deletes anything in the catalog (`delete_entity`, `delete_field`, `delete_module`, ...) — cleanup of test or mistaken imports is the user's explicit call;
- models multi-entity systems, junction tables, or RBAC beyond what `module-rbac-setup.ts` creates;
- writes sample or probe records outside the import itself;
- edits files it did not create this run (the CSV stays untouched);
- imports into `users` or other platform built-ins.
