# semantius-transfer — changelog

This file is NOT loaded into Claude's context when the skill triggers.

Entries below are newest first.

---

## Attachments in attach words, junctions in a table list, and what a backup cannot bring back

2026-12-07. Asked for by Martin Amm, with the platform changes of Semantius core 0.5.0. The skill calls the records on a record "attached" records, in the words Martin Amm decided for the platform's `<entity>_links`. A table list carries the junction of every multi-reference of its entities, whose values are that junction's records. A backup also cannot bring back API keys and audit logs. The file format is unchanged; `version` stays `3.1`.

## The gate says the target records the importing user

2026-11-29. Asked for by Martin Amm, with the platform change that use-semantius follows from the same day: every entity has the audit fields `created_by` and `updated_by`, references to `users` that the database records. The transfer tools never write the audit fields, so they are not matched by `external_id` like other references to users. Stage 3's gate says that the target records the importing user as the creator of each new record and the last editor of each record it writes. The file format is unchanged; `version` stays `3.1`.

## A record's references to roles and modules travel by name

2026-11-28. Asked for by Martin Amm: the CLI's transfer tools write a record's reference to a role as `{"slug": …}` and to a module as `{"module_name": …}`, as they write one to a user as `{"external_id": …}`, and the import matches each on the target. Stage 3's gate says so, and the failure table gains a row for an unknown role `slug` (with where a role can come from: its module's file, or created on the target) and one for an unknown `module_name`. The file format is unchanged; `version` stays `3.1`.

## A missing `fix_id_sequence` is named without a database version

2026-11-21. Asked for by Martin Amm: a skill describes current behavior only. The failure table's `PGRST202` row says the target database lacks the `fix_id_sequence` RPC instead of naming the version that lacked it.

## The shared preflight runs in full, and hosts are settled in Stage 1

2026-11-11. Asked for by Martin Amm. The Preflight section runs `use-semantius/references/preflight.md` in full: its one question-format step, which now includes dot and similarly limited tools, and checks 1 to 3. So the skill stays in the repo root, installs the CLI or finds it when it is not on PATH yet, and probes and signs in to the host this machine is set to. The skill's own preflight check is only that `semantius tools utils` lists `export_module`. Resolving the source and target, `whoami` and the `login --host` sign-in for every named host, and the check that a transfer names two different hosts move to the new "Stage 1 — Settle hosts and scope", which the workflow table and the failure table name. The file format is unchanged; `version` stays `3.1`.

## The skill no longer names the skill that produces a spec

2026-11-06. Asked for by Martin Amm: a markdown spec can be produced in more than one way, so the description and the "never" list say only that this skill does not produce one, without naming a skill. The file format is unchanged; `version` stays `3.1`.

## Tool schemas are read with `semantius tools`

2026-11-06. Asked for by Martin Amm: the skill reads a tool's parameters with `semantius tools <server> [<tool>]`, which prints the description and compact input schema without the server instructions, and no longer uses `semantius info`. The file format is unchanged; `version` stays `3.1`. The setup check (`semantius tools utils` lists `export_module`) uses the new command.

## Shared preflight and question files live in use-semantius

2026-11-04. Asked for by Martin Amm: the pipeline skills consume shared files from `use-semantius` and no longer provide them to the generic skills, so a generic skill never depends on a pipeline skill. The file format is unchanged; `version` stays `3.1`. The Question format step is in `use-semantius/references/preflight.md`, and the description no longer names the pipeline skills.

## signs in to a named host on request

2026-10-04. When `semantius --host <h> whoami` exits 5 in Preflight 3, the skill no longer only tells the user to run `semantius login --host <h>`: it asks (Sign in / Stop) and, on Sign in, runs `semantius login --host <h>` in the background and relays the sign-in link, with `--login-flow device` when the user is not at the machine. It still never runs `use` (which would switch the current host) or `logout`. The Writing conventions list that question beside the Stage 3 gate. The preflight's CLI version note is gone; the skill ships with the CLI it describes.

---

## `id_refentity` is create-only

2026-09-28. The resident rules name `id_refentity` (the base of an `is_a` / `has_a` entity) alongside `id_type`: set only when the import creates the entity; an existing entity keeps its own.

---

## Initial version

2026-09-26. New skill owning the CLI's four `utils` transfer tools (`export_module`, `export_entities`, `import_module`, `import_entities`, CLI 0.8.9 or later) and the workflow around them: transfer between hosts, backup to a file, restore from a file. Before it, the requests these tools serve routed elsewhere by description: a module move to `semantius-optimizer` (a markdown spec, no records), a table clone to `semantius-admin`'s clone-and-deploy (no records, wrong host), a backup to admin's hand-rolled 5.2 dump (no restore path), a restore nowhere.

- Preflight probes every named host with `semantius --host <h> whoami` before any tool runs, because the transfer tools report an authentication failure as exit 4, not 5. Never runs `login`, `logout` or `use`.
- One confirmation gate before an import, naming the target host, the per-entity record counts, and the overwrite-by-id behavior.
- Verification re-runs the import (a converged import writes nothing) and counts records on the target.
- States that validation rules are written before records (CLI change `64bd779`), so a record that violates them fails the import, and a retry is not the fix.

Companion edits: `semantius-admin` (backup verb, routing, clone trigger), `semantius-optimizer` and `semantius-importer` (description exclusions), `use-semantius` (routing row), `/semantius:backup`.
