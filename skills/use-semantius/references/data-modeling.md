# Semantius Data Modeling Reference (Layer 1)

This is **Layer 1** of Semantius, the semantic data model that defines the schema for your application. It stores domain concepts, attributes, relationships, and access rules as structured data. When you define an entity here, Semantius automatically creates a real PostgreSQL table for it, which then becomes accessible via PostgREST (Layer 2) and the CubeJS API (Layer 3).

Unlike raw database DDL, the semantic model encodes:
- Human-readable labels and descriptions (used by auto-generated UIs)
- UI rendering hints (field order, width, icons)
- Reference relationships with configurable delete behavior
- Role-based access control (RBAC) per entity

The typed crud tools (`create_entity`, `create_field`, etc.) all operate on this layer. To work with actual business records once the schema is defined, use `postgrestRequest` (see `references/crud-tools.md`).

This file covers the schema mechanics: modules, entities, fields, relationships, and safe evolution. Two sibling references cover the rule layers: `jsonlogic.md` (`computed_fields`, `validation_rules`, extension operators, cross-entity lookups, dynamic `input_type_rule`) and `select-rule.md` (row-level read security via `select_rule`). Subtypes and extensions (`id_type: is_a` / `has_a`) have their own reference: `entity-families.md`.

## Contents

- [Mandatory Creation Order](#mandatory-creation-order)
- [Modules](#modules)
- [Entities](#entities): classes, naming, built-ins, key fields, auto-generated fields, provenance columns, key type, label, navigation order
- [Fields](#fields): in `fields.md`
- [Relationships](#relationships): choosing the format, relationship labels, `reference`, relationships to users, `parent`, junctions, relationships to other modules
- [Safe Evolution Patterns](#safe-evolution-patterns)
- [Updating and Deleting Entities](#updating-and-deleting-entities)
- [Agent Workflow Tips](#agent-workflow-tips): including full-text search
- [Runtime schema introspection](#runtime-schema-introspection-live-fk--shape-lookup)
- [Tool Priority Rule](#tool-priority-rule), [Entity Reference](#entity-reference-all-managed-tables), [Troubleshooting](#troubleshooting)

---

## Mandatory Creation Order

This section is the single source for the creation order. Other files point here; they do not restate it.

**Always follow this sequence, never skip steps:**

```
module-rbac-setup.ts (module, permissions, permission hierarchy, roles, grants, default roles) → ALL Entities (one call; one per level, bases first, with is_a / has_a; a kind of tasks, files or comments before the entities that switch it on) → update_entity (attachables_set of a reused entity that takes such a kind) → junction labels made optional (only where a multi-reference reads through a junction) → ALL Fields (one call, in the order of step 7) → update_entity (label_parent, where an entity has one)
```

**Batch every step that writes more than one record of a kind** (Golden Rule 7): every entity of the model in one `create_entity`, every field of the model in one `create_field`. `data` is an array on every `create_*`; items may have different keys; the response is an array. And **create every entity before any field**: a field's `reference_table` (another entity of the model, or the entity itself) must exist when the field is created, which the entities-first order guarantees — no second pass for cross-references or self-references. `label_parent` is written after the fields (step 8), because the platform checks that the field it names exists.

**Exception: a model with `is_a` / `has_a` entities** creates its entities in **one `create_entity` call per level, bases first**: plain entities and family roots first, then the entities based on them, and so on. A kind of `tasks`, `files` or `comments` has its base on the host already, so it goes in the first call, and the entities that switch it on in a later one (`attachments-and-files.md` → "Switching attachments on"). The fields still come only after every level exists. A based entity named before its base fails with `23503`. Full rules: `entity-families.md`.
<!-- Family variant: `entity-families.md` → "Creating a family". This block summarizes; that section governs families. -->

**Every `create_entity` and `create_field` goes through a file.** Run `mkdir -p .tmp_deploy` once, write the JSON to `.tmp_deploy/<name>.json`, then run `bun "<skill-folder>/references/call-file.ts" <tool> .tmp_deploy/<name>.json`, as the examples below do. Quotes and apostrophes in a description then cannot break the call. Before it sends, `call-file.ts` checks the payload and names every problem in one run: invalid JSON (with its line and column), a variable a shell emptied, a `has_permission` / `require_permission` name that is not a permission on the host, a `create_field` row for a field `create_entity` already made (the label column, `id`, `created_at`, `updated_at`, `created_by`, `updated_by`; `23505`) or for any field that already exists on the host (a payload sent a second time; `23505`), a key the tool does not take, with the key to write instead (`required` → `input_type: "required"`; `PGRST204`), a value outside a key's list (`width`, `format`, `input_type`, `id_type`, …), a new `table_name` that starts with `_` or is longer than 41 bytes (`90271`, `90273`), a new field whose name does not fit with its table name (`90276`; `fields.md` → "Reserved field names"), a name the platform keeps for itself ("Entity Naming Rules"; `90208`, `90209`, `90292`, `91105`, `90928`), `label_parent` on `create_entity` (`90226`), a `type_prefix` that does not fit the key type (`23514`), that does not follow the prefix rule of the key's kind ("Choosing the key type"), that two entities of the payload share, or that another entity already has (`23505`), `type_digits` on any key but `typenumber`, a `ctype` other than `assignee`, a `reference_table` on a field that is not a reference, parent or multi-reference, or such a field without one, a format of the platform's own columns (`reference-polymorph`, `jsonlogic-*`), a `markdown` field that does not state `searchable`, a filter or multi-reference field with something its missing column cannot hold (`90925`, `91104`), a file field with a default (`90294`), a field that names another one coming later in the array (step 7), an `update_field` that changes what the platform keeps fixed (`fields.md` → "Changing a field's format"; `90289`, `90290`), `attachables_set` naming an entity that is not attachable, a kind of tasks, files or comments that this same call creates, or set on an entity whose class takes none (`attachments-and-files.md`), a multi-reference whose junction's label field is still required (`90258`), a required `reference` with `reference_delete_mode: clear` (`90257`), a `parent` field with `reference_delete_mode: clear` (`90282`), a rollup over rows that readers of its entity may not see, without `include_hidden_rows` (`90269`), a rollup whose `link_field` is not a relationship field of the child that points at the rollup's own entity (`90262`), a rollup over `attached_to` the platform refuses or that would stay 0 (`rollup-fields.md` → "Attached records"), an operational entity that is no kind of `tasks` and for which `asks-to-act.json` beside the payload does not say why its records do not exist to get someone to act (`SKILL.md` → "What someone must act on is a task"), a kind of `tasks` with other permissions than it takes (`rbac.md` → "Choosing an entity's permissions"), an icon that is not a Lucide icon, a new entity without an `icon_name`, an enum entry that is a plain value or has no label, icon or color, two entries of an enum with one color, and a `"none"` color the rules do not give (`fields.md` → "Enum values and labels"), a `computed_fields` or `validation_rules` rule that reads `_label` or `<fk>_label` ("Choosing the label"), an entity whose `edit_permission` is not the write tier of its class (`rbac.md` → "Choosing an entity's permissions"), a `workflow_state` whose states the module's access record (`access.json` beside the payload) does not cover, a `parent` field whose entry in the relationship record (`relationships.json` beside the payload) is missing or has facts that make it a `reference` ("Choosing the Right Format"), and a new entity without a `name_sort`, or with one of another width, in a module whose navigation entries have one ("Navigation order"). `--check` runs the checks and sends nothing. A payload that passes is sent without its `"none"` icons and colors. A payload sent straight to `semantius call` gets none of these checks. The payload shapes are in this file, so do not run `semantius tools` for these tools.

**A payload with rules is built, not typed.** When entities carry `computed_fields`, `validation_rules` or a `select_rule`, or fields carry an `input_type_rule`, write one Bun builder script (`.tmp_deploy/build_<module_slug>.ts`). It imports `<skill-folder>/references/jsonlogic-kit.ts`, names each part of a rule as a `const` (a gate's check, a state list, a lock), composes the rules from those names, and writes the model with `writeModel(".tmp_deploy", { entities, fields, access, relationships, asksToAct, navigation })`. A model with a `workflow_state` is always written this way, because `access` is its access record: who moves a record into each state (`rbac.md` → "Restricted steps (gates)" → "The access record"). `relationships` is its relationship record: the facts that decide each relationship field's format ("Choosing the Right Format") and the rollups over it (`build-module.md` → "Decide per entity", Rollups). `asksToAct` says for each operational entity that is no kind of the platform's `tasks`, in one line, why its records do not exist to get someone to act (`SKILL.md` → "What someone must act on is a task"). `navigation` says whether the module's entities are steps of a process or a cycle, and `writeModel` sets each `name_sort` from it ("Navigation order"). Its gate rules are not in the builder: `module-rbac-setup.ts --access` writes them once the entities exist (step 9). `writeModel` checks the entities, the fields and both records together and names every problem: a `workflow_state` whose states the access record does not cover, every problem of the access record itself, a `parent` field whose entry in the relationship record is missing or has facts that make it a `reference`, a key `create_entity` or `create_field` does not take and a value outside a key's list, a field its `input_type_rule` makes required in some states with no validation rule of its entity that reads it, `readonly` on a field no `computed_fields` rule fills, a computed field that fills no field, a field `create_entity` makes on its own (the label column of an entity in the payload, `id`, `created_at`, `updated_at`, `created_by`, `updated_by`), the name, field and icon checks of `call-file.ts`, a rollup whose `link_field` is not a relationship field of the child that points at the rollup's own entity, a relationship between two entities of the model whose entry lacks a fact that decides its rollups, a count or a sum those facts call for that the model lacks, and a missing or wrong `navigation` or a `name_sort` written on an entity. Only when it finds none does it write `entities.json` (one `entities-<n>.json` per level when an entity needs another of the model first: its base, or a kind of `tasks`, `files` or `comments` it switches on), `attachables-<table>.json` for each entity of `reusedAttachables`, `labels.json` when a multi-reference reads through a junction of the model, `fields.json` in the order of step 7, `access.json`, `relationships.json` and `asks-to-act.json`. Run it, then send the files with `call-file.ts` in the order it prints. Never type a nested rule on one line, and never use Python (`cli-usage.md` → "Ad-hoc JSON and file work in Bun"). To change a rule of an entity that already exists, read its live `computed_fields` and `validation_rules` with `read_entity`, write `{table_name, data}` with the full lists using `writePayload`, and send it with `update_entity` (`jsonlogic.md` → "Example: pass both on `create_entity`"): an update replaces each whole list, and the builder does not hold the rules `module-rbac-setup.ts --access` wrote.

```typescript
import { all, any, changed, eq, hasPerm, iff, isIn, ne, old, rule, userId, v, writeModel } from "<skill-folder>/references/jsonlogic-kit.ts";

// rbac.md → "Controls on a gate": the recall of a purchase request whose approval has "notBy": ["created_by"], rule 99003
const isCreator = all(ne(old("created_by"), null), eq(old("created_by"), userId));
const backToDraft = all(changed("workflow_state"), isIn(old("workflow_state"), ["submitted", "rejected"]), eq(v("workflow_state"), "draft"));
const recall = rule("99003", "recall_purchase_request",
  "Only the person who created it, or an admin, can move a submitted or rejected purchase request back to draft.",
  iff(backToDraft, any(hasPerm("spend:admin"), isCreator), true));
writeModel(".tmp_deploy", {
  entities: [{ table_name: "purchase_requests", /* … */ validation_rules: [recall] }],
  fields: [{ table_name: "purchase_requests", field_name: "needed_by_date", /* … */ }],
  asksToAct: { purchase_requests: "what an employee wants to buy; people act on it" },
  navigation: "default",
});
```

The kit's functions and what each takes. A field is always passed by its name, never as `v(…)`: the helpers that take a field build the `v()` themselves. A wrong argument throws with the function's signature and a right call.

| Kit function | What it builds |
|---|---|
| `v(name, fallback?)` | The value of a field, or of `$old.<field>`, `$mode`, `$user_id`, `$role_ids`, `$now`, `$today`: `v("workflow_state")` |
| `old(field)` | The stored value before this write (null on an insert): `old("workflow_state")` |
| `userId`, `roleIds`, `now`, `today` | `$user_id`, `$role_ids` (the ids of the caller's roles, for `isIn`-style tests: `{"in": [<role field>, $role_ids]}`), `$now`, `$today` |
| `modeIs(mode)` | True on an `"insert"`, `"update"` or `"delete"` |
| `eq(a, b)`, `ne(a, b)`, `lt(a, b)`, `le(a, b)`, `gt(a, b)`, `ge(a, b)` | `==`, `!=`, `<`, `<=`, `>`, `>=` |
| `isIn(value, list)` | `value` is one of a literal list: `isIn(v("workflow_state"), ["approved", "closed"])` |
| `all(...parts)`, `any(...parts)`, `not(part)` | `and`, `or`, `!` |
| `iff(condition, then, otherwise)` | `if`; more condition/then pairs may come before `otherwise` |
| `cat(...parts)` | Text joined from its parts |
| `hasPerm(permission)`, `requirePerm(permission)` | `has_permission` (false for a missing permission) and `require_permission` (throws for a missing permission); a permission is `<module_slug>:<action>` |
| `changed(field)` | The write changes the field (always on an insert) |
| `changedTo(field, value)` | The move of a field into a value: `changedTo("workflow_state", "approved")` |
| `setRecord(name, table, id, body)` | Reads one row of `table` by `id` into `name` for `body` |
| `isSet(field, format)` | The field holds a value, by its format: `isSet("rejection_reason", "text")`, `isSet("sold_date", "date")`, `isSet("sale_price", "number")`, `isSet("signed_contract", "file")` (a file is stored); never for a boolean, a duration, a binary or a JSON field |
| `appliesIn(states, mode, field?)` | The `input_type_rule` of a field that applies only in some values: `mode` (`"required"`, `"default"` or `"readonly"`) there, hidden elsewhere; `field` defaults to `workflow_state`: `appliesIn(["rejected"], "required")` |
| `rule(code, name, message, jsonlogic, description?)` | A validation rule: a class-99 code, a snake_case name, the message the caller sees |
| `computed(name, jsonlogic, description?)` | A `computed_fields` entry: the field it fills and its value |
| `composedLabel(field, parts, separator?)` | The label of a record its related records name ("Choosing the label") |
| `writeModel(dir, { entities, fields, access?, relationships?, asksToAct?, reusedAttachables?, navigation })` | Checks a new model's entities, fields, access record, relationship record, `asksToAct` and navigation order together, then writes the files `call-file.ts` sends, with each `name_sort` the navigation order gives, `access.json`, `relationships.json` and `asks-to-act.json`. `asksToAct` holds, for each operational entity that is no kind of `tasks`, the line that says why its records do not exist to get someone to act. `reusedAttachables` holds, for an entity of another module that takes a kind of tasks, files or comments of this model, its whole new `attachables_set`; it is written as `attachables-<table>.json` for `update_entity`. `navigation` is required: the table names of the steps of a process or a cycle in their order, `"default"`, or `"alphabetical"` ("Navigation order") |
| `navigationEntries(entities, fields)` | The entities of a new model that the navigation lists |
| `navigationSorts(entities, fields, navigation)` | The `name_sort` each entity gets from `navigation`, and its problems; `writeModel` runs it |
| `orderFields(fields)` | The fields in the order step 7 needs; `writeModel` writes `fields.json` in it |
| `junctionLabels(entities, fields)` | The `update_field` payload that makes optional the label field of each junction of the model a multi-reference reads through; `writeModel` writes it as `labels.json` |
| `writeAccess(dir, access)` | Writes the access record of a module that already has its entities as `access.json` |
| `writePayload(path, payload)` | Writes any other payload file |
| `modelProblems(entities, fields, access?, relationships?, navigation?, asksToAct?, reusedAttachables?)` | The problems `writeModel` would refuse, without writing |

**Steps 1 to 5: create the module, its permissions, hierarchy, roles, grants and default roles with one command.** Never with `create_*` calls. Gates, the roles that take them and the roles that do part of the work come from the access record, written by the same script with `--access` once the entities exist (step 9; `rbac.md` → "Restricted steps (gates)" → "The access record"). One thing is created with `create_*` calls after this command: the view access to an entity of another module (`build-module.md`, step 5.7; `rbac.md` → "Viewing an entity of another module").

```bash
bun "<skill-folder>/references/module-rbac-setup.ts" --name "<Module Name>" --slug <module-slug> --description "<at most 60 characters>" --icon <icon-name>
```

- `--icon` comes from `lucide-icon-finder.ts`, `box` when no icon fits (see `fields.md` → "Icons are Lucide icons"). `--description` is at most 60 characters (see "Modules"). The script refuses anything else before it writes.
- Leave `--color` out unless the user named a color: the script picks a dark shade from the slug. Add `--domain <CODE>` only when the module belongs to a known business domain.
- Take `module_id` for the later steps from the first line of its output.
- It sets `access_scope` to `advanced`. A gate in the access record raises it to `gated` when `--access` runs (step 9).
- On a non-zero exit, do what the last line it prints says. Exit 1 means stop and tell the user. Only exit 3, a write the platform keeps refusing, can end in manual calls, after telling the user.
- A module that already exists: `--slug <module-slug>` alone fills what it is missing and changes nothing else.

6. **Create the entities**, one `create_entity` call whose `data` array carries every entity of the model (each with `module_id`, `entity_type`, `view_permission` and `edit_permission`; classify first, see "Classifying an entity" below). First `entity-match-checker.ts` exits 0 (`SKILL.md` → "Before any new entity: compare it with the instance"), then one `read_entity` with `table_name=in.(...)`. Icons first: every entity gets an `icon_name` from `lucide-icon-finder.ts`, or `"none"` when no icon fits; `call-file.ts` refuses an entity without one and a name that is not a Lucide icon (see `fields.md` → "Icons are Lucide icons"). An entity whose label field should have another title than the platform's default carries `label_column_label` in this call (see "Customizing the label field's title"). When the module's entities are steps of a process or a cycle, every entity the navigation lists carries its `name_sort`: a build sets it with `writeModel`'s `navigation`, and an entity added to a module that exists takes its value after a read of the module's values (see "Navigation order"). Every item carries `entity_type`, `view_permission` and (except on `computed`) `edit_permission`, chosen together from the entity's class and write tier: the platform default `unclassified` is a defect, not a class. Classify without asking, state the result in the summary, and check it with the read-back in "Agent Workflow Tips" → "Verify the class and the permissions after creating entities" (`rbac.md` → "Choosing an entity's permissions" gives the tiers). An operational entity added without `writeModel` has its line in `asks-to-act.json` in the payload's folder: `{ "contracts": "what is signed with a vendor" }`. With `is_a` / `has_a` entities, one call per level instead, bases first (see the exception above), and a kind of `tasks`, `files` or `comments` in a call before the entities that switch it on. Before this call, run the pass in `fields.md` → "Fields that apply only to some enum or boolean values": its validation rules go in this call. Gate rules and their controls do not: step 9 writes them, and sets the class of an entity with a gate. Each entity carries its label column, with the rule that fills a composed label ("Choosing the label"), in this call; an entity that takes `typeid`, `typenumber` or `is_a` also carries its `id_type` and `type_prefix` ("Choosing the key type"). An entity that gets the platform's tasks, files or comments, or a kind of one, carries each by its own name in `attachables_set` (`attachments-and-files.md` → "Which entities get tasks, files and comments"); writing it needs `admin`.
   - **Junction labels.** When a multi-reference reads through a junction (`multi-reference-and-filters.md` → "Multi-reference fields"), make that junction's label field optional before the fields: `update_field` `"<junction>.label"` with `input_type: "default"`, which `writeModel` writes as `labels.json`. A write of the multi-reference inserts junction rows with their two parent fields alone, which a required label refuses (`90258`).
7. **Add fields** in one `create_field` call whose `data` array carries every domain attribute of every entity of the model: each item names its own `table_name`. The platform checks each row when it is written, so a field comes after every field it names, in this order: plain fields and relationship fields; filter fields; references whose filter names a field of the same call (`vendors:is_approved`); multi-references, after their junction's parent fields; rollups last. A rollup ahead of its child's relationship field fails with `90262`, one ahead of its value field with `90264`, a filtered reference ahead of its filter field with `91101`, a multi-reference ahead of its junction's fields with `91103`, and nothing in the call lands. `writeModel` writes the fields in this order (`orderFields`), and `call-file.ts` refuses another. With more than about 100 fields, split the array into a few calls by entity, sent in order, with the rollups in the last one, and a filter field that reads a rollup in that call too. Never the field named in `label_column` or another auto-generated one: `create_entity` already made them, and one such row fails the whole call with `23505`, so nothing lands; `call-file.ts` refuses such a row before it sends. The FK targets all exist by now. Every enum entry carries a label, a color and an icon, the icon from the "Enum icons" table (`fields.md`) or `lucide-icon-finder.ts`, and `call-file.ts` refuses an entry without them and an icon that is not a Lucide icon (see `fields.md` → "Enum values and labels"). Each `input_type_rule` from the pass in step 6 goes in this call. Every `relationship_label` in this call has passed its test first (see "Relationship labels"). A `workflow_state` goes in only when the access record covers each of its states; `call-file.ts` refuses it otherwise.
8. **Set `label_parent`**, only on an entity whose records are identified through a parent (see `label_parent` under "Key Entity Fields") and never on a junction, with `update_entity` once its fields exist. `create_entity` cannot carry it: the field it names does not exist yet, and the write fails with `90226`. `update_entity` applies one `data` to every listed table, so each different field name is its own call:
   ```bash
   semantius call crud update_entity '{"table_name": "order_lines", "data": {"label_parent": "order_id"}}'
   ```
9. **Write the access** from the access record, once the entities and fields exist: the gates, the roles that take them, the roles that do part of the work, their fields, rules and `select_rule`s, each entity's class, and the filter fields of the lists people work (`rbac.md` → "Restricted steps (gates)" → "The access record"). Run it in every build that has an access record, also when it names no gate: it sets the class of each lifecycle, writes the lists and prints the access summary.
   ```bash
   bun "<skill-folder>/references/module-rbac-setup.ts" --slug <module-slug> --access .tmp_deploy/access.json
   ```

---

## Modules

Every entity **must** belong to a module.

A module has two name fields with distinct jobs:

- **`module_name`** is the unique, human-facing display name shown in the UI module selector and on the module landing page. Keep acronyms as acronyms (`CRM`, `ITSM`, `CMDB`), this is what users read. Matches the source model's `system_name`.
- **`module_slug`** is the lowercase, URL-safe handle. Optional in the schema (an empty value derives it from `module_name`: lowercased, every run of other characters replaced by `-`, leading and trailing `-` and `_` removed; a name with no ASCII letter or digit derives an empty slug, and a second such module collides), but always pass it explicitly (regex `^[a-z0-9][a-z0-9_-]*$`; lowercase letters, digits, `_`, and `-`, starting with a letter or digit). Used in URLs, in the permission prefix, and by other models that reference this module. Matches the source model's `system_slug` (e.g. `crm`, `itsm`, `ben-admin`). A malformed slug is rejected with `module_slug must be lowercase, start with a letter or digit, and contain only a-z, 0-9, '-' and '_'`.

**Create a module only with the script**, which checks for an existing one first (see "Mandatory Creation Order", steps 1 to 5):
```bash
bun "<skill-folder>/references/module-rbac-setup.ts" --name "CRM" --slug crm --description "Customer Relationship Management" --icon <icon-name>
```

The `description` field is a compact tagline (≤60 chars) shown beside `module_name` in the selector chip, for acronyms, the plain English expansion (`CRM` → `Customer Relationship Management`); for non-acronyms one short phrase saying what the module holds. Long-form prose belongs elsewhere, not on the module record.

Other optional fields on `modules`: `icon_name`, `domain_code`, `access_scope`, `view_permission`, `manage_permission`, `admin_permission`, `logo_color`, `home_page`, `settings`, `dashboard_config`. Three of these are top-level module classification columns (set them on `create_module` / `update_module`, not inside `settings`):

- **`icon_name`** — the module's UI icon: a Lucide icon name or an icon URL (see `fields.md` → "Icons are Lucide icons" under the Field Format Quick Reference), like an entity's `icon_name`; distinct from the module `logo_url`. The module's `logo_color` has format `color`: leave it out unless the user named a color, and `module-rbac-setup.ts` fills an empty one with a dark shade picked from the slug.
- **`domain_code`** — short uppercase business-domain code the module belongs to (`ATS`, `HCM`, `ITSM`, `CRM`). Groups related modules; many modules — and many `catalog_module_code`s — can share one `domain_code`.
- **`access_scope`**: the permission structure of the module (its access level). `enum_values`: `custom` ("Custom permission structure"), `basic` ("Two permissions: view and edit"), `advanced` ("Three permissions: view, edit and admin."), `gated` ("Three permissions: view, edit and admin and gates on `workflow_state` transitions"), `raci` ("Three permissions: view, edit and admin and enforced process gates"); default `custom`.

Permission naming convention: **always `<module_slug>:<action>`** (e.g., `crm:read`, `crm:manage`). The permission prefix is the slug, not the display name, `crm:read`, never `CRM:read`.

---

## Entities

### Creating an Entity

`.tmp_deploy/products-entity.json`:

```json
{
  "data": {
    "table_name": "products",
    "singular_label": "Product",
    "plural_label": "Products",
    "description": "A catalog product available for sale",
    "label_column": "product_name",
    "module_id": 3,
    "view_permission": "catalog:read",
    "edit_permission": "catalog:manage",
    "entity_type": "operational_record",
    "icon_name": "package",
    "audit_log": false
  }
}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_entity .tmp_deploy/products-entity.json
```

Required by the platform: `table_name` and `module_id`. Also pass `entity_type`, `view_permission` and `edit_permission` on every entity: the platform stores `unclassified` and the permission defaults (`public:read`, `admin`) when they are omitted, and the next section says how to choose all three.

### Classifying an entity

Every entity carries a **class** in `entities.entity_type`, and the class decides which permission gates its writes (its **write tier**: the permission level that gates INSERT, UPDATE and DELETE on the entity; an UPDATE or DELETE also needs the entity's `view_permission`, `rbac.md` → "Core Concepts"). Decide the class and the write tier before the `create_entity` call and send `entity_type`, `view_permission` and `edit_permission` together in the same payload. The platform default `unclassified` means nobody classified the entity; it is never a choice, and an entity left there is a defect to fix.

Classify without asking the user: say the result in the summary after the create (one line per class, each with its write tier in plain words, e.g. "catalog: only admins can add or edit"), and change it with `update_entity` when the user disagrees.

**The class follows from who writes the records in normal work.**

| `entity_type` | Who writes its records |
|---|---|
| `junction` | Nobody on its own: it holds only its relationship fields, a `parent` field to each entity it relates, and a row exists only to relate them |
| `computed` | Nobody: every field is derived |
| `catalog` | Only administrators: setup or reference values that other records point at |
| `operational_workflow` | The module's everyday users, and the entity has a **gated step**: a step that a role other than the module's Manager role takes, such as an approval |
| `operational_record` | The module's everyday users, and the entity has no gated step |
| `unclassified` | Never a choice: the platform default for an entity nobody classified |

**Choose in this order; the first match wins:**

1. **Its only fields are its relationship fields** (two, or more for an N-ary relationship) → `junction`. An entity that stores an n:m relationship and has fields or states of its own is not a junction: take the steps below.
2. **Nothing writes it**, every field is derived → `computed`.
3. **Only administrators write it** → `catalog`. The records the module exists to hold are never a `catalog`, however few: the module's everyday users add to them. Neither is the base of a family (`entity-families.md`) whose based entities those users write, because each of their writes also writes the base.
4. **It has a gated step** → `operational_workflow`. The test for a gate is in `rbac.md` → "Restricted steps (gates)".
5. **Otherwise** → `operational_record`.

The platform built-ins (`users`, `roles`, `permissions`) are already classified; never recreate them.

**Write tier and permissions.** The class gives the write tier, and `rbac.md` → "Choosing an entity's permissions" turns the tier into the entity's `view_permission` and `edit_permission`:

| `entity_type` | Write tier |
|---|---|
| `catalog` | `:admin` |
| `operational_workflow` | `:manage` |
| `operational_record` | `:manage` |
| `junction` | `:manage`; `:admin` only when every entity it relates is a `catalog` |
| `computed` | `:read` (nothing writes it; omit `edit_permission`) |

**Rules**
- Classify a junction `junction` in the `create_entity` call that creates it (its `parent` fields come later, with the other fields). The platform also treats an entity with two or more `parent` fields and no other fields as a junction whatever its class.
- `entity_type` is metadata, not a key: fix a wrong or missing class with `update_entity` (an array of `table_name`s takes the same value; the label function is rebuilt, no data is lost), then re-check the entity's `edit_permission` against the new tier.
- Never `create_field` it; it is a core column.
- The adjacent write-once column `catalog_entity_code` is set only for an entity that realizes a catalog identity; leave it empty on an entity built with this skill. `singular` is derived from `table_name` when blank, and `plural` is always set to `table_name`, so pass neither.

### Entity Naming Rules

- **`table_name` is always plural snake_case**, `products`, `orders`, `order_lines`, not `product`, `order`, `orderLine`
- **Name the concept in full.** A singular noun that explains itself; `table_name` is its plural. `sales_opportunity` → `sales_opportunities`, never an abbreviation such as `opp`.
- **Never end a `table_name` in `_ext`.** `<table_name>_ext` is the storage table of an `is_a` / `has_a` entity, so the platform reserves it (`90250`); see `entity-families.md`.
- **Never start a `table_name` with `_`, and keep it to 41 bytes.** The platform refuses a leading `_` (`90271`) and a longer name (`90273`), on create, on a rename and when `managed` is switched on. An `is_a` / `has_a` entity keeps its fields in `<table_name>_ext`, so its name has at most 39 bytes (`fields.md` → "Reserved field names"), and an attachable entity has at most 22 (`91004`), an `is_a` kind of one excepted. `call-file.ts` and `writeModel` refuse such a name before anything is sent.
- **Never take a name the platform gives its own columns and tables.** A `table_name` that starts with `is_`, `has_` or `filter_` (a filter field's prefix), or ends in `_label`, `_url` or `_get` (a computed column's suffix), is refused (`90208`); so is one that ends in `_blobs` (the stored files of an entity, `90292`) or `_links` (the attachments of an attachable entity, `23514`), and the name of an API function such as `get_schema` or `my_tasks` (`90209`).
- **Never create a `users` entity**, Semantius has a built-in `users` table. Any module that needs to reference users must use `reference_table: "users"` pointing at the existing table. Creating a competing `users` or `user` entity will conflict with the built-in table and break authentication.
- **Never create a second entity for something the instance already holds**, under any name or prefix. `table_name` identifies an entity across the whole instance, not per module. Compare first: `SKILL.md` → "Before any new entity: compare it with the instance".

### Semantius built-in entities: shapes

The platform ships with built-in tables for authentication, RBAC, and integration. **Domain models reference these by `table_name`, never recreate them.** If a domain genuinely needs an extra field on a built-in (e.g. `users.job_title`), add it via `create_field` after dedup. Never modify or rename existing built-in fields, never change their formats, never replace built-in entities. The platform refuses a change of a built-in field's `reference_delete_mode` (`90285`) or `reference_table` (`90286`), and a rename of `users`, `roles`, `permissions`, `modules` or `entities`, which built-in fields reference (`90286`). A user sees the row of a built-in in `entities` and `fields` only with its view or edit permission or `admin`: `users` with `user:read`, which every user holds, most of the others only with `admin`.

#### `users` — authenticated principals

| Field | Format | Notes |
|---|---|---|
| `id` | int64 | PK |
| `external_id` | text NOT NULL | Identifier from the auth provider (IdP) |
| `email` | email | The user's email (login identifier); default `''` |
| `display_name` | text | Human-readable name shown across the UI (use this — NOT `name`, `full_name`, `user_name`); default `''` |
| `first_name` | text | Given name, filled from the JWT `given_name` claim |
| `last_name` | text | Family name, filled from the JWT `family_name` claim |
| `is_agent` | boolean NOT NULL | TRUE for a service principal (agent) rather than a person; default FALSE |
| `is_disabled` | boolean NOT NULL | True when the account is suspended; default FALSE. A disabled user's every request is refused (`90013`), and their API keys stop working |
| `is_active`, `is_active_user`, `is_active_agent` | filter | The platform's filter fields (`multi-reference-and-filters.md` → "Filter fields"): every user that is not disabled, the people among them, and the agents among them. Query them as `?is_active=eq.true`, and name them in `select` |
| `roles_get` | multi-reference | The user's roles, read through `user_roles` (`multi-reference-and-filters.md`); a reader without `admin` reads `[]` |
| `settings` | json | Per-user preferences blob |
| `last_seen` | date-time | Last activity timestamp, which the sign-in writes. `input_type` `disabled`: a form shows it and does not submit it; the database refuses no write to it |
| `created_at` / `updated_at` | date-time | Audit fields, recorded by the database ("Auto-Generated Fields") |
| `created_by` / `updated_by` | reference → users | Audit fields: the user who created the row and the user who last changed it |

**A user who created or last changed a record that still exists cannot be deleted.** An entity's `created_by` and `updated_by` relate to `users` with delete mode `restrict`, so the delete is refused by the foreign key it names (`crud-tools.md` § "Error to action", `23001`). Disable the user instead (`is_disabled`): the records keep naming them.

**Common mistakes when extending `users`: each overlaps with what the built-in table already holds or records.**

| Don't add | Reason |
|---|---|
| `name`, `full_name`, `user_name` | Use existing `display_name`. |
| `given_name`, `family_name`, `surname`, `first_name`, `last_name` | Use existing `first_name` / `last_name`. |
| `is_agent`, `is_bot`, `is_service_account` | Use existing `is_agent`. |
| `is_active`, `active`, `enabled`, `is_enabled` | The platform's filter `is_active` reads it; `is_disabled` stores it. |
| `username`, `login` | Use existing `email`. |
| `preferences`, `config` | Use existing `settings` json. |
| `disabled_at`, `deactivated_at` | Use `is_disabled` + audit log; no separate timestamp. |

**Legitimately additive fields a domain may want:** `primary_team_id` / `department_id` / `manager_id` (FKs to domain entities), `job_title` (text), `employee_id` (text, external HRIS reference). These don't overlap with built-in fields and should be added.

#### `roles` — RBAC roles, system-managed slugs

| Field | Format | Notes |
|---|---|---|
| `id` | int64 | PK |
| `role_name` | text NOT NULL | Human-readable display name (e.g. `"CRM Manager"`) |
| `slug` | text NOT NULL UNIQUE | Stable snake_case handle (e.g. `crm_manager`); acts as a natural-key second primary key. **Regex `^[a-z0-9_]+$` — underscores only, NO hyphens.** This differs from `module_slug` (`^[a-z0-9][a-z0-9_-]*$`, which DOES allow hyphens): when you build a role slug from a hyphenated module slug, convert `-`→`_` (module `ben-admin` → role `ben_admin_manager`, never `ben-admin_manager`). A hyphen fails the regex. |
| `description` | multiline | What this role does |
| `origin` | enum NOT NULL | `system` / `model` / `model_master` / `user`. Strictly immutable after INSERT. Set by whoever creates the role; default `user`. |
| `module_id` | reference → modules | Which module owns the role; delete mode `cascade`: deleting the module deletes the role |
| `permission_names_get` | multi-reference | The permissions granted to the role, read through `role_permissions`; a reader without `admin` reads `[]` |

Every user reads `roles` (`public:read`), so a task can name its role.

> **Origin semantics.** `system` rows are platform built-ins (seeded at database init; only their `origin` and `slug` are locked). `model` and `model_master` rows are created only when a module is installed from a catalog design (a domain module and a master module respectively); an agent never sets them. `user` rows are admin-created via the UI/API. **Slug rename is permitted for `model` / `model_master` / `user`; locked for `system`.**

#### `permissions` — RBAC permissions, natural-key by name

| Field | Format | Notes |
|---|---|---|
| `permission_name` | text PK | Code in form `<module_slug>:<action>` (e.g. `crm:read`). The primary key (there is no numeric id): every other table names a permission by it, and `update_permission` / `delete_permission` are keyed by it |
| `description` | multiline | What this permission grants |
| `module_id` | reference → modules | Owning module |
| `included_permissions_get` | multi-reference | The narrower permissions this one includes, read through `permission_hierarchy` |

#### `permission_hierarchy` — RBAC inclusion graph

| Field | Format | Notes |
|---|---|---|
| `id` | text PK | Generated as `"<including>.<included>"` (e.g. `"crm:manage.crm:read"`) |
| `including_permission_name` / `included_permission_name` | both → permissions (by name) | Reads as `including_permission_name` *includes* `included_permission_name`. Holding the broader (including) permission transitively grants the narrower (included) one. |
| `origin` | enum NOT NULL | `system` / `model` / `model_master` / `user`. Strictly immutable after INSERT. |

#### `user_roles`, `role_permissions` — junctions

`user_roles` carries `user_id` / `role_id` (both numeric) plus `assigned_at` / `assigned_by`, with a text `id` of `"<user_id>.<role_id>"` (e.g. `"1001.1"`). `role_permissions` carries `role_id` (numeric) / `permission_name` plus `granted_at` / `granted_by`, with a text `id` of `"<role_id>.<permission_name>"` (e.g. `"1.user:read"`). `assigned_by` and `granted_by` have delete mode `clear`: deleting a user who assigned a role or granted a permission keeps the row and empties the field. Don't redeclare; reference via FK from your domain entities only if you need to surface RBAC state in a domain query.

#### `tasks`, `files`, `comments`, `entity_attachables` — attachments

The platform's attachable entities, which a module switches on for its own entities, and the table of which attachable entity is switched on for which entity. An `is_a` kind of one is an attachable entity of its own, with rows of its own. A module never recreates the three: `attachments-and-files.md` says when an entity gets them and how a record uses them. Each of the three, and each attachable entity a module makes, has a table `<entity>_links` the platform keeps (`tasks_links`), which names every record a record is attached to; the records of a kind are in the table of its base.

#### `webhook_receivers`, `webhook_receiver_logs` — inbound HTTP intake

Used by the integration runtime; domain models almost never touch these.

#### `modules`, `entities`, `fields`, `queues`, `queue_table_events`, `dashboards`

Platform meta-schema. **Never declare in a domain model.** The platform manages these as a side effect of `create_entity` / `create_field` / `create_module`.

A queue's `queue_name` matches `^[a-z_][a-z0-9_]*$` and has at most 47 bytes (`90505`). A queue mapping (`queue_table_events`) puts a trigger named `queue_<queue>_<event>_on_<table>` on its table: a mapping whose trigger name would pass 63 bytes is refused (`90506`), and so is a rename of the mapped table under which it would. Changing a mapping's `event_handler` or `queue_id` reinstalls its triggers, so writes to the table enqueue what the changed mapping covers.

### Key Entity Fields

| Field | Notes |
|-------|-------|
| `table_name` | **Plural** snake_case. Renaming is supported but think twice: integrations, saved queries, and external consumers reference the entity by name. What a rename changes in rules: "Safe Evolution Patterns" → High-Risk. |
| `singular_label` | Human-readable name for **one record** (e.g. `Product`). Must be grammatically symmetric with `plural_label`, if `plural_label` is "Products", this must be "Product", never "Product Name". Pass it: when blank it is derived from `singular`, with every word of the table name (`product` becomes "Product", but `crm_product` becomes "Crm Product"). Field-level titles like "Product Name" belong on the label field (the field named in `label_column`), not here (see Customizing the label field's title below). |
| `plural_label` | e.g. "Products" |
| `label_column` | Snake_case **field name** that identifies a record (e.g. `product_name`). NOT a human-readable title. Optional on `create_entity`, but set on every entity: the field people tell its records apart by, or `<singular>_name` composed from the records it relates (see "Choosing the label"); omit it for a junction table, whose `_label` the platform composes from its `parent` fields; the junction still gets a `label` field, `required` like on every entity (see "M:N Junction Tables" below). Never set it on an `is_a` / `has_a` entity: it comes from the base (on create the platform overwrites it; an update is refused with `90242`). **Always single-line text:** `create_entity` creates this field as `text`, and as a core column its format can never change afterward (`90219`), so a label column is never an `enum`, number, date, boolean or FK. When the only identifying attribute is a type or category, the label is composed from the records it relates (see "Choosing the label"). On `update_entity`, point it only at another single-line text field: that field becomes the label and the previous label field an ordinary one. A key, `created_at`, `updated_at`, another system column or a rollup field cannot become the label (`90270`). |
| `label_column_label` | Optional title of the label field, given on `create_entity`, so no `update_field` follows. Pass it only when the platform's default does not fit (see "Customizing the label field's title"). It and the label field's `title` stay in step both ways. Never set it on an `is_a` / `has_a` entity: it comes from the base (on create the platform keeps the base's; an update is refused with `90242`). |
| `module_id` | Required on `create_entity` — must be a valid (non-null) integer module id; `null` is rejected. Find with `read_module`. On `update_entity` it stays optional, but a provided value must still be a non-null integer. |
| `entity_type` | **Required on every entity you create:** `catalog`, `operational_workflow`, `operational_record`, `junction` or `computed`. The platform default `unclassified` is never a choice. See "Classifying an entity" above. Optional on `update_entity`, where a provided value must be one of the six allowed values. |
| `view_permission` | Name string (e.g. `"catalog:read"`); defaults to `public:read` when omitted, so set it deliberately. The permission must already exist |
| `edit_permission` | Name string (e.g. `"catalog:manage"`); defaults to `admin` when omitted, so set it from the entity's write tier (`rbac.md` → "Choosing an entity's permissions"), except on a `computed` entity, where you omit it. The permission must already exist. Gates INSERT, UPDATE and DELETE alike; there is no separate delete permission. On an entity without a `select_rule`, an UPDATE or DELETE also needs the `view_permission`, so the edit permission includes the view permission through the hierarchy (`<slug>:manage` includes `<slug>:read`; `rbac.md` → "Core Concepts"). To restrict one operation (e.g. only some roles may delete), add a `validation_rules` entry that tests `$mode` (see `jsonlogic.md`, *Detecting the operation*). |
| `id_type` | Optional key type, **set on create and locked afterward**: changing it is refused with `90233`, so omit it on `update_entity`. `auto_increment` (default when omitted): a 64-bit number the database assigns. `bigint`: a 64-bit number the caller supplies on every insert. `text`: a text key the caller supplies. `uuid`: a time-ordered UUIDv7 the database assigns. `typeid`: a Typed Id, a prefixed, sortable key such as `account_01h455vb4pex5vsknk084sn02q`, assigned by the database; requires `type_prefix`. `typenumber`: a Typed Number, a prefix and a number people read and type, such as `INC-125`, counted per entity; requires `type_prefix`. `is_a` / `has_a`: a subtype or an optional extension of another entity, sharing its key; requires `id_refentity` (and `type_prefix` for `is_a`); see `entity-families.md` before choosing either. `computed`: system tables only, refused for a new entity (`90234`). A key type missed at create means rebuilding the entity: take it from "Choosing the key type". |
| `type_prefix` | The key prefix: required when `id_type` is `typeid`, `typenumber` or `is_a`, empty otherwise, and **unique among entities**. A Typed Id prefix is up to 63 lowercase letters and underscores, starting and ending with a letter; a Typed Number prefix is a letter and up to 9 letters or digits, case kept (`INC` and `inc` are two prefixes). An `is_a` entity takes its root's kind of prefix (`90288`). The prefix rules of a build are in "Choosing the key type". A `typeid` or `typenumber` prefix may be changed later: new keys take the new prefix, existing keys keep theirs, and a key with a former prefix can no longer be inserted (`90237`). An `is_a` prefix never changes (`90245`), and a new `is_a` entity cannot take a prefix that records of its root still carry, such as one the root used before (`90254`). |
| `type_digits` | Only on a `typenumber` entity: the number is zero-padded to this many digits (0 to 18; `7` gives `INC-0000042`). Leave it out (0, no padding) unless the user asks for padded numbers. An `is_a` subtype uses its root's digits. A key written with other digits than the entity's is refused (`90287`). |
| `id_refentity` | Only with `id_type` `is_a` / `has_a`, and then required: the `table_name` of the base this entity is based on. `is_a` and `has_a` need a managed `typeid`, `typenumber` or `is_a` base (`90240`). Set on create only; never send it on `update_entity` (`90241`). See `entity-families.md`. |
| `attachables_set` | The attachable entities switched on for this entity's records, each by its own name: the platform's (`["tasks", "files", "comments"]`) and kinds of them (`["onboarding_tasks", "comments"]`); written in the same `create_entity` call, and later with `update_entity`. Needs `admin`. Which entity gets which: `attachments-and-files.md`. Read back as `attachables_get`. |
| `attachable`, `attach_permission`, `attach_on_target_delete` | Only for an entity whose own records attach to records of other entities, as the platform's tasks, files and comments do; a module makes one only when the user asks (`attachments-and-files.md` → "A module's own attachable entity"). An `is_a` kind of one has them from its base, `attachable` as a value of its own: never sent on create. |
| `id_column` | Leave it unset: the key field is `id`. Like `id_type`, it is fixed on create; an update that changes it fails with `90253`. |
| `managed` | Optional, default `true`. When `false`, automatic DDL for table and field changes is disabled: use it only for external or legacy tables whose DDL is managed outside the platform. Switching it from `false` back to `true` rebuilds the table's policies from the entity's current permissions and `select_rule`, its insert policy from its current `edit_permission`. |
| `order_column` | Optional. Names an integer field that stores a fixed row order (drag-and-drop). Setting it creates the column, and an insert that sends no value gets the highest value below 900000 plus 10 (10 for the first record). It names a new column: a name that a field or a system column of the entity already has is refused (`90278`). Not available on an `is_a` / `has_a` entity (`90249`). |
| `icon_name` | The icon shown for the entity in the UI: a Lucide icon name in kebab-case or an icon URL (see `fields.md` → "Icons are Lucide icons" under the Field Format Quick Reference). Every new entity gets one; when no icon fits, its `create_entity` item carries `"none"`, which `call-file.ts` removes, so the entity has no icon. |
| `name_sort` | Optional: the entity's place in its module's navigation, a text sort key of three digits (`100`, `110`, `120`, …). Leave it empty unless the module's entities are steps of a process or a cycle: without it, the navigation lists the operational entities first, then the catalogs, then the rest, each alphabetically. When one entry of a module has it, every entry has it (see "Navigation order"). |
| `edit_mode` | Optional. Controls how records open for editing: `auto` (default, system decides), `sidebar`, `modal`, or `page`. Set only when the user has a specific UX requirement. |
| `cube_mode` | Optional. OLAP cube generation: `auto` (default, include in cube) or `disabled`. Set to `disabled` to exclude the entity from cube queries. |
| `audit_log` | Optional boolean, default `false`. When `true`, every INSERT / UPDATE / DELETE on this entity is recorded by the platform. Enable on entities where change history matters (contracts, financial records, policy data); leave off for high-volume or ephemeral data where audit noise outweighs the value. |
| `label_parent` | Optional. Names the **one** FK field that is this entity's identity spine — the parent whose composed `_label` prefixes this record's `_label`. Must name a `reference`/`parent` FK; must **not** reference its own entity (`90228`), must **not** target a junction and must **not** be set on a junction or on an `is_a` / `has_a` entity (it comes from the base: overwritten on create, an update is refused with `90242`). Omit for self-identifying records (then `_label` is just the local label). Never on `create_entity`: set it with `update_entity` after the fields exist ("Mandatory Creation Order", step 8). |

### Auto-Generated Fields: NEVER Create These Manually

When `create_entity` is called, the system automatically creates:

| Field | `ctype` | Notes |
|-------|---------|-------|
| `id` | `id` | Primary key (`is_pk: true`), typed by the entity's `id_type`: format `int64` for `auto_increment` and `bigint`, `text`, `uuid`, or `string` for `typeid`, `typenumber`, `is_a` and `has_a`. An entity has exactly one `is_pk` field; a second one is refused (`90215`). **Never** create it with `create_field` |
| `<label_column>` | `label` (`computed_label` when a `computed_fields` rule writes it) | The actual named field (e.g. `product_name`), created as `text`, titled with `label_column_label` or the platform's default (see "Customizing the label field's title"). Its format is locked (`90219`); it may be renamed and its default value may be changed (the default of every other core column is locked, `90220`) |
| `created_at` | `audit` | `date-time`: when the record was created. An insert may send it, so an import keeps its source dates; an update keeps it |
| `updated_at` | `audit` | `date-time`: when the record last changed, always the database's |
| `created_by` | `audit` | `reference` to `users`, delete mode `restrict`: the user who created the record |
| `updated_by` | `audit` | `reference` to `users`, delete mode `restrict`: the user who last changed the record |
| `_label` | `_label` | **Composed label** — the record's full human-readable label, folded from its parent chain (spine → … → local `label`). Read-only, read-time; **not** in the `fields` catalog. |
| `<fk>_label` | `fk_label` | Companion of every `reference`/`parent` FK named `X` → `X_label` = the referenced row's composed `_label` (e.g. `customer_id` → `customer_id_label`). Read-only, read-time; **not** in the `fields` catalog. |

> ⚠️ Calling `create_field` for any of these will fail or create duplicates. A bulk call is one transaction: one such row and nothing in the call lands.

**The database records the audit fields.** `created_at`, `updated_at`, `created_by` and `updated_by` come last in the field order (`updated_at` 999990, `updated_by` 999994, `created_at` 999996, `created_by` 999998), with `input_type` `disabled`. The built-in `users`, `roles`, `permissions`, `modules`, `entities` and `fields` have them too.

- An insert records the caller (the signed-in user, or the user behind the API key) in `created_by` and `updated_by`. An update keeps `created_by` and `created_at` and records the caller in `updated_by`. A write that changes nothing keeps `updated_at` and `updated_by` where the table skips unchanged writes. A session without a user records `NULL`.
- They are read-only in a `POST` or `PATCH` body: a value a write sends for `created_by`, `updated_by` or `updated_at` is replaced without an error, and `created_at` is kept only when an insert sends it. Only a database session with `BYPASSRLS` keeps the values it sends. So an import records the importing user, never the source system's creator or last editor, and those source columns are not imported.
- A `computed_fields` rule cannot write one (`90297`). A `select_rule` or a validation rule reads them like any field: `{"==": [{"var": "created_by"}, {"var": "$user_id"}]}`.
- A change of only these columns writes no audit log row.
- `created_by_label` and `updated_by_label` are their composed-label companions, selected by name like every `<fk>_label`. Embedding `users` needs a hint (`crud-tools.md` § "Composed labels").
- They keep a user who wrote a record that still exists from being deleted ("`users` — authenticated principals"). On an entity with a cascading `reference` or `parent` field to `users` (`user_bookmarks.user_id`), whose records go with their user, they have no foreign key.

**`ctype` marks what kind of column a field is.** It is derived, never sent, with one exception: a client sets `assignee` on a reference to `users` or `roles` and clears it with `""` (`attachments-and-files.md`). Any other value sent on create is ignored, and changing it on update fails with `90214`.

| `ctype` | Meaning | Protected |
|---|---|---|
| empty | Ordinary field | no |
| `id` | Primary key | yes |
| `label` | Display label | yes, but it may be renamed and its default value changed |
| `computed_label` | Display label written by one of the entity's `computed_fields` rules | as `label` |
| `audit` | `created_at`, `updated_at`, `created_by` and `updated_by` | yes |
| `core` | Other system columns | yes |
| `rollup` | Value aggregated by the database from the field's `rollup` definition (see `rollup-fields.md`) | no |
| `computed` | Value written by one of the entity's `computed_fields` rules | no |
| `filter` | A filter field, computed when it is read (`multi-reference-and-filters.md`) | no |
| `attached_to` | The record reference of an attachable entity's record to its parent (`attachments-and-files.md`) | yes |
| `assignee` | A reference to `users` or `roles` that makes a record of an attachable entity "mine" for the user or role it names; set by the client | no |

A protected column cannot be deleted (`90217`) or renamed (`90218`), and its format (`90219`) and default value (`90220`) cannot change, nor a core field's `reference_delete_mode` and `reference_table` (`90285`, `90286`); the label column is the exception for renaming and for its default value. A `rollup` or `computed` field can still be deleted or moved to another format with the same column type; `get_schema` reports these two with `is_core: false`. Renaming any field is limited by the rules that name it ("Safe Evolution Patterns" → High-Risk). The platform derives these markers and never changes `input_type`: a client shows a visible `computed`, `computed_label` or `rollup` field disabled because of its `ctype`.

> ℹ️ An `is_a` / `has_a` entity gets only `id` and the four audit fields (`created_at`, `updated_at`, `created_by`, `updated_by`). Its label field, and every other field of its base, are the base's, so create only the entity's **own** fields; a name that repeats a base field fails with `90243`. See `entity-families.md`.

> ℹ️ **`_label` / `<fk>_label` are platform-owned, read-only, read-time projections.** They are absent from the `fields` catalog (`read_field` never returns them) and are **not user-creatable**. Their names are deterministic, so agents select them by the naming convention — e.g. `select=id,_label,customer_id_label` — with **no discovery call**. Never `create_field`, write, or import into them.

> ℹ️ `searchable` and `is_child` on the entity are **read-only** and computed automatically. `searchable` becomes `true` when any field has `searchable: true`; `is_child` becomes `true` when any field uses `format: "parent"`. Never set these manually.

### Platform provenance / meta columns (core-provided; stamp VALUES only, never create)

The base schema ships a set of **core provenance columns** on `entities`, `fields`, `modules`, and `roles`. They are **registered by core with `ctype = 'core'`** — there is **no `is_core` boolean**; `is_core` is *derived* (true unless `ctype` is empty, `rollup` or `computed`) and still surfaces in `get_schema()`, so anything reading `is_core` keeps working. Every column is **NOT NULL with an empty default** (`''` for text, `'{}'` for a json object, `'[]'` for a json array, `'unclassified'` for the `entity_type` enum); "absent" is the empty value, never SQL `NULL`.

| Table | Column | Type / default | Meaning |
|---|---|---|---|
| `entities` | `catalog_entity_code` | TEXT `''`, non-unique | Canonical uber-model code (the rename / dialect / silo join key). `table_name` holds the deployed name and may drift; this does not. Empty = not installed from a catalog design. |
| `fields` | `catalog_field_code` | TEXT `''`, non-unique | Stable design-time field identity (the blueprint field name, e.g. `status`); the field-rename join key, and the field-level twin of `catalog_entity_code`. `field_name` holds the deployed name and may drift; this does not. Empty = not generated from a catalog spec. |
| `entities` | `catalog_owner_module` | TEXT `''` | Owning-module slug for an `embedded_master` placeholder. Soft pointer, not an FK. |
| `entities` | `entity_type` | TEXT `'unclassified'`, CHECK ∈ 6 (`operational_workflow` / `operational_record` / `catalog` / `junction` / `computed` / `unclassified`) | Data-class axis; the write tier derives FROM it. Set it on every `create_entity` (see "Classifying an entity"). |
| `entities` | `catalog_entity_aliases` | JSONB `'[]'`, array | Append-only `{alias_code, source_domain, source_module, decided}` reuse/merge records. |
| `modules` | `catalog_module_code` | TEXT `''`, non-unique | Catalog blueprint / `system_slug` the module was provisioned from. The coarser business-domain grouping is the separate `domain_code` column (many `catalog_module_code`s can share one `domain_code`). |
| `roles` | `catalog_role_code` | TEXT `''`, non-unique | Catalog persona the role was provisioned from. |

`use-semantius` exposes no tool to look up or install a catalog blueprint. A module built here is built by hand, and its catalog codes stay empty (`''`); only a module installed from a catalog design has them. Do not search for a catalog or deploy tool, and do not invent a `catalog_*_code` value.

**Rules for every skill that writes the catalog:**

- **Never `create_field` these columns** — core provides them. Write **values only**: a catalog install stamps the catalog codes and aliases, and every `create_entity` sets `entity_type` itself.
- **Never write `ctype`** — it is privilege-locked, except `assignee` ("Auto-Generated Fields"). There is nothing to set to mark a column "core"; that is core's job.
- The scalar codes (`catalog_entity_code` / `catalog_field_code` / `catalog_module_code` / `catalog_role_code`) are **write-once**: set on create, or filled once while empty, then never changed; a later rename touches `table_name` / `field_name` / `module_slug` only. `catalog_entity_aliases` is **append-only** (never rewrite or drop prior elements).
- Test emptiness as `= ''` / `= '{}'::jsonb` / `= '[]'::jsonb` / `= 'unclassified'`, **never `IS NULL`**.

### Choosing the key type

The key is modeled, never asked. Take the first row that fits each entity:

| The entity | `id_type` | `type_prefix` |
|---|---|---|
| Its records are things people quote by number, in conversation or on paper: tickets, incidents, cases, requests, orders, invoices, purchase orders | `typenumber` (`INC-1`, `INC-2`, …) | 2 to 5 uppercase letters that abbreviate the plural: `INC` for incidents, `REQ` for requests, `PO` for purchase orders |
| The base of an `is_a` / `has_a` family whose records people quote by number | `typenumber` | as above |
| The base of any other `is_a` / `has_a` family, or an entity whose ids leave Semantius when the user asked for that, in their own words | `typeid` (`vendor_contract_01h455vb4pex5vsknk084sn02q`) | the entity's singular, leaving out any digit: `vendor_contract` for `vendor_contracts` |
| An `is_a` subtype | `is_a` | its own, by its root's rule: the singular under a Typed Id root, 2 to 5 uppercase letters under a Typed Number root (`BUG` for a kind of the platform's `tasks`, whose prefix is `TASK`) |
| A `has_a` extension | `has_a` | none: it takes its base's keys |
| Anything else | leave `id_type` out: `auto_increment`, a number the database assigns, 1, 2, 3 | none |

- **A Typed Number** is what ServiceNow shows as `INC0010001` and Jira as `PROJ-123`: a key people read and type. The platform counts it per entity (each `is_a` subtype has its own counter), so it is unique only together with its prefix. Leave `type_digits` out: numbers are not padded, as the platform's own `TASK-1` is not, unless the user asks for padded numbers (`type_digits` 7 gives `INC-0000042`).
- **A Typed Id** is opaque and unique among all entities, like a Salesforce record Id or a ServiceNow `sys_id`, so it can appear in a URL, an email or another system. A number is unique only within its entity, and the next one can be guessed.
- **The key is fixed at creation:** `id_type` is locked (`90233`), so an entity asked later to take another key type is rebuilt, with its records. When a request meets an existing entity, say so before anything is changed.
- **Checks.** `call-file.ts` and `writeModel` refuse a prefix that does not follow its rule, `type_digits` on any key but `typenumber`, and one prefix on two entities of a payload; `call-file.ts` also refuses a prefix another entity on the host already has, and reads the root of an `is_a` entity from the host when the payload does not carry it.

The prefixes in use are read with one `read_entity` (`type_prefix=in.(…)`) for the entities that take one, when the outline is compared with the instance (`build-module.md`, step 1). A prefix that is taken is settled with the user like a name clash, before anything is written.

### Choosing the label

`label_column` names the field people tell the records apart by. Every entity has one, except a junction and an `is_a` / `has_a` entity (see `label_column` under "Key Entity Fields"). A label never copies the id: a list whose names repeat its ids tells people nothing, and every `<fk>_label` that points at the record repeats them. Take the first case that fits:

1. **The record carries its own name, title or number,** one people already call it by outside this form: a product's name, a contract's title, a supplier's invoice number. That text field is the label column. A field added only so the record has something to show is not one: when people would not name the record unless the form asked them to, take case 2. When the name repeats across the records of a parent (a section titled "Introduction" in many documents), that parent is its `label_parent` ("Mandatory Creation Order", step 8).
2. **Otherwise the records it relates name it.** An enrollment is a student in a course: "Ana Silva – Calculus I". The label column is `<singular>_name` (`enrollment_name`), and a `computed_fields` rule fills it. The rule reads each related record with `set_record` and joins their label columns with " – ", in the order people say them. When the same related records can appear on several records, it adds the record's own fields that tell those apart, such as a date. The builder script makes the rule with `composedLabel` (`jsonlogic-kit.ts`; `jsonlogic.md` → "Canonical patterns", Pattern 3, shows what it returns):

   ```typescript
   const enrollmentName = composedLabel("enrollment_name", [
     { via: "student_id", table: "students", column: "student_name" },
     { via: "course_id", table: "courses", column: "course_title" },
   ]);
   ```

   A field of the record itself is a part too: `{ field: "start_date" }`, or for an enum `{ field: "enrollment_type", labels: { audit: "Audit", credit: "Credit" } }`, so the label shows the enum's words, not its stored value.

   - `set_record` reads a related record's stored columns, never its `_label` or `<fk>_label`. Name that record's label column, which is its `<singular>_name` when its own label is composed.
   - The record being written has no `_label` or `<fk>_label` either: a read adds them. A `computed_fields` or `validation_rules` rule that reads one gets null, so `writeModel` and `call-file.ts` refuse it and print the `composedLabel` call to use.
   - On an update where a relationship field is set but its record reads as `null` (the writer may not see it), the rule keeps the stored label.
   - The label is stored when the record is written: a renamed student shows in an enrollment's label after the enrollment's next write.
   - The rule already names the related records, so the entity takes no `label_parent` to any of them.
The platform titles the label field when it creates it, so a composed `<singular>_name` reads "Name" ("Customizing the label field's title"). The label is modeled, never asked.

### Customizing the label field's title

`create_entity` creates the label field (the field named in `label_column`) with its title. Without `label_column_label`, the title is the label column in words, each word capitalized, with the entity's singular or plural left out where the column starts with it:

| Entity | `label_column` | Title |
|---|---|---|
| `products` | `product_name` | Name |
| `job_openings` | `job_opening_title` | Title |
| `cars` | `license_plate` | License Plate |
| `offers` | `offer_number` | Offer Number |

A column ending in `_number`, `_no`, `_id` or `_code` keeps the entity's word, as `offer_number` does. Take the default unless another title fits better. In that case pass `label_column_label` in the same `create_entity` item (`{"table_name": "offers", "label_column": "offer_number", "label_column_label": "Offer #"}`): the field is created with that title, and no `update_field` follows.

An `is_a` / `has_a` entity takes its base's label field, title included: send it no `label_column_label`. The title can change later with `update_field` on the `<label_column>` field, and `entities.label_column_label` follows it. Keep `singular_label` the bare noun (`Car`) and the field's title on the field: a title such as `"Car License Plate"` in `singular_label` breaks plural/singular symmetry and shows up everywhere the entity's name appears.

### Navigation order

A module's navigation lists its entities that have no `parent` field (`is_child` false): a child and a junction are opened from their parent's page. An `is_a` kind of tasks, files or comments is listed like any other entity; only the platform's own `tasks`, `files` and `comments` have no entry and are opened from the record they belong to. It sorts the entries by `name_sort` followed by the plural label, compared as text. An entry with an empty `name_sort` takes a rank of its class in its place: `10` for `operational_workflow` and `operational_record`, `80` for `catalog` and `90` for any other class. Without `name_sort`, the navigation therefore lists the operational entities alphabetically, then the catalogs, then the rest. That default fits most modules: the records people work on come first, and the lists an admin sets up come after them.

- **Set `name_sort` only when the module's entities are steps of a process or a cycle:** the module's work goes through them in a fixed sequence, step by step, and the default order breaks that sequence. Requests, then the Orders placed for them, then the Deliveries received against the orders: the default lists them as Deliveries, Orders, Requests. This is common, but it is the exception: entities people keep side by side, with no step leading to the next, keep the default, and so does a sequence the default already shows in order.
- **Then every entry gets one:** the steps first, in their order, then the module's other entries in the order the default gives them (the other operational entities, then the catalogs, then the rest, each alphabetically). An empty `name_sort` beside set ones takes its class rank among their values, a place nobody chose: an operational Orders with none sorts as `10Orders`, between `100` and `110`. An entity the navigation does not list needs none.
- **Three digits, in steps of ten:** `100`, `110`, `120`, …. Text order is then number order, and an entity added later fits between two (`105`). Values of different widths sort as text, not as numbers: `100` comes before `90`.
- **Alphabetical order, only when the user asks for it:** every entry gets the same value (`100`), so the plural label decides. The default is not alphabetical across classes.
- **In a build, the builder states the decision and `writeModel` sets the values.** `writeModel` takes `navigation`, and refuses a model without it: the table names of the steps in the order of the confirmed list (`navigation: ["requests", "orders", "deliveries"]`), `"default"` when the entities are not steps of a process or a cycle, or `"alphabetical"` only when the user asked for it. It gives the steps `100`, `110`, `120`, …, then the other entries their values in the default's order, gives an entity the navigation does not list none, refuses a `name_sort` written on an entity, and prints the order it set.
- **An entity added to a module that exists:** read the module's entities first (`read_entity` with `module_id=eq.<id>` and `select` `table_name,plural_label,entity_type,name_sort,is_child`). When its entries have a `name_sort`, give the new entity a value of the same width between the entries it comes between in that order (`105` between `100` and `110`), or ten past the last when it comes last; `call-file.ts` refuses a new entity of such a module without a value or with a value of another width. It cannot see yet whether the new entity will get a `parent` field: one that will is not listed, and any value of the order does for it. When none of the entries has a `name_sort`, the new entity gets none either, unless the entries, the new one among them, are steps of a process or a cycle: then give each entry a value as above and name the order in the response. `update_entity` applies one `data` to every table it lists, so each value is its own call.

### Computed fields and validation rules (entity-level JsonLogic)

Every entity carries optional `computed_fields` / `validation_rules` JSON arrays
(default `[]`; set on `create_entity`, replaced wholesale on `update_entity`: send the full list, a partial list deletes the rest)
that derive values and enforce invariants on every write. Caller-supplied values
for a computed field are silently overwritten with the rule's result, unless the rule
returns the field itself (an approval stamp on an import: `rbac.md` → "Controls on a gate", control 5).
→ Full reference (evaluation semantics, reserved variables, platform-extension
operators, cross-entity lookups): `jsonlogic.md`.

### Row-level read access via `select_rule` (entity-level JsonLogic)

Every entity carries a `select_rule` JsonLogic object (default `{}`); when non-empty it
drives a per-row `FOR SELECT` RLS policy. **A non-empty rule REPLACES `view_permission`
for reads — a rule without a `has_permission` disjunct locks out admins.** The same
predicate is also AND-ed into the `UPDATE` / `DELETE` row filter (`edit_permission` AND
rule), so it constrains which rows can be modified, not only read. Adding, modifying,
or removing a rule is medium-risk.
→ Full reference: `select-rule.md`.

---

## Fields

Fields have their own reference, `fields.md`: naming, formats and choosing one, `width`, `input_type`, fields that apply only to some enum or boolean values, `unique_value`, `default_value` and computed defaults, enum values and labels, `cube_type`, and every field property. Read it before the first `create_field`.

---

## Relationships

### Choosing the Right Format

**What the format does in the app.** A `parent` child is a part of its parent. It has no menu entry: people see, add and change it only on its parent's page, and a role that cannot open the parent cannot reach it. A `reference` record stands on its own. It has its own menu entry and list, and it is not listed on the page of the record it points at. A rollup works over either format; when the child's `view_permission` differs from the parent's, see `rollup-fields.md` → "Hidden child rows".

**The format also sets nullability.** A `parent` column is NOT NULL in every state, whatever its delete mode. A `reference` column allows NULL; it becomes mandatory with `input_type: required` and delete mode `restrict`, and `required` with `clear` is refused (`90257`). There is no `is_nullable` flag to pass.

**A relationship is a `parent` only when all three of these hold. Otherwise it is a `reference`.** Answer them for each relationship field on its own, from how the leading products handle these records:

1. **The child never exists without its parent.** No path saves it without one, in any state: not a form, a draft, an import or an integration. It never has to outlive its parent either.
2. **The child is created as part of the work on its parent.** From how the leading products split the work, name the people who create the child and the people who work the parent. A `parent` child is created by the people working on the parent, as part of that work. A child that other people create as their own work, looking the parent up, is a `reference`.
3. **The child is reached and run only through its parent.** Nobody, whether they write it or read it, needs to reach it without opening the parent first: nobody cites it by its own number, and nobody works or reads these records in a list across parents (a queue, a board, a list of their own items). It has no life of its own either: its states only move its parent forward. A role that the access record limits to the records that name it (`"limitedTo"`, `rbac.md` → "Roles that do part of the work") works them in such a list, so the entity it is limited to is never a `parent` child: `writeModel` and `call-file.ts` refuse one that is.

**Containment is not the test.** That a record sits inside another in a product's screens settles nothing. The questions are who creates the record and where it is worked, not where it is shown.

The answers are written as facts in the relationship record, `relationships.json` beside the payloads (`build-module.md`, step 5.6, has its keys), and the format follows from them: `writeModel` and `call-file.ts` refuse a `parent` field with no entry, or with an entry whose facts make it a `reference`. When they refuse one `parent` field as a parent, they name every other `parent` field too: answer the three questions again for each of them, not only for the one refused. When you cannot tell, it is a `reference`. An order line is a `parent` of its order: it is only ever added and handled inside the order. The same line is a `reference` to its product, which exists on its own.

A junction (its only fields are its relationship fields; see "Classifying an entity") has a `parent` field to each entity it relates.

**A chain of `parent` relationships holds at most three entities:** a parent, its child, and that child's child. `writeModel` and `call-file.ts` refuse a longer chain and name every entity and `parent` field in it. Answer the three questions again for each of those fields; a junction counts like any other entity.

A child that must have its parent only from some state on is a `reference`, required from that state through an `input_type_rule` and a validation rule (`fields.md` → "Fields that apply only to some enum or boolean values").

**The entity a relationship points at is fixed.** A field never changes into or out of `reference` or `parent`, and its `reference_table` never names another entity (`90289`): to point at another entity, delete the field and create a new one. Only the filter after a colon may change (`users:is_active`; "Relationships to users" below, `multi-reference-and-filters.md` → "Reference filters"). A value read back may carry that colon: the entity is the part before it.

**Then the delete mode.** It decides what deleting the record the field points at does:

- **`cascade`** deletes the children with their parent. Use it only on a `parent` whose children have no value of their own once the parent is gone, and that everyone who may delete the parent may also delete. A cascade does not check the child's own permission or rules (a database referential action skips row-level security), so a child whose `edit_permission` differs from the parent's, or whose validation rule admits fewer people than the parent's own rules (`has_permission` / `require_permission`, see `jsonlogic.md`), takes `restrict`. Use `cascade` there only when the user accepts that deleting the parent deletes those children without that check. A `parent` child with a `workflow_state` of its own always takes `restrict`: `writeModel` and `call-file.ts` refuse any other delete mode on it.
- **`restrict`** refuses to delete the parent while a child points at it, so each child is removed first, through its own permission. Use it on every other `parent`, on every required `reference`, and on every record kept for audit or by law, whichever its format: such a record is closed or voided instead of deleted.
- **`clear`** empties the field. Use it only on an optional `reference`. Never on a `parent`: its column is NOT NULL, so every delete of the parent would fail. The platform refuses it on a `parent` field (`90282`), when the field is created and when its format or delete mode changes to that pair, and `writeModel` and `call-file.ts` refuse a payload that sends `clear` for a `parent` before anything is sent; an update that sends only `format: "parent"` is left to the platform.
- **On an `is_a` entity, never `cascade`** (`90249`): set `restrict`, or `clear` on an optional `reference`, explicitly. See `entity-families.md`.
<!-- Family variant: `entity-families.md` → "Creating a family". This rule summarizes; that section governs families. -->

### Relationship labels

Set `relationship_label` on every `reference` and `parent` field, in the same `create_field` call that creates the field. A field created without one gets `has`, and a module whose arrows all read `has` shows nothing about its relationships.

- **Voice.** The referenced entity speaks. Read the label as `<Referenced Entity> <label> <Holding Entity>`, the direction of the arrow in the module diagram: `accounts` → `opportunities` is `owns`, `users` → `projects` (the owner) is `manages`. A sentence that does not parse, or that parses but is not true, means the label is written from the wrong side.
- **Specific verbs.** `has`, `references`, `belongs to` and `relates to` add nothing; use a domain verb such as `owns`, `employs` or `supports`. A self-reference takes `is parent of` or `manages`.
- **One verb per field.** Fields from one entity to the same entity take different verbs: `tickets.reported_by_user_id` → `users` is `reported`, `tickets.assigned_user_id` → `users` is `works on`.
- **Test every label before the field write.** Write each field's sentence, `<Referenced Entity> <label> <Holding Entity>`. `<Referenced Entity>` is the record in `reference_table`, called by the part the field names, if any (`manager_id`: Manager). `<Holding Entity>` is the record in `table_name`; on a junction's `parent` field, the entity at the other end instead. Rewrite the label unless the sentence is true of that field: `places` on `order_lines.product_id` gives "Product places Order Line", which is false; `is ordered in` passes.
- **Junctions.** Read each `parent` field's label through the junction to the other end, and set `singular_label_parent` and `plural_label_parent` to the other end's name. On `product_tags`, `product_id` is `is tagged with` with `Tag` / `Tags`, so the Product page shows "Tags…" and "Add Tag"; `tag_id` is `is applied to` with `Product` / `Products`.
- **Same parent twice.** When one child has two or more `parent` fields to the same parent, give each its own pair, or the parent's page shows two identical buttons. `permission_hierarchy` does this with `Includes` and `Included in`.

### `reference`: a record that stands on its own

Use it when any of the three questions in "Choosing the Right Format" fails. The record has its own menu entry and list, and is not listed on the page of the record it points at.

An order has an optional assigned sales rep. `.tmp_deploy/orders-fields.json`:

```json
{
  "data": {
    "table_name": "orders",
    "field_name": "sales_rep_id",
    "title": "Sales Rep",
    "format": "reference",
    "reference_table": "users:is_active",
    "reference_delete_mode": "clear",
    "relationship_label": "manages",
    "width": "default",
    "input_type": "default"
  }
}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/orders-fields.json
```

### Relationships to users

A `reference` to `users` points at the platform's users. Its `reference_table` depends on who fills it in:

| The field is | `reference_table` | Examples |
|---|---|---|
| Picked by a person in the form, also when it starts with the signed-in user (`default_value` `CURRENT_USER`), which the writer can change: who opened, owns, works on, approves or is assigned to the record | `users:is_active` | `reported_by_user_id`, `owner_user_id`, `assigned_user_id`, `sales_rep_id`, `approver_user_id` |
| Filled by a rule: a stamp of who did something | `users` | `approved_by_user_id` |

`users:is_active` narrows the pick list to the users who are not disabled (the platform's filter field `is_active`), as Salesforce lookup filters and ServiceNow reference qualifiers do. It narrows the pick list only: a record that names a user who is later disabled keeps them, and every later edit of the record passes. A field a rule writes needs no list. A role that must be a person, never an agent, takes `users:is_active_user` when the user asks for it. `module-rbac-setup.ts --slug` prints a `report note` for a picked `users` reference without a filter, and the access record's person fields (`rbac.md` → "The access record") are written with `users:is_active`. Narrowing a reference to another entity (only approved vendors) takes a filter field of that entity: `multi-reference-and-filters.md` → "Reference filters".

### `parent`: a part of its parent

Use it only when all three questions in "Choosing the Right Format" hold. The child has no menu entry: people reach it from its parent's page. Its entry in `relationships.json` beside the payload comes first, with facts that make it a parent; `call-file.ts` refuses the field without one. `.tmp_deploy/relationships.json`, where the sales rep is the module's everyday person and it has no role:

```json
{
  "order_lines.order_id": { "format": "parent", "delete": "cascade", "savedWithout": false, "createdBy": ["sales_rep"], "parentWorkedBy": ["sales_rep"], "reachedBy": { "sales_rep": "parent" }, "citedByNumber": false, "label": "Order contains Order Line" }
}
```

An order line belongs to an order. `.tmp_deploy/order-lines-fields.json`:

```json
{
  "data": {
    "table_name": "order_lines",
    "field_name": "order_id",
    "title": "Order",
    "format": "parent",
    "reference_table": "orders",
    "reference_delete_mode": "cascade",
    "relationship_label": "contains",
    "width": "default",
    "input_type": "default"
  }
}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/order-lines-fields.json
```

### M:N Junction Tables

Create a junction entity and add a `parent` field to **each** entity it relates (two for a binary junction, three or more for an N-ary one):

First the junction entity, written like any other with `"entity_type": "junction"` (`products` and `tags` already exist: entities before fields). Then all its `parent` fields in **one** `create_field` call, each labeled through to the other end, each with its entry in `relationships.json` beside the payload: people reach a junction's rows only from the records it relates, so the facts of each make it a parent. `.tmp_deploy/product-tags-fields.json`:

```json
{"data": [
  {"table_name": "product_tags", "field_name": "product_id", "format": "parent", "reference_table": "products", "reference_delete_mode": "cascade", "relationship_label": "is tagged with", "singular_label_parent": "Tag", "plural_label_parent": "Tags", "width": "default", "input_type": "default"},
  {"table_name": "product_tags", "field_name": "tag_id", "format": "parent", "reference_table": "tags", "reference_delete_mode": "cascade", "relationship_label": "is applied to", "singular_label_parent": "Product", "plural_label_parent": "Products", "width": "default", "input_type": "default"}
]}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/product-tags-fields.json
```

> **Do not set `label_column` on a junction.** `label_column` is optional — `create_entity` requires only `table_name` and `module_id` — and a junction has no natural label field: the platform composes `_label` from its `parent` fields automatically. Setting `label_column` to `id` (or any auto-generated column — `created_at`, `updated_at`) makes `create_entity` fail with *column 'id' specified more than once*, because that column already exists. Omit `label_column` (as the example above does), and likewise omit `label_parent`.
>
> **The junction still has a stored label.** `create_entity` creates its `label` field as on every entity, with `input_type: "required"`, and the composed `_label` leaves it out. So while that field is `required`, an insert that sends no `label` is refused (`90258`); with the field at `default`, the insert passes and `_label` still composes from the `parent` fields.

> **A multi-select on one side.** When a pure junction (only its two `parent` fields) relates records that people pick several of on one side's form (a project picks its skills), that entity also gets a `multi-reference` field reading through the junction: `{"table_name": "projects", "field_name": "skills", "format": "multi-reference", "reference_table": "project_skills"}`. The junction stays the only store of the pairs; the field reads them as `skills_get` and writes them through `skills_set`. Before it, the junction's label field becomes optional, and the field goes after the junction's parent fields ("Mandatory Creation Order", steps 6 and 7). When and how: `multi-reference-and-filters.md` → "Multi-reference fields".

> **Junctions aren't binary-only.** `entity_type = junction` combines **all** its `parent` fields, so an N-ary relationship works the same way — e.g. `(user, role, tenant)`. Whether an entity that stores an n:m relationship is a junction is decided in "Classifying an entity" above.

### Relationships to entities of other modules

A module is installed on its own. It never needs another module installed first, and a relationship never makes another entity or module install.

- A relationship to an entity that is neither live nor created in the same build creates **no field and no constraint**.
- When both entities exist, the field is optional: `input_type: "default"` with `reference_delete_mode: "clear"`. It is required (`input_type: "required"` with `reference_delete_mode: "restrict"`) only when every record must have it once both entities exist.

A module can also hold an entity that another module owns in the catalog (an embedded master: `catalog_owner_module` names the owner). The entity lives in this module until its owner module is installed, and then moves to the owner with no data migration.

### Embedded-entity governance follows the catalog

An entity's permissions are named by the catalog, never by what is installed. A module that embeds an entity (`held_as = embedded_master`) keeps its owner's names, even when the owner module is not installed yet, and holds them through its own bundles:

- **Read and write:** `<owner>:read_<entity>` and `<owner>:write_<entity>`, named after the entity's master. The entity's `view_permission` and `edit_permission` point at them and never change.
- **Workflow gates:** `<owner>:<verb>`, named after the module that realizes the state if the catalog names one, otherwise the entity's master.
- **Overrides** (`view_all_<plural>` / `manage_all_<plural>` / `submit_<singular>` / `bypass_submit_lock`) and matching business rules: named after the entity's master.
- **Bundles** (`<unit>:read`, `<unit>:manage`, `<unit>:admin`, a role that does part of the work, a role that takes gates): named after the module that declares them. They include the rows above through `permission_hierarchy`, so the module's roles keep holding bundles. `rbac.md` § *Per-entity permissions and bundles* has the full table.
- **Boundary-crossing handoffs:** the module still emits the events the embedded entity publishes to or reacts from modules the embedding unit doesn't "play".

When the owner module is installed later and the entity moves to it, nothing is renamed. The permission rows already exist: they move to the owner and take the owner's description. Entity columns, grants and rules don't change, and the owner adds its own bundle rows. **Once the same modules are installed, every order ends with the same permission names, entity columns, hierarchy rows and grants.** A second module that embeds the same entity uses the same rows and adds only its own bundle rows.

Three cases keep other names:

- **A separate table kept on purpose** under its own name: keeps the local prefix, because a shared name would make a grant on one table open the other.
- **Entity already live with other permission names** (reused or built by hand): the live names win, and the module's bundle rows include them.
- **`access_scope: custom`:** the module keeps its hand-made permissions.

This holds for every module and every install order.

---

## Safe Evolution Patterns

### ✅ Low-Risk (do freely)
- Add new fields (a `text` or `multiline` field added to a table with many records rebuilds its search index; send `searchable: false` when people do not search by it, `fields.md` → "Choosing a text format")
- Update descriptions, labels, UI hints (`width`, `field_order`, `icon_name`, `name_sort`)
- Add `searchable: true` to fields of a table with few records (on a large table it rewrites the table: medium risk)
- Switch the platform's tasks, files or comments on for an entity (`attachments-and-files.md`)
- Create new entities in new or existing modules
- Add new permissions/roles/assignments
- Add a new `input_type_rule` to a field that is not `required` (pure UI behavior, fails open) — see `jsonlogic.md`

### ⚠️ Medium-Risk (warn user first)
- Changing `reference_delete_mode` (never to `clear` on a `parent`, `90282`; a built-in field's cannot change, `90285`)
- Adding `view_permission`/`edit_permission` to previously open entities
- Changing `enum_values` (values; a change to only labels, descriptions, colors or icons is cosmetic, since records store values)
- Adding `unique_value: true` to an existing field (fails if duplicates exist)
- Adding, modifying, or removing a `select_rule` on an entity (it replaces `view_permission` for reads: rows may suddenly disappear or reappear for current users, and a rule without a permission test shows its rows to every user who can reach the table) — see `select-rule.md`
- Adding an `input_type_rule` to a `required` field (the database stops enforcing `required` for it)
- Adding or changing a `rollup` definition or `computed_fields` (recalculates existing records with no audit row; the tables written take no other writes until the save commits) — see `rollup-fields.md`
- Modifying or removing an existing `input_type_rule` (forms suddenly show, hide, or unlock a field mid-workflow) — see `jsonlogic.md`
- Raising `precision` of a `number` field (the table is rewritten under an exclusive lock, so other work on it waits until the change commits)
- Making a field required on a table with records that lack it: every update of such a record is refused (`90258`) until the value is filled in (`fields.md` → "`default_value`")
- Adding a multi-reference to an existing junction with many records: the platform builds a unique index on its pair of columns, which blocks writes to the junction until it is built, and refuses a junction that holds duplicate pairs (`91108`)

### 🛑 High-Risk (require explicit confirmation)
- Renaming `table_name` or `field_name`: the platform carries its own references along, but text outside it (queries, code, documents) keeps the old name
  - A field that a rule names cannot be renamed (`90275`, which names the rule). The rules that count: a `computed_fields` entry (which also names the field it writes), a validation rule or the `select_rule` of the field's entity, an `input_type_rule` of one of its fields, and the same kinds of rule on an `is_a` / `has_a` entity below it. Change the rule, then rename. A rule of another entity that reads the field through `set_record` is not checked: the rename goes through and that rule reads null, so change it in the same step.
  - A table rename rewrites the entity of every `set_record` in the `computed_fields`, `validation_rules` and `select_rule` of every entity, the renamed one included. Nothing else in a rule changes, so the table name written anywhere else in a rule keeps the old name.
  - A table rename carries the entity's RACI events and process gates along. It is refused for `users`, `roles`, `permissions`, `modules` and `entities`, which built-in fields reference (`90286`); when a rollup over a relationship of the entity would get a maintenance function name that a rollup over another relationship already uses (`90281`); and when a trigger name of the table's queue mapping would pass 63 bytes (`90506`).
- Lowering `precision` of a `number` field: the stored values are rounded, and the lost digits are gone
- Deleting entities or fields, permanent data loss
- Removing permissions still in use by roles
- Changing primary key fields (`id_type` cannot change at all, `90233`; a record's key value cannot change either, `90236`)
- Pointing a `reference` or `parent` at another entity, or changing a field into or out of one: refused (`90289`); delete the field, with its values, and create a new one
- Choosing `is_a` or `has_a` (`id_refentity` and an `is_a` prefix are fixed at creation; a record's type cannot change later)
- Deleting an entity that others are based on (refused with `90248`; check `id_refentity=eq.<table_name>` first)
- Deleting an entity that fields of other entities reference (refused with `90260`; check `or=(reference_table.eq.<table_name>,reference_table.like.<table_name>:*)` first), or that RACI events name (`raci_events_entity_fkey`; `23001` on PostgreSQL 18, `23503` before). Its process gates are deleted with it
- Deleting a role that a module names as its default role or that RACI events name (`23001` on PostgreSQL 18, `23503` before)
- Always check dependencies before deletion

---

## Updating and Deleting Entities

```bash
# Update entity metadata (safe — low risk)
semantius call crud update_entity '{
  "table_name": "products",
  "data": {
    "description": "Updated description",
    "view_permission": "catalog:read"
  }
}'

# Update a field (only changed attributes needed)
semantius call crud update_field '{
  "id": "<field-id>",
  "data": {
    "title": "New Title",
    "searchable": true
  }
}'

# Delete field — requires explicit user confirmation first
semantius call crud delete_field '{"id": "<field-id>"}'

# Delete entity — check all dependencies first!
# 1. Check for fields referencing this entity (a reference_table may carry a filter after a colon)
semantius call crud read_field '{"filters": "or=(reference_table.eq.<table_name>,reference_table.like.<table_name>:*)"}'
# 2. Check for entities based on this one (is_a / has_a); a base with dependents is refused (90248)
semantius call crud read_entity '{"filters": "id_refentity=eq.<table_name>", "select": "table_name,id_type"}'
# 3. Only proceed if no references or dependents were found and user has confirmed
semantius call crud delete_entity '{"table_name": "<table_name>"}'
```

An entity cannot be deleted while a field of another entity references it (`90260`), whatever that field's `reference_delete_mode`: the mode governs deleting records, not the entity. Delete those fields first: a field never points at another entity (`90289`). A field that a reference filters by cannot be deleted while that reference names it (`91102`), nor one a filter field reads (`90925`): change the reference or the filter first. Deleting a file field deletes the files it holds. It is also refused while a rollup of another entity aggregates over it (`90266`), and while RACI events name it (`raci_events_entity_fkey`: `23001` on PostgreSQL 18, `23503` before; an admin reads them with `postgrestRequest` at `/raci_events?entity=eq.<table_name>`). Its process gates are deleted with it. An `is_a` / `has_a` entity, or the base of one, cannot be deleted while it has records (`90247`): delete the records through the entity first. See `entity-families.md`.

`delete_module` removes the module with all its entities, fields, records, permissions and roles (its default roles among them) in one request, so do not delete its entities first; confirm with the user and back up with `export_module` first. It is refused with `90260` while a field of another module references one of its entities, and with `90266` while a rollup of another module aggregates over one; references between its own entities do not count. Two modules that reference each other need one such field removed first. While an `is_a` / `has_a` entity in the module has records it is refused with `90247`; entities of the same module that are based on each other do not block it. The module's RACI processes are not deleted: their `module_id` is emptied, while the module's entities and roles take their process gates and RACI assignments with them. Such a process still counts as a `processes` row where `rbac.md` → "A gate in a `raci` module" reads the mode.

---

## Agent Workflow Tips

1. **Always read before writing**, Before any `create_*`, call `read_*` to check for existing records. E.g., always call `read_entity` filtering by `table_name` before `create_entity`, and compare a new entity with the whole instance first (`SKILL.md` → "Before any new entity: compare it with the instance"). For a bulk create, one `read_*` with an `in.(...)` filter covers all items.
2. **Resolve prerequisites in order**, as given in "Mandatory Creation Order".
3. **Batch related writes**, Put all fields of one entity, all entities of one model (one call per level when it has `is_a` / `has_a` entities), or all `role_permission` rows of one role into a single `create_*` call with an array in `data`; use an id array for `update_*` / `delete_*` across several records. Fewer calls, one transaction. N single-record calls where one array call would do is a mistake.
4. **Be conversational**, Explain what you're creating and why, especially for module/permission scaffolding the user may not have explicitly requested.
5. **Validate semantic correctness**, Does the model make sense for the user's domain?
6. **Ask for clarification when needed**, If a user says "add contacts", confirm what fields they need before creating anything. In a request to build a whole module, model fields, lifecycle states and classes from the user's description and the leading products of the domain instead of asking about them. Ask the questions `build-module.md` names, plus any other that only the user can answer and where a wrong guess is costly to undo, such as a choice locked at creation (`is_a` / `has_a`, `entity-families.md`) or a concept the instance may already hold. The key type is locked at creation too, but it and the label are modeled, never asked ("Choosing the key type", "Choosing the label").
7. **Warn before risky changes**, Alert the user to medium/high-risk changes and wait for confirmation before executing.
8. **Suggest next steps**, After creating an entity, suggest related entities, missing fields, or useful roles.
9. **Provide link to UI**, After creating or updating entities/fields, provide: `{ui_baseurl}/{module_slug}/{table_name}` (get `ui_baseurl` from `getCurrentUser` — never hardcode the org host; URL paths use the lowercase `module_slug`, never the display `module_name`). For a specific record, append the id: `{ui_baseurl}/{module_slug}/{table_name}/{id}`. A build's final response and a review's close-out give only the module's link (`build-module.md` → "Final response", `review-module.md`).
10. **Verify the class and the permissions after creating entities**, one `read_entity '{"filters": "table_name=in.(...)", "select": "table_name,entity_type,view_permission,edit_permission,computed_fields,validation_rules,select_rule"}'`. `unclassified` is a defect: classify it with `update_entity` (an array of `table_name`s takes the same value) and re-check its `edit_permission` against the write tier before reporting the module as done. Run the same read on an existing module you work on, and classify what is missing. A build reads the same values from the `report` lines of its one `module-rbac-setup.ts --slug` run instead (`build-module.md` → "Verify, then stop").

Use `wfts(simple)` on the `search_vector` column when the entity is searchable:

```bash
# Check if entity is searchable
semantius call crud read_entity '{"filters": "table_name=eq.contacts"}'
# Look for searchable: true in response

# Full-text search
semantius call crud postgrestRequest '{
  "method": "GET",
  "path": "/contacts?search_vector=wfts(simple).Monica"
}'
```

> Always use `wfts(simple)`, the `simple` text search configuration is language-agnostic and required for multilingual content. Never use bare `wfts` or `fts`. Only fall back to field-specific filters (`ilike`, `eq`) when the user specifies a particular column or when the table is not searchable.

> For an `is_a` / `has_a` entity, `search_vector` covers the searchable fields of its base as well as its own. That search cannot use an index, so on large tables add a narrowing filter.

---

## Runtime schema introspection (live FK / shape lookup)

`read_entity` and `read_field` are not just schema-setup tools. They are the live source of truth for the current shape of any entity, and they are cheap to call mid-flight from a business CRUD recipe. They return an entity's rows only to a holder of its `view_permission`, its `edit_permission` or `admin`, on every level of an `is_a` / `has_a` entity: a user whom a `select_rule` admits to records without either permission reads the records and sees no row of the entity in either table, and an empty answer is the same for an entity that does not exist and for one the user may not see. `get_schema` answers both with `42P01` `Table "<name>" not found in entities`, and describes a reference to an entity the user may not see without its `reference_table_*` keys.

What `get_schema` (`POST /rpc/get_schema` with `p_table_name`) reports beyond the fields' rows: a property's `reference_table` as stored, so it may be `<table>:<field>` (split at the colon: the table is the part before it); a multi-reference under its read name `<field>_get` as `type: array`, with its `junction` and `reference_table_name` (the table its pick list reads); a filter field as `type: boolean` with `writable: false` and its `filter`; `attachables` on every entity (the attachable entities switched on for it, `[]` when none), and `attachable` and `attach_targets` on an attachable entity. The columns a read adds (`_label`, `<fk>_label`, `attached_to_label`, `<f>_url`) and the write column `<field>_set` are not among its properties. Two distinct use cases:

1. **Schema setup** (covered above). Before `create_entity` / `create_field`, check the entity or field doesn't already exist; before `delete_entity`, check what references it.

2. **Runtime drift recovery**. A baked recipe in a domain skill (e.g. one generated by `semantius-skill-maker`) assumes a particular FK shape, junction uniqueness, or audit-log flag. The live schema can drift. When a recipe gets a `409 Conflict`, `422 Unprocessable Entity`, or any write failure it didn't predict, **query the live shape** before deciding how to recover:

```bash
# Which relationship fields does the entity have right now?
semantius call crud read_field '{"filters": "table_name=eq.<table_name>&reference_table=neq.&select=field_name,format,reference_table,reference_delete_mode"}'
# (a reference_table of <table>:<field> points at <table>; a multi-reference's names its junction)

# What does this specific field reference today?
semantius call crud read_field '{"filters": "table_name=eq.<table_name>&field_name=eq.<field_name>"}'

# Is this entity audit-logged today?
semantius call crud read_entity '{"filters": "table_name=eq.<table_name>&select=table_name,audit_log"}'
# Look for audit_log: true in response
```

**A based entity's fields span its family.** `read_field` lists only the fields an entity owns; an `is_a` / `has_a` entity's record also carries every field of its base. To see the whole shape, walk `id_refentity` up with `read_entity` (until it is null), then read every level in one call:

```bash
semantius call crud read_entity '{"filters": "table_name=eq.emails", "select": "table_name,id_type,id_refentity"}'
semantius call crud read_field '{"filters": "table_name=in.(emails,activities)"}'
```

> **Combine multiple filter conditions with `&`, never a comma.** `entity=eq.<id>&name=eq.<f>` ANDs two columns (PostgREST query-string syntax). A comma is only a value-list separator *inside* `in.(...)` / `or=(...)`; a top-level `col1=eq.a,col2=eq.b` does **not** mean AND — it silently matches nothing, which reads as "not found" and then triggers a duplicate create on the next write.

If the live shape contradicts the recipe's assumption, abort the recipe with a clear message naming the drift, do not silently "fix it up" with extra writes. Recommend the user regenerate the affected domain skill via `semantius-skill-maker`.

This separation matters because the two contexts have different defaults: schema-setup reads precede a *write to the model*; runtime introspection precedes a *recovery decision* about a stuck business write. Same tools, different guardrails.

---

## Tool Priority Rule

**Always use typed CRUD tools** (`create_*`, `read_*`, `update_*`, `delete_*`) for standard operations — including bulk ones: `create_*` takes an array in `data`, `update_*` / `delete_*` take an array in `id` (`table_name` for entities).

Only use `postgrestRequest` or `sqlToRest` for:
- Complex multi-filter or aggregation queries not expressible through typed tools
- A bulk mutation that must be selected by an arbitrary **filter** (not by a list of ids), e.g. `PATCH /fields?table_name=eq.products&format=eq.string`
- An update where each row needs **different** values in one request (typed `update_*` applies the same `data` to every id)
- Business-record rows in your own entity tables (Layer 2), where the array-body POST is the bulk form

---

## Entity Reference: All Managed Tables

| Table | Purpose | Key Relationships |
|-------|---------|-------------------|
| `entities` | Domain concept definition | Parent of fields; references module; uses permissions |
| `fields` | Entity attributes/columns | Belongs to entity; may reference other entities |
| `modules` | Domain grouping | Referenced by entities, roles, permissions |
| `permissions` | Atomic capabilities | Used by entities; granted to roles; can inherit |
| `permission_hierarchy` | Permission inheritance | Relates including/included permissions (broader includes narrower) |
| `roles` | Permission bundles | Granted permissions; assigned to users |
| `role_permissions` | Role ↔ Permission M:N | Junction with audit fields |
| `users` | Actor identities | Assigned roles via `user_roles` |
| `user_roles` | User ↔ Role M:N | Junction with audit fields |
| `entity_attachables` | Which attachable entity is switched on for which entity | Written through `attachables_set` on the entity |
| `tasks`, `files`, `comments` | The platform's attachable entities | Attached to records of the entities that switch them on (`attachments-and-files.md`) |
| `<entity>_links` | The records an attachable record is attached to | Kept by the platform for each attachable entity; never created or exported by name |
| `webhook_receivers` | Integration endpoints for external systems | Scoped to a target table |
| `webhook_receiver_logs` | Audit log of webhook calls | Belongs to a receiver |

---

## Troubleshooting

### "Permission denied" errors
```bash
# 1. Get current user and their effective permissions
semantius call crud getCurrentUser '{}'

# 2. Check entity's required permissions
semantius call crud read_entity '{"filters": "table_name=eq.<table>"}'

# 3. Trace: user → user_roles → role_permissions → permission_hierarchy, and user → user_permissions (direct grants)
```

An update or delete that answers `[]` with no error is the same problem: without a `select_rule` it needs the `view_permission` as well as the `edit_permission` (`rbac.md` → "Diagnosing Access Issues"). Run step 2 as an admin: a user sees an entity's row only with its view or edit permission or `admin`.

### Fields not displaying correctly
- Check `label_column` is set and matches a real field with `ctype` `label` (`computed_label` when a rule writes it)
- Check `field_order` for display sequence
- Check `input_type` is appropriate
- Ensure `width: "default"` unless a specific override is needed
