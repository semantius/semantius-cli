# Fields (Layer 1)

The fields of an entity: how to name them, which format each takes, how the form shows them, which value a record gets when the writer leaves one out, and every property `create_field` takes. The order of the calls is `data-modeling.md` → "Mandatory Creation Order"; how a field relates two entities is `data-modeling.md` → "Relationships". Three kinds of field have their own references: a file of the record (`attachments-and-files.md`), a field that holds several records of one entity, and a named condition (`multi-reference-and-filters.md`).

## Contents

- [Field Naming Rules](#field-naming-rules)
- [Field Format Quick Reference](#field-format-quick-reference): the formats, icons, colors, reserved field names
- [Choosing a text format](#choosing-a-text-format)
- [Changing a field's format](#changing-a-fields-format)
- [`width` Values](#width-values), [`input_type` Values](#input_type-values), [Dynamic `input_type`](#dynamic-input_type-via-input_type_rule-field-level-jsonlogic)
- [Fields that apply only to some enum or boolean values](#fields-that-apply-only-to-some-enum-or-boolean-values)
- [`unique_value`](#unique_value)
- [`default_value`](#default_value-auto-filled-by-the-platform-authors-only-override): the zero values, required fields on tables with records, [Computed defaults](#computed-defaults)
- [Enum values and labels](#enum-values-and-labels): icons, colors
- [`cube_type` Values](#cube_type-values)
- [Example: Add Fields to an Entity](#example-add-fields-to-an-entity)
- [All Field Properties](#all-field-properties)

> ⚠️ **The #1 field-creation trap: there is no `required` column.** To make a field mandatory, set **`input_type: "required"`** — never `"required": true`. To make it unique, set **`unique_value: true`**. Sending a `required` key to `create_field` fails: the live tool schema has no such field. Likewise **never send `is_nullable`** — the platform computes nullability from `format`. These are the most common "wrote it from memory" errors; the rest of this file gives the full property list.

## Field Naming Rules

- **snake_case, descriptive, no abbreviations:** `customer_email_address`, not `cust_email`.
- **Include the noun the field describes:** `invoice_total_amount`, not `total`.
- **A field that holds a relationship is `<target_singular>_id`, or names the record's part in the relationship and ends in `_id`:** `account_id`, `assigned_user_id`, `parent_case_id`, `manager_id`.
- **Fixed names win:** the lifecycle state field is `workflow_state` (see `default_value` below); reserved names are in the 🛑 note under "Field Format Quick Reference".
- **Only when the user asks to follow a product's names** (to move data to and from it): spell each name the way the product does and convert it with `vendor-names.ts` (`SKILL.md` → Reference Files), never by hand. When your knowledge of the product falls short, read its own API or data-export reference, and use only names those pages confirm.

## Field Format Quick Reference

Choose `format` deliberately on the first pass: what may change later is in "Changing a field's format" below.

| Category | `format` values |
|----------|----------------|
| Text | `string`, `text`, `multiline`, `markdown`, `html`, `code` (see "Choosing a text format") |
| Numbers | `integer`, `int32`, `int64`, `number`, `float`, `double`, use `number` (stored as `NUMERIC(18, scale)`) for every amount of money. Pair with `precision` (digits after the decimal; default `2` suits money, set `4`–`6` for tax/FX rates, `0` for integer-like NUMERIC counts). `float`/`double` are binary IEEE-754 and lose cents on rounding, only use them when the user explicitly requests them or the value is inherently imprecise (scientific measurements, ML scores, GPS coordinates) |
| Dates/Time | `date`, `time`, `date-time`, `duration` |
| Boolean | `boolean` |
| Choice | `enum` (also set `enum_values`: each entry an object with a `value`, a `label`, a `color` and an `icon`, and an optional `description`, e.g. `[{"value": "draft", "label": "Draft", "color": "#64748b", "icon": "file-pen"}, {"value": "on_hold", "label": "On hold", "color": "#f59e0b", "icon": "circle-pause"}]`; see "Enum values and labels" below). Never for a date, a real number or an amount, however few distinct values it has: those are `date` / `date-time` or `number` |
| Display | `color` (an HTML color), `icon` (a Lucide icon name or an icon URL, see below), `rating` (an integer 0–5, `0` = not rated; use for star ratings and 5-point scores, never for general integers) |
| Structured | `json`, `object`, `array`, `jsonlogic` |
| Identifiers | `uuid`, `email`, `uri`, `url` |
| Binary | `binary` (stored as `BYTEA`) |
| A file that belongs to the record itself | `file` (one file per field; the bytes are stored apart from the record: `attachments-and-files.md` → "Field or attachment") |
| Other text formats | `jsonata`, `password`, `uri-reference`, `iri`, `iri-reference`, `uri-template`, `idn-email`, `hostname`, `idn-hostname`, `ipv4`, `ipv6`, `regex`, `json-pointer`, `json-pointer-uri-fragment`, `relative-json-pointer`, `byte` |
| A record that stands on its own | `reference` + `reference_table` |
| A part of its parent | `parent` + `reference_table` |
| Several records of one entity, picked in one field | `multi-reference` + `reference_table` naming the junction (`multi-reference-and-filters.md`) |
| A named condition the records are filtered by | `filter` + `filter` (`multi-reference-and-filters.md`) |
| The platform's own columns, never on a model's field | `reference-polymorph` (a record reference, `attached_to`), `jsonlogic-select`, `jsonlogic-filter`, `jsonlogic-validation`, `jsonlogic-computed`, `jsonlogic-input-type`, `jsonlogic-rollup` (the rule columns of `entities` and `fields`; each is checked like `jsonlogic`). `call-file.ts` refuses them on `create_field` |

> ℹ️ **The other text formats are plain `TEXT` columns.** Each one chooses the form control; the database does not check the shape of the value. `password` only masks the input: the value is not hashed and reads return it like any other field, so never describe it as secure storage.

> ℹ️ **Colors are written as hex.** A `color` field, the `color` of an enum entry and a module's `logo_color` accept any HTML color; write lowercase `#rrggbb` (e.g. `#22c55e`). An enum entry's `color` is `"none"` on an enum that "Enum colors" leaves without colors. A value read back from the platform is kept as it is.

> ℹ️ **Icons are Lucide icons.** An `icon` field, the `icon` of an enum entry and the `icon_name` of a module or entity take a Lucide icon name in kebab-case (e.g. `circle-check`, `users`, `shopping-cart`; never the PascalCase React component name `CircleCheck`), or an icon URL. The UI always uses the latest Lucide release, so every current icon is available.
>
> - **Find every name in one call.** Put every label in one `--batch -` call. Each label maps to an array of up to five queries of one or two words each, most specific first:
>
>   ```bash
>   echo '{"Vendors":["store","building"],"Contracts":["file signature","file text"]}' | bun "<skill-folder>/references/lucide-icon-finder.ts" --batch -
>   ```
>
> - **Take the first icon, in query order, that fits the meaning.** A query of several words matches only icons that have them all. If every query of a label returned `(none)`, run that label once more with other single words. If none fits, the icon of an enum entry and the `icon_name` of a new entity are `"none"`, and a module icon is `box`.
> - Plain arguments (`lucide-icon-finder.ts "user plus" user person "contact card"`) are alternatives for **one** meaning. Each icon is listed only once across them, so several labels never go in plain arguments.
> - **Names are checked where they are written.** `call-file.ts` refuses an `icon_name` or an enum entry's `icon` that is not a Lucide icon, and a new entity or an enum entry without one; `writeModel` refuses them before it writes, and `module-rbac-setup.ts` refuses such an `--icon`. A URL always passes, and so does `"none"`, which says that no icon fits: `call-file.ts` removes it before it sends the payload, so the platform stores no icon. An icon written any other way (a value in an `icon` field of a record) is confirmed with `bun "<skill-folder>/references/lucide-icon-checker.ts" <name…>` (exit 1 names the unknown ones).
> - From another skill the folder is `"<skill-folder>/../use-semantius/references/"`.
>
> Both scripts need no network: they read `lucide-icon-tags.json`, a snapshot of a Lucide release bundled next to them, so an icon added to Lucide after that release is reported unknown, as is a deprecated Lucide alias such as `building-2` (use `building-complex`); pick another name.

> 🛑 **Any field with `reference_table` MUST use `format: "reference"`, `"parent"` or `"multi-reference"`, and each of them needs one. Never combine `reference_table` with scalar formats (`integer`, `uuid`, `string`, etc.). This will always fail.**

> 🛑 **Reserved field names.** A `field_name` must **not** start with `_` (reserves the entity's own `_label`); the platform rejects it on create and on rename (`90224`). A name ending in `_id_label` is accepted, but it shadows the generated `<fk>_label` companion of the FK `<fk>` when both exist, so avoid it. Plain `*_label` names (e.g. `status_label`) remain allowed. A name ending in `_get` or `_set` is refused (`91105`): those are the read and the write of a multi-reference. A filter field's name starts with `is_`, `has_` or `filter_` (`90928`).
>
> **A field name has to fit with its table name.** The table name (`<table_name>_ext` for an `is_a` / `has_a` entity), the field name and 10 bytes must fit in 63 bytes (`90276`, on create and on rename), for every field, `created_at` included; `call-file.ts` and `writeModel` check it before sending.

## Choosing a text format

All six text formats are a Postgres `TEXT` column; the format selects the form control and how the value is shown.

| The field holds | `format` | `searchable` |
|---|---|---|
| A short value on one line: a name, a title, a code, a tag | `text` | `true` by default (`string` is the same control, not searchable by default) |
| Prose a person writes and reads: a description, notes, a resolution, an article's body | `markdown` | write `true` (a markdown field is not searchable unless it says so) |
| Plain text over several lines that is not prose: an address, a list of codes pasted in | `multiline` | `true` by default |
| Content that arrives as HTML: the body of an email taken in | `html` | `false` by default; write `true` to search it |
| Source code or configuration | `code` | `false` by default |

- **`markdown` is the format for prose.** The web app shows it formatted, as it shows the platform's comments. `call-file.ts` refuses a `markdown` field that leaves `searchable` out, so each one states whether people search it.
- **`searchable` defaults by format.** A field that leaves it out is searchable when it is `text` or `multiline` (a rollup excepted), and not otherwise. Making a field searchable on a table that has records rebuilds the table's search index, which rewrites the table: on a large table that people do not search by that field, send `searchable: false`.
- **A CSV import keeps `multiline`** for long text: text that arrives from a file is plain text, not Markdown (`semantius-importer`).

## Changing a field's format

A format can change after creation on a managed entity **only to a format that maps to the same physical Postgres column type**: `text → multiline → markdown → html` (all `TEXT`) is accepted by `update_field`. Any other change is refused with `90223` (`text → date`, `integer → number`, `int32 → int64`, `date → boolean`): drop and recreate the field instead. The format-to-type table is under "`default_value`" below.

- **A field never changes into or out of `reference` or `parent`** (`90289`), and the entity a `reference` or `parent` points at never changes either: only the filter after the colon may (`multi-reference-and-filters.md` → "Reference filters"). To point at another entity, delete the field and create a new one.
- **A `file`, `filter` or `multi-reference` field keeps its format** (`90290` for a file, `90925` for a filter, `91104` for a multi-reference); so does its whole `reference_table` on a multi-reference (`90289`).
- **Core columns never change format:** a field with a core `ctype` (the key, the label column, the audit fields) keeps its format, even to one with the same type (`90219`), and its default value is locked too (`90220`), except the label column's. So a label column can never become an `enum`, even though both are `TEXT`.
- `call-file.ts` refuses each of these on `update_field`, reading the field as the host has it. A change that passes still re-renders the form, so pick the format deliberately on the first pass.

## `width` Values

| Value | Use |
|-------|-----|
| `default` | **Default, always use this** unless a specific layout requirement exists |
| `s` | Small (short text, booleans, status badges) |
| `m` | Medium |
| `w` | Wide (long text, descriptions) |

## `input_type` Values

| Value | Meaning |
|-------|---------|
| `default` | Standard editable input, use for most fields |
| `required` | Editable and mandatory, enforced by the platform, not only in the UI |
| `readonly` | Displayed but not editable, **never import into this** |
| `disabled` | Grayed out, not editable, **never import into this**, except an approval stamp on a record created past its step (`rbac.md` → "Controls on a gate", control 5) |
| `hidden` | Not shown in forms |

> ℹ️ The composed-label columns `_label` / `<fk>_label` are **always** platform-owned and read-only regardless of `input_type` — they are read-time projections, never authored fields, so this table does not apply to them. Never write or import into them.
>
> ℹ️ **A computed, rollup or filter field keeps the `input_type` its author set.** The form shows a visible one disabled because of its `ctype` (`computed`, `computed_label`, `rollup`, `filter`), so it needs no `disabled`; the platform overwrites a value a write sends to a computed field unless the rule returns the field itself (`jsonlogic.md`). A filter field is never written.

## Dynamic `input_type` via `input_type_rule` (field-level JsonLogic)

Every field carries an optional `input_type_rule` JsonLogic object that overrides the
static `input_type` per record at form-render time. UI-only and fails open — a field
rendered `hidden` / `readonly` is still writable via API; server-side enforcement
belongs in `validation_rules` (see `jsonlogic.md`). A non-empty rule also removes the
database check of `required` for that field, because the rule can turn `required` off per record.
Use it whenever a field's input mode depends on the record: required, readonly, disabled or hidden in some states and editable in others (for example `rejection_reason`, needed while `workflow_state` is `rejected`: the rule returns `required` in that state and `hidden` otherwise, as the next section says). The `input_type_rule` only shapes the form, so also add a `validation_rules` entry on the entity that enforces the same condition for every caller, unless the user says the restriction is cosmetic. For `rejection_reason`: `{"code": "99010", "name": "rejection_reason_when_rejected", "message": "A rejected request needs a rejection reason.", "jsonlogic": {"if": [{"==": [{"var": "$mode"}, "delete"]}, true, {"if": [{"==": [{"var": "workflow_state"}, "rejected"]}, {"!=": [{"var": "rejection_reason"}, ""]}, true]}]}}`, and the field's `input_type_rule` is `{"if": [{"==": [{"var": "workflow_state"}, "rejected"]}, "required", "hidden"]}`. Read a field with `{"var": "<field>"}`, never as a bare string.
→ Full reference: `jsonlogic.md`.

## Fields that apply only to some enum or boolean values

A required pass before the write, in a build and whenever a field, an enum or a boolean is added to an entity. For every `enum` and `boolean` of the entity, `workflow_state` first, name the fields that make sense only for some of its values: `sold_date` and `sale_price` when the record is `sold`, `rejection_reason` when it is `rejected`, `recurrence_interval` when `is_recurring` is on. A field that applies to every value, or that is useful before the value is reached (`target_close_date`), stays plain. List every value where the field applies, later states included: `approved_at` still applies once the record is `closed`.

Each such field gets an `input_type_rule`, by how it is filled in those values. Its static `input_type` stays `default`, never `required`.

| In those values the field is | The rule returns there | The rule returns otherwise | Validation rule |
|---|---|---|---|
| Needed, filled in by the user | `required` | `hidden` | Yes |
| Optional, filled in by the user | `default` | `hidden` | No |
| Filled by a `computed_fields` rule | `readonly` | `hidden` | No |

The rule is `{"if": [{"==": [{"var": "workflow_state"}, "sold"]}, "required", "hidden"]}`, or with several values `{"if": [{"in": [{"var": "workflow_state"}, ["approved", "closed"]]}, "readonly", "hidden"]}`, or on a boolean `{"if": [{"==": [{"var": "is_recurring"}, true]}, "required", "hidden"]}`.

An `input_type_rule` never blocks a write, so the validation rule on the entity is what refuses a missing value. Write one per set of values, naming every field needed there, guarded with `$mode` so a record written before the rule can still be deleted. A new entity carries it on `create_entity`; an existing one takes `update_entity` with its full list. Hiding needs no validation rule: a value left behind when the record moves on stays stored, and a form cannot clear a hidden field.

What counts as empty depends on the format, because only five formats can be `NULL` (see "`default_value`"):

| Format | Empty value | The value is set when |
|---|---|---|
| `date`, `time`, `date-time`, `uuid`, `reference` | `NULL` | `{"!=": [{"var": "<field>"}, null]}` |
| `number`, `float`, `double`, the integer formats, `rating` | `0` | `{"!=": [{"var": "<field>"}, 0]}` |
| Text formats and `enum` | `''` | `{"!=": [{"var": "<field>"}, ""]}` |
| `file` | `{}`, no file | `{"!=": [{"var": "<field>.sha256"}, null]}` |

A needed number for which 0 is a real value and a needed `boolean` cannot be told from empty, so they stay out of the validation rule. So does a needed `duration`, `binary` or JSON field (`json`, `object`, `array`, `jsonlogic`): the kit does not test their empty value, and `isSet` refuses them, as it refuses a `boolean`. A `multi-reference` and a `filter` have no column, so they hold nothing to test. Worked example: `jsonlogic.md` → "Dynamic `input_type` via `input_type_rule`".

## `unique_value`

Set `unique_value: true` only when duplicates would cause data integrity issues (e.g., `email` on contacts, external system keys).

It creates a partial unique index: `NULL` is exempt for every format, and `''` too for the formats stored as text, so any number of records can leave the field empty. To refuse an empty value as well, set `input_type: "required"`.

**A `reference` with `unique_value` is a one to one.** Each target record is pointed at by one record at most, a second is refused (`23505`), and records with no value are not compared. Unlike a `has_a` extension (`entity-families.md`), which is fixed when the entity is created, it is an ordinary field with its own key.

> ⚠️ Adding `unique_value: true` to an **existing** field is medium-risk, will fail if duplicates exist. Warn the user and suggest deduplication first.

## `default_value`: auto-filled by the platform; authors only override

When `default_value` is blank, the column-add trigger gives a NOT NULL column the zero value of its type, chosen by `format`:

| Format | PostgreSQL type | Auto-default when `default_value` is blank |
|---|---|---|
| `string`, `text`, `multiline`, `email`, `url`, `color`, `icon`, …  | `TEXT` | `''` |
| `int32`, `int64`, `integer` | `INTEGER` / `BIGINT` | `0` |
| `rating` | `INTEGER` | `0` (not rated). The database does not check the 0–5 range (a client library does) and refuses only `0` on a required rating; a required rating needs a value from 1 to 5 |
| `number` | `NUMERIC(18, scale)` | `0.0` |
| `float` | `REAL` | `0.0` |
| `double` | `DOUBLE PRECISION` | `0.0` |
| `boolean` | `BOOLEAN` | `FALSE` |
| `json`, `jsonlogic`, `object`, `jsonlogic-*` | `JSONB` | `'{}'` |
| `file` | `JSONB` (the file's metadata; its bytes in `<table>_blobs`) | `'{}'`, no file. A file field takes no `default_value` (`90294`) |
| `array` | `JSONB` | `'[]'` |
| `duration` | `INTERVAL` | no time (0 seconds) |
| `binary` | `BYTEA` | no bytes, which a required binary refuses (`90258`) |
| `date-time`, `date`, `time`, `uuid`, `reference` | `TIMESTAMPTZ` / `DATE` / `TIME` / `UUID` / key type | none: the column allows NULL |
| `enum` | `TEXT` (with CHECK) | `''`: a required enum refuses it (`90258`), so give it a `default_value` |
| `multi-reference`, `filter` | none: the field has no column | none; a default is refused (`91104`, `90925`) |

Nullability is also computed by format (via the platform's `is_nullable()` rule): **only `reference`, `date`, `time`, `date-time` and `uuid` allow NULL**. Every other format is `NOT NULL`, with the zero value above when `default_value` is blank. A required field refuses a missing value (`90258`), NULL in these five formats. Non-required fields accept `''`/null as a backfill.

**Rule:** `default_value` is optional on `create_field`. Set it when the zero value is wrong for the domain (a non-zero starting balance, a specific seed string) and always on a required `enum`.

- **A required enum has no automatic default.** With no `default_value` the default is `''`, which a required enum refuses (`90258`): every write must send a value. Pass `default_value` (the value, never the label). The order of `enum_values` only affects display; list values in lifecycle order (`draft`, `pending`, `new`, `open`, `active` first) for that reason.
- **The lifecycle state field is named exactly `workflow_state`.** An entity with a lifecycle (an ordered set of states a record moves through, such as `draft` → `submitted` → `approved`) stores it in one required `enum` field named `workflow_state`: `enum_values` are the states in order, `default_value` is the initial state. Never `status`, `state` or `lifecycle_state`. Gates, `value_changed` rules and `process_gates.state_column` refer to this name. On an entity with a `workflow_state`, every other enum keeps its domain name, even one whose values look like states. On an entity without one, an enum whose name ends in `phase` or `lifecycle`, or whose values are the states of a lifecycle, is that lifecycle, and `writeModel` refuses it under any other name. Before creating it, read the entity's fields and do not add a second state field when `workflow_state` exists.
- **Title it with the domain's word for the state.** The name is fixed; the title is not: the word people in the domain use for where a record stands, such as "Stage" or "Status". "Workflow State" is the title when no domain word fits.
- **Limits.** A `default_value` has at most 200 characters, with no `;`, `--` or `/*`. A default worked out on each insert is listed under "Computed defaults" below; any other text is a fixed value cast to the column's type.
- **`default_value` is stored as text**, whatever the format. A number or boolean is converted (`1` is stored as `"1"`, `true` as `"true"`), and a JSON array or object as its JSON text. Give a value that fits the format: a whole number for an integer field, `true` or `false` for a boolean, valid JSON for a JSON field. Example: a required `integer` field `seats_purchased` with a `>= 1` rule takes `"default_value": "1"` (or `1`), because the auto-default `0` would break the rule.
- **A required field on a table with records.** A field can be added as required, or made required, while records lack a value for it. Those records stay readable, and every update of one is refused (`90258`) until the update fills the value in, so with no usable `default_value` fill the existing records in the same change or right after it. The one refusal is a `parent` field whose default is the signed-in user, added to a table with records (`90259`).
- **A required field on an entity whose records the platform creates itself** (`users` at a first sign-in, `user_roles`, `role_permissions`, `raci_events`, and the platform's catalog entities) needs a `default_value` that fills it (`90216`); the signed-in user's default does not count. Require it in the form with an `input_type_rule` instead.
- **There is no settable `is_nullable` flag** — nullability is computed purely from `format` (the `is_nullable()` rule above): only `reference`, `date`, `time`, `date-time` and `uuid` are nullable. For every other format the column is NOT NULL regardless of `input_type`; declaring the field optional doesn't make it nullable.

A required enum on a possibly-non-empty entity always includes `default_value`. `.tmp_deploy/departments-fields.json`:

```json
{
  "data": {
    "table_name": "departments",
    "field_name": "workflow_state",
    "title": "Status",
    "format": "enum",
    "enum_values": [
      {"value": "active", "label": "Active", "color": "#3b82f6", "icon": "circle-play"},
      {"value": "inactive", "label": "Inactive", "color": "#64748b", "icon": "circle-slash"}
    ],
    "default_value": "active",
    "input_type": "required",
    "width": "default"
  }
}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/departments-fields.json
```

### Computed defaults

The platform works these out for each record a write creates. Write the word on its own:

| Format | `default_value` | A record that leaves the field out gets |
|---|---|---|
| `date` | `today`, `tomorrow`, `yesterday` | that day, in UTC |
| `date-time` | `now`; `today`, `tomorrow`, `yesterday` | the moment of the insert; midnight UTC of that day |
| `time` | `now` | the time of day of the insert, in UTC |
| `uuid` | `gen_random_uuid()` | a new UUID |
| `reference` or `parent` to `users`, with or without a filter (`users:is_active`) | `CURRENT_USER` | the signed-in user's id |

- **Other spellings mean the same.** `$today`, `$now`, `$user_id`, `CURRENT_DATE`, `now()` and the other SQL date and time keywords, in any case, are read the same where the format fits, and a live field may carry any of them. Write the words above: a shell expands `$today` in an unquoted heredoc and leaves an empty default. A day word with anything else (`today + 7`, `tomorrow 09:00`), and `today`, `tomorrow` or `yesterday` on a `time` field, which takes only `now`, are refused (`90284`).
- **A default cannot count days.** A date some days after the insert is sent by the writer. A date that follows from another stored date of the record is a computed field (`jsonlogic.md` → "Date operators"), never one computed from `$today`.
- **`CURRENT_USER` is the signed-in user only on a `reference` or `parent` field to `users`.**
  - A value the write sends wins, an explicit `null` included, so the writer can name another user.
  - A write with no signed-in user leaves it NULL, so a required field refuses that write (`90258`).
  - Records that already exist never take it. Added to a table with records, it leaves those records empty: a required `reference` is added, and every update of those records is refused (`90258`) until the value is filled in; a `parent` one is refused there (`90259`), so it is added only while the table is empty.
  - On any other field the platform refuses it (`90283`), except on a text field, where it stores the database role name, the same for every user; `call-file.ts` refuses that. `$user_id` the platform refuses on every field but a `reference` or `parent` to `users`, a text field included.
- **Who opened a record.** Who created a record is the built-in `created_by`, which the database records and no field repeats. The field that records who opened, requested or reported a record is a `reference` to `users:is_active` with `default_value` `CURRENT_USER` and `input_type` `default`: the form starts with the signed-in user, and the writer can name another, which `created_by` never allows. It is named for the domain's verb, `<verb>_by_user_id`, and an entity has one. A four-eyes rule that bars this person from a step names it in `"notBy"` (`rbac.md` → "Controls on a gate").
- **Whose record it is, or who works on it.** A field that names the owner or the assignee (`owner_user_id`, `assigned_user_id`) may default to `CURRENT_USER` where the people who create the records also work them (a personal task list). A field that a role doing part of the work leaves to others has no default: a ticket a requester files would name the requester as its assignee, and the access record refuses it (`rbac.md` → "Roles that do part of the work"). A field that names who approves a record or takes a step has no default.

## Enum values and labels

An `enum_values` entry is an object: a `value`, a `label`, a `color` (an HTML color), an `icon` (a Lucide icon name) and an optional `description`. The platform also takes a plain value (`"draft"`), which the web app shows raw, with no label, color or icon; `call-file.ts` and `writeModel` refuse one. **Records store the value; the label, description, color and icon are only what the UI shows.** Rules:

- Write every entry as an object with a `label`, a `color` and an `icon`. The label is the value in words, in sentence case (`{"value": "checked_out", "label": "Checked out"}`), or the full term for a code or an abbreviation (`{"value": "nda", "label": "Non-disclosure agreement"}`); an entry without a label shows its raw value. The color follows "Enum colors" below.
- **Give every entry of every enum an `icon` that fits its meaning.** Take it from "Enum icons" below; put every label that fits no row there in one `lucide-icon-finder.ts --batch -` call ("Icons are Lucide icons"). When the finder finds nothing that fits, the entry's icon is `"none"`. Never write an icon name from memory: `call-file.ts` refuses one that is not a Lucide icon.
- **`"none"` says that nothing fits.** It is the `icon` of an entry that no icon fits and, on an enum that "Enum colors" leaves without colors, the `color` of every entry. It goes only in a payload that `call-file.ts` sends, or in a file `writeModel` writes for it: `call-file.ts` removes it before it sends the payload, so the stored entry has no icon or no color. `call-file.ts` and `writeModel` refuse an entry without a `label`, an `icon` or a `color`, a color that is neither a lowercase hex nor `"none"`, and two entries of one enum with the same color.
- `description` is the exception: add it only when the label is not self-describing (an internal code, a term of art, two choices a user could confuse). A label like "Approved" needs none.
- Never an object map like `{"draft": "Draft"}`: `enum_values` is always an array.
- Writes, filters, `default_value` and JsonLogic compare against the **value**, never the label. Only the value reaches the CHECK constraint and the column default.
- Reading `enum_values` back (or the `enum` list of a property in `get_schema`) returns the entries as stored, so an object comes back as an object with any `description`, `color` and `icon` it carries, without the `"none"` values: take its `value`. `get_schema` also lists `""` for an enum that is not required.
- Changing only a label, description, color or icon is cosmetic (records keep their values); adding, removing or renaming a value is a schema change (see `data-modeling.md` → "Safe Evolution Patterns").
- `update_field` replaces the whole `enum_values` array, so send every entry back with all of its keys, through `call-file.ts`. An entry read back without an `icon` or a `color` gets one by the rules below, or `"none"` where they give none: `call-file.ts` refuses it without them. Removing a value still in use is refused (`23514`).

`.tmp_deploy/contracts-fields.json`:

```json
{"data": [
  {"table_name": "contracts", "field_name": "contract_type", "title": "Contract Type", "format": "enum",
   "enum_values": [
     {"value": "msa", "label": "Master services agreement", "color": "#3b82f6", "icon": "handshake"},
     {"value": "nda", "label": "Non-disclosure agreement", "color": "#ec4899", "icon": "lock"},
     {"value": "sow", "label": "Statement of work", "color": "#14b8a6", "icon": "clipboard-list"}
   ],
   "default_value": "msa", "input_type": "required", "width": "default"},
  {"table_name": "contracts", "field_name": "workflow_state", "title": "Status", "format": "enum",
   "enum_values": [
     {"value": "draft", "label": "Draft", "color": "#64748b", "icon": "file-pen"},
     {"value": "on_hold", "label": "On hold", "color": "#f59e0b", "icon": "circle-pause", "description": "Waiting for the counterparty to countersign"},
     {"value": "signed", "label": "Signed", "color": "#22c55e", "icon": "circle-check"}
   ],
   "default_value": "draft", "input_type": "required", "width": "default"}
]}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/contracts-fields.json
```

### Enum icons

Take the icon of the row whose meaning the entry's label carries. Put every label that fits no row in one `lucide-icon-finder.ts --batch -` call and take the first hit that clearly matches the meaning; when none does, the icon is `"none"`.

| Entry meaning | `icon` | Entry meaning | `icon` |
|---|---|---|---|
| draft, new | `file-pen` | approved, done | `circle-check` |
| submitted | `send` | completed | `check-check` |
| in review, pending, waiting | `clock` | active, in use | `circle-play` |
| upcoming | `calendar-clock` | on hold, suspended, idle | `circle-pause` |
| renegotiated | `refresh-cw` | blocked | `ban` |
| trial | `hourglass` | canceled, failed | `circle-x` |
| rejected | `x` | expired, retired, revoked, inactive, void | `circle-slash` |
| overdue | `circle-alert` | on leave | `tree-palm` |
| disputed | `scale` | left | `log-out` |
| low (level) | `signal-low` | medium (level) | `signal-medium` |
| high (level) | `signal-high` | critical (level) | `siren` |
| paid | `circle-dollar-sign` | | |

### Enum colors

Write each hex in lowercase, exactly as listed. No two entries of one enum share a color.

**Enums whose values are states or levels**, `workflow_state` among them, take each entry's color by its meaning. When two or more entries share a meaning (`submitted` and `in_review` are both waiting), the first takes the `color`, the next ones the shades in order:

| Entry meaning | `color` | Shades |
|---|---|---|
| draft, new, initial | `#64748b` | `#475569` · `#94a3b8` |
| active, open, in progress | `#3b82f6` | `#2563eb` · `#60a5fa` |
| waiting, on hold, pending | `#f59e0b` | `#d97706` · `#fbbf24` |
| done, approved, closed as success | `#22c55e` | `#16a34a` · `#4ade80` |
| canceled, failed, rejected | `#ef4444` | `#dc2626` · `#f87171` |
| levels: low · medium · high · critical | `#64748b` · `#3b82f6` · `#f59e0b` · `#ef4444` | |

Past the listed shades, a further entry of that meaning gets another shade of the same hue that the enum does not use yet.

**Every other enum:** an entry whose label carries one of the meanings above takes that color (`approved` → `#22c55e`). Red, amber and green go only to such entries, never to an entry whose label does not relate to them (never red for `approved`). Every other entry takes the next color of this set that the enum does not use yet, in order:

| # | Color | `color` |
|---|---|---|
| 1 | blue | `#3b82f6` |
| 2 | pink | `#ec4899` |
| 3 | teal | `#14b8a6` |
| 4 | slate | `#64748b` |
| 5 | cyan | `#06b6d4` |
| 6 | purple | `#a855f7` |

Purple is last because next to blue it is easy to miss; an enum with few entries never gets it. An enum of more than six entries whose values are not states or levels takes no colors: the `color` of every entry is `"none"`, because past the six colors of the set a color does not tell its entries apart. `call-file.ts` refuses `"none"` on a `workflow_state`, on an enum of six or fewer entries, and beside a color in the same enum.

## `cube_type` Values

Controls how a field participates in OLAP cube generation (only relevant when the entity has `cube_mode: "auto"`).

| Value | Meaning |
|-------|---------|
| `disabled` | Field excluded from cube |
| `auto` | **Default.** System infers dimension or measure from `format` |
| `dimension` | Explicit grouping axis (e.g. category, region, status) |
| `measure` | Explicit numeric aggregation (e.g. revenue, count) |

When to set `cube_type` explicitly:

- `dimension`: categorical fields the user will group or filter by (status, country, product type)
- `measure`: numeric fields the user will aggregate (amount, quantity, duration)
- `disabled`: fields that should be excluded from cube queries even if `cube_mode: "auto"` is set on the entity (e.g. internal audit fields, raw foreign keys)
- `auto`: default; leave unset unless the system inference is incorrect

## Example: Add Fields to an Entity

All new fields of an entity go into **one** `create_field` call — `data` is an array, and the items may carry different keys (`searchable` on the `markdown` one, `precision` on another, `enum_values` + `default_value` on a third; a key omitted from an item takes the column default). One request, one transaction, one array back. `.tmp_deploy/products-fields.json`:

```json
{
  "data": [
    {
      "table_name": "products",
      "field_name": "description",
      "title": "Description",
      "format": "markdown",
      "width": "default",
      "input_type": "default",
      "searchable": true
    },
    {
      "table_name": "products",
      "field_name": "price",
      "title": "Price",
      "format": "number",
      "precision": 2,
      "width": "default",
      "input_type": "default"
    },
    {
      "table_name": "products",
      "field_name": "workflow_state",
      "title": "Status",
      "format": "enum",
      "enum_values": [
        {"value": "draft", "label": "Draft", "color": "#64748b", "icon": "file-pen"},
        {"value": "active", "label": "Active", "color": "#3b82f6", "icon": "circle-play"},
        {"value": "discontinued", "label": "Discontinued", "color": "#475569", "icon": "circle-slash"}
      ],
      "default_value": "draft",
      "width": "default",
      "input_type": "required"
    }
  ]
}
```

```bash
bun "<skill-folder>/references/call-file.ts" create_field .tmp_deploy/products-fields.json
```

No `field_order`: the platform places each new field after the entity's existing fields, in array order, so list the items in the order they should display.

Three separate `create_field` calls for the three fields would be three round trips with no atomicity — the failure the batching rule (Golden Rule 7) names. Duplicate check first, in one read: `read_field '{"filters": "table_name=eq.products&field_name=in.(description,price,workflow_state)"}'`.

## All Field Properties

| Property | Type | Notes |
|----------|------|-------|
| `table_name` | string | Target entity, required |
| `field_name` | string | Snake_case identifier. Renaming is supported but think twice: views, integrations, and saved queries reference the field by name. What a rename changes in rules: `data-modeling.md` → "Safe Evolution Patterns" → High-Risk. |
| `title` | string | Human-readable label shown in UI; left out, the platform writes the field name in words |
| `description` | string | Explains what the field represents |
| `format` | string | See "Field Format Quick Reference". Changeable only within the limits of "Changing a field's format". |
| `width` | string | `default` (default), `s`, `m`, `w` |
| `input_type` | string | `default`, `required`, `readonly`, `disabled`, `hidden` |
| `field_order` | integer | Display position in the UI. **Omit it on create**: the platform gives each new field the next position after the entity's existing fields, in array order. Set it only to put a field at a specific position (on create, or later with `update_field`), and read the entity's live `field_order` values first: the auto-created fields already hold positions (the label field sits at 20), and a tie is not an error, the UI just renders the tied fields in an unpredictable order. Choose a value strictly between the two live neighbors the field should sit between (e.g. 25 between 20 and 30), or above the highest value below 900000 to put it last. The automatic numbering ignores values from 900000 up (the audit fields sit from 999990 to 999998: `updated_at`, `updated_by`, `created_at`, `created_by`); keep every other field below 900000. |
| `searchable` | boolean | Adds this field to the entity's full-text search index. Left out, `true` for `text` and `multiline` (a rollup excepted) and `false` otherwise; see "Choosing a text format". Refused on a filter and a multi-reference |
| `unique_value` | boolean | Enforces uniqueness at database level through a partial unique index: for string formats, `NULL` and `''` are exempt. See `### unique_value` above. |
| `enum_values` | array | Required when `format: "enum"`: the allowed entries, each an object with a `value`, a `label`, a `color`, an `icon` and an optional `description`. Records and `default_value` hold the value, never the label; never an object map. See "Enum values and labels" above. |
| `precision` | integer (0–18) | For `format: "number"` only, number of digits after the decimal point in the generated `NUMERIC` column. Defaults to `2` (suits money and most measured quantities). Set higher (e.g. `4`–`6`) for tax rates, FX rates, or scientific values; `0` for integer-like counts that still want NUMERIC semantics. A change on an existing field alters the column: lowering it rounds the stored values, and any change rewrites the table under an exclusive lock (see `data-modeling.md` → "Safe Evolution Patterns"). |
| `default_value` | string | Override for the platform's auto-default. Only set when the auto-default is wrong for the domain. See `### default_value` above for the auto-default table per format, the 200-character limit and the computed defaults. Stored as text: a number or boolean is converted (`1` → `"1"`, `true` → `"true"`), a JSON array or object to its JSON (`{}` → `"{}"`). |
| `reference_table` | string | On a `reference` / `parent` field: the target entity's `table_name`, or `<table>:<field>` to narrow its pick list to the records where a boolean or filter field of the target is true (`users:is_active`). The entity part never changes (`90289`). On a `multi-reference`: its junction, `<junction>` or `<junction>:<parent field>`, which never changes. A value read back may carry the colon: the entity is the part before it (`multi-reference-and-filters.md`) |
| `reference_delete_mode` | string | `restrict`, `clear`, or `cascade`; left out it reads back `''`, which acts as `restrict`. On an `is_a` entity never `cascade` (`90249`): set `restrict` or `clear` explicitly, on `parent` fields too. A multi-reference takes none (`91104`). |
| `filter` | object | On a field of format `filter` only: `{"filter": <JsonLogic>}`, the condition (`multi-reference-and-filters.md` → "Filter fields"); `{}` on every other field |
| `ctype` | string | Set by the platform (`id`, `label`, `computed_label`, `audit`, `core`, `attached_to`, `rollup`, `computed`, `filter`). A client sets only `assignee`, on a reference to `users` or `roles` of an attachable entity (`attachments-and-files.md`), and clears it with `""`; `call-file.ts` refuses any other value |
| `relationship_label` | string | Verb for the relationship, set on every `reference` and `parent` field in the same `create_field` call that creates it; omitted, the platform writes `has`. Read it as `<Referenced Entity> <label> <Holding Entity>` (e.g. `"employs"` on `employees.department_id`). Used as the arrow label in module diagrams and in navigation labels. See `data-modeling.md` → "Relationship labels". |
| `singular_label_parent` | string | `parent` fields only. The noun in the add button of this field's child list on the parent's page: `"Permission"` gives "Add Permission". |
| `plural_label_parent` | string | `parent` fields only. The title of the button on the parent's page that opens this field's child list: `"Permissions"` gives "Permissions…". Empty, the button uses the child entity's plural label (an Entity page shows "Fields…"). Set the pair on every `parent` field of a junction, and when one child has two or more `parent` fields to the same parent. See `data-modeling.md` → "Relationship labels". |
| `cube_type` | string | OLAP cube participation: `disabled`, `auto` (default), `dimension`, `measure`. See `### cube_type Values` above. |
| `catalog_field_code` | string | Core provenance column: stable design-time field identity (the blueprint field name, e.g. `status`), the field-rename join key. Write-once: set on create or filled once while empty, then never changed. Empty = not generated from a catalog spec. See `data-modeling.md` → "Platform provenance / meta columns". |
