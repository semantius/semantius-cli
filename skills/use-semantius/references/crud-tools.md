# Semantius CRUD Tool Reference

The `crud` server covers two distinct purposes. Understanding which you need determines which tools to use:

## Contents

- [Quick reference](#quick-reference): required fields, keys, order, naming rules, [Error to action](#error-to-action), [Wrong and right](#wrong-and-right)
- [Utility Tools](#utility-tools): `getCurrentUser`, `postgrestRequest`, [Columns a read adds, and the RPCs](#columns-a-read-adds-and-the-rpcs), `sqlToRest`, `refresh_schema_cache`, `sendEmail`, API keys
- [PostgREST Filter Operators](#postgrest-filter-operators), [Common Read Parameters](#common-read-parameters-all-read_-typed-tools)
- [Bulk operations](#bulk-operations-all-typed-create_--update_--delete_-tools)
- [Composed labels](#composed-labels-_label-and-fk_label-read-only-select-by-name), [Reading the audit logs](#reading-the-audit-logs), [Tool parameters](#tool-parameters)

## Layer 1: Schema Management Tools (typed tools)

The typed tools (`create_entity`, `read_field`, `update_role`, etc.) manage Semantius's **semantic data model**, the schema definitions stored in Semantius's own system tables (`entities`, `fields`, `modules`, `permissions`, `roles`, `users`, `webhook_receivers`, etc.). Every `create_*` accepts `data` as one object **or a non-empty array of objects**, and every `update_*` / `delete_*` accepts its key (`id`, or `table_name` for entities) as one value **or an array** — see "Bulk operations" below.

Use these when: defining new entities, adding fields, configuring RBAC, managing modules.

## Layer 2: Business Record Operations (postgrestRequest)

Every entity you define in Layer 1 becomes a real **PostgreSQL table** accessible via a PostgREST API. `postgrestRequest` gives you full SQL-style CRUD on those tables using HTTP + PostgREST filter syntax.

Use this when: inserting, reading, updating, or deleting actual business data records (e.g. your `/products`, `/orders`, `/contacts` tables).

```
Layer 1 typed tools  →  managing the schema itself
postgrestRequest     →  reading and writing business records in any table
sqlToRest            →  translating a SQL query into PostgREST path syntax
```

---

## Quick reference

Read this before the first call. This file and the other references give the signatures of the documented tools, so run `semantius tools crud <tool>` only for a tool they do not cover, or for one property with the `jq` filter in `cli-usage.md`. `semantius tools crud` lists every tool with its parameters for about 1.8k tokens.

### Required fields when creating (`data`)

A new module, with its permissions and roles, is created by `references/module-rbac-setup.ts` ("Order for a new module" below), not by these tools.

| Tool | Required | Also pass |
|------|----------|-----------|
| `create_module` | `module_name` | `module_slug` |
| `create_permission` | `permission_name`, `module_id` | `description`; `included_permissions_set` names the narrower permissions it includes, in the same call |
| `create_role` | `role_name` | `slug`, `module_id`; `permission_names_set` grants permissions in the same call (needs `admin`) |
| `create_entity` | `table_name`, `module_id` | `singular_label` (pass it), `entity_type`, `view_permission`, `edit_permission`; `id_type` and `type_prefix` when the key is not `auto_increment` (`data-modeling.md` → "Choosing the key type"); `attachables_set` for the platform's tasks, files and comments; `label_column_label` only when the label field's default title does not fit |
| `create_field` | `table_name`, `field_name` | `title`, `format`; `reference_table` for a `reference`, `parent` or `multi-reference` field; `filter` for a `filter` field; `rollup` for an aggregate over a child entity or over attached tasks, files or comments |
| `create_permission_hierarchy` | `including_permission_name`, `included_permission_name` | |
| `create_role_permission` | `role_id`, `permission_name` | |
| `create_user` | `external_id` | `email`; `roles_set`, the role ids, which always include role 1. Only a holder of admin sets external_id (90107); an agent gets one |
| `create_user_role` | `user_id`, `role_id` | |
| `create_webhook_receiver` | `label` | `table_name`, `auth_type` `hmac`, `secret` |
| `create_webhook_receiver_log` | `webhook_receiver_id` | |

### Keys for `update_*` and `delete_*` (one value or a non-empty array)

| Tool family | Parameter | Type | Format |
|-------------|-----------|------|--------|
| entity | `table_name` | string | the table name |
| field | `id` | string | `<table_name>.<field_name>` |
| module, role, user, webhook_receiver, webhook_receiver_log | `id` | integer | read it with `read_*`; a role or user id never comes from a create response |
| permission | `permission_name` | string | the permission name |
| permission_hierarchy | `id` | string | `<including>.<included>` |
| role_permission | `id` | string | `<role_id>.<permission_name>` |
| user_role | `id` | string | `<user_id>.<role_id>` |

### Order for a new module

The order is "Mandatory Creation Order" in `data-modeling.md`; follow it as written. It starts with `bun "<skill-folder>/references/module-rbac-setup.ts" --name "<Module Name>" --slug <module-slug> --description "<at most 60 characters>" --icon <icon-name>`, never `create_module`. For a request to build a whole module, read `build-module.md` first: it sets the scope around that order.

### Naming rules

| What | Rule |
|------|------|
| `module_slug` | `^[a-z0-9][a-z0-9_-]*$`; hyphens allowed |
| `permission_name` | `<module_slug>:<action>` by convention; the platform accepts one or more segments `[a-z0-9][a-z0-9_-]*` joined by `:` (so `admin` is valid); no spaces, commas or dots |
| role `slug` | `^[a-z0-9_]+$`; underscores only, so turn the hyphens of a module slug into `_` |
| `field_name` | `^[a-z_][a-z0-9_]*$`; a leading `_` is reserved for generated columns such as `_label` and refused (`90224`); an ending `_get` or `_set` is a multi-reference's read and write (`91105`); a filter field starts with `is_`, `has_` or `filter_` (`90928`) |
| `table_name` | Plural snake_case of at most 41 bytes (22 for an attachable entity that is no `is_a` kind of one); never a leading `_`, a start in `is_`, `has_` or `filter_`, an end in `_label`, `_url`, `_get`, `_blobs`, `_links` or `_ext`, or the name of an RPC (`data-modeling.md` → "Entity Naming Rules") |

### Error to action

| Error | Meaning | Do |
|-------|---------|----|
| `23503` | A foreign key target does not exist; on a delete before PostgreSQL 18, a `restrict` foreign key refuses it; on every version, a delete of a permission that a module's `view_permission` names is refused at commit (`modules_view_permission_fkey`, a deferred key). The constraint is named in the message | Create it first: base before based entity, permission or role before module wiring. For a refused delete, as `23001` |
| `23001` | Delete refused by a `restrict` foreign key (PostgreSQL 18): a role a module names as a default role (`modules_default_*_role_id_fkey`), an entity or a role RACI events name (`raci_events_entity_fkey`, `raci_events_target_role_id_fkey`), a record that a relationship field with delete mode `restrict` points at, a user that a record's `created_by` or `updated_by` names (`<table>_created_by_fkey`, `<table>_updated_by_fkey`) | Remove what the named constraint holds first, or change the records that point at it; a user who wrote records is disabled instead (`is_disabled`) |
| `42501` | Refused for permission: `hint.code` names the reason (`90101` a missing permission). With no `hint.code` it is row-level security: an insert without the edit permission, or by a user who holds the edit permission and not the view permission | `rbac.md` → "Diagnosing Access Issues" |
| `90104`, `90108` | The last enabled Administrator, or role 2's grant of `admin` and the permission `admin` itself, would be removed (`42501` with this `hint.code`) | Grant role 2 to another enabled user first; never delete or rename `admin` (`rbac.md` → "Grant Permissions to Roles") |
| `90212` | A field's `reference_table` names no entity | Create the referenced entity first |
| `90281` | A rollup's maintenance function would carry the name of another rollup's | Rename the child entity or its relationship field (`rollup-fields.md` → "Creating one") |
| `90282` | A `parent` field with `reference_delete_mode: clear` | `restrict` or `cascade`, or a `reference` with `clear` |
| `90283`, `90284` | A `CURRENT_USER` or `$user_id` default where it cannot mean the signed-in user (`90283`), or a relative day or time a default cannot hold (`90284`) | `fields.md` → "Computed defaults" |
| `90285`, `90286` | A built-in field's `reference_delete_mode` or `reference_table` changed, or a rename of an entity built-in fields reference (`users`, `roles`, `permissions`, `modules`, `entities`) | Leave them as they are |
| `90260` | Delete refused: a field of another entity references it | `read_field` with `or=(reference_table.eq.<table>,reference_table.like.<table>:*)`, then delete those fields |
| `90266` | Delete refused: a rollup uses it | Remove or change the rollup field first |
| `90247` | An `is_a` / `has_a` entity or a base still has records | Delete its records first |
| `90248` | Entities are based on it | `read_entity` with `id_refentity=eq.<table>`, delete those first |
| `90243` | A field name repeats the base's | Create only the entity's own fields |
| `90241`, `90233` | `id_refentity` or `id_type` changed on update (an unchanged value is accepted) | Omit them on update |
| `90271` | A `table_name` starts with `_` | Choose another name |
| `90273` | A `table_name` is longer than 41 bytes | Shorten it |
| `90276` | The table name, the field name and 10 bytes exceed 63 bytes; on an `is_a` / `has_a` entity a `table_name` over 39 bytes | Shorten the field name or the table name |
| `90275` | A rename of a field that a rule names (the hint names the rule) | Change the rule first, then rename |
| `90909`, `90919` | A rule names an unknown operator, or a `select_rule` / validation rule is not one operation | Fix the rule (`jsonlogic.md` → "Deploy-time guarantees") |
| `90920` | Arithmetic over text with no number, a zero divisor, or an infinite result | Guard the value in the rule |
| `90921`–`90924`, `90900`, `90903` | A rule saved with a wrong argument count, a literal of the wrong kind, an object with several keys, a variable with no value where it is read (or an unknown `$` name), or a computed field's name or a validation message that is not text. The hint is a JSON pointer to the mistake | Fix that part of the rule (`jsonlogic.md` → "Deploy-time guarantees") |
| `90013` | The signed-in user is disabled (as `42501`, HTTP 403) | Only an administrator can enable the user again; say so and stop |
| `90006` | No user record yet for this sign-in | Sign in through the web app once, or call `get_userinfo` |
| `90109` | `assigned_by` or `granted_by` sent with another user or changed: the database records them | Leave them out |
| `90258` | A required field is missing, also on an update of a record that has had no value since the field became required | Send the value (`fields.md` → "`default_value`") |
| `90216` | A required field without a default on an entity whose records the platform creates (`users`, `user_roles`, …) | Give it a default, or require it in the form with an `input_type_rule` |
| `90208`, `90209`, `90292`, `23514` | A table name the platform keeps for itself (`23514` for one ending in `_links`) | Choose another name (`data-modeling.md` → "Entity Naming Rules") |
| `91105`, `90928` | A field name ending in `_get` / `_set`, or a filter field not named `is_`, `has_` or `filter_` | Rename it |
| `90289` | A `reference_table` re-pointed at another entity, a multi-reference's changed, or a field changed into or out of `reference` / `parent` | Delete the field and create a new one (`fields.md` → "Changing a field's format") |
| `90237`, `90287`, `90288` | A key with another prefix than its entity's, a Typed Number written with other digits, or an `is_a` prefix not of its root's kind | Write the key with the entity's prefix and digits; take the root's kind of prefix |
| `90270`, `90277` | `label_column` names a field with another marker; a `label_parent` field changed away from reference or parent | Leave those fields as they are |
| `90265`, `90272` | A rollup filter compares across JSON types, or cannot evaluate a child record (a date of `infinity`) | `rollup-fields.md` → "The filter" |
| `90925`, `90926` | A filter field's definition is refused (the message names the problem), a field a filter reads is deleted, or a read cannot evaluate a filter for a record | `multi-reference-and-filters.md` → "Filter fields" |
| `91100`, `91101`, `91102` | A malformed `reference_table`; a reference filter that names no boolean or filter field; a delete of a field a reference filters by | `multi-reference-and-filters.md` → "Reference filters" |
| `91103`, `91104`, `91106`, `91107`, `91108` | A multi-reference that does not resolve through its junction, one with a property it has no column for, a value the junction refuses to remove, an upsert whose values no record took, a junction with duplicate pairs | `multi-reference-and-filters.md` → "Multi-reference fields" |
| `90290`, `90293`, `90294`, `90296`, `90299` | A file field: format changed, computed by a rule, written without its `content` or given a default, on an entity made unmanaged, or an entity renamed while it holds files | `attachments-and-files.md` → "File fields" |
| `90295` | File not found (as `42P01`, HTTP 404): no record, one the caller cannot see, or no file | Check the record and the field |
| `91002`, `91004`, `91009`, `91011`, `91019`, `91030` | A `has_a` entity made attachable, or an `is_a` one whose base is not; an attachable entity named longer than 22 bytes; an entity switched on whose `attachable` is off; a `has_a` entity as a target (switch them on at its base); a record attached to an entity that does not list the record's own entity, where its base's name does not count; `attach_permission` or `attach_on_target_delete` changed on an `is_a` entity | `attachments-and-files.md` → "Switching attachments on" |
| `91016`, `91018`, `91020`, `91021`, `91023`, `91025`, `91027`, `91028` | A parent deleted while records with `restrict` are attached to it; no record to attach to; attaching needs the edit permission of the target; attaching a record the caller cannot see or change to a further record; a parent changed; a client writing the row of a record's parent in `<entity>_links` | `attachments-and-files.md` → "Records" |
| `90279` | A member of a task's role who is neither its assignee nor its creator changed more than claiming it | Claim it: set `assigned_user` to yourself |
| `PGRST202` | No such RPC: only the functions in "Columns a read adds, and the RPCs" are served under `/rpc` | Call one of those |
| `90297` | A `computed_fields` rule names an audit field (`created_at`, `updated_at`, `created_by`, `updated_by`) | Remove the rule: the database records those fields (`data-modeling.md` → "Auto-Generated Fields") |
| `PGRST201` | An embedding that matches more than one relationship, such as `users(…)` without a hint | Name the foreign key column: `users!created_by(…)` ("Composed labels" below) |
| `42703` | The column does not exist | Check the name with `read_field`; a webhook log filters on `webhook_receiver_id` |
| `PGRST102` | A bulk array whose rows have different keys | Give every row the same keys |
| `42P10` | Upsert on an `is_a` / `has_a` entity | Insert, then PATCH |

### Wrong and right

```bash
# WRONG: one call per field
semantius call crud create_field '{"data": {"table_name": "orders", "field_name": "total", "title": "Total", "format": "number"}}'
semantius call crud create_field '{"data": {"table_name": "orders", "field_name": "note", "title": "Note", "format": "text"}}'
# RIGHT: one call, an array
semantius call crud create_field '{"data": [{"table_name": "orders", "field_name": "total", "title": "Total", "format": "number"}, {"table_name": "orders", "field_name": "note", "title": "Note", "format": "text"}]}'

# WRONG: delete a module's entities one by one, then the module
# RIGHT: back it up, then one delete_module (it cascades to entities, fields, records, permissions and roles)
semantius call crud delete_module '{"id": 12}'

# WRONG: a scalar format with a reference_table
{"field_name": "customer_id", "format": "text", "reference_table": "customers"}
# RIGHT: format reference (or parent)
{"field_name": "customer_id", "format": "reference", "reference_table": "customers"}

# WRONG: a reference_table used as a table name (it may carry a filter)
GET /users:is_active
# RIGHT: the table is the part before the colon; the filter is a column that is true
GET /users?is_active=eq.true&select=id,_label

# WRONG: select=* and expect a multi-reference, a filter or a file URL (computed columns are never in *)
GET /users?select=*
# RIGHT: name them
GET /users?select=*,roles_get,is_active_user

# WRONG: write the read name of a multi-reference
PATCH /roles?id=eq.10001  {"permission_names_get": ["crm:read"]}
# RIGHT: write <field>_set, the read name with _get replaced by _set
PATCH /roles?id=eq.10001  {"permission_names_set": ["crm:read"]}

# WRONG: the opposite of a filter with eq.false or is.false (it can lose the index)
GET /tickets?is_open=eq.false
# RIGHT: a second filter with the opposite rule, checked for true
GET /tickets?is_closed=eq.true&limit=25

# WRONG: id_prefix
{"table_name": "incidents", "id_type": "typenumber", "id_prefix": "INC"}
# RIGHT: type_prefix
{"table_name": "incidents", "id_type": "typenumber", "type_prefix": "INC"}
```

---

## Utility Tools

### `getCurrentUser`
Returns the current user's profile, email, roles, effective permissions, and accessible modules. No parameters required, call with `'{}'`. The base values below are added only when the call succeeds, and `api_baseurl` and `ui_baseurl` can be `null` when the host or the org cannot be determined. A disabled user gets `90013` instead.

It also returns base values for building endpoints and links — always derive these from `getCurrentUser`, never hardcode the org host:
- **`files_baseurl`** — the base a download path is put after (`null` when the host cannot be determined): `{files_baseurl}` + the relative URL `get_file_url` returns (`attachments-and-files.md` → "File fields").
- **`api_baseurl`** — base for webhook/hook endpoints (e.g. `{api_baseurl}/hook/{webhook_receiver_id}`).
- **`semantius_org`** — the org slug (e.g. `mytest`).
- **`ui_baseurl`** — the web UI base, `https://<org>.semantius.app`. Build links to the web user interface from it:
  - List of records for an entity: `{ui_baseurl}/{module_slug}/{table_name}` (e.g. `https://mytest.semantius.app/hiring-starter/job_applications`)
  - A specific record: `{ui_baseurl}/{module_slug}/{table_name}/{id}` (e.g. `https://mytest.semantius.app/hiring-starter/job_applications/719`)

  URL paths use the lowercase `module_slug`, never the display `module_name`.

### `postgrestRequest`

Direct HTTP request against the PostgREST API. Works on **any table**, both Semantius system tables and your own entity tables.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `method` | string | yes | HTTP method: `GET`, `POST`, `PUT`, `PATCH`, `DELETE` |
| `path` | string | yes | PostgREST path: `/table_name` optionally followed by `?filters&select&order&limit&offset` |
| `body` | object \| object[] | no | Request body for POST/PUT/PATCH requests. One object, or an **array of objects for a bulk insert** — under raw PostgREST rules: every item must carry the same keys, unless the path adds `?columns=col1,col2` (then keys omitted from an item become **NULL**, not the column default; this tool has no `prefer` input, so `missing=default` is unavailable). For bulk writes to the catalog tables use the typed `create_*` / `update_*` / `delete_*` tools, which handle mixed keys for you. |
| `accept` | string | no | Accept header forwarded to PostgREST (`application/vnd.pgrst.object+json` for exactly one row, `text/csv`). `text/csv` works only with `semantius call --stream`; a plain call fails with a JSON parse error. Never combine the object+json Accept with an array `body`. |

**Business data examples (your entity tables):**
```bash
# Read all active products
semantius call crud postgrestRequest '{"method":"GET","path":"/products?status=eq.active&order=name.asc"}'

# Read with column selection and pagination
semantius call crud postgrestRequest '{"method":"GET","path":"/orders?select=id,total,status&limit=20&offset=0"}'

# Insert a single record
semantius call crud postgrestRequest '{"method":"POST","path":"/contacts","body":{"first_name":"Alice","email":"alice@example.com","company_id":5}}'

# Bulk insert via array body — every row MUST have the same set of keys; see "Bulk insert: uniform keys required" below
semantius call crud postgrestRequest '{"method":"POST","path":"/contacts","body":[{"first_name":"Alice","email":"a@x.com","company_id":5},{"first_name":"Bob","email":"b@x.com","company_id":7}]}'

# Update matching records (bulk)
semantius call crud postgrestRequest '{"method":"PATCH","path":"/products?category=eq.electronics","body":{"on_sale":true}}'

# Delete a specific record (confirm with the user first when other records are deleted with it: SKILL.md Golden Rule 5)
semantius call crud postgrestRequest '{"method":"DELETE","path":"/orders?id=eq.42"}'

# Delete several records by id in ONE call (the same confirmation, once for the whole set)
semantius call crud postgrestRequest '{"method":"DELETE","path":"/orders?id=in.(42,43,44)"}'

# Full-text search on a searchable entity
# Always use wfts(simple) — the `simple` text search configuration is language-agnostic and required for multilingual content
semantius call crud postgrestRequest '{"method":"GET","path":"/contacts?search_vector=wfts(simple).Monica"}'

# Complex filter: multiple conditions + ordering + pagination
semantius call crud postgrestRequest '{"method":"GET","path":"/orders?status=eq.pending&total=gte.100&order=created_at.desc&limit=50"}'
```

**Records of an `is_a` / `has_a` entity** are read and written at the entity's own path, which carries the whole record (the base's fields and its own). A read of the base also lists its subtypes' records. Enum fields hold the value, never the label. Never upsert these entities: `on_conflict`, `resolution=merge-duplicates` and `PUT` fail with `42P10`, so insert, then `PATCH`. See `fields.md` → "Enum values and labels" and `entity-families.md` → "Writing".

**Schema management examples (Semantius system tables):**
```bash
# Read all entities in a module (only those the user may view or edit, every one for a holder of admin)
semantius call crud postgrestRequest '{"method":"GET","path":"/entities?module_id=eq.3&order=table_name.asc"}'

# Bulk update field widths
semantius call crud postgrestRequest '{"method":"PATCH","path":"/fields?table_name=eq.products&format=eq.string","body":{"searchable":true}}'
```

#### Bulk insert via `postgrestRequest`: uniform keys required (raw PostgREST rules)

Inserting many rows into a business table is **one** `POST` with an **array body**, never one call per row (Golden Rule 7). `postgrestRequest` is the raw PostgREST path, so two raw rules apply that the typed `create_*` tools handle for you:

1. Every object in the array must have the **same set of keys**. PostgREST rejects heterogeneous arrays with the misleading error:

   ```
   PGRST102 Empty or invalid json
   ```

   The JSON itself is valid — this is a column-discovery constraint on bulk inserts, not an encoding or transport problem. The wording sends people chasing red herrings (stdin buffering, command-line length, character escaping, auth rotation).

2. The alternative, `?columns=col1,col2,…` on the path, lifts the same-keys rule but makes a key omitted from an item **NULL** (not the column default): `postgrestRequest` exposes no `prefer` input, so PostgREST's `Prefer: missing=default` cannot be sent. Use `?columns=` only when NULL is acceptable for every omitted key (nullable `reference` / `date` / `time` / `date-time` / `uuid` columns); a NOT NULL text or number column needs an explicit `""` / `0` on every row.

This only affects `POST` with an array body. Single-object inserts (`body: {...}`) and PATCH/DELETE are unaffected. Keep a batch to roughly 100–250 rows; the response is the array of inserted rows (never combine an array body with `accept: application/vnd.pgrst.object+json` or the CLI's `--single`).

```bash
# WRONG — second row omits company_id, request is rejected with PGRST102
semantius call crud postgrestRequest '{"method":"POST","path":"/contacts","body":[{"first_name":"Alice","company_id":5},{"first_name":"Bob"}]}'

# RIGHT — every row carries the same keys; use null for "absent"
semantius call crud postgrestRequest '{"method":"POST","path":"/contacts","body":[{"first_name":"Alice","company_id":5},{"first_name":"Bob","company_id":null}]}'

# ALSO RIGHT when NULL is acceptable for the omitted keys — ?columns= names the union of keys
semantius call crud postgrestRequest '{"method":"POST","path":"/contacts?columns=first_name,company_id","body":[{"first_name":"Alice","company_id":5},{"first_name":"Bob"}]}'
```

When templating the request body from a shell pipeline, normalize to the union of keys before the call. A `jq` one-liner that pads every row of an array with `null` for any missing key:

```bash
echo "$rows" | jq '. as $rows | (map(keys) | add | unique) as $keys | $rows | map(. as $r | reduce $keys[] as $k ({}; .[$k] = ($r[$k] // null)))'
```

If you find yourself building the body in many short steps, chunk into separate single-shape POSTs instead — one CLI call per uniform batch is simpler and survives review. **Catalog rows are different:** the typed `create_field` / `create_permission` / … tools take a ragged array (the server sends `?columns=<union>` with `missing=default`), so never route those through `postgrestRequest` just to batch them.

### `sqlToRest`
Translates a SQL query into a PostgREST path. Useful when you think in SQL and need the equivalent PostgREST syntax.

It only translates: it returns `{method, path}` and runs nothing. Pass the result to `postgrestRequest` to execute it.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `sql` | string | yes | SQL query to convert, e.g. `SELECT * FROM products WHERE status = 'active' ORDER BY name` |

```bash
semantius call crud sqlToRest '{"sql": "SELECT id, name, price FROM products WHERE category = '\''electronics'\'' ORDER BY price DESC LIMIT 10"}'
```

### `refresh_schema_cache`
Forces PostgREST to reload its schema cache. Takes no parameters.
```bash
semantius call crud refresh_schema_cache '{}'
```
> The cache refreshes automatically after structural changes, so do **not** call this routinely after every `create_entity` / `create_field`. Reach for it only when the cache is visibly stale — a just-created entity or field is missing from `postgrestRequest` responses, or PostgREST reports an unknown table/column that you know exists.

### `sendEmail`

Sends a transactional email via the Semantius email service. Provide `text`, `html`, or both. Returns the provider `messageId` on success.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `to` | string \| string[] | yes | Recipient address, or array of addresses |
| `subject` | string | yes | Subject line (non-empty) |
| `text` | string | no\* | Plain-text body |
| `html` | string | no\* | HTML body |
| `from` | string | no | Sender address. Defaults to the authenticated user's email. |
| `replyTo` | string | no | Reply-To address. Defaults to `from`. |
| `cc` | string \| string[] | no | CC recipient(s) |
| `bcc` | string \| string[] | no | BCC recipient(s) |

\* At least one of `text` or `html` must be provided.

```bash
# Minimal — defaults from to the authenticated user
semantius call crud sendEmail '{"to":"alice@example.com","subject":"Hello","text":"hi there"}'

# Both text and html (improves deliverability)
semantius call crud sendEmail '{"to":"alice@example.com","subject":"Hello","text":"hi","html":"<p>hi</p>"}'

# Multiple recipients + cc
semantius call crud sendEmail '{"to":["a@x.com","b@x.com"],"cc":"manager@x.com","subject":"FYI","text":"see attached report"}'
```

> **Quoting note:** subjects or bodies containing `!` will trigger bash history expansion in interactive shells. Use single-quoted JSON (as above) or `set +H` to disable.

### Account and API key tools

- `generate_api_key`: `p_user_id` is required. `0` means the caller. Another user's id needs admin. It returns `{api_key, key_id}`; the plaintext key is shown once.
- `list_api_keys`: the keys of the caller (or, as admin, of `p_user_id`), without secrets.
- `delete_api_key`: revokes a key by its public `p_key_id`. It cannot be undone.
- `get_cli_config`: returns CLI setup text and **creates a new API key on every call**, so it is not read-only.
- `get_cli_token`: exchanges the `x-api-key` header for a short-lived JWT; it fails without that header.

---

## Columns a read adds, and the RPCs

**Computed columns are never in `select=*`; name each one.** A read computes them from the record, so none is written:

| Column | What it holds |
|---|---|
| `_label`, `<fk>_label` | The composed label of the record, and of the record a relationship field names ("Composed labels" below) |
| `attached_to_label` | On an attachable entity's record: the label of its parent (`attachments-and-files.md`) |
| `<field>_url` | On a file field: a signed download URL, valid 5 to 15 minutes (`attachments-and-files.md`) |
| `<filter field>` | On a filter field (`is_overdue`): true or false for the reader; query it with `eq.true` (`multi-reference-and-filters.md`) |
| `<field>_get` | On a multi-reference: the values, sorted, `[]` when none; written through `<field>_set` (`multi-reference-and-filters.md`) |

**The RPCs** (`POST /rpc/<name>`, or `GET` with query parameters). Anything else under `/rpc` answers `PGRST202`.

| RPC | Use |
|---|---|
| `get_schema` (`p_table_name`) | An entity's JSON schema, its references and attachables included (`data-modeling.md` → "Runtime schema introspection") |
| `get_record_by_id` (`p_entity_name`, `p_id`) | One record by its key, written as text |
| `get_userinfo` | The signed-in user's record, created at the first sign-in |
| `has_permission` | Whether the caller holds a permission |
| `fix_id_sequence` (`p_table`) | Moves a table's id sequence, or Typed Number counter, past the keys in use |
| `evaluate_json_logic` | Evaluates a rule against data (`jsonlogic.md`) |
| `get_file_url`, `get_file_content`, `get_file` | File downloads (`attachments-and-files.md` → "File fields") |
| `my_tasks` | The caller's open tasks (`attachments-and-files.md`) |
| `record_ref_canonical` (`p_ref`) | A record reference `<table>:<key>` in its canonical spelling |
| `is_raci_actor`, `has_consultation` | RACI checks (`rbac.md`) |
| `get_module_cubes`, `get_user_cubes` | The cubes of a module or of the user (Layer 3) |
| `generate_api_key`, `list_api_keys`, `delete_api_key` | API keys ("Account and API key tools") |
| `queue_read`, `queue_pop`, `queue_archive`, `queue_delete` | Queue messages |

---

## PostgREST Filter Operators

Used in the `path` query string for all `postgrestRequest` calls:

| Operator | Meaning | Example |
|----------|---------|---------|
| `eq` | Equals | `status=eq.active` |
| `neq` | Not equals | `status=neq.archived` |
| `gt` / `gte` | Greater than / >= | `total=gte.100` |
| `lt` / `lte` | Less than / <= | `id=lte.100` |
| `like` | Pattern (case-sensitive) | `name=like.Acme*` |
| `ilike` | Pattern (case-insensitive) | `name=ilike.*smith*` |
| `in` | In list | `id=in.(1,2,3)` |
| `is` | Null check | `deleted_at=is.null` |
| `wfts(simple)` | Full-text search (multilingual; always use `simple`) | `search_vector=wfts(simple).Monica` |

Combine with `&`: `status=eq.active&total=gte.100&order=created_at.desc`

**Select, order, pagination:**
```
?select=id,name,email          # specific columns
?order=created_at.desc         # sort descending
?order=name.asc,id.desc        # multi-column sort
?limit=20&offset=40            # page 3 of 20-per-page
```

---

## Common Read Parameters (all `read_*` typed tools)

The typed tools accept a structured object instead of raw path strings:

| Parameter | Type | Description |
|-----------|------|-------------|
| `filters` | string | PostgREST filter string, e.g. `"table_name=eq.products&format=eq.string"` |
| `select` | string | Columns to return, e.g. `"id,name,label"`. Default: `"*"` |
| `limit` | integer | Max records to return |
| `offset` | integer | Records to skip, formula: `(page - 1) * limit` |
| `order` | string | Sort, e.g. `"created_at.desc"` or `"name.asc,id.desc"` |
| `accept` | string | Accept header forwarded to PostgREST, e.g. `application/vnd.pgrst.object+json` for exactly one row |

---

## Bulk operations (all typed `create_*` / `update_*` / `delete_*` tools)

**Rule: if more than one record of the same kind is pending, send them in ONE call. Never loop single-record calls.** One array call is one HTTP request and one database transaction; N single calls are N round trips with partial-failure risk and no atomicity.

- **`create_*`**: `data` is either one object or a **non-empty array of objects**. **Items do not need the same keys** — the server sends the union of keys (`?columns=`) with `Prefer: return=representation,missing=default`, so a key omitted from one item takes the column default (an explicit `null` still inserts NULL). All rows are inserted in one request and one transaction (all-or-nothing). Example: `create_field` with `data: [ {…description}, {…cost} ]`.
- **`update_*`**: `id` is either one value or a **non-empty array of ids** (for `update_entity` the key is `table_name`, for `update_permission` it is `permission_name`); sent as `id=in.(...)`. The **same** `data` is applied to every listed record. For per-record values, call once per record (or use a filter-based `postgrestRequest` PATCH).
- **`delete_*`**: `id` (or `table_name` for entities, `permission_name` for permissions) is either one value or a **non-empty array**; all listed records are deleted in one request.
- **Key types** follow the table: string keys for `field` (`"<table>.<field>"`), `permission_hierarchy` (`"<including>.<included>"`), `role_permission` (`"<role_id>.<permission_name>"`), `user_role` (`"<user_id>.<role_id>"`), entity `table_name`, and permission `permission_name`; integer ids for `module`, `role`, `user`, `webhook_receiver`, `webhook_receiver_log`.
- **Responses** are always an array of the created / updated / deleted records. Never combine an array input with `accept: application/vnd.pgrst.object+json` or the CLI's `--single` (the CLI rejects that before sending: exit 1, `SINGLE_ARRAY_INPUT`).
- **Duplicate checks still apply**: before a bulk `create_*`, run **one** `read_*` with an `in.(...)` filter covering all items (e.g. `"filters": "field_name=in.(description,cost)&table_name=eq.services"`) — never a `--single` read per item (an `in.()` matching several rows exits 2 with `--single`).
- **Failure is all-or-nothing**: a rejected bulk call landed nothing. Quote the platform error (it names the offending row / constraint), fix, re-issue the one call. Do not fall back to a loop of single calls to "find the bad row".
- Keep batches reasonable (roughly up to 100 rows or ids per call); split larger sets into a few calls.
- **Order across kinds still matters**: create every entity of a model (one `create_entity` call) before any of their fields (one `create_field` call for every entity's fields, rollups last in the array), so each field's `reference_table` already exists. With `is_a` / `has_a` entities, one `create_entity` call per level instead, bases first (`entity-families.md`).
- Typical batches: all fields of a new entity, the `<module>:read` + `<module>:manage` permissions of a new module, all `role_permission` rows of a role, all `permission_hierarchy` rows of a module, all `user_role` rows of a role, several ids to delete.
- `postgrestRequest` also accepts an array `body`, but with raw PostgREST rules (identical keys per item unless `?columns=` is added, and omitted keys become NULL — no `missing=default`). Prefer the typed tools for bulk writes to the catalog tables; use the array-body POST for business rows (see "Bulk insert via `postgrestRequest`" above).

```bash
# Two fields in one create_field call — items may carry different keys
semantius call crud create_field '{"data": [
  {"table_name": "services", "field_name": "description", "title": "Description", "format": "text", "searchable": true, "width": "default", "input_type": "default"},
  {"table_name": "services", "field_name": "cost", "title": "Cost", "format": "number", "precision": 2, "width": "default", "input_type": "default"}
]}'

# Same patch on several fields in one update_field call (string composite ids)
semantius call crud update_field '{"id": ["services.cost", "services.description"], "data": {"width": "m"}}'

# Several roles deleted in one delete_role call (integer ids), after the user confirmed it (SKILL.md Golden Rule 5); refused while a module names one as a default role or RACI events name it (23001, 23503 before PostgreSQL 18)
semantius call crud delete_role '{"id": [4, 5, 6]}'

# Duplicate check for a bulk create: ONE read over every item
semantius call crud read_field '{"filters": "table_name=eq.services&field_name=in.(description,cost)", "select": "field_name"}'
```

---

---

## Composed labels: `_label` and `<fk>_label` (read-only, select by name)

Every entity exposes a read-only **`_label`** — its composed, human-readable label, folded from its parent chain (the identity spine's `_label` ⧺ ` › ` ⧺ the local label). Every `reference`/`parent` FK named `X` exposes a read-only companion **`X_label`** = the referenced row's composed `_label` (e.g. `customer_id` → `customer_id_label`).

- **Select them explicitly by name** — `select=id,_label,customer_id_label`. They are not authored fields (absent from the `fields` catalog; `read_field` never returns them) and are **not** included in `select=*`.
- **Names are deterministic, so no discovery call is needed:** `_label` on the entity, and `<fk>_label` on each `reference`/`parent` FK (the FK field name + `_label`). (`get_schema` is a verbose RPC, `POST /rpc/get_schema` with `p_table_name`, not a skill tool — don't use it to find these.)
- **Read-only.** Never `create_field`, write, or import into `_label` / `<fk>_label`; the platform owns them and computes them at read time.
- **Not inside a rule.** A read adds them, so a `computed_fields` or `validation_rules` rule that reads one gets null. A rule reads a related record's stored label column with `set_record` (`jsonlogic.md`).

**Displaying a parent's label — prefer `select=X_label` over embedding.** To show a parent's name beside a child row, select the FK companion (`select=id,interview_id_label`) rather than PostgREST resource embedding (`select=id,interviews(label)`). The companion returns the parent's *composed* `_label`, respects the caller's row-level read permissions, and avoids the join.

**Who created or last changed a record: `created_by_label`, `updated_by_label`.** Every entity has the audit fields `created_by` and `updated_by`, references to `users` (`data-modeling.md` → "Auto-Generated Fields"), so `select=*,created_by_label,updated_by_label` names those users without embedding.

**Embedding `users` needs a hint.** `created_by` and `updated_by` give a table two foreign keys to `users`, besides any reference of its own, so `select=*,users(display_name)` fails with `PGRST201` (more than one relationship). Name the foreign key column (or the constraint) after `!`:

- one: `/orders?select=*,users!created_by(display_name)`
- both, under aliases: `/orders?select=*,creator:users!created_by(display_name),editor:users!updated_by(display_name)`
- the other way: `/users?select=*,orders!created_by(id)`

`updated_by` cannot be embedded on an `is_a` / `has_a` entity, and neither field on an entity with a cascading `reference` or `parent` field to `users`, which keeps them without foreign keys: select `updated_by_label` / `created_by_label` there.

---

## Reading the audit logs

`audit_record_logs` holds one row for each insert, update and delete of a record of an entity whose `audit_log` is `true`, with the whole row before (`old_record`) and after (`record`). It has no typed tool: read it with `postgrestRequest`.

- **One record's history:** filter on `table_name` and `record_pk`, the record's key as text, and order by `id`: `/audit_record_logs?table_name=eq.orders&record_pk=eq.5&order=id.asc`. `record_id` is a UUID the log derives from the table and the key, never the record's own id, so a filter on it with the record's id finds nothing.
- **An empty answer is not "no changes"** until two other causes are ruled out: only a holder of `admin` reads the log (anyone else gets `[]`, no error), and an entity whose `audit_log` is `false` has no rows.
- **Who created a record and who changed it last** are on the record itself, for anyone who may read it: `select=created_by_label,created_at,updated_by_label,updated_at`. A write that changes only the audit fields (`created_at`, `updated_at`, `created_by`, `updated_by`) writes no log row.
- **Rows keep the names of their time.** Rows written before an entity was renamed carry its old `table_name`: filter on `table_oid` to read across the rename. An `is_a` / `has_a` entity logs its own fields under `<table_name>_ext` and its base's fields under the base's table: read both, `table_name=in.(parties,organizations_ext)`.

---

---

## Tool parameters

For the parameters of a tool the references do not cover, run `semantius tools crud <tool>`. It prints the description and the JSON input schema of that one tool.
