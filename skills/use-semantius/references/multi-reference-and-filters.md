# Multi-references, filter fields and reference filters

Three ways a model narrows or widens what a field holds: a reference filter narrows the records a reference offers to pick, a filter field names a condition the records are filtered by, and a multi-reference holds several records of one entity in one field. The records a field offers are listed by `pick-list.ts`.

## Contents

- [Reference filters](#reference-filters): `<table>:<field>`
- [Filter fields](#filter-fields): the lists people work, when, the rule, the name, reading by a named list, querying
- [Multi-reference fields](#multi-reference-fields): when, the definition, reading and writing
- [Finding the records a field offers](#finding-the-records-a-field-offers): `pick-list.ts`

## Reference filters

A `reference` or `parent` field narrows its pick list to the records where a boolean or filter field of the target is true: its `reference_table` is `<table>:<field>`.

```json
{"table_name": "contracts", "field_name": "owner_user_id", "format": "reference", "reference_table": "users:is_active", "reference_delete_mode": "clear", "relationship_label": "owns"}
```

- **The pick list only.** A write is not checked against the filter: a record that names a user who is later disabled keeps them, and its later edits pass.
- **When:** a reference to `users` that a person picks takes `users:is_active` (`data-modeling.md` → "Relationships to users"). A reference to another entity takes a filter only when some of its records must not be picked (only approved vendors: `vendors:is_approved`), which needs that filter field on the target (next section).
- **The entity is fixed, the filter is not.** The entity before the colon never changes (`90289`); the filter part may be added, changed or removed at any time with `update_field`, on the platform's fields too.
- **Reading one.** A value read back (`read_field`, `get_schema`) may carry the colon: the entity is the part before it. Ask for the pick list with `/<table>?<field>=eq.true`, or with `pick-list.ts`.
- **Order:** a filter field the same `create_field` call creates comes before the reference that names it (`data-modeling.md` → "Mandatory Creation Order", step 7).
- **Errors:** `91100` a malformed value; `91101` the named field is not a boolean or filter field of the target; `91102` deleting a field a reference filters by.

## Filter fields

A filter field is a named condition over the records of an entity, which the platform computes when a record is read, as a boolean column without storage. A client filters by it: `GET /contracts?is_expiring=eq.true&limit=25`.

- **The lists people work** come from the access record (`rbac.md` → "The access record", question 4): `module-rbac-setup.ts --access` writes each entity's everyday list (`is_open`, `is_active`), its "mine" lists (`is_mine`, `is_my_open`), each approval's queue (`is_to_approve`, `is_mine_to_approve`) and its date lists (`is_overdue`, `is_expiring`), with their titles, descriptions and rules. Never write those by hand.
- **When a build writes one itself:** where a reference of the module narrows its pick list to some records of an entity (`vendors.is_approved` for `contracts.vendor_id`): the reference names it, so it is created with the fields, before the access is written. Any other named condition (key accounts, high value) is made when the user asks for it, or suggested in a review.
- **The name** starts with `is_`, `has_` or `filter_` (`is_expiring`, `has_open_tasks`, `filter_key_accounts`; `90928`) and does not end in `_label` or `_url`. The title is free; the description names the condition and its synonyms, which is what people and agents search.
- **The definition** is `"filter": {"filter": <JsonLogic>}` in the same `create_field` item:

  ```json
  {"table_name": "vendors", "field_name": "is_approved", "title": "Approved", "format": "filter",
   "description": "Vendors cleared for new contracts: status approved. Synonyms: cleared, accepted.",
   "filter": {"filter": {"==": [{"var": "workflow_state"}, "approved"]}}}
  ```

- **The rule** compares the record's own fields with literals: `and`, `or`, `!`, `!!`, `==`, `===`, `!=`, `!==`, `<`, `<=`, `>`, `>=`, `in` with a list of literals, `var` naming a field of the record, and the date operators (`date_add`, `date_diff`, `date_part`, `date_trunc`, `to_date`, `date_format`), also over `$now` and `$today`: `{"<=": [{"var": "end_date"}, {"date_add": [{"var": "$today"}, 30, "day"]}]}`. Write a literal in the type of what it is compared with (`"10"` against a text field); no `if`, arithmetic, `cat` or dotted path. Two more forms test the reader: `{"==": [{"var": "<integer field>"}, {"var": "$user_id"}]}` (and `!=`) for "mine", and `{"in": [{"var": "<integer field>"}, {"var": "$role_ids"}]}` for "my roles' queue". Anything else is refused (`90925`, which names the part). A date it cannot evaluate for a record (`infinity`) refuses the read (`90926`).
- **Reading by a named list.** When a request names a list of records ("my open tickets", "overdue invoices"), read the entity's filter fields before writing any condition: `read_field` with `"filters": "table_name=eq.tickets&format=eq.filter"` and `"select": "field_name,title,description"`. Match the request against each title and description, its synonyms included. Query the filter that means the whole request (`is_my_open`), or the filters whose parts together mean it (`?is_mine=eq.true&is_open=eq.true`). A filter field is the module's own definition of the list, so its condition is never written out again. Only a part no filter field holds is written as a condition, and the answer names it in one line ("open: not resolved or closed").
- **Query it for true only, a page at a time:** `?is_expiring=eq.true&limit=25`. For the opposite, make a second filter with the inverted rule and query that one for true (`is_not_expiring`); `eq.false`, `is.true` and `is.false` can lose the index and scan the table.
- **Name it in `select`:** a filter field is a computed column, so `select=*` leaves it out. `get_schema` reports it as `type: boolean`, `writable: false`, with its `filter`.
- **Limits:** never required, searchable, unique, the key, a rollup, a default, or written by a computed rule (`90925`, `90907`). The format is set when the field is created and never changes. A field a filter reads cannot be deleted (`90925`); renaming it rewrites the rule.
- **The platform's own:** `users.is_active` (not disabled), `users.is_active_user` (the people among them), `users.is_active_agent` (the agents among them), `entities.is_attachable`.

## Multi-reference fields

A `multi-reference` field holds the keys of several records of one entity, picked in one multi-select. It has no column: its values are the rows of a junction, which stays the only store of the pairs.

- **When a build adds one:** on each pure junction (its only fields are its two `parent` fields), one multi-reference on the entity whose form people pick from: a project picks its skills, an article its tags. None on a junction with fields of its own (a quantity, a role on the project: people work those rows in the junction's list), and none on an `is_a` / `has_a` entity or on the base of one (`91104`).
- **The definition** names the junction in `reference_table`, as `<junction>` or `<junction>:<parent field>`: the junction's parent field that holds the values, which may be left out when the junction's other parent field points back at the field's own entity. The platform stores the resolved `<junction>:<field>`.

  ```json
  {"table_name": "projects", "field_name": "skills", "title": "Skills", "format": "multi-reference", "reference_table": "project_skills", "relationship_label": "requires"}
  ```

- **Before it:** the junction's label field becomes optional (`update_field` `"project_skills.label"` with `input_type: "default"`; `writeModel` writes it as `labels.json`), because a write inserts junction rows with their two parent fields alone and a required label refuses them (`90258`). The field comes after the junction's parent fields in the `create_field` array (`data-modeling.md` → "Mandatory Creation Order", steps 6 and 7).
- **Read** it as `<field>_get`, named in `select` (`GET /projects?select=id,_label,skills_get`): the values sorted, `[]` when there are none. `get_schema` reports it under that name, as `type: array`, with its `junction`.
- **Write** it through `<field>_set`, the read name with `_get` replaced by `_set`, in the same request as the rest of the record: `PATCH /projects?id=eq.12 {"skills_set": [3, 8]}`.
  - The array replaces the whole set: pairs not in it are removed, missing ones added. To add or remove one value without replacing the set, write the junction itself: `POST /project_skills {"project_id": 12, "skill_id": 9}`.
  - `null` means "not sent" and changes nothing; `[]` removes every value.
  - The response shows the values from before the write: use the array you sent, or read again.
  - An upsert names the record's key as its conflict target; any other target, or `ignore-duplicates` on an existing record, is refused (`91107`).
- **Rights:** the junction's own permissions, row-level security and rules apply. A reader who cannot see the junction reads `[]` (a user without `admin` reads `roles.permission_names_get` as `[]`). A value the caller sees but may not remove is refused (`91106`).
- **Limits:** no required, default, searchable, unique, rollup, computed rule or delete mode (`91104`); the junction's parent fields decide what a delete does. The format and the whole `reference_table` are set when the field is created and never change. A junction change that breaks the resolution (a third parent field pointing back, a parent field deleted) is refused (`91103`), and so is a junction that holds duplicate pairs (`91108`).
- **The platform's own:** `users.roles` (a `roles_set` must include role 1, the User role, or it is refused with `42501`), `roles.permission_names`, `permissions.included_permissions`, `entities.attachables` (`attachments-and-files.md`). Writing the first three needs `admin`.

## Finding the records a field offers

`pick-list.ts` lists the records a `reference`, `parent` or `multi-reference` field offers, with its filter applied: what to offer the user when a record is written, and the ids to write. Run it, don't read it.

```bash
bun "<skill-folder>/references/pick-list.ts" contracts.owner_user_id projects.skills
bun "<skill-folder>/references/pick-list.ts" contracts.vendor_id --search "acme"
echo '["contracts.owner_user_id","contracts.vendor_id"]' | bun "<skill-folder>/references/pick-list.ts" --batch -
```

- Each field prints its target and filter, then one line per record, `<label>  [id <key>]`, at most 20, and `and more` when there are more ("read 21, show 20"; `--limit` changes it). Show the user the labels only; write the key.
- A multi-reference may be named by its read or write name (`users.roles_get`).
- Exit `0` every field offers a record; `1` a field offers none; `2` a bad call, a field that is not a relationship, a field or target this user may not see, or a failed read.
