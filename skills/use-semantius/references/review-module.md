# Reviewing an existing module

_Read this when the user asks to review, audit or check a module that already exists, asks whether it is built correctly, or asks what it is missing or how to improve it. It reviews what is live; a design file is not a module._

## Contents

- [Order of a review](#order-of-a-review)
- [Read the module](#read-the-module)
- [What to verify](#what-to-verify)
- [Suggest what could be added](#suggest-what-could-be-added)
- [Report](#report)
- [After the user picks](#after-the-user-picks)

A review reads the whole module, verifies it against the rules of this skill, and suggests what could be added. It reads the model, not the records in it, and it writes nothing until the user picks what to apply.

A platform module, whose entities are the built-ins in `data-modeling.md`, is not reviewed: say so and stop.

## Order of a review

`preflight.md` runs first (`SKILL.md` → "Environment Setup").

1. Find the module. When the request does not name it, ask as `SKILL.md` → "Asking the user to pick a value" says.
2. Read it (next section).
3. Read `data-modeling.md`, `rbac.md` and `jsonlogic.md`, and each reference the module calls for: `select-rule.md` when an entity has a `select_rule`; `rollup-fields.md` when a field has a `rollup`; `entity-families.md` when an entity is `is_a` or `has_a`.
4. Go through every row of "What to verify".
5. Work out the additions ("Suggest what could be added").
6. Report, ask which to apply, and end the turn ("Report").

## Read the module

One call per kind of record, never one per record. These catalog reads are the source of the review; `generate_spec` leaves out properties it needs.

```bash
semantius call crud read_module '{"filters": "module_slug=eq.<slug>"}'
semantius call crud read_entity '{"filters": "module_id=eq.<module_id>", "select": "table_name,singular_label,plural_label,description,icon_name,entity_type,view_permission,edit_permission,id_type,type_prefix,type_digits,id_refentity,label_column,label_parent,audit_log,attachable,attachables_get,computed_fields,validation_rules,select_rule,catalog_entity_code,name_sort,is_child"}'
semantius call crud read_field '{"filters": "table_name=in.(<tables>)", "select": "table_name,field_name,title,format,input_type,input_type_rule,default_value,enum_values,precision,width,field_order,ctype,searchable,unique_value,reference_table,reference_delete_mode,relationship_label,singular_label_parent,plural_label_parent,rollup,filter"}'
semantius call crud read_field '{"filters": "or=(reference_table.in.(<tables>),reference_table.like.<table 1>:*,reference_table.like.<table 2>:*)&table_name=not.in.(<tables>)&format=in.(reference,parent)", "select": "table_name,field_name,format,reference_table,input_type,reference_delete_mode"}'
semantius call crud read_permission '{"filters": "module_id=eq.<module_id>", "select": "permission_name,description,module_id"}'
semantius call crud read_permission_hierarchy '{"filters": "including_permission_name=ilike.<slug>:*", "select": "including_permission_name,included_permission_name"}'
semantius call crud read_role '{"filters": "module_id=eq.<module_id>", "select": "id,role_name,slug,module_id,origin"}'
semantius call crud read_role_permission '{"filters": "role_id=in.(<role ids>)", "select": "role_id,permission_name"}'
semantius call crud read_entity '{"select": "table_name,plural_label,module_id,entity_type", "order": "table_name.asc"}'
```

- These reads return only what the signed-in user may see: an entity's rows in `entities` and `fields` only with its view or edit permission or `admin`, and permissions, hierarchy rows, roles and grants only with `admin`. A user without `admin` reads only part of the module, and an empty answer does not tell a missing row from a hidden one.
- `module_id` does not list every permission a module uses. When the hierarchy rows include a permission with another prefix, read the rows of that permission too (`including_permission_name=in.(<names>)`) and read the permission itself by name.
- In a `raci` module, also read its matrix, which is platform data read with `postgrestRequest`: `semantius call crud postgrestRequest '{"method":"GET","path":"/processes?module_id=eq.<module_id>&select=id,name,process_key"}'`, and only when it returns rows, `/raci_assignments?process_id=in.(<ids>)&select=process_id,role_id,raci` and `/process_gates?process_id=in.(<ids>)&select=process_id,entity,gate_kind,to_state,state_column` the same way. The mode is as `rbac.md` → "A gate in a `raci` module", step 1, says, which looks across the whole instance: when the module has no `processes` row, also read `/processes?select=id&limit=1`.
- A `reference_table` may carry a filter after a colon (`users:is_active`), and a multi-reference's names its junction: the entity is the part before the colon. The incoming read above matches both spellings, with one `reference_table.like.<table>:*` per table of the module, and leaves multi-references out.
- When `id_refentity` names a base outside the module, read that base's entity row and fields as well: a based entity's record carries them.
- A read too long for one output goes to a file (redirect stdout) and is read in parts; every row is still verified.
- Check every icon the module uses in one call: `bun "<skill-folder>/references/lucide-icon-checker.ts" <names>` (the module's, each entity's and each enum entry's).

## What to verify

Verify every row for every entity, field and relationship of the module, not a sample. A row names what the platform accepts but this skill's rules do not; what the platform refuses cannot be live. The rule is in the section the row names.

Settle two things first:

- **Which permission shape the module has.** Entity permissions named `<owner>:read_<entity>` and `<owner>:write_<entity>` are the per-entity shape of a module deployed from a spec; `<slug>:read` and `<slug>:manage` are the module-wide shape of a hand-built one. Both are valid (`rbac.md` → "Per-entity permissions and bundles"), so check each module against its own shape.
- **What is not the module's own.** A built-in or an entity of another module is read only for the relationships into it. `id`, the audit fields (`created_at`, `updated_at`, `created_by`, `updated_by`), `_label`, `<fk>_label`, `ctype`, `origin` and the `catalog_*` columns are the platform's, and are never findings.

### The module

| Verify | Rule in |
|---|---|
| `icon_name` is set (`box` when no icon fits) and passes the checker | `data-modeling.md` → "Mandatory Creation Order" |
| `logo_color` is set | `data-modeling.md` → "Modules" |
| `description` is a tagline of at most 60 characters | `data-modeling.md` → "Modules" |
| `view_permission`, `manage_permission` and `admin_permission` name this module's permissions, not `user:read` or nothing | `data-modeling.md` → "Mandatory Creation Order" |
| `access_scope` fits: `advanced` with no gate, `gated` with one, a `raci` module stays `raci`, never `basic` with a `catalog` entity. `custom` goes under To confirm | `rbac.md` → "Choosing an entity's permissions", "Restricted steps (gates)" |
| `default_viewer_role_id`, `default_manager_role_id` and `default_admin_role_id` are set, each to a role of this module | `data-modeling.md` → "Mandatory Creation Order" |

### Permissions and roles

| Verify | Rule in |
|---|---|
| `<slug>:read`, `<slug>:manage` and `<slug>:admin` exist, and every name is `<module>:<action>` | `rbac.md` → "Naming Convention", "Create Permissions" |
| `<slug>:manage` includes `<slug>:read`, and `<slug>:admin` includes `<slug>:manage` | `rbac.md` → "Set Up Permission Hierarchy" |
| In the per-entity shape, every row of the bundle table exists: each `<unit>:read`, `<unit>:manage`, `<unit>:admin` inclusion, and `write_<entity>` includes `read_<entity>` | `rbac.md` → "Per-entity permissions and bundles" |
| A viewer, a manager and an admin role exist, each with `module_id`, granted `<slug>:read`, `<slug>:manage` and `<slug>:admin` | `rbac.md` → "Create Roles", "Grant Permissions to Roles" |
| Every gate (a permission other than the module's read, manage and admin that a validation rule checks with `has_permission`) is named `<slug>:<verb>_<noun>` and included by `<slug>:admin` in the module-wide shape, or `<owner>:<verb>` and included by `<unit>:admin` in the per-entity shape, and a validation rule enforces it. Outside a `raci` module, no role holds a gate directly: a role that takes it holds its bundle | `rbac.md` → "Restricted steps (gates)", "Per-entity permissions and bundles" |
| Each role beyond viewer, manager and admin, other than a role that does part of the work or a business role of a `raci` module, has `module_id` and holds one bundle that includes the manage bundle and at least one gate: `<slug>:<role_key>` including `<slug>:manage`, or in the per-entity shape `<unit>:<role_key>` including `<unit>:manage` | `rbac.md` → "Roles that take gates" |
| Each role that does part of the work has `module_id` and holds one bundle `<slug>:<role_key>` that includes `<slug>:read`, the `<slug>:write_<entity>` of each entity it writes and any gate it takes, never `<slug>:manage`. `<slug>:manage` includes each of those write permissions, and each of them includes `<slug>:read`. Each entity it writes has the write rule that keeps its writes to the records that name its holders, each field the products leave to the everyday workers has its field rule, and each entity the products limit it to or hide from it has its `select_rule` | `rbac.md` → "Roles that do part of the work" |
| Every role that holds an entity's `edit_permission`, through its grants and the hierarchy, also holds the entity's `view_permission`, on an entity without a `select_rule`: a role without it updates and deletes nothing, with no error, and an insert that reads the record back is refused. `public:read` and `user:read` every user holds through the User role | `rbac.md` → "Core Concepts", "Per-entity permissions and bundles" |
| A user field that names a person the leading products limit to their own records (a requester, a technician, an interviewer), in a module with no role that does part of the work for that person, goes under To confirm. Its fix is the role, with its permissions and rules | `rbac.md` → "Roles that do part of the work" |
| Every move into a state that, in the leading products, a role other than the module's Manager role (`<slug with - as _>_manager`) usually takes has a gate. One without goes under To confirm; its fix is the gate, the role that takes it with its bundle, `operational_workflow` on the entity and `gated` on the module, unless the module is `raci`, where the gate follows "A gate in a `raci` module" | `rbac.md` → "Restricted steps (gates)" |
| A gate with states after it in the `workflow_state` order has its sequence rule, and the rule's list holds every state a record reaches only after the gated one, so a record cannot skip past it. Each later state the list leaves out is reached from a state before the gate (a draft purchase order is canceled), from an approval's own rejection, or from another state the list leaves out that is. A later state reached only from the gated state or from a state of the list fails, and its fix adds it to the list | `rbac.md` → "Restricted steps (gates)", step 5 |
| A step the leading products treat as an approval (one person authorizes what someone else prepared, and the record waits for it) is marked `"approval": true` in the module's access record, whatever its state is named, and has controls 2 to 5: approval only from the waiting state, with only an admin creating a record straight into the gated state; the rejection from the waiting state and the move back out of the gated state under the same check; the locks on every field and line it covers from the waiting state on, which also cover deletes and admit any admin; and the stamps of who approved and when. The gate rule, the sequence rule, the rejection, the move back and the locks use the same check. One without goes under To confirm | `rbac.md` → "Controls on a gate" |
| A gate with a four-eyes rule (`"notBy"`) bars each person it names in every rule of the gate and, on an approval, in the locks, and lets only them or an admin move a waiting or rejected record back. A live rule that bars a person whom the access record's `"notBy"` does not name goes under To confirm: keep it by adding the field to `"notBy"`, or drop it by deleting the rule. A step without a four-eyes rule is no finding: the record has one only when the user asks for it | `rbac.md` → "Controls on a gate" |
| A step the products assign to one person per record has a `<role_key>_user_id`, taken only by that person holding the gate, or an admin, while someone is named; where the products limit the role to its own records, a `select_rule` on the entity that holds the field and on each entity below it. One without goes under To confirm | `rbac.md` → "Controls on a gate" |
| In a `raci` module, each gate follows the module's matrix for its mode | `rbac.md` → "A gate in a `raci` module" |
| A role that writes a based entity can also edit its base | `entity-families.md` → "Reading" |

### Entities

| Verify | Rule in |
|---|---|
| `entity_type` is not `unclassified` and follows "Choose in this order": the class follows who writes the records: a `junction` holds only its relationship fields; a `catalog` is written only by admins, so neither the entity the module exists to hold nor a family base whose based entities everyday users write is ever `catalog`; `operational_workflow` has a gate, and an entity with a gate is `operational_workflow` | `data-modeling.md` → "Classifying an entity" |
| `view_permission` and `edit_permission` follow the write tier of the class. `public:read`, or `admin` on anything but a `computed` entity, is a platform default nobody set. An entity a role that does part of the work writes has `<slug>:write_<entity>`, included by `<slug>:manage`, which fits the `:manage` tier. A kind of the platform's `tasks` is written with `public:write`. When the class and the permission disagree, the row goes under To confirm with both fixes: the permission that fits the class, or the class that fits the permission | `rbac.md` → "Choosing an entity's permissions" |
| `table_name` is plural snake_case and names the concept in full; no entity is a competing `users` or `user` table or recreates another built-in | `data-modeling.md` → "Entity Naming Rules" |
| `singular_label` and `plural_label` are symmetric, and `singular_label` is not a field title such as "Product Name" | `data-modeling.md` → "Key Entity Fields" |
| `id_type` follows the table in "Choosing the key type": `typenumber` for records people quote by number, `typeid` for another family base and on request, `is_a` / `has_a` in a family, otherwise `auto_increment`. A live entity whose key type differs is left as it is: one that should have another needs a rebuild, since `id_type` is locked, and goes under To confirm. A `typeid` entity's `type_prefix` is its singular, a `typenumber` entity's 2 to 5 uppercase letters, an `is_a` entity's by its root's kind; a live prefix that is not is reported and left as it is | `data-modeling.md` → "Choosing the key type" |
| `label_column` is set on every entity and unset on a junction. It holds a name, title or number people already call the record by, or a `<singular>_name` that a `computed_fields` rule composes from the related records. A label that copies the id is fixed without a rebuild: replace its rule with the composed one, which recalculates every record when saved, and title the field "Name", the platform's title for a `<singular>_name` column. A based entity shows its base's value, which is correct | `data-modeling.md` → "Key Entity Fields", "Choosing the label" |
| `label_parent` is set where a record's own name repeats across the records of a parent, never to a record its composed label already names, and never on a junction. A based entity shows its base's value, which is correct | `data-modeling.md` → "Key Entity Fields", "Choosing the label" |
| The label field's `title` is the platform's default for its label column (`enrollment_name` on enrollments → "Name", `offer_number` → "Offer Number") or a `label_column_label` given on purpose. An entity created before the platform titled its label field may read `Name` on a column whose default is another title (`offer_number`): set it with `update_field` | `data-modeling.md` → "Customizing the label field's title" |
| `icon_name` is set, unless no icon fits, and passes the checker | `data-modeling.md` → "Key Entity Fields" |
| `name_sort` is optional, and a module without it is no finding. When some entries of the navigation (entities with no `parent` field) have it, every entry has it, with values of one width; an empty one among set ones, or a `90` beside a `100`, lands at a place nobody chose. Fix: a value for each such entry in the module's order, or every entry's cleared | `data-modeling.md` → "Navigation order" |
| Attachments follow the rules: `files` on records people collect documents for, `comments` on records people discuss, `tasks` on records that lead to something someone has to do or decide; each kind of `tasks`, `files` or `comments` by its own name on every entity its records belong to, since its base's name does not admit it (To fix: a kind no entity lists, or whose `attachable` is off); none on a junction, a `catalog` or `computed` entity (To fix), a `parent` child shown on its parent's page, or records a system writes. An entity whose records exist to get someone to act, whatever its name, and that is no kind of the platform's `tasks` goes under To confirm, and so does one for documents or notes that `files` or `comments` would hold | `SKILL.md` → "What someone must act on is a task"; `attachments-and-files.md` → "Which entities get tasks, files and comments", "The platform's tasks, files and comments" |
| A family is the right tool: a classification that can change is an enum, kinds that differ by a few fields stay one entity, and entities that only share field names are not a family | `entity-families.md` → "Choose the right tool" |

### Fields

| Verify | Rule in |
|---|---|
| Names are snake_case, with no abbreviations, and include the noun they describe; none ends in `_id_label` | `fields.md` → "Field Naming Rules", "Field Format Quick Reference" |
| An entity with a lifecycle has one required `enum` named `workflow_state` with a `default_value`, and no second state field (`status`, `state`, `lifecycle_state`). An enum that is not the lifecycle keeps its domain name. Its `title` is never a finding | `fields.md` → "`default_value`" |
| The format fits the value: `number` for money, never `float` or `double`; `precision` of 4 to 6 for tax and FX rates; `markdown` (with `searchable` set) for prose a person writes, `multiline` for plain multi-line text, `text` for one line; `rating` only for star ratings and 5-point scores; no `reference-polymorph` or `jsonlogic-*` on a model's field. A file with a fixed role is a `file` field | `fields.md` → "Field Format Quick Reference", "Choosing a text format" |
| A filter field is named `is_`, `has_` or `filter_`, and its rule fits the filter subset | `multi-reference-and-filters.md` → "Filter fields" |
| A required `enum` has a `default_value`, and `enum_values` are in lifecycle order | `fields.md` → "`default_value`" |
| Every enum entry is an object with a `label`, a `color` (none on an enum of more than six entries that are not states or levels) and, where one fits, an `icon`; `description` only when the label is not self-describing | `fields.md` → "Enum values and labels" |
| Enum colors and icons follow their tables: lowercase hex, no two entries of an enum share a color, red, amber and green only on entries with that meaning, and icons pass the checker | `fields.md` → "Enum colors", "Enum icons" |
| A field that applies only to some values of an enum or boolean (`sold_date` beside a `sold` state) has an `input_type_rule` for those values and, when it is needed there, a validation rule that refuses a missing value, tested by the field's format. A field with no `input_type_rule` for them goes under To confirm | `fields.md` → "Fields that apply only to some enum or boolean values" |
| No two fields of an entity share a `field_order`, and only the audit fields (`updated_at`, `updated_by`, `created_at`, `created_by`) are at 900000 or above | `fields.md` → "All Field Properties" |
| `width` is `default` unless a layout needs another value | `fields.md` → "`width` Values" |
| `unique_value` is set only where duplicates would harm integrity, and is set on a natural key that must not repeat | `fields.md` → "`unique_value`" |
| A value aggregated from child records is a rollup, never a rule or a number kept by hand | `SKILL.md` Golden Rule 8; `rollup-fields.md` |
| A `sum` rollup is a `number` unless overflow cannot happen | `rollup-fields.md` |

### Relationships

| Verify | Rule in |
|---|---|
| A `parent` holds all three questions: the child never exists without its parent, on any path, and never has to outlive it; the people working on the parent create it as part of that work, and other people creating it as their own work make it a `reference`; and nobody, whether they write it or read it, needs to reach it without opening the parent first (nobody cites it by its own number, nobody works or reads these records in a list across parents), and its states only move its parent forward. Otherwise it is a `reference`. A junction has a `parent` field to each entity it relates. A finding names what its fix changes in the app: a `reference` gets a menu entry and leaves the parent's page | `data-modeling.md` → "Choosing the Right Format" |
| No chain of `parent` relationships holds more than three entities (a parent, its child, and that child's child); a junction counts like any other entity. A finding names every entity and every `parent` field of the chain | `data-modeling.md` → "Choosing the Right Format" |
| `reference_delete_mode` follows the delete mode in that section: `cascade` only on a `parent` whose children have no value of their own once the parent is gone and that everyone who may delete the parent may also delete (a child with another `edit_permission`, or with a validation rule that admits fewer people than the parent's own rules, takes `restrict`, and so does every `parent` child with a `workflow_state` of its own); `restrict` on every other `parent`, every required `reference` and every record kept for audit or by law; `clear` only on an optional `reference`; never `cascade` on an `is_a` entity | `data-modeling.md` → "Choosing the Right Format" |
| Every field that refers to another record is a relationship. `vendor_name` beside a `vendors` entity, or a `*_id` with no `reference_table`, is a missing relationship; an external system's identifier stays text | `fields.md` → "Field Naming Rules" |
| A relationship field is `<target_singular>_id`, or names the record's part in the relationship and ends in `_id` (`assigned_user_id`, `manager_id`). A name with no `_id`, such as `owner`, fails | `fields.md` → "Field Naming Rules" |
| `relationship_label` is set and is a domain verb, not `has`, `references`, `belongs to` or `relates to`. Write each one out as the sentence `<Referenced Entity> <label> <Holding Entity>`, naming each side as the test in "Relationship labels" says: one that is not true is written from the wrong side ("Employee is held by License"). Fields from one entity to the same target take different verbs | `data-modeling.md` → "Relationship labels" |
| A junction has a `parent` field to each entity it relates, labeled through to the other end, with `singular_label_parent` and `plural_label_parent` naming the other end | `data-modeling.md` → "Relationship labels", "M:N Junction Tables" |
| A many-to-many held in an array or JSON field, or in numbered fields (`owner_1_id`, `owner_2_id`), is a missing junction | `data-modeling.md` → "M:N Junction Tables" |
| A reference to `users` that a person picks (owner, assignee, approver) is `users:is_active`; a stamp a rule or the platform fills is `users`. The `report note` lines of `module-rbac-setup.ts --slug` name each picked one without a filter (To fix: `update_field` the `reference_table` to `users:is_active`) | `data-modeling.md` → "Relationships to users" |
| A multi-reference reads through a pure junction whose label field is not required, and sits on a plain entity | `multi-reference-and-filters.md` → "Multi-reference fields" |
| Two or more `parent` fields from one child to the same parent each carry their own label pair | `data-modeling.md` → "Relationship labels" |
| A required relationship to another module's entity makes this module depend on that one; it goes under To confirm | `data-modeling.md` → "Relationships to entities of other modules" |
| An entity with no relationship in or out goes under To confirm | `data-modeling.md` → "Agent Workflow Tips" (does the model make sense for the domain) |

### Rules

Only for the entities and fields that carry one.

| Verify | Rule in |
|---|---|
| Each validation rule has a `message` and a snake_case `name` unique within the entity; `code` is distinct within the module | `jsonlogic.md` → "`validation_rules` element shape" |
| A rule that reads `$today`, `$now` or `$user_id` is guarded with `$mode`, unless it should refuse deletes too | `jsonlogic.md` → "Evaluation semantics (per write)" |
| An update-only test uses `$mode`, not `$old != null` | `jsonlogic.md` → "Detecting the operation" |
| Every `has_permission` argument names a permission that exists | `rbac.md` → "Restricted steps (gates)" |
| Each `computed_fields` `name` is a field that exists (a name with no field fills nothing); a `$user_id` or `$now` stamp that fires on every write is insert-only, while one set when the state changes is correct; no stored value is computed from `$today` or `$now`, a stamp of when something happened aside | `jsonlogic.md` → "Computed fields and validation rules" |
| An approval stamp first keeps what an insert into the gated state or a state after it sends | `rbac.md` → "Controls on a gate", control 5 |
| A computed rule that tests its own field returns that field, never `$old.<field>`, which the recalculation after a save turns into the stored value, so the save changes nothing | `jsonlogic.md` → "Evaluation semantics (per write)" |
| A restriction in an `input_type_rule` is also enforced by a validation rule, unless the user said it is cosmetic; an `input_type_rule` on a `required` field goes under To confirm, because the database stops enforcing `required` | `fields.md` → "Dynamic `input_type` via `input_type_rule`" |
| A `select_rule` has a `has_permission` clause for everyone who must still read, admins included; uses `has_permission`, never `require_permission`; reads neither `$old` nor `$mode`; returns a boolean; and shows a bare `null` clause only on rows that are not sensitive | `select-rule.md` |

### To fix or to confirm

A row that fails is **To fix**, unless it may be deliberate. It is **To confirm** when the row says so, when it rests on a judgment about meaning (a class, a `label_parent`, a family, a name that may be fine), or when the difference comes from a choice someone made: names from a catalog spec (`catalog_*_code` set) or from a product the user asked to follow, or hand-made permissions. A problem no row names goes under To confirm.

## Suggest what could be added

Additions are suggestions. The module is correct without them, so they are never findings.

Compare the module with its domain the way `build-module.md` → "Model it like the leading products" says: the same choice of two or three products, the same rule on when to search, and one source, named once: from knowledge of the category, or checked with a search when a search in this session returned the products. The products are the benchmark for structure, not a feature checklist: leave out what only one has, unless the user's goal turns on it. When the domain is not well known, skip the comparison and take suggestions from the module itself.

**Optional entities come first:** up to six, most useful first, that the products agree on and that relate to what the module already holds.

- Look for each one in the instance-wide list first. When another module already holds it, suggest a relationship to that entity instead of a new one. Never suggest a copy of a built-in.
- Say what it holds, which entities it relates to and how ("each Subscription has many Invoices"), and what the user gets from it.

**Then anything else the module would gain:**

- fields the products agree on that it lacks
- an enum repeated on several entities, which could be one `catalog` entity
- a rollup the module lacks: a count or a sum that `build-module.md` → "Decide per entity", Rollups, gives one of its relationships or the tasks of its records
- a step only some users should take that the gate test does not already name, as a gate
- `audit_log` on an entity where change history matters (contracts, financial records, policy data)
- `searchable` on an entity users look up by name
- a navigation order (`name_sort` on every entry) when the module's entities are steps of a process or a cycle that the default order breaks. The default lists the operational entities first, then the catalogs, then the rest, each alphabetically, so catalogs after the operational entities, or entities with no step leading to the next, are no reason for it (`data-modeling.md` → "Navigation order")
- tasks, files or comments on an entity whose records the rules of `attachments-and-files.md` give them and that lacks them
- a `multi-reference` on a pure junction, on the entity whose form people pick from (`multi-reference-and-filters.md`)
- a list people work that the entity lacks as a filter field: the everyday list of a lifecycle, "mine", an approval's queue, a date that drives the work (`rbac.md` → "The access record", question 4), written with `module-rbac-setup.ts --access` from the module's access record
- `markdown` for a `multiline` field that holds prose (a format change in place, low risk)
- a `select_rule` where only some users should see some rows

## Report

One message holds the whole report and closes with the reply hints and the question, then the turn ends. The message has no tool call: every read is done before it. Write for the person who owns the module: plural labels and field titles in plain words, with the technical name in backticks only where a fix needs it. A junction is a connecting record, and a family is described by its business facts (`entity-families.md` → "Vocabulary").

> **Review of \<Module\>:** \<n\> to fix, \<n\> to confirm, \<n\> optional additions. Compared with \<products\>, \<from knowledge of the category | checked with a search\>.

Then the three tables, numbered in one sequence across them, leaving out a table with no rows.

| Table | Columns |
|---|---|
| To fix | #, What, Why it matters, Fix, Risk |
| To confirm | #, What, Why it may be deliberate, Fix if it is not, Risk |
| Optional additions | #, Addition, What it gives you, Relates to, Risk |

- List every finding, never a sample or a top few.
- **Risk** is the tier in `data-modeling.md` → "Safe Evolution Patterns": low, medium or high.
- **Needs a rebuild** replaces the fix when the property cannot change in place: `id_type` (a Typed Number for records people quote by number among them), `id_refentity`, an `is_a` prefix, the format of a core column, a format that changes the column type, the entity a reference points at, or a change into or out of `reference` or `parent`. It is high risk, because the field or entity is dropped and recreated.

Then the access section, in every report, a verified module's too, in the form of `rbac.md` → "The access summary": the access level, the table of what each role of the module does and sees, the entities only an admin can change, the restricted steps, and the entities with a `workflow_state` and no restricted step.

- "Only an admin can change" names each entity whose write tier is the admin tier; in the per-entity shape, one whose `write_<entity>` is included by `<unit>:admin` and not by `<unit>:manage`. Leave the line out when there is none.
- In a `raci` module, a restricted step names the Accountable role from its matrix, or in `documentation` mode the role granted the gate.
- A restricted step also names any person named per record, an approval's controls with its four-eyes rule or that it has none, and the four-eyes rule of any other gate that has one.
- A role that does part of the work says what it writes, which records it sees, what is hidden from it, and that all other records stay visible to it.

End with one line naming the other areas verified with no findings. No diagram, spec or export unless the user asked for one (`SKILL.md` Golden Rule 9).

Close the same message with the reply hints and the question, as plain text. Never ask this with `AskUserQuestion` or a picker, on any host: a dialog can hide the tables the user reads to choose.

> Nothing has been changed yet. To continue, reply with one of these:
>
> - "Apply all the fixes" applies \<numbers of the To fix rows\>.
> - "Apply \<two or three numbers from the tables\>" applies exactly those rows. To confirm rows and optional additions are applied only when you name them.
> - "Leave it" ends the review with no changes.
>
> Which of these should I apply?

Leave out the first hint when no row is To fix.

When nothing is to fix, to confirm or to add, say the module is verified, show the access section, and ask nothing.

Only what the user names is applied:

- "All the fixes" covers the To fix table. A To confirm row or an addition is applied only when named.
- An ambiguous reply, `continue`, `proceed`, silence or a non-interactive run writes nothing.

## After the user picks

Each change runs under the rules that govern it (`SKILL.md` → Quick Decision Guide); this file adds no second set.

- A medium-risk change the user named is confirmed: the report's Risk column was the warning. A **high-risk** change gets its own question first, one at a time, saying what it breaks (`SKILL.md` Golden Rule 5).
- A new entity follows `data-modeling.md` → "Mandatory Creation Order" from the entities on: class and permissions, icon, fields, relationship labels, `label_parent`. It starts empty: applying a review is not a build, so the sample-data question is not asked.
- A missing gate, a role that takes gates, a role that does part of the work, a missing control or a missing `select_rule` of a role: write or update the module's access record with `writeAccess(".tmp_deploy", access)` (`rbac.md` → "Restricted steps (gates)" → "The access record"), covering every `workflow_state` of the module, then run `bun "<skill-folder>/references/module-rbac-setup.ts" --slug <slug> --access .tmp_deploy/access.json`. It writes only what the record calls for and the module lacks, and names each write; never write these with `create_*` or `update_entity` calls. A `raci` module's gate follows "A gate in a `raci` module" instead.
- A missing `logo_color`: take the `color:` line that `bun "<skill-folder>/references/module-rbac-setup.ts" --slug <slug> --dry-run` prints and write it with `update_module`, so only that row is applied.
- `computed_fields`, `validation_rules` and `enum_values` are replaced whole: read the current list and send it back in full with the change.
- Attachments: `update_entity` with the entity's whole `attachables_set` (it replaces the list; `attachments-and-files.md` → "Switching attachments on"). A multi-reference: make the junction's label field optional first, then `create_field` (`multi-reference-and-filters.md`).
- Before a change that depends on the records (adding `unique_value`, removing an enum value, making a field required), read the records it touches. When they block it, say so and leave it for the user to decide: a field made required leaves every record that lacks it refusing its next update (`90258`) until the value is filled in.

Then read back only what changed, and close with what was applied, what was left, and the module's UI link (`{ui_baseurl}/{module_slug}`), with no link to an entity list or a record (`SKILL.md` → "Linking to the web UI").
