#!/usr/bin/env bun
/**
 * call-file.ts — sends a JSON file to a `crud` tool of the `semantius` CLI, so no shell
 * parses or re-encodes the payload. Quotes and apostrophes cannot break the call, and
 * non-ASCII text arrives intact in every shell, Windows PowerShell 5.1 included.
 *
 * Reads the file as UTF-8, with or without a byte order mark, or as UTF-16 LE with one
 * (what `>` writes in Windows PowerShell 5.1). Anything else is refused, never guessed.
 *
 * Before sending it checks the payload, and names every problem it finds in one run:
 *   - invalid JSON is reported with its line and column, an excerpt with a caret, and the
 *     bracket still open there;
 *   - a `var` whose name is empty or starts with "." is refused: that is what a shell leaves
 *     of "$user_id" or "$old.workflow_state" when it expanded them in an unquoted heredoc;
 *   - every `has_permission` / `require_permission` name in a create or update of an entity
 *     or a field must be a permission on the host (one read): the platform saves a misspelled
 *     name, and the step it guards is then closed to everyone; so must an entity's
 *     `view_permission` and `edit_permission`, which the platform refuses when missing;
 *   - a `create_field` row for a field `create_entity` already made (`id`, `created_at`, `updated_at`,
 *     `created_by`, `updated_by`, the entity's label column read from the host), or for any field that already
 *     exists on the host (a payload sent a second time), is refused (the platform's 23505);
 *   - a key the tool does not take (`required`, `data_type`, …) is refused with the key to write
 *     instead (PostgREST's PGRST204), and so is a value outside a key's list (`width`, `format`, …);
 *   - a new `table_name` that starts with "_" (90271) or is longer than 41 bytes (90273) is refused, and so is a new
 *     field whose table name (`<table>_ext` for an `is_a` / `has_a` entity), own name and 10 bytes do not fit in 63
 *     bytes (90276), `created_at`, `updated_at` and a new entity's label column included;
 *   - `label_parent` on `create_entity` (90226), a `type_prefix` that does not fit the key type
 *     (23514), a Typed Id prefix that is not the entity's singular without digits, a Typed Number prefix that is
 *     not 2 to 5 uppercase letters (an `is_a` entity follows its root, read from the host when the payload lacks
 *     it), `type_digits` on another key type, one prefix on two entities of the payload, and a `type_prefix`
 *     another entity on the host already has (23505) are refused;
 *   - a `ctype` other than "assignee" or "" is refused;
 *   - reserved names: a table name that starts with is_, has_ or filter_, ends in _label, _url, _get, _blobs or
 *     _links, or is an API function's name, a field name that ends in _get or _set, a filter field not named is_,
 *     has_ or filter_ (90208, 90209, 90292, 23514, 91105, 90928);
 *   - format rules (`formatProblems`): `reference_table` only with reference, parent or multi-reference and always
 *     with them; the platform's own formats (`reference-polymorph`, `jsonlogic-*`); a `markdown` field without
 *     `searchable`; a filter or multi-reference field with what has no column to hold it; a file field's default; a
 *     reference filtered by, or a multi-reference resolved through, a field that comes later in the array;
 *   - an `update_field` that changes a format into or out of reference / parent, the entity of a reference, a
 *     multi-reference's `reference_table`, or the format of a filter, multi-reference or file field (90289, 90290);
 *   - `attachables_set` naming an entity that is not attachable on the host or in the payload, or set on a junction,
 *     catalog, computed or `has_a` entity; an attachable entity named longer than 22 bytes (91004);
 *   - a `create_field` row with `format: reference` or `parent` on an attachable entity, or on a kind of one (an
 *     `is_a` subtype of tasks, files or comments), that points at an entity switching that attachable on: its records
 *     belong to such a record through `attached_to`, which gives them its access (`attachedRelationshipProblems`);
 *   - a `create_entity` of a kind of tasks, files or comments when no entity, in the payload or on the host, switches
 *     that attachable on: its records could belong to none (`attachedOwnerProblems`);
 *   - a `create_entity` of an operational entity that is no kind of the platform's tasks, unless `asks-to-act.json` in the
 *     payload's folder says in one line why its records do not exist to get someone to act (`asksToActProblems`);
 *   - a kind of tasks whose permissions would keep an assignee from completing one, or let every user read its own
 *     fields (`taskPermissionProblems`);
 *   - a multi-reference whose junction's label field is required (90258 on every write), or on an is_a / has_a entity
 *     or the base of one (91104);
 *   - a `computed_fields` rule that writes a file field (90293);
 *   - a required `reference` with `reference_delete_mode: clear` is refused (the platform's 90257), and so is a
 *     `parent` field with it (90282); an update that does not carry the field's `format` reads it from the host;
 *   - a `default_value` of `SESSION_USER`, or of `CURRENT_USER` on a field that is not a `reference` or `parent`
 *     to `users`, is refused: it stores the database role name, never a person; an update that does not
 *     carry the field's `format` reads it from the host;
 *   - a rollup over rows that readers of its entity may not see, without `include_hidden_rows`,
 *     is refused (90269): the child's `select_rule` and both `view_permission`s are read from the host;
 *   - a rollup whose `link_field` is not a `reference` or `parent` field of the child that points at the
 *     rollup's own entity is refused (90262), and so is one whose field does not exist: the field is
 *     taken from the payload, and from the host when the payload does not carry it;
 *   - a rollup over `<child>.attached_to` is refused when the child has no `attached_to` (90262), when either side is an
 *     entity the platform does not take there (90249), without `include_hidden_rows` (90269), and when the rollup's own
 *     entity does not switch the child's attachable on, which would leave the total at 0 (`attachedRollupProblems`);
 *   - an `icon_name` or an enum entry's `icon` that is not a Lucide icon is refused, checked
 *     against `lucide-icon-tags.json` next to this file; so is a `create_entity` item without an
 *     `icon_name`, and an `update_entity` whose `icon_name` is "none" (`entityIconProblems`);
 *   - an enum entry that is a plain value, or an object without a `label`, an `icon` (a Lucide icon,
 *     an icon URL or "none") or a `color` (a lowercase hex or "none"), is refused, and so are two
 *     entries of one enum with the same color, and the color "none" on a `workflow_state`, on an enum
 *     of six or fewer entries, or beside a color in the same enum (`enumEntryProblems`);
 *   - a `workflow_state` field (a create, or an update of its values) is refused unless `access.json`
 *     in the payload's folder, the module's access record, says who moves a record into each of its
 *     states (`access-rules.ts`), and so is a lifecycle under another name (an enum named `status`,
 *     `state`, `stage`, or `<the entity's singular>_status` / `_state` / `_stage`);
 *   - a `create_field` row with `format: parent` is refused unless `relationships.json` in the payload's
 *     folder, the relationship record, has its entry and that entry's facts make it a parent
 *     (`relationship-rules.ts`); a row whose entry there names another format is refused too;
 *   - a `create_field` row with `format: parent` that makes a chain of `parent` relationships with more
 *     than three entities is refused, with the chain: the other `parent` fields are read from the host;
 *   - when a `parent` row is refused as a parent, one line names every other `parent` row of the payload;
 *   - a `parent` row without `reference_delete_mode: restrict` on an entity with a `workflow_state` of its own
 *     is refused: the `workflow_state` is taken from the payload, and from the host when the payload lacks it;
 *   - a `create_entity` item without a `name_sort`, or with one of another width, in a module whose navigation entries
 *     have one on the host is refused (`navigationProblems`): the module's entities are read.
 *
 * A payload that passes is sent without its "none" values (`withoutNone`): an enum entry's `icon` and
 * `color`, and a new entity's `icon_name`. "none" says that nothing fits, and the platform stores no value.
 *
 * Usage:   bun call-file.ts [--check] [--raw] <tool> <file.json>
 *          --check validates the file (the permission read included) and sends nothing.
 *          --raw prints the CLI's response as it is, instead of the summary below.
 * Output:  a call that succeeded prints one line: how many rows the tool wrote, and which (`create_field: 40 row(s)
 *          created (jobs.department, jobs.location, … +34 more)`), not the rows themselves, which are about 5 KB each.
 *          A call that failed prints the CLI's own output, untouched, and the CLI's stderr always passes through.
 * Exit:    the CLI's own exit code; 1 (the CLI's code for bad arguments) when the arguments
 *          are wrong, or the file cannot be read, is not valid JSON or fails a check
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coverageProblems, labelColumnProblems, lifecycleNameProblems, planAccess, type AccessRecord } from "./access-rules";
import { checkedPermissions, closest } from "./permission-names";
import { cascadeProblems, otherParentProblems, parentChainProblems, relationshipProblems, splitReferenceTable, tableOf } from "./relationship-rules";

/** Sends the payload to the tool and returns the CLI's exit code; `raw` prints the CLI's own output, otherwise a one-line summary of it. */
export type Send = (tool: string, payload: string, raw?: boolean) => Promise<number>;
/** The permissions on the host whose names are in `names`, or that start with one of `prefixes`; null when the read failed. */
export type ReadPermissions = (names: ReadonlyArray<string>, prefixes: ReadonlyArray<string>) => Promise<string[] | null>;
/** What the field checks need of an entity. */
export type EntityInfo = {
  table_name: string; view_permission?: string; select_rule?: unknown; label_column?: string; id_type?: string;
  id_refentity?: string; entity_type?: string; attachable?: boolean; attachables_get?: string[]; module_id?: number | string;
};
/** The entities on the host named in `tables`; null when the read failed. */
export type ReadEntities = (tables: ReadonlyArray<string>) => Promise<EntityInfo[] | null>;
/** The entities on the host, of any module, that switch on one of `attachables`, with `attachables_get`; null when the read failed. */
export type ReadAttachingEntities = (attachables: ReadonlyArray<string>) => Promise<EntityInfo[] | null>;
/** The ids (`<table_name>.<field_name>`) among `ids` of the fields that exist on the host; null when the read failed. */
export type ReadFields = (ids: ReadonlyArray<string>) => Promise<string[] | null>;
/** The fields among `ids` (`<table_name>.<field_name>`) that exist on the host, with the relationship each holds; null when the read failed. */
export type ReadFieldRefs = (ids: ReadonlyArray<string>) => Promise<FieldRef[] | null>;
export type ReadParentFields = () => Promise<FieldRef[] | null>;
/** The tables among `tables` that an `is_a` / `has_a` entity on the host is based on; null when the read failed. */
export type ReadBases = (tables: ReadonlyArray<string>) => Promise<string[] | null>;
/** The entities on the host whose `type_prefix` is one of `prefixes`; null when the read failed. */
export type ReadPrefixes = (prefixes: ReadonlyArray<string>) => Promise<Array<{ table_name: string; type_prefix: string }> | null>;
/** What the navigation order needs of an entity of a module. */
export type NavigationInfo = { table_name: string; module_id?: number | string; name_sort?: string; is_child?: boolean; attachable?: boolean };
/** The entities on the host of the modules among `moduleIds`; null when the read failed. */
export type ReadModuleEntities = (moduleIds: ReadonlyArray<string>) => Promise<NavigationInfo[] | null>;

/**
 * The entries of a module's navigation in the order the web app shows them: its entities with no parent field
 * (`is_child`) that are not attachable, sorted as text by `name_sort` followed by the plural label. An empty
 * `name_sort` takes a rank of the entity's class in its place: `10` operational, `80` catalog, `90` any other
 * (data-modeling.md, "Navigation order").
 */
export function navigationOrder<T extends Record<string, any>>(entities: ReadonlyArray<T>): T[] {
  const label = (e: T) => String(e.plural_label || e.singular_label || e.table_name);
  const rank = (e: T) => (String(e.entity_type ?? "").startsWith("operational_") ? "10" : e.entity_type === "catalog" ? "80" : "90");
  const key = (e: T) => (typeof e.name_sort === "string" && e.name_sort !== "" ? e.name_sort : rank(e)) + label(e);
  return entities.filter((e) => e.is_child !== true && e.attachable !== true).sort((a, b) => key(a).localeCompare(key(b), "en-US"));
}

/**
 * The new entities of a `create_entity` payload in a module whose navigation entries have a `name_sort` on the host
 * (data-modeling.md, "Navigation order"): one without a value sorts by its class rank among theirs, a place nobody
 * chose, and one whose value has another width sorts as text among them (`100` before `90`). An attachable entity or a
 * junction is not listed and is not checked; one that will get a parent field cannot be told apart yet, so it takes a value too.
 */
export function navigationProblems(items: ReadonlyArray<any>, host: ReadonlyArray<NavigationInfo>): string[] {
  const out: string[] = [];
  for (const e of items) {
    if (e?.module_id === undefined || e?.module_id === null || e?.module_id === "" || e?.attachable === true) continue;
    const entries = host.filter((x) => String(x.module_id) === String(e.module_id) && x.table_name !== e.table_name
      && x.is_child !== true && x.attachable !== true && typeof x.name_sort === "string" && x.name_sort !== "");
    if (!entries.length) continue;
    const values = entries.map((x) => `${x.table_name} ${x.name_sort}`).join(", ");
    const widths = [...new Set(entries.map((x) => String(x.name_sort).length))];
    const value = typeof e.name_sort === "string" ? e.name_sort : "";
    if (value === "") {
      if (e.entity_type === "junction") continue;
      out.push(`${e.table_name}: its module orders the navigation with name_sort (${values}), so a new entity carries one too: a value between the entries it comes between in that order (105 between 100 and 110), or ten past the last. Without one it sorts by its class rank among those values, a place nobody chose. An entity that will get a parent field is not listed, and any value of the order does for it (data-modeling.md, "Navigation order").`);
    } else if (!widths.includes(value.length)) {
      out.push(`${e.table_name}: name_sort "${value}" has ${value.length} characters and the module's values (${values}) have ${widths.join(" or ")}; values sort as text (100 comes before 90), so give it as many digits as theirs (data-modeling.md, "Navigation order").`);
    }
  }
  return out;
}

const USAGE = "Usage: bun call-file.ts [--check] <tool> <file.json>";
const PERMISSION_TOOLS = new Set(["create_entity", "update_entity", "create_field", "update_field"]);

const objects = (value: unknown): any[] => (Array.isArray(value) ? value : value ? [value] : []).filter((x) => x && typeof x === "object");

/** The field items of a `create_field` or `update_field` payload, each with its `table_name` and `field_name`. */
export function fieldItems(tool: string, payload: any): any[] {
  if (tool === "create_field") return objects(payload?.data);
  if (tool !== "update_field") return [];
  return (Array.isArray(payload?.id) ? payload.id : [payload?.id])
    .filter((id: unknown): id is string => typeof id === "string" && id.includes("."))
    .map((id: string) => ({ ...(payload?.data ?? {}), table_name: id.slice(0, id.indexOf(".")), field_name: id.slice(id.indexOf(".") + 1) }));
}

/** The entity items of a `create_entity` or `update_entity` payload, each with its `table_name`. */
export function entityItems(tool: string, payload: any): any[] {
  if (tool === "create_entity") return objects(payload?.data);
  if (tool !== "update_entity") return [];
  return (Array.isArray(payload?.table_name) ? payload.table_name : [payload?.table_name])
    .filter((t: unknown): t is string => typeof t === "string")
    .map((t: string) => ({ ...(payload?.data ?? {}), table_name: t }));
}


const hasRule =(rule: unknown) => !!rule && typeof rule === "object" && Object.keys(rule as object).length > 0;

/**
 * The keys a field and an entity take, as the `crud` server's create_field and create_entity schemas name them
 * (`scripts/crud-tools-drift.test.ts` compares them with the live schemas). The server passes any other key on, and
 * PostgREST then refuses the whole call with PGRST204 (`column "required" of relation "fields" does not exist`).
 */
export const FIELD_KEYS = new Set([
  "id", "table_name", "field_name", "title", "description", "format", "is_pk", "default_value", "field_order", "input_type",
  "width", "ctype", "searchable", "enum_values", "reference_table", "reference_delete_mode", "relationship_label",
  "singular_label_parent", "plural_label_parent", "precision", "unique_value", "cube_type", "input_type_rule",
  "catalog_field_code", "rollup", "filter",
]);
export const ENTITY_KEYS = new Set([
  "table_name", "singular", "plural", "singular_label", "plural_label", "icon_name", "name_sort", "description", "module_id",
  "view_permission", "edit_permission", "id_column", "id_type", "type_prefix", "type_digits", "id_refentity", "label_column",
  "label_column_label", "label_parent", "order_column", "managed", "searchable", "is_child", "edit_mode", "cube_mode",
  "audit_log", "computed_fields", "validation_rules", "select_rule", "entity_type", "attachable", "attach_permission",
  "attach_on_target_delete", "attachables_set", "catalog_entity_code", "catalog_owner_module", "catalog_entity_aliases",
]);
/** The formats a field takes (fields.md → "Field Format Quick Reference"; the server's formats.json). */
export const FIELD_FORMATS = new Set([
  "string", "text", "multiline", "html", "code", "integer", "int32", "int64", "number", "float", "double", "date", "time",
  "date-time", "duration", "boolean", "enum", "color", "icon", "rating", "json", "object", "array", "jsonlogic", "uuid",
  "email", "uri", "url", "binary", "jsonata", "password", "uri-reference", "iri", "iri-reference", "uri-template",
  "idn-email", "hostname", "idn-hostname", "ipv4", "ipv6", "regex", "json-pointer", "json-pointer-uri-fragment",
  "relative-json-pointer", "byte", "reference", "parent", "file", "markdown", "reference-polymorph", "multi-reference", "filter",
  "jsonlogic-select", "jsonlogic-filter", "jsonlogic-validation", "jsonlogic-computed", "jsonlogic-input-type", "jsonlogic-rollup",
]);
/** The formats of the platform's own columns: its rule columns and the record reference `attached_to`. A model's field never takes one. */
export const PLATFORM_FORMATS = new Set([
  "reference-polymorph", "jsonlogic-select", "jsonlogic-filter", "jsonlogic-validation", "jsonlogic-computed", "jsonlogic-input-type", "jsonlogic-rollup",
]);
/** The formats whose field holds a `reference_table`. */
export const REFERENCE_FORMATS = new Set(["reference", "parent", "multi-reference"]);
const FIELD_VALUES: Record<string, ReadonlySet<string>> = {
  format: FIELD_FORMATS,
  width: new Set(["default", "s", "m", "w"]),
  input_type: new Set(["default", "required", "readonly", "disabled", "hidden"]),
  reference_delete_mode: new Set(["", "restrict", "clear", "cascade"]),
  cube_type: new Set(["disabled", "auto", "dimension", "measure"]),
};
const ENTITY_VALUES: Record<string, ReadonlySet<string>> = {
  id_type: new Set(["auto_increment", "bigint", "text", "uuid", "typeid", "typenumber", "is_a", "has_a"]),
  attach_permission: new Set(["", "view", "edit"]),
  attach_on_target_delete: new Set(["", "cascade", "restrict"]),
  entity_type: new Set(["operational_workflow", "operational_record", "catalog", "junction", "computed", "unclassified"]),
  edit_mode: new Set(["auto", "sidebar", "modal", "page"]),
  cube_mode: new Set(["disabled", "auto"]),
};
/** Keys written for another one, with what to write instead. */
const FIELD_KEY_HINTS: Record<string, string> = {
  required: 'write input_type: "required" (there is no required key)', is_required: 'write input_type: "required"',
  nullable: "leave it out: only reference, date, time, date-time and uuid take NULL, by their format", is_nullable: "leave it out: nullability follows the format",
  type: "write format", data_type: "write format", field_type: "write format", name: "write field_name", label: "write title",
  options: "write enum_values", values: "write enum_values", choices: "write enum_values", enum: "write enum_values",
  default: "write default_value", unique: "write unique_value", order: "write field_order",
  references: "write reference_table", ref_table: "write reference_table", reference: "write reference_table", target_table: "write reference_table",
  on_delete: "write reference_delete_mode", delete_mode: "write reference_delete_mode",
};
const ENTITY_KEY_HINTS: Record<string, string> = {
  name: "write table_name, and singular_label and plural_label for the words people read", label: "write singular_label and plural_label",
  fields: "fields go in one create_field call after create_entity", workflow_state: "it is a field: create it with create_field",
  permissions: "write view_permission and edit_permission",
  id_prefix: "write type_prefix", prefix: "write type_prefix", key_prefix: "write type_prefix", digits: "write type_digits",
  attachables: "write attachables_set, the list of attachable entities to switch on",
};

/** The key prefix rule of a Typed Id (data-modeling.md → "Choosing the key type"), as the messages name it. */
export const PREFIX_RULE = "the entity's singular, without digits";
/** The key prefix rule of a Typed Number (data-modeling.md → "Choosing the key type"), as the messages name it. */
export const NUMBER_PREFIX_RULE = "2 to 5 uppercase letters that abbreviate the entity's plural (INC for incidents, PO for purchase orders)";
/** What is wrong with `prefix` as a Typed Number prefix, or "" when it follows `NUMBER_PREFIX_RULE`. */
export function numberPrefixProblem(prefix: unknown): string {
  return /^[A-Z]{2,5}$/.test(String(prefix)) ? "" : "is not 2 to 5 uppercase letters";
}

/** What the key checks know of an entity on the host: its key type, and the key kind of its family's root ("typeid", "typenumber", or "" for any other). */
export type KeyInfo = { id_type?: string; kind?: string };

/**
 * The key kind of an entity item: "typeid" or "typenumber" for an entity whose keys carry a prefix (an `is_a` entity takes
 * its root's kind), "" for any other key type, and undefined when an `is_a` root is neither in `items` nor in `host`.
 * An update without `id_type` takes the host's.
 */
export function keyKindOf(it: any, items: ReadonlyArray<any>, host: ReadonlyMap<string, KeyInfo> = new Map()): string | undefined {
  const type = String(it?.id_type ?? host.get(String(it?.table_name))?.id_type ?? "auto_increment");
  if (type === "typeid" || type === "typenumber") return type;
  if (type !== "is_a") return "";
  const seen = new Set<string>();
  let base = it?.id_refentity;
  if (base === undefined) return host.get(String(it?.table_name))?.kind;
  while (typeof base === "string" && !seen.has(base)) {
    seen.add(base);
    const inPayload = items.find((x) => x?.table_name === base);
    if (inPayload) {
      const t = String(inPayload.id_type ?? "auto_increment");
      if (t === "typeid" || t === "typenumber") return t;
      if (t !== "is_a") return "";
      base = inPayload.id_refentity;
      continue;
    }
    return host.get(base)?.kind;
  }
  return undefined;
}

/** A name as a key prefix: lowercase words joined by "_", digits left out ("Job Opening" and "job_opening" give "job_opening"). */
const asPrefix = (name: unknown): string =>
  typeof name === "string" ? name.toLowerCase().replace(/[0-9]/g, "").replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, "") : "";

/**
 * The prefixes an entity item may take: its `singular` and its `singular_label`; with neither, its `table_name`
 * without the plural ending, the likeliest first ("companies" gives "company", "addresses" gives "address").
 */
export function singularsOf(it: any): string[] {
  const named = [...new Set([it.singular, it.singular_label].map(asPrefix).filter(Boolean))];
  if (named.length) return named;
  const table = asPrefix(it.table_name);
  const forms = /ies$/.test(table) ? [table.replace(/ies$/, "y")] : /(s|x|z|ch|sh)es$/.test(table) ? [table.replace(/es$/, "")] : [];
  return [...new Set([...forms, table.replace(/s$/, "")].filter(Boolean))];
}

/** What is wrong with `prefix` under the key prefix rule, or "" when it is one of the entity's `singulars`. */
export function prefixRuleProblem(prefix: unknown, singulars: ReadonlyArray<string>): string {
  if (!singulars.length || singulars.includes(String(prefix))) return "";
  return `is not the entity's singular`;
}

/**
 * The key prefix and digits of one entity item (data-modeling.md → "Choosing the key type"). A prefix goes only with a key
 * that carries one (23514), and such a key needs one: a Typed Id prefix is the entity's singular, a Typed Number prefix
 * 2 to 5 uppercase letters; an `is_a` entity follows its root's kind (90288), and its prefix never changes (90245).
 * `type_digits` goes only with `typenumber`, 0 to 18. `host` gives the key type of entities the payload does not carry.
 */
function prefixItemProblems(tool: string, it: any, items: ReadonlyArray<any>, host: ReadonlyMap<string, KeyInfo>): string[] {
  const out: string[] = [];
  const where = String(it.table_name);
  const kind = keyKindOf(it, items, host);
  const prefix = it.type_prefix;
  const hasPrefix = typeof prefix === "string" && prefix !== "";
  const SECTION = `(data-modeling.md, "Choosing the key type")`;
  if (tool === "create_entity") {
    if (hasPrefix && kind === "") out.push(`${where}: type_prefix is set but id_type is "${it.id_type ?? "auto_increment"}"; a prefix goes only with typeid, typenumber or is_a (23514) ${SECTION}`);
    if (!hasPrefix && (kind === "typeid" || kind === "typenumber")) {
      const example = kind === "typeid" ? `${PREFIX_RULE}, here "${singularsOf(it)[0] ?? ""}"` : NUMBER_PREFIX_RULE;
      out.push(`${where}: id_type "${it.id_type}" needs a type_prefix: ${example} ${SECTION}`);
    }
  }
  if (tool === "update_entity" && hasPrefix && String(it.id_type ?? host.get(where)?.id_type) === "is_a") {
    out.push(`${where}: the type_prefix of an is_a entity never changes (90245) ${SECTION}`);
  }
  if (hasPrefix && kind === "typeid") {
    const singulars = singularsOf(it);
    const wrong = prefixRuleProblem(prefix, singulars);
    if (wrong) out.push(`${where}: type_prefix "${prefix}" ${wrong}; a Typed Id prefix is ${PREFIX_RULE}, here "${singulars[0]}" ${SECTION}`);
  }
  if (hasPrefix && kind === "typenumber") {
    const wrong = numberPrefixProblem(prefix);
    if (wrong) out.push(`${where}: type_prefix "${prefix}" ${wrong}; a Typed Number prefix is ${NUMBER_PREFIX_RULE}${String(it.id_type) === "is_a" ? ", also for an is_a entity under a Typed Number root (90288)" : ""} ${SECTION}`);
  }
  if (it.type_digits !== undefined) {
    const own = String(it.id_type ?? host.get(where)?.id_type ?? "");
    if (own !== "typenumber") out.push(`${where}: type_digits goes only with id_type typenumber; an is_a entity takes its root's digits ${SECTION}`);
    else if (!Number.isInteger(it.type_digits) || it.type_digits < 0 || it.type_digits > 18) out.push(`${where}: type_digits is a whole number from 0 to 18; leave it out (0, no padding) unless the user asked for padded numbers ${SECTION}`);
  }
  return out;
}

/**
 * Keys `tool` does not take on its items, values outside a key's list, a `ctype` other than "assignee" or "", and the
 * creation rules the platform refuses or the key prefix rules ask: `label_parent` on `create_entity` (90226), the
 * prefix and digits of each entity (`prefixItemProblems`), and one prefix on two entities of the payload (23505).
 * `items` are the payload's field or entity items (`fieldItems`, `entityItems`); `host` gives the key type of the
 * entities and family roots the payload does not carry.
 */
export function keyProblems(tool: string, items: ReadonlyArray<any>, host: ReadonlyMap<string, KeyInfo> = new Map()): string[] {
  const isField = tool === "create_field" || tool === "update_field";
  const isEntity = tool === "create_entity" || tool === "update_entity";
  if (!isField && !isEntity) return [];
  const [keys, values, hints] = isField ? [FIELD_KEYS, FIELD_VALUES, FIELD_KEY_HINTS] : [ENTITY_KEYS, ENTITY_VALUES, ENTITY_KEY_HINTS];
  const out: string[] = [];
  for (const it of items) {
    const where = isField ? `${it.table_name}.${it.field_name}` : String(it.table_name);
    const unknown = Object.keys(it).filter((k) => !keys.has(k));
    if (unknown.length) {
      out.push(`${where}: ${tool} does not take ${unknown.map((k) => `"${k}"${hints[k] ? ` (${hints[k]})` : ""}`).join(", ")}; the platform would refuse the whole call with PGRST204`);
    }
    for (const [k, allowed] of Object.entries(values)) {
      if (it[k] !== undefined && !allowed.has(String(it[k]))) {
        out.push(`${where}: ${k} "${it[k]}" is not one of its values (${[...allowed].filter(Boolean).join(", ")})`);
      }
    }
    if (isField && it.ctype !== undefined && it.ctype !== "assignee" && it.ctype !== "") {
      out.push(`${where}: ctype is derived and never sent, except "assignee" (a reference to users or roles that makes an attachable record "mine", attachments-and-files.md) and "" to clear it; leave it out (data-modeling.md, "Auto-Generated Fields")`);
    }
    if (tool === "create_entity" && it.label_parent) {
      out.push(`${where}: label_parent cannot go in create_entity, because the field it names does not exist yet (90226); set it with update_entity once the fields exist (data-modeling.md, "Mandatory Creation Order", step 8)`);
    }
    if (isEntity) out.push(...prefixItemProblems(tool, it, items, host));
  }
  if (isEntity) {
    const tablesOf = new Map<string, string[]>();
    for (const it of items) if (typeof it.type_prefix === "string" && it.type_prefix !== "") tablesOf.set(it.type_prefix, [...(tablesOf.get(it.type_prefix) ?? []), String(it.table_name)]);
    for (const [prefix, tables] of tablesOf) {
      if (tables.length > 1) out.push(`${tables.join(", ")}: each has the type_prefix "${prefix}", but a key prefix is unique among entities (23505); entities with one singular or one abbreviation are a name clash, so settle it with the user before anything is written (data-modeling.md, "Choosing the key type")`);
    }
  }
  return out;
}

/** A name's length in bytes, as PostgreSQL counts it. */
const bytesOf = (s: string): number => new TextEncoder().encode(s).length;
/** The table that holds an entity's own fields: `<table>_ext` for an `is_a` / `has_a` entity. */
const relationOf = (table: string, idType: unknown): string => (idType === "is_a" || idType === "has_a" ? `${table}_ext` : table);

/**
 * New names the platform refuses (data-modeling.md → "Entity Naming Rules", fields.md → "Reserved field names"): a
 * `table_name` that starts with "_" (90271), is longer than 41 bytes (90273), starts with is_, has_ or filter_ or ends in
 * _label, _url or _get (90208), ends in _blobs (90292) or _links (23514), or is the name of an API function (90209); a field
 * whose relation (its table, or `<table>_ext` for an `is_a` / `has_a` entity), its own name and 10 bytes do not fit
 * in 63 bytes (90276), a field name that ends in _get or _set (91105), and a filter field that does not start with is_,
 * has_ or filter_ (90928) or ends in _label or _url (90925).
 * `entities` are `create_entity` items: their `created_at`, `updated_at` and label column are fields of them too.
 * `fields` are `create_field` items, whose entity's `id_type` is taken from `info`; an entity missing there counts as a
 * plain table. Renames are left to the platform.
 */
export function nameProblems(entities: ReadonlyArray<any>, fields: ReadonlyArray<any>, info: ReadonlyMap<string, { id_type?: string }> = new Map()): string[] {
  const out: string[] = [];
  const fieldFit = (table: string, relation: string, field: string, what = "the field name") => {
    const max = 53 - bytesOf(relation);
    if (bytesOf(field) <= max) return;
    out.push(`${table}.${field}: ${what} is ${bytesOf(field)} bytes, and a field of ${relation} fits only up to ${max} (90276): the table name, the field name and 10 bytes must fit in 63. Shorten the field name (fields.md, "Reserved field names")`);
  };
  for (const e of entities) {
    if (typeof e?.table_name !== "string" || !e.table_name) continue;
    const t = e.table_name;
    const relation = relationOf(t, e.id_type);
    if (t.startsWith("_")) out.push(`${t}: a table_name that starts with "_" marks an internal table and is refused (90271); choose another name (data-modeling.md, "Entity Naming Rules")`);
    const generated = /^(is|has|filter)_/.test(t) ? "starts like a filter field" : /_(label|url|get)$/.test(t) ? "ends like a computed column" : "";
    if (generated) out.push(`${t}: a table_name that ${generated} (is_, has_ or filter_ at the start; _label, _url or _get at the end) is refused (90208); choose another name (data-modeling.md, "Entity Naming Rules")`);
    if (/_(blobs|links)$/.test(t)) out.push(`${t}: a table_name that ends in _blobs or _links is the platform's (the stored files of a file field, 90292; the attachments of an attachable entity, 23514) and is refused; choose another name (data-modeling.md, "Entity Naming Rules")`);
    if (PUBLIC_FUNCTIONS.has(t)) out.push(`${t}: a table_name may not be the name of a function of the API (90209); choose another name (data-modeling.md, "Entity Naming Rules")`);
    if (bytesOf(t) > 41) {
      out.push(`${t}: the table_name is ${bytesOf(t)} bytes, and a table_name has at most 41 (90273), because the names generated from it would not fit in 63; shorten it (data-modeling.md, "Entity Naming Rules")`);
    } else if (bytesOf(relation) + bytesOf("created_at") > 53) {
      out.push(`${t}: ${e.id_type === "is_a" ? "an" : "a"} ${e.id_type} entity keeps its fields in ${relation}, where created_at and updated_at must fit too, so its table_name has at most 39 bytes; this one has ${bytesOf(t)} (90276). Shorten it (data-modeling.md, "Entity Naming Rules")`);
    }
    if (typeof e.label_column === "string" && e.label_column && relation === t && bytesOf(t) <= 41) fieldFit(t, relation, e.label_column, "the label column's name");
  }
  for (const f of fields) {
    if (typeof f?.table_name !== "string" || typeof f?.field_name !== "string") continue;
    fieldFit(f.table_name, relationOf(f.table_name, info.get(f.table_name)?.id_type), f.field_name);
    const id = `${f.table_name}.${f.field_name}`;
    if (/_(get|set)$/.test(f.field_name)) out.push(`${id}: a field name that ends in _get or _set is refused (91105): those are the read and the write of a multi-reference field (fields.md, "Reserved field names")`);
    if (f.format === "filter" && !/^(is|has|filter)_/.test(f.field_name)) out.push(`${id}: a filter field's name starts with is_, has_ or filter_ (90928), such as is_overdue or has_open_tasks (multi-reference-and-filters.md, "Filter fields")`);
    if (f.format === "filter" && /_(label|url)$/.test(f.field_name)) out.push(`${id}: a filter field's name may not end in _label or _url (90925) (multi-reference-and-filters.md, "Filter fields")`);
  }
  return out;
}

/**
 * The functions of the API (`/rpc/<name>`): a table may not take one of their names (90209), because the API serves
 * `GET /<name>` from a function of that name.
 */
export const PUBLIC_FUNCTIONS = new Set([
  "delete_api_key", "evaluate_json_logic", "fix_id_sequence", "generate_api_key", "get_file", "get_file_content", "get_file_url",
  "get_module_cubes", "get_record_by_id", "get_schema", "get_user_cubes", "get_userinfo", "has_consultation", "has_permission",
  "is_raci_actor", "list_api_keys", "my_tasks", "queue_archive", "queue_delete", "queue_pop", "queue_read", "record_ref_canonical",
]);

/** The names a rule reads with `var`: `{"var": "a"}` and `{"var": ["a", fallback]}`; a name that is itself an expression is not one. */
function varNames(logic: unknown, out: string[] = []): string[] {
  if (Array.isArray(logic)) for (const x of logic) varNames(x, out);
  else if (logic && typeof logic === "object") {
    for (const [key, value] of Object.entries(logic as Record<string, unknown>)) {
      if (key !== "var") { varNames(value, out); continue; }
      const [name, ...fallback] = Array.isArray(value) ? value : [value];
      if (typeof name === "string") out.push(name); else varNames(name, out);
      varNames(fallback, out);
    }
  }
  return out;
}

/**
 * The `computed_fields` and `validation_rules` of `entities` (`create_entity` / `update_entity` items) that read `_label`
 * or `<fk>_label`. Those are projections a read adds, not columns of the record being written, so inside a write-side rule
 * they read as null and a `concat` renders them as "" (data-modeling.md → "Choosing the label"). A name is one when its
 * last segment is `_label`, ends in `_id_label`, or is a relationship field of the entity (a `reference` or `parent` field
 * among `fields`) plus `_label`. A plain `status_label` is a stored column and passes.
 * One problem per rule, naming every such read. When a read is `<fk>_label` of the entity's own relationship field, the
 * message gives the `composedLabel` call that reads that related record's stored label column: with the table from the
 * field's `reference_table` and the column from the related entity's `label_column` when `fields` and `entities` have
 * them, otherwise with `<table>` and `<label column>` to fill in.
 */
export function labelReadProblems(entities: ReadonlyArray<any>, fields: ReadonlyArray<any> = []): string[] {
  const relationships = new Map<string, Map<string, any>>();
  for (const f of fields) {
    if (!["reference", "parent"].includes(f?.format) || typeof f.table_name !== "string" || typeof f.field_name !== "string") continue;
    relationships.set(f.table_name, (relationships.get(f.table_name) ?? new Map<string, any>()).set(f.field_name, f));
  }
  const labelColumnOf = (table: unknown): string | undefined => entities.find((x) => x?.table_name === table)?.label_column;
  const out: string[] = [];
  for (const e of entities) {
    const own = relationships.get(String(e?.table_name));
    for (const [kind, noun] of [["computed_fields", "computed_fields rule"], ["validation_rules", "validation rule"]] as const) {
      for (const rule of Array.isArray(e?.[kind]) ? e[kind] : []) {
        const reads = [...new Set(varNames(rule?.jsonlogic).filter((path) => {
          const last = path.split(".").pop() ?? "";
          if (last === "_label" || last.endsWith("_id_label")) return true;
          const ownRecord = !path.includes(".") || path.startsWith("$old.");
          return ownRecord && last.endsWith("_label") && !!own?.has(last.slice(0, -"_label".length));
        }))];
        if (!reads.length) continue;
        const parts = [...new Set(reads.filter((p) => !p.includes(".") || p.startsWith("$old.")).map((p) => (p.split(".").pop() ?? "").slice(0, -"_label".length)).filter(Boolean))].map((via) => {
          const table = own?.get(via)?.reference_table ? tableOf(own.get(via).reference_table) : "<table>";
          return `{ via: "${via}", table: "${table}", column: "${labelColumnOf(table) ?? "<label column>"}" }`;
        });
        const call = parts.length ? `composedLabel("${rule?.name}", [${parts.join(", ")}])` : "composedLabel(field, [{ via, table, column }])";
        const instead = kind === "computed_fields"
          ? `jsonlogic-kit.ts builds that rule: ${call} (data-modeling.md, "Choosing the label")`
          : `in jsonlogic-kit.ts, setRecord(name, table, id, body) reads a related record, and the body reads \`<name>.<column>\` (jsonlogic.md, "Cross-entity lookups inside JsonLogic")`;
        out.push(
          `${e.table_name}: the ${noun} ${rule?.name} reads ${reads.map((p) => `"${p}"`).join(", ")}, which a read adds and the record being written does not hold: inside a rule ` +
          `${reads.length > 1 ? "they read" : "it reads"} as null, and a concat renders ${reads.length > 1 ? "them" : "it"} as "". Read the related record's stored column with set_record; ${instead}.`,
        );
      }
    }
  }
  return out;
}

/** The write tier of each class that has exactly one (rbac.md → "Choosing an entity's permissions"); a junction follows the entities it relates, so it has none here. */
const WRITE_TIER: Readonly<Record<string, string>> = { catalog: "admin", operational_record: "manage", operational_workflow: "manage" };

/**
 * The `create_entity` / `update_entity` items whose `edit_permission` is a tier of the module (`<slug>:read`, `<slug>:manage`
 * or `<slug>:admin`) other than the one their class is written at. An item with no `entity_type`, a class without a single
 * tier, or a permission that is no tier (a `<slug>:write_<entity>` the access pass makes) is not checked here.
 */
export function writeTierProblems(entities: ReadonlyArray<any>): string[] {
  const out: string[] = [];
  for (const e of entities) {
    const tier = WRITE_TIER[String(e?.entity_type)];
    const permission = e?.edit_permission;
    if (!tier || typeof permission !== "string" || !permission.includes(":")) continue;
    const cut = permission.lastIndexOf(":");
    const [slug, level] = [permission.slice(0, cut), permission.slice(cut + 1)];
    if (!["read", "manage", "admin"].includes(level) || level === tier) continue;
    out.push(`${e.table_name}: edit_permission is ${permission}, but the ${e.entity_type} class is written at the ${tier} tier: ${slug}:${tier} (rbac.md, "Choosing an entity's permissions").`);
  }
  return out;
}

/**
 * The `create_field` items for fields that already exist on the host (`existing` holds their ids), other than those
 * `create_entity` made: such a payload was most likely sent before, and one of its rows fails the whole call with 23505.
 */
export function existingFieldProblems(fields: ReadonlyArray<any>, existing: ReadonlySet<string>, entities: ReadonlyMap<string, EntityInfo>): string[] {
  const again = fields.filter((f) => existing.has(`${f.table_name}.${f.field_name}`) && !MADE_BY_CREATE_ENTITY.has(f.field_name) && entities.get(f.table_name)?.label_column !== f.field_name)
    .map((f) => `${f.table_name}.${f.field_name}`);
  if (!again.length) return [];
  return [
    `${again.length} field(s) already exist on the host: ${again.slice(0, 6).join(", ")}${again.length > 6 ? `, … +${again.length - 6} more` : ""}. ` +
    `A row for an existing field fails the whole call with 23505, so nothing in it lands. An earlier create_field call has most likely landed already: ` +
    `read the fields with read_field (filters "id=in.(…)") before sending anything again, leave the existing ones out, and change one with update_field.`,
  ];
}

/** A default that names a database role or the signed-in user: what it stores depends on the field (fields.md, "Computed defaults"). */
export const USER_DEFAULT = /^(current_user|session_user)$/i;

/**
 * The field problems the platform refuses one at a time: a required reference with `clear` (90257), a parent field with
 * `clear` (90282), and a rollup over rows that readers of its entity may not see, without `include_hidden_rows` (90269). `entities` holds the parent and
 * the child of each rollup; a rollup whose entities are not in it is not checked. Also a default the platform accepts
 * but that never names a person: `SESSION_USER`, and `CURRENT_USER` on a field that is not a reference or parent to
 * users (a field with no `format` is not checked for it).
 */
export function fieldProblems(fields: ReadonlyArray<any>, entities: ReadonlyMap<string, EntityInfo>): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const where = `${f.table_name}.${f.field_name}`;
    if (f.format === "reference" && f.input_type === "required" && f.reference_delete_mode === "clear") {
      out.push(`${where}: a required reference cannot take reference_delete_mode clear, which empties it when the record it points at is deleted (90257). Use restrict, or make the field optional (data-modeling.md, "Choosing the Right Format").`);
    }
    if (f.format === "parent" && f.reference_delete_mode === "clear") {
      out.push(`${where}: a parent field cannot take reference_delete_mode clear: its column is NOT NULL, so every delete of a record it points at that has children would fail, and the platform refuses it (90282). Use restrict or cascade, or make it a reference with clear (data-modeling.md, "Choosing the Right Format").`);
    }
    const userDefault = typeof f.default_value === "string" ? f.default_value.trim() : "";
    const toUsers = (f.format === "reference" || f.format === "parent") && tableOf(f.reference_table) === "users";
    if (/^session_user$/i.test(userDefault) || (/^current_user$/i.test(userDefault) && typeof f.format === "string" && !toUsers)) {
      out.push(`${where}: default_value ${userDefault} stores the database role name, the same for every user, never a person. To record who writes a record, use a reference to users with default_value CURRENT_USER (fields.md, "Computed defaults").`);
    }
    const rollup = f.rollup;
    if (!rollup || typeof rollup !== "object" || typeof rollup.link_field !== "string" || rollup.include_hidden_rows === true) continue;
    if (rollupRelationshipOf(f)?.[1] === ATTACHED_TO) continue;   // attachedRollupProblems asks for the flag there
    const childTable = rollup.link_field.split(".")[0];
    const child = entities.get(childTable), parent = entities.get(f.table_name);
    if (!child || !parent) continue;
    const childView = child.view_permission || "public:read", parentView = parent.view_permission || "public:read";
    const why = hasRule(child.select_rule) ? `${childTable} has a select_rule`
      : childView !== parentView ? `${childTable} is read with ${childView}, ${f.table_name} with ${parentView}` : "";
    if (why) {
      out.push(`${where}: the rollup aggregates ${childTable} rows that readers of ${f.table_name} may not see (${why}), so the platform refuses it without "include_hidden_rows": true (90269). Set "include_hidden_rows": true in its rollup, without asking, and name it in the final response (rollup-fields.md, "Hidden child rows"). Never leave the rollup out to get past this.`);
    }
  }
  return out;
}

const isEmpty = (v: unknown): boolean => v === undefined || v === null || v === "" || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);

/**
 * The format rules of the fields being created (`create_field` items), each with its platform code:
 *   - `reference_table` goes with `reference`, `parent` or `multi-reference`, and each of them needs one (Golden Rule 4);
 *   - the platform's own formats (`reference-polymorph`, `jsonlogic-*`) never go on a model's field;
 *   - a `markdown` field states `searchable` (fields.md, "Choosing a text format");
 *   - a `filter` field carries `{"filter": <rule>}` and is never required, searchable, unique, defaulted or a rollup (90925),
 *     and only a `filter` field carries the `filter` key;
 *   - a `multi-reference` takes no required, default, searchable, unique, rollup or delete mode (91104);
 *   - a `file` field takes no default (90294);
 *   - order in the array: a reference whose filter names a field of the payload comes after that field, which is a boolean
 *     or filter field (91101), and a multi-reference comes after the parent fields of its junction (91103).
 */
export function formatProblems(fields: ReadonlyArray<any>): string[] {
  const out: string[] = [];
  const at = new Map(fields.map((f, i) => [`${f?.table_name}.${f?.field_name}`, i] as [string, number]));
  fields.forEach((f, i) => {
    if (!f || typeof f.table_name !== "string" || typeof f.field_name !== "string") return;
    const id = `${f.table_name}.${f.field_name}`;
    const fmt = typeof f.format === "string" ? f.format : "";
    if (PLATFORM_FORMATS.has(fmt)) out.push(`${id}: format ${fmt} belongs to the platform's own columns (its rule columns and attached_to); a model's field never takes it. A record that belongs to records of several entities is an attachable entity (attachments-and-files.md)`);
    if (fmt && REFERENCE_FORMATS.has(fmt) && !f.reference_table) out.push(`${id}: a ${fmt} field needs its reference_table (SKILL.md, Golden Rule 4)`);
    if (fmt && !REFERENCE_FORMATS.has(fmt) && f.reference_table) out.push(`${id}: a field with a reference_table is a reference, parent or multi-reference, not ${fmt} (SKILL.md, Golden Rule 4)`);
    if (fmt === "markdown" && f.searchable === undefined) out.push(`${id}: a markdown field states searchable: true for prose people search for (a description, notes), false otherwise; only text and multiline default to true (fields.md, "Choosing a text format")`);
    if (fmt === "filter") {
      if (!f.filter || typeof f.filter !== "object" || Array.isArray(f.filter) || !("filter" in f.filter)) out.push(`${id}: a filter field carries its rule as "filter": {"filter": <JsonLogic>} (multi-reference-and-filters.md, "Filter fields")`);
      const bad = [f.input_type === "required" && "required", f.searchable === true && "searchable", f.unique_value === true && "unique", !isEmpty(f.default_value) && "a default", f.rollup && "a rollup"].filter(Boolean);
      if (bad.length) out.push(`${id}: a filter field has no column, so it takes no ${bad.join(", ")} (90925) (multi-reference-and-filters.md, "Filter fields")`);
    } else if (!isEmpty(f.filter) && fmt) out.push(`${id}: only a field of format filter carries the "filter" key (multi-reference-and-filters.md, "Filter fields")`);
    if (fmt === "multi-reference") {
      const bad = [f.input_type === "required" && "required", !isEmpty(f.default_value) && "a default", f.searchable === true && "searchable", f.unique_value === true && "unique", f.rollup && "a rollup", f.reference_delete_mode && "a delete mode"].filter(Boolean);
      if (bad.length) out.push(`${id}: a multi-reference has no column, so it takes no ${bad.join(", ")} (91104); its junction's parent fields decide what a delete does (multi-reference-and-filters.md, "Multi-reference fields")`);
    }
    if (fmt === "file" && !isEmpty(f.default_value)) out.push(`${id}: a file field takes no default_value (90294) (attachments-and-files.md, "File fields")`);
    const { table, field } = splitReferenceTable(f.reference_table);
    if ((fmt === "reference" || fmt === "parent") && field) {
      const j = at.get(`${table}.${field}`);
      const named = j === undefined ? undefined : fields[j];
      if (named && typeof named.format === "string" && !["boolean", "filter"].includes(named.format)) out.push(`${id}: its reference_table filters ${table} by ${field}, a ${named.format} field; a filter names a boolean or filter field (91101) (multi-reference-and-filters.md, "Reference filters")`);
      else if (j !== undefined && j > i) out.push(`${id}: its reference_table filters ${table} by ${field}, which comes later in this array; put ${table}.${field} before it, since a row is checked when it is written (data-modeling.md, "Mandatory Creation Order", step 7)`);
    }
    if (fmt === "multi-reference" && table) {
      const later = fields.slice(i + 1).filter((x) => x?.table_name === table && x?.format === "parent").map((x) => `${table}.${x.field_name}`);
      if (later.length) out.push(`${id}: the parent fields of its junction (${later.join(", ")}) come later in this array; a multi-reference goes after them, since it resolves through them when it is written (91103) (data-modeling.md, "Mandatory Creation Order", step 7)`);
    }
  });
  return out;
}

/**
 * The changes `update_field` items make that the platform refuses, against the fields as the host has them (`host`):
 * a format changed into or out of `reference` / `parent` (90289), the entity of a reference's `reference_table` (90289; its
 * filter part may change), a multi-reference's `reference_table` at all (90289), and the format of a `filter`,
 * `multi-reference` or `file` field (written once; 90290 for a file).
 */
export function changeProblems(fields: ReadonlyArray<any>, host: ReadonlyArray<FieldRef>): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const id = `${f.table_name}.${f.field_name}`;
    const was = host.find((h) => h.table_name === f.table_name && h.field_name === f.field_name);
    if (!was) continue;
    const relational = (x: unknown) => x === "reference" || x === "parent";
    if (typeof f.format === "string" && f.format !== was.format) {
      if (relational(f.format) !== relational(was.format)) out.push(`${id}: a field changes into or out of reference or parent only by being deleted and created again (90289) (fields.md, "Changing a field's format")`);
      else if (["filter", "multi-reference", "file"].includes(String(was.format))) out.push(`${id}: the format of a ${was.format} field is set when it is created and never changes (${was.format === "file" ? "90290" : "90289"}) (fields.md, "Changing a field's format")`);
    }
    if (f.reference_table !== undefined && was.reference_table !== undefined && f.reference_table !== was.reference_table) {
      if (was.format === "multi-reference") out.push(`${id}: a multi-reference's reference_table is set when it is created and never changes (90289); delete the field and create it again (multi-reference-and-filters.md, "Multi-reference fields")`);
      else if (tableOf(f.reference_table) !== tableOf(was.reference_table)) out.push(`${id}: the entity a reference points at never changes (90289); only the filter after the colon may (multi-reference-and-filters.md, "Reference filters"). To point at another entity, delete the field and create it again`);
    }
  }
  return out;
}

/** What the attachment checks know of an entity on the host. */
export type AttachInfo = { table_name: string; attachable?: boolean; entity_type?: string; id_type?: string };

/**
 * `attachables_set` on entity items (attachments-and-files.md, "Which entities get tasks, files and comments"): each name
 * is an attachable entity of the host or of the payload (91019), the entity is not a junction, a catalog or a computed
 * entity, and not a `has_a` entity, which takes attachments at its base (91011). An attachable entity's own name has at
 * most 22 bytes (91004). `host` holds the entities read from the host: the listed attachables, and an updated entity's class.
 */
export function attachProblems(entities: ReadonlyArray<any>, host: ReadonlyArray<AttachInfo>): string[] {
  const out: string[] = [];
  const hostOf = (t: unknown) => host.find((h) => h.table_name === t);
  for (const e of entities) {
    const where = String(e?.table_name);
    if (e?.attachable === true && bytesOf(where) > 22) out.push(`${where}: an attachable entity's table_name has at most 22 bytes (91004); this one has ${bytesOf(where)}`);
    const list = e?.attachables_set;
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list) || list.some((x: unknown) => typeof x !== "string")) { out.push(`${where}: attachables_set is a list of attachable entities, such as ["tasks", "files", "comments"]`); continue; }
    if (!list.length) continue;
    const cls = String(e.entity_type ?? hostOf(where)?.entity_type ?? "");
    const idType = String(e.id_type ?? hostOf(where)?.id_type ?? "");
    if (["junction", "catalog", "computed"].includes(cls)) out.push(`${where}: a ${cls} entity takes no tasks, files or comments; they go on the records people work on (attachments-and-files.md, "Which entities get tasks, files and comments")`);
    if (idType === "has_a") out.push(`${where}: a has_a entity takes its attachments from its base; switch them on there (91011)`);
    const notAttachable = list.filter((x: string) => hostOf(x)?.attachable !== true && !entities.some((y) => y?.table_name === x && y?.attachable === true));
    if (notAttachable.length) out.push(`${where}: ${notAttachable.join(", ")} ${notAttachable.length === 1 ? "is" : "are"} no attachable entity on this host (91019); the platform's are tasks, files and comments`);
  }
  return out;
}

/** The field that names the record a task, a file or a comment belongs to. */
const ATTACHED_TO = "attached_to";
/** The platform's entity for what someone must act on. */
const TASKS = "tasks";
/** The file beside a `create_entity` payload that holds its `AsksToAct` record. */
export const ASKS_TO_ACT_FILE = "asks-to-act.json";
/**
 * Whether the records of each new operational entity exist to get someone to act (SKILL.md, "What someone must act on is a
 * task"): `true`, and then the entity is a kind of the platform's tasks, or one line that says why they do not. A kind of
 * tasks needs no entry.
 */
export type AsksToAct = Record<string, true | string>;

/** The root an entity shares its records with, up its `is_a` bases; undefined when a base is not in `entities`. */
function attachableRootOf(table: string, entities: ReadonlyMap<string, EntityInfo>): EntityInfo | undefined {
  let e = entities.get(table);
  const seen = new Set<string>();
  while (e?.id_type === "is_a" && e.id_refentity && !seen.has(e.table_name)) {
    seen.add(e.table_name);
    e = entities.get(e.id_refentity);
  }
  return e;
}

/** The items as the family checks read them, over what is `known` of the host. */
const withItems = (items: ReadonlyArray<any>, known: ReadonlyMap<string, EntityInfo>): Map<string, EntityInfo> =>
  new Map<string, EntityInfo>([...known, ...items.filter((e) => typeof e?.table_name === "string").map((e): [string, EntityInfo] => [e.table_name, e])]);

/** True for a kind of the platform's tasks, false for any other entity, undefined when one of its bases is not in `entities`. */
export function isKindOfTasks(table: string, entities: ReadonlyMap<string, EntityInfo>): boolean | undefined {
  let e = entities.get(table);
  const seen = new Set<string>();
  while (e?.id_type === "is_a" && e.id_refentity && !seen.has(e.table_name)) {
    if (e.id_refentity === TASKS) return true;
    seen.add(e.table_name);
    const base = entities.get(e.id_refentity);
    if (!base) return undefined;
    e = base;
  }
  return false;
}

/**
 * The new operational entities (`create_entity` items) against the `AsksToAct` record: what someone must act on is a
 * task, so an entity whose records exist for that is a kind of the platform's tasks, and any other says in one line why
 * they do not. The entity's name decides nothing. `known` holds the bases read from the host; `where` names the record
 * in the messages.
 */
export function asksToActProblems(items: ReadonlyArray<any>, record: unknown, known: ReadonlyMap<string, EntityInfo>, where: string): string[] {
  const answers = record && typeof record === "object" && !Array.isArray(record) ? (record as Record<string, unknown>) : {};
  const all = withItems(items, known);
  const out: string[] = [];
  const unanswered: string[] = [];
  for (const e of items) {
    if (typeof e?.table_name !== "string" || !["operational_record", "operational_workflow"].includes(String(e.entity_type))) continue;
    const answer = answers[e.table_name];
    const kind = isKindOfTasks(e.table_name, all);
    if (kind === true) {
      if (typeof answer === "string") out.push(`${e.table_name}: it is a kind of tasks, but ${where} says its records do not ask someone to act ("${answer}"). Take the entry out, or give the entity a base of its own (SKILL.md, "What someone must act on is a task")`);
    } else if (answer === true) {
      if (kind === false) out.push(`${e.table_name}: ${where} says its records exist to get someone to act, so they are tasks: make it a kind of the platform's (id_type "is_a", id_refentity "tasks", a type_prefix of 2 to 5 uppercase letters, edit_permission "public:write"), or leave the entity out and switch tasks on for the records they are about (SKILL.md, "What someone must act on is a task")`);
    } else if (typeof answer !== "string" || answer.trim().length < 12) unanswered.push(e.table_name);
  }
  if (unanswered.length) {
    out.push(
      `${unanswered.join(", ")}: do ${unanswered.length === 1 ? "its records" : "the records of each"} exist to get someone to act, a person or a role that has to do or decide something about another record, and are they finished once that is done? ` +
      `Then ${unanswered.length === 1 ? "it is" : "that entity is"} a kind of the platform's tasks (id_type "is_a", id_refentity "tasks"), whatever its name. If not, say why in one line in ${where}: { "${unanswered[0]}": "<what people act on, or why nobody is asked to act>" }. ` +
      `Never write a reason only to get past this (SKILL.md, "What someone must act on is a task")`,
    );
  }
  return out;
}

/**
 * The permissions of a new kind of the platform's tasks (rbac.md, "Choosing an entity's permissions"). A write of a record
 * needs the edit permission of every level, so with a permission of the module the person a task is assigned to could not
 * complete it: `public:write`, as on tasks. Its own fields are guarded by its own view permission alone, so with
 * `public:read` every user could read them. An item without the permission is not checked for it.
 */
export function taskPermissionProblems(items: ReadonlyArray<any>, known: ReadonlyMap<string, EntityInfo>): string[] {
  const all = withItems(items, known);
  const out: string[] = [];
  for (const e of items) {
    if (typeof e?.table_name !== "string" || isKindOfTasks(e.table_name, all) !== true) continue;
    if (typeof e.edit_permission === "string" && e.edit_permission !== "public:write") {
      out.push(`${e.table_name}: a kind of tasks is created with edit_permission "public:write", as tasks are, not ${e.edit_permission}: who may change a task comes from the task and the record it belongs to, and with a permission of the module the person it is assigned to could not complete it (rbac.md, "Choosing an entity's permissions")`);
    }
    if (e.view_permission === "public:read") {
      out.push(`${e.table_name}: a kind of tasks is created with the module's read permission as view_permission (<slug>:read), not public:read, with which every user could read its own fields, also of a record they may not see (rbac.md, "Choosing an entity's permissions")`);
    }
  }
  return out;
}

/**
 * The rollups over `<child>.attached_to`: totals over the tasks, files or comments attached to the rollup's own entity, or
 * over a kind of one (rollup-fields.md, "Attached records"). `entities` holds the children, their bases up to the root, and
 * the rollups' own entities with the attachables each switches on (`attachables_get`); an entity that is not in it is not
 * checked. An `is_a` subtype of a rollup's own entity is found only among `entities`; the platform finds any other.
 */
export function attachedRollupProblems(fields: ReadonlyArray<any>, entities: ReadonlyMap<string, EntityInfo>): string[] {
  const out: string[] = [];
  const section = '(rollup-fields.md, "Attached records")';
  for (const f of fields) {
    const pair = rollupRelationshipOf(f);
    if (!pair || pair[1] !== ATTACHED_TO) continue;
    const child = pair[0];
    const where = `${f.table_name}.${f.field_name}`;
    if (f.rollup.include_hidden_rows !== true) {
      out.push(`${where}: a rollup over ${child}.attached_to needs "include_hidden_rows": true (90269), because readers of ${f.table_name} may not see every ${child} record. Set it in its rollup, without asking, and name it in the final response ${section}`);
    }
    const parent = entities.get(f.table_name);
    if (parent && (parent.id_type === "is_a" || parent.id_type === "has_a")) {
      out.push(`${where}: ${f.table_name} is an ${parent.id_type} entity, which carries no rollup (90249) ${section}`);
      continue;
    }
    const subtype = [...entities.values()].find((e) => e.id_type === "is_a" && e.id_refentity === f.table_name);
    if (subtype) {
      out.push(`${where}: ${f.table_name} has the is_a subtype ${subtype.table_name}, and an entity with subtypes carries no rollup over attached_to (90249) ${section}`);
      continue;
    }
    if (entities.get(child)?.id_type === "has_a") {
      out.push(`${where}: ${child} is a has_a entity, which no rollup reads (90249) ${section}`);
      continue;
    }
    const root = attachableRootOf(child, entities);
    if (!root) continue;
    if (root.attachable !== true) {
      out.push(`${where}: ${child} is no attachable entity and no kind of one, so it has no attached_to (90262). Name a reference or parent field of ${child} that points at ${f.table_name} (rollup-fields.md, "The definition")`);
      continue;
    }
    if (parent && !(parent.attachables_get ?? []).includes(root.table_name)) {
      out.push(`${where}: ${f.table_name} does not switch ${root.table_name} on, so no ${child} record can belong to one of its records and the total would stay 0. Add "${root.table_name}" to its attachables_set ${section}`);
    }
  }
  return out;
}

/**
 * A kind of an attachable entity (an `is_a` subtype of tasks, files or comments) on `create_entity`: each of its records
 * belongs to one record through `attached_to`, which gives it that record's access, so at least one entity switches the
 * attachable on (attachments-and-files.md, "Records"): one of its module, in the payload or on the host, or one of
 * another module that the module reuses. The module's relationships are not written yet, so any entity on the host
 * counts here; the module's verification (`module-rbac-setup.ts`) checks the entities the module relates to. Without
 * one its records could belong to none, and a record without a parent is seen only by its creator, its assignees and
 * the holders of `<attachable>:view_all`. `known` holds the bases up to their roots, `attaching` the host's entities
 * that switch an attachable on.
 */
export function attachedOwnerProblems(items: ReadonlyArray<any>, known: ReadonlyMap<string, EntityInfo>, attaching: ReadonlyArray<EntityInfo>): string[] {
  const out: string[] = [];
  const all = new Map<string, EntityInfo>(known);
  for (const e of items) {
    if (typeof e?.table_name !== "string") continue;
    all.set(e.table_name, { table_name: e.table_name, id_type: e.id_type, id_refentity: e.id_refentity, attachable: e.attachable, attachables_get: Array.isArray(e.attachables_set) ? e.attachables_set : [], module_id: e.module_id });
  }
  const rootOf = (table: string): EntityInfo | undefined => {
    let e = all.get(table);
    const seen = new Set<string>();
    while (e?.id_type === "is_a" && e.id_refentity && !seen.has(e.table_name)) {
      seen.add(e.table_name);
      e = all.get(e.id_refentity);
    }
    return e;
  };
  for (const e of items) {
    if (e?.id_type !== "is_a" || typeof e.id_refentity !== "string" || !e.id_refentity) continue;
    const root = rootOf(String(e.table_name));
    if (!root || root.table_name === e.table_name || root.attachable !== true) continue;
    const owners = [
      ...items.filter((x) => Array.isArray(x?.attachables_set) && x.attachables_set.includes(root.table_name)).map((x) => all.get(String(x.table_name))!),
      ...attaching.filter((x) => Array.isArray(x.attachables_get) && x.attachables_get.includes(root.table_name)),
    ].filter((x) => x && x.table_name !== e.table_name);
    if (owners.length) continue;
    out.push(`${e.table_name}: a kind of ${root.table_name}, so each record belongs to a record through attached_to, which gives it that record's access; no entity switches ${root.table_name} on, so its records could belong to none, and a record without a parent is seen only by its creator, its assignees and the holders of ${root.table_name}:view_all. Switch ${root.table_name} on (attachables_set) for the entity of this module whose records these belong to, in this call or an earlier one, and give ${e.table_name} no reference or parent field to that entity; fields to other entities stay (attachments-and-files.md, "Records")`);
  }
  return out;
}

/**
 * A `reference` or `parent` field on an attachable entity, or on a kind of one (an `is_a` subtype of tasks, files or
 * comments), that points at an entity switching that attachable on (attachments-and-files.md, "Records"): a record of it
 * belongs to such a record through `attached_to`, which gives it that record's access, and a relationship field grants
 * none. `entities` holds the fields' entities, their bases up to the root, and the entities the fields point at, with
 * the attachables each switches on (`attachables_get`, its base's included).
 */
export function attachedRelationshipProblems(fields: ReadonlyArray<any>, entities: ReadonlyMap<string, EntityInfo>): string[] {
  const out: string[] = [];
  const rootOf = (table: string): EntityInfo | undefined => {
    let e = entities.get(table);
    const seen = new Set<string>();
    while (e?.id_refentity && !seen.has(e.table_name)) {
      seen.add(e.table_name);
      e = entities.get(e.id_refentity);
    }
    return e;
  };
  for (const f of fields) {
    if ((f?.format !== "reference" && f?.format !== "parent") || !f.reference_table) continue;
    const root = rootOf(String(f.table_name));
    if (root?.attachable !== true) continue;
    const target = tableOf(f.reference_table);
    if (!entities.get(target)?.attachables_get?.includes(root.table_name)) continue;
    const kind = root.table_name === f.table_name ? `${f.table_name} is an attachable entity` : `${f.table_name} is a kind of ${root.table_name}`;
    out.push(`${f.table_name}.${f.field_name}: ${kind}, and ${target} switches ${root.table_name} on, so a ${f.table_name} record belongs to a ${target} record through attached_to, which gives it that record's access; a ${f.format} field grants none. Leave the field out, and set attached_to ("${target}:<id>") when a record is inserted (attachments-and-files.md, "Records")`);
  }
  return out;
}

/**
 * Multi-references against their junction on the host (multi-reference-and-filters.md, "Multi-reference fields"): the
 * junction's label field must not be required, or every write of the field is refused (90258); the field's own entity is
 * a plain entity, not `is_a` / `has_a` and not the base of one (91104). `entities` holds the junctions and the fields'
 * entities, `labels` the junctions' label fields, `bases` the tables an `is_a` / `has_a` entity is based on.
 */
export function multiReferenceProblems(fields: ReadonlyArray<any>, entities: ReadonlyMap<string, EntityInfo>, labels: ReadonlyArray<FieldRef>, bases: ReadonlyArray<string> = []): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f?.format !== "multi-reference") continue;
    const id = `${f.table_name}.${f.field_name}`;
    const junction = tableOf(f.reference_table);
    const own = entities.get(f.table_name);
    if (own && ["is_a", "has_a"].includes(String(own.id_type))) out.push(`${id}: a multi-reference goes only on a plain entity, not on an ${own.id_type} entity (91104)`);
    if (bases.includes(f.table_name)) out.push(`${id}: a multi-reference goes only on a plain entity, not on the base of an is_a / has_a family (91104)`);
    const j = entities.get(junction);
    const labelField = labels.find((x) => x.table_name === junction && x.field_name === (j?.label_column || "label"));
    if (labelField?.input_type === "required") out.push(`${id}: its junction ${junction} has its label field ${labelField.field_name} required, so every write of the field would be refused (90258). Make it optional first: update_field "${junction}.${labelField.field_name}" with input_type "default" (multi-reference-and-filters.md, "Multi-reference fields")`);
  }
  return out;
}

/** The relationship a field holds: what a rollup's `link_field` is checked against. */
export type FieldRef = { table_name: string; field_name: string; format?: string; reference_table?: string; input_type?: string };

/** The `link_field` of a rollup as `[child table, field]`, or null when the field has none. */
export function rollupRelationshipOf(f: any): [string, string] | null {
  const pair = f?.rollup?.link_field;
  if (typeof pair !== "string") return null;
  const dot = pair.indexOf(".");
  return dot > 0 && dot < pair.length - 1 ? [pair.slice(0, dot), pair.slice(dot + 1)] : null;
}

/**
 * A rollup's `link_field` names a `reference` or `parent` field of the child that points straight at the rollup's own
 * entity (the platform's 90262, also when the field does not exist); one over `attached_to` is left to `attachedRollupProblems`. `fields` are the items being written: a field
 * among them that carries its `format` is the relationship field. `host` holds the relationship fields read from the host
 * for the rest. `modelTables`, when given, are the entities of a new model: a field absent from the model is then named
 * only when its table is one of them, because a table of the host cannot be looked into without the host.
 */
export function rollupRelationshipProblems(fields: ReadonlyArray<any>, host: ReadonlyArray<FieldRef> = [], modelTables?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const own = fields.filter((f) => typeof f?.format === "string");
  const find = (table: string, name: string): FieldRef | undefined =>
    own.find((f) => f.table_name === table && f.field_name === name) ?? host.find((f) => f.table_name === table && f.field_name === name);
  for (const f of fields) {
    const pair = rollupRelationshipOf(f);
    if (!pair) continue;
    const [child, name] = pair;
    if (name === ATTACHED_TO) continue;   // attachedRollupProblems
    const where = `${f.table_name}.${f.field_name}`;
    const target = find(child, name);
    if (!target) {
      if (modelTables && !modelTables.has(child)) continue;
      out.push(`${where}: the rollup's link_field ${child}.${name} is no field of ${child}${modelTables ? " in this model" : " in this payload or on the host"}, so the platform refuses it (90262). Create the relationship field first: a rollup goes after the field it reads, last in the create_field array (rollup-fields.md, "Creating one").`);
      continue;
    }
    if (target.format !== "reference" && target.format !== "parent") {
      out.push(`${where}: the rollup's link_field ${child}.${name} is a ${target.format} field, not a reference or parent field, so the platform refuses it (90262). It names the relationship field of ${child} that points at ${f.table_name} (rollup-fields.md, "The definition").`);
      continue;
    }
    if (tableOf(target.reference_table) === f.table_name) continue;
    const direct = [...new Set([...own, ...host].filter((x) => x.table_name === child && (x.format === "reference" || x.format === "parent") && tableOf(x.reference_table) === f.table_name).map((x) => `${child}.${x.field_name}`))];
    const there = target.reference_table ? `on ${tableOf(target.reference_table)}` : "on the entity that field points at";
    out.push(
      `${where}: the rollup's link_field ${child}.${name} points at ${tableOf(target.reference_table) || "no entity"}, not at ${f.table_name}, so the platform refuses it (90262). ` +
      `A rollup aggregates the child records that point straight at its own entity, and ` +
      (direct.length
        ? `${direct.join(", ")} ${direct.length === 1 ? "does" : "do"}. Name ${direct.length === 1 ? "it" : "one of them"} in link_field, or put the rollup ${there}`
        : `no field of ${child} points at ${f.table_name}. Put the rollup ${there}, or add a field of ${child} that points at ${f.table_name}`) +
      ` (rollup-fields.md, "The definition").`,
    );
  }
  return out;
}

/** The fields `create_entity` makes on every entity it creates. */
const MADE_BY_CREATE_ENTITY = new Set(["id", "created_at", "updated_at", "created_by", "updated_by"]);

/**
 * Every `create_field` item for a field `create_entity` already made: `id`, the audit fields `created_at`, `updated_at`,
 * `created_by` and `updated_by`, and the label column named in `entities`. One such row fails the whole call with `23505`, so nothing in it lands.
 */
export function madeFieldProblems(fields: ReadonlyArray<any>, entities: ReadonlyMap<string, EntityInfo>): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const label = entities.get(f.table_name)?.label_column;
    const made = MADE_BY_CREATE_ENTITY.has(f.field_name) ? "on every entity" : label && f.field_name === label ? "as the label column, required and titled" : "";
    if (made) {
      out.push(`${f.table_name}.${f.field_name}: create_entity already created this field ${made}, so a create_field row for it fails the whole call with 23505 and nothing lands. Leave it out of create_field. The label field's title goes in create_entity as label_column_label; to change a title or description later, use update_field on "${f.table_name}.${f.field_name}" (SKILL.md, Golden Rule 3).`);
    }
  }
  return out;
}

let lucide: Record<string, unknown> | null = null;
const lucideIcons = () => (lucide ??= JSON.parse(readFileSync(join(import.meta.dir, "lucide-icon-tags.json"), "utf8")).icons as Record<string, unknown>);
/** What a payload writes for an icon or a color when none fits: `withoutNone` removes it before the payload is sent. */
export const NONE = "none";
const notAnIcon = (name: unknown): name is string => typeof name === "string" && name !== "" && name !== NONE && !/^https?:\/\//.test(name) && !Object.hasOwn(lucideIcons(), name);
const ICON_HINT = `find one with lucide-icon-finder.ts, or write "${NONE}" when none fits`;

/** Every `icon_name` of `entities` and every enum entry `icon` of `fields` that is not a Lucide icon (an icon URL and "none" pass). */
export function iconProblems(entities: ReadonlyArray<any>, fields: ReadonlyArray<any>): string[] {
  const out: string[] = [];
  for (const e of entities) if (notAnIcon(e.icon_name)) out.push(`${e.table_name}: icon_name "${e.icon_name}" is not a Lucide icon; ${ICON_HINT}.`);
  for (const f of fields) {
    for (const v of objects(f.enum_values)) if (notAnIcon(v.icon)) out.push(`${f.table_name}.${f.field_name}: the enum entry "${v.value}" has the icon "${v.icon}", which is not a Lucide icon; ${ICON_HINT}.`);
  }
  return out;
}

/**
 * A `create_entity` item without an `icon_name`, and an `update_entity` that writes `"none"`: a new entity names its
 * icon, or "none" when the finder finds none that fits, so a payload shows that the icon was looked for. An update
 * leaves `icon_name` out to keep the icon, and "none" would be removed before it is sent.
 */
export function entityIconProblems(tool: string, entities: ReadonlyArray<any>): string[] {
  if (tool === "create_entity") {
    return entities.filter((e) => typeof e?.icon_name !== "string" || e.icon_name.trim() === "")
      .map((e) => `${e?.table_name}: no icon_name; ${ICON_HINT} (build-module.md, "Order of a build", step 5.1).`);
  }
  if (tool !== "update_entity") return [];
  return entities.filter((e) => e?.icon_name === NONE)
    .map((e) => `${e.table_name}: icon_name "${NONE}" is for a new entity, where it says that no icon fits; an update_entity leaves icon_name out to keep the entity's icon.`);
}

/** The most entries an enum that is not about states or levels takes colors for (`fields.md` → "Enum colors"). */
const COLORED_ENTRIES = 6;
const HEX = /^#[0-9a-f]{6}$/;
const ENTRIES = "fields.md, \"Enum values and labels\"";
const COLORS = "fields.md, \"Enum colors\"";
const named = (values: ReadonlyArray<unknown>) =>
  values.slice(0, 5).map((v) => `"${v}"`).join(", ") + (values.length > 5 ? ` and ${values.length - 5} more` : "");
const entries = (n: number, one: string, many: string) => (n === 1 ? `the enum entry ${one}` : `the enum entries ${many}`);

/**
 * Every enum of `fields` whose entries break `fields.md` → "Enum values and labels": an entry that is a plain value, or
 * an object without a `label`, an `icon` (a Lucide icon, an icon URL or "none") or a `color` (a lowercase hex or
 * "none"); two entries with one color; and "none" as a color on a `workflow_state`, on an enum of six or fewer entries,
 * or beside a color in the same enum. The icon names themselves are checked by `iconProblems`.
 */
export function enumEntryProblems(fields: ReadonlyArray<any>): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (!Array.isArray(f?.enum_values) || !f.enum_values.length) continue;
    const where = `${f.table_name}.${f.field_name}`;
    const all: unknown[] = f.enum_values;
    const plain = all.filter((v) => !v || typeof v !== "object");
    if (plain.length) {
      const list = named(plain.map((v) => (typeof v === "string" ? v : JSON.stringify(v))));
      out.push(`${where}: ${entries(plain.length, `${list} is a plain value`, `${list} are plain values`)}, which the web app shows raw, with no label, color or icon; write each as {"value", "label", "color", "icon"} (${ENTRIES}).`);
    }
    const objs = all.filter((v): v is Record<string, unknown> => !!v && typeof v === "object");
    const lacking = (key: string) => objs.filter((v) => typeof v[key] !== "string" || (v[key] as string).trim() === "").map((v) => String(v.value));
    const noLabel = lacking("label");
    if (noLabel.length) out.push(`${where}: ${entries(noLabel.length, `${named(noLabel)} has`, `${named(noLabel)} have`)} no label, so the web app shows the raw value; give each its value in words, in sentence case (${ENTRIES}).`);
    const noIcon = lacking("icon");
    if (noIcon.length) out.push(`${where}: ${entries(noIcon.length, `${named(noIcon)} has`, `${named(noIcon)} have`)} no icon; take it from "Enum icons", put the labels no row fits in one lucide-icon-finder.ts --batch call, and write "${NONE}" when nothing fits (${ENTRIES}).`);
    const noColor = lacking("color");
    if (noColor.length) out.push(`${where}: ${entries(noColor.length, `${named(noColor)} has`, `${named(noColor)} have`)} no color; take it from "Enum colors" (${COLORS}).`);
    const badColor = objs.filter((v) => typeof v.color === "string" && v.color.trim() !== "" && v.color !== NONE && !HEX.test(v.color));
    if (badColor.length) out.push(`${where}: ${badColor.map((v) => `"${v.color}" (${v.value})`).join(", ")} ${badColor.length === 1 ? "is not a color" : "are not colors"} as "Enum colors" writes them: a lowercase hex of six digits, such as "#3b82f6" (${COLORS}).`);
    const byColor = new Map<string, string[]>();
    for (const v of objs) if (typeof v.color === "string" && HEX.test(v.color)) byColor.set(v.color, [...(byColor.get(v.color) ?? []), String(v.value)]);
    const shared = [...byColor].filter(([, values]) => values.length > 1);
    if (shared.length) out.push(`${where}: ${shared.map(([color, values]) => `${named(values)} share the color ${color}`).join("; ")}; no two entries of an enum share a color (${COLORS}).`);
    const none = objs.filter((v) => v.color === NONE).length;
    if (!none) continue;
    if (f.field_name === "workflow_state") out.push(`${where}: a workflow_state takes a color on every entry, by its meaning, never "${NONE}" (${COLORS}).`);
    else if (all.length <= COLORED_ENTRIES) out.push(`${where}: an enum of ${all.length} entries takes a color on every entry from "Enum colors"; "${NONE}" is for an enum of more than ${COLORED_ENTRIES} entries that are not states or levels (${COLORS}).`);
    else if (none < all.length) out.push(`${where}: ${none} of its ${all.length} entries have the color "${NONE}" and the others a color; an enum of more than ${COLORED_ENTRIES} entries that are not states or levels writes "${NONE}" on every entry (${COLORS}).`);
  }
  return out;
}

/**
 * The payload as the platform stores it: every `"icon": "none"` and `"color": "none"` of an enum entry in a
 * `create_field` or `update_field`, and every `"icon_name": "none"` of a `create_entity`, removed.
 */
export function withoutNone(tool: string, payload: any): any {
  const each = (fix: (item: any) => any) => (payload?.data === undefined ? payload : { ...payload, data: Array.isArray(payload.data) ? payload.data.map(fix) : fix(payload.data) });
  if (tool === "create_field" || tool === "update_field") {
    return each((f) => (Array.isArray(f?.enum_values)
      ? { ...f, enum_values: f.enum_values.map((v: any) => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !((k === "icon" || k === "color") && x === NONE))) : v)) }
      : f));
  }
  if (tool === "create_entity") return each((e) => (e?.icon_name === NONE ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== "icon_name")) : e));
  return payload;
}

/** The text of a payload file; throws when it is neither UTF-8 nor UTF-16 LE with a byte order mark. */
export function decodePayload(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("is not UTF-8 text; save it as UTF-8");
  }
}

export type JsonProblem = { line: number; column: number; message: string; excerpt: string };

/** Where `text` stops being JSON, with the bracket still open there; null when it is valid. */
export function locateJsonError(text: string): JsonProblem | null {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open: Array<{ char: string; at: number }> = [];
  class Bad { constructor(readonly at: number, readonly message: string) {} }
  const pos = (at: number) => {
    const before = text.slice(0, at).split("\n");
    return { line: before.length, column: before[before.length - 1].length + 1 };
  };
  const show = (c: string | undefined) => (c === undefined ? "the end of the file" : `"${c}"`);
  const fail = (message: string, at = i): never => { throw new Bad(at, message); };
  const ws = () => { while (i < text.length && " \t\r\n".includes(text[i])) i++; };
  const close = (want: "}" | "]") => {
    const top = open[open.length - 1];
    const where = top ? `the "${top.char}" opened at line ${pos(top.at).line}, column ${pos(top.at).column}` : "";
    const c = text[i];
    if (c === undefined) fail(`the file ends while ${where} is still open`);
    if (c === "}" || c === "]") fail(`found "${c}" while ${where} is still open: a "${want}" is missing before it`);
    fail(`expected "," or "${want}" after a value, found ${show(c)}`);
  };
  const string = () => {
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\n") fail("a line break inside a string: the string is not closed on this line");
      if (text.charCodeAt(i) < 0x20) fail(`a control character (code ${text.charCodeAt(i)}) inside a string; write it as an escape such as \\t`);
      if (text[i] === "\\") {
        const e = text[i + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) fail('a "\\u" escape needs four hex digits');
          i += 6;
          continue;
        }
        if (e === undefined || !'"\\/bfnrt'.includes(e)) fail(`"\\${e ?? ""}" is not a JSON escape${e === "'" ? `: an apostrophe needs no backslash` : ""}`);
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= text.length) fail("a string is not closed");
    i++;
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === "{" || c === "[") {
      const end = c === "{" ? "}" : "]";
      open.push({ char: c, at: i });
      i++;
      ws();
      if (text[i] === end) { open.pop(); i++; return; }
      for (;;) {
        ws();
        if (c === "{") {
          if (text[i] !== '"') fail(`expected a property name in double quotes, found ${show(text[i])}`);
          string();
          ws();
          if (text[i] !== ":") fail(`expected ":" after the property name, found ${show(text[i])}`);
          i++;
        }
        value();
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === end) { open.pop(); i++; return; }
        close(end);
      }
    }
    if (c === '"') { string(); return; }
    const num = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    num.lastIndex = i;
    if (c !== undefined && /[-0-9]/.test(c) && num.test(text)) { i = num.lastIndex; return; }
    for (const lit of ["true", "false", "null"]) if (text.startsWith(lit, i)) { i += lit.length; return; }
    fail(c === undefined ? "the file ends where a value should start" : `expected a value, found ${show(c)}`);
  };
  try {
    value();
    ws();
    if (i < text.length) fail(`found ${show(text[i])} after the end of the JSON`);
    return null;
  } catch (e) {
    if (!(e instanceof Bad)) throw e;
    const { line, column } = pos(e.at);
    const row = text.split("\n")[line - 1].replace(/\r$/, "");
    const from = Math.max(0, column - 61);
    const excerpt = `${from ? "…" : ""}${row.slice(from, column + 40)}${row.length > column + 40 ? "…" : ""}\n${" ".repeat(column - 1 - from + (from ? 1 : 0))}^`;
    return { line, column, message: e.message, excerpt };
  }
}

/** Operators whose later arguments run per element, where `{"var": ""}` is the element itself. */
const PER_ELEMENT = new Set(["map", "filter", "reduce", "all", "some", "none"]);

/**
 * Every `var` whose name is empty or starts with ".", as a shell leaves "$user_id" or "$old.x" after expanding them.
 * `{"var": ""}` inside the per-element arguments of `map`, `filter`, `reduce`, `all`, `some` and `none` is valid and kept.
 */
export function expandedVars(value: unknown, out: string[] = [], perElement = false): string[] {
  if (Array.isArray(value)) for (const v of value) expandedVars(v, out, perElement);
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (key === "var") {
        const name = Array.isArray(v) ? v[0] : v;
        if (typeof name === "string" && ((name === "" && !perElement) || name.startsWith("."))) out.push(JSON.stringify({ var: v }));
      } else if (PER_ELEMENT.has(key) && Array.isArray(v)) {
        expandedVars(v[0], out, perElement);
        for (const arg of v.slice(1)) expandedVars(arg, out, true);
      } else expandedVars(v, out, perElement);
    }
  }
  return out;
}

const pgValue = (s: string): string => (/^[A-Za-z0-9_$.\-:@]+$/.test(s) ? s : `"${s.replace(/[\\"]/g, "\\$&")}"`);

/**
 * A write's response as one line: how many rows landed, and which, by their natural names (a table or a field id).
 * A create or update answers with every row it wrote, in full (about 5 KB per field), which fills the agent's context
 * and invites cutting the output with `head`, which hides the end of it. A response that is not a JSON array is
 * printed as it is, and `--raw` prints the CLI's own output.
 */
export function summarizeResponse(tool: string, out: string): string {
  let rows: unknown;
  try { rows = JSON.parse(out); } catch { return out.trimEnd(); }
  if (!Array.isArray(rows)) return out.trimEnd();
  const verb = tool.startsWith("create_") ? "created" : tool.startsWith("update_") ? "updated" : tool.startsWith("delete_") ? "deleted" : "returned";
  // Only a text key: a number is a row id, which is read back from the host, never off the response (SKILL.md, "Response handling").
  const names = rows.map((r: any) => (r && typeof r === "object" ? (r.id ?? r.table_name ?? r.permission_name) : undefined)).filter((k): k is string => typeof k === "string" && k !== "");
  const shown = names.slice(0, 6).join(", ");
  return `${tool}: ${rows.length} row(s) ${verb}${names.length ? ` (${shown}${names.length > 6 ? `, … +${names.length - 6} more` : ""})` : ""}. Add --raw to print the response itself.`;
}

const spawnSend: Send = async (tool, payload, raw = false) => {
  const proc = Bun.spawn(["semantius", "call", "crud", tool], { stdin: "pipe", stdout: raw ? "inherit" : "pipe", stderr: "inherit" });
  proc.stdin.write(payload);
  proc.stdin.end();
  if (raw) return proc.exited;
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  // A failed call prints what the CLI printed, untouched.
  if (code === 0) console.log(summarizeResponse(tool, out));
  else if (out.trim()) console.log(out.trimEnd());
  return code;
};

const spawnRead: ReadPermissions = async (names, prefixes) => {
  const filters = [`permission_name.in.(${names.map(pgValue).join(",")})`, ...prefixes.map((p) => `permission_name.like.${pgValue(`${p}:*`)}`)];
  const args = JSON.stringify({ filters: `or=(${filters.join(",")})`, select: "permission_name", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_permission"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return (JSON.parse(out) as Array<{ permission_name: string }>).map((r) => r.permission_name); } catch { return null; }
};

const spawnReadEntities: ReadEntities = async (tables) => {
  const args = JSON.stringify({ filters: `table_name=in.(${tables.map(pgValue).join(",")})`, select: "table_name,view_permission,select_rule,label_column,id_type,id_refentity,entity_type,attachable,attachables_get", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_entity"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return JSON.parse(out) as EntityInfo[]; } catch { return null; }
};

const spawnReadModuleEntities: ReadModuleEntities = async (moduleIds) => {
  const args = JSON.stringify({ filters: `module_id=in.(${moduleIds.map(pgValue).join(",")})`, select: "table_name,module_id,name_sort,is_child,attachable", limit: 10000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_entity"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return JSON.parse(out) as NavigationInfo[]; } catch { return null; }
};

const spawnReadAttachingEntities: ReadAttachingEntities = async (attachables) => {
  const args = JSON.stringify({ select: "table_name,module_id,attachables_get", limit: 10000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_entity"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return (JSON.parse(out) as EntityInfo[]).filter((e) => Array.isArray(e.attachables_get) && e.attachables_get.some((a) => attachables.includes(a))); } catch { return null; }
};

const spawnReadFields: ReadFields = async (ids) => {
  const args = JSON.stringify({ filters: `id=in.(${ids.map(pgValue).join(",")})`, select: "id", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_field"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return (JSON.parse(out) as Array<{ id: string }>).map((r) => r.id); } catch { return null; }
};

const spawnReadFieldRefs: ReadFieldRefs = async (ids) => {
  const args = JSON.stringify({ filters: `id=in.(${ids.map(pgValue).join(",")})`, select: "table_name,field_name,format,reference_table,input_type", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_field"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return JSON.parse(out) as FieldRef[]; } catch { return null; }
};

const spawnReadParentFields: ReadParentFields = async () => {
  const args = JSON.stringify({ filters: "format=eq.parent", select: "table_name,field_name,format,reference_table", limit: 10000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_field"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return JSON.parse(out) as FieldRef[]; } catch { return null; }
};

const spawnReadBases: ReadBases = async (tables) => {
  const args = JSON.stringify({ filters: `id_refentity=in.(${tables.map(pgValue).join(",")})`, select: "id_refentity", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_entity"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return [...new Set((JSON.parse(out) as Array<{ id_refentity: string }>).map((r) => r.id_refentity))]; } catch { return null; }
};

const spawnReadPrefixes: ReadPrefixes = async (prefixes) => {
  const args = JSON.stringify({ filters: `type_prefix=in.(${prefixes.map(pgValue).join(",")})`, select: "table_name,type_prefix", limit: 1000 });
  const proc = Bun.spawn(["semantius", "call", "crud", "read_entity"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(args);
  proc.stdin.end();
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return null;
  try { return JSON.parse(out) as Array<{ table_name: string; type_prefix: string }>; } catch { return null; }
};

/** The entity items whose `type_prefix` another entity on the host already has (`taken`): the platform refuses the call with 23505. */
export function prefixProblems(items: ReadonlyArray<any>, taken: ReadonlyArray<{ table_name: string; type_prefix: string }>): string[] {
  return items.flatMap((it) => {
    const other = taken.find((t) => t.type_prefix === it.type_prefix && t.table_name !== it.table_name);
    return other
      ? [`${it.table_name}: type_prefix "${it.type_prefix}" is already the key prefix of ${other.table_name} on this host, so the platform would refuse the call with 23505 (unique_current_type_prefix). A prefix names its entity, so this is a name clash: settle it with the user before anything is written (data-modeling.md, "Choosing the key type").`]
      : [];
  });
}

/**
 * A `workflow_state` field (a create, or an update that sets its values) whose states the module's access record
 * does not cover: the record is `access.json` in the payload's folder (`writeModel` or `writeAccess` writes it).
 */
export function lifecycleProblems(file: string, fields: ReadonlyArray<any>, tool = "create_field"): string[] {
  const named = lifecycleNameProblems(fields);
  if (named.length) return named;
  const lifecycles = fields
    .filter((f) => f?.field_name === "workflow_state" && Array.isArray(f.enum_values))
    .map((f) => ({ table: String(f.table_name), values: f.enum_values.map((x: any) => (typeof x === "string" ? x : x?.value)).filter((x: unknown) => typeof x === "string") }));
  const people = fields.filter((f) => tableOf(f?.reference_table) === "users");
  if (!lifecycles.length && !people.length) return [];
  const path = join(dirname(file), "access.json");
  let record: AccessRecord | null = null;
  try {
    record = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    if (!lifecycles.length) return [];
    return [`${lifecycles.map((l) => `${l.table}.workflow_state`).join(", ")}: no access record at ${path}. Before a lifecycle is created, record who does the everyday work, who else uses the module and who moves a record into each state: the access part of writeModel in a build, writeAccess for a module that has its entities (rbac.md, "The access record")`];
  }
  if (tool !== "create_field") return coverageProblems(record, lifecycles).map((p) => `${p} (${path})`);
  // The same check as writeModel, so a payload written by hand cannot pass a record writeModel refuses.
  const r: any = record ?? {};
  const tables = new Set<string>([
    ...fields.map((f) => String(f.table_name)), ...Object.keys(r.entities ?? {}),
    ...Object.values(r.roles ?? {}).flatMap((x: any) => [...(x?.writes ?? []), ...Object.keys(x?.limitedTo ?? {}), ...(x?.hidden ?? []), ...Object.keys(x?.leaves ?? {})]),
    ...Object.keys(r.userFields ?? {}).map((k) => k.split(".")[0]),
  ].filter((t) => typeof t === "string" && t));
  const plan = planAccess({ slug: "module", moduleName: "", record, entities: [...tables].map((table_name) => ({ table_name })), fields: fields as any });
  return plan.problems.map((p) => `access record: ${p} (${path})`);
}

/**
 * The relationship fields of a `create_field` payload checked against the relationship record, `relationships.json` in
 * the payload's folder (`writeModel` writes it), with the access record beside it for the people it names. A payload
 * with no `parent` field and no record passes. `host` holds the `parent` fields read from the host: a chain of
 * `parent` relationships is counted through them, and when a `parent` field is refused as a parent, every other
 * `parent` field of the payload is named too. A `workflow_state` in `host` or in `fields` makes the `parent` fields of
 * its entity take `restrict`.
 */
export function relationshipFileProblems(file: string, fields: ReadonlyArray<any>, host: ReadonlyArray<FieldRef> = []): string[] {
  const related = fields.filter((f) => f?.format === "parent" || f?.format === "reference");
  if (!related.length) return [];
  const path = join(dirname(file), "relationships.json");
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    if ((e as { code?: string })?.code !== "ENOENT") return [`${path} could not be read as JSON: ${e instanceof Error ? e.message : e}`];
    record = undefined;
  }
  let access: AccessRecord | null = null;
  try { access = JSON.parse(readFileSync(join(dirname(file), "access.json"), "utf8").replace(/^﻿/, "")); } catch { access = null; }
  return [...relationshipProblems(related, record, access, path), ...parentChainProblems(related, host), ...otherParentProblems(related, record, access, host, "the payload"), ...cascadeProblems(fields, host)];
}

/**
 * The key information of the entities the prefix checks need from the host: the root of an `is_a` item whose base the
 * payload does not carry, and an updated entity's own key type. Each `is_a` level is read in turn, up to five; null when
 * a read failed.
 */
export async function keyInfoOf(items: ReadonlyArray<any>, readEntities: ReadEntities): Promise<Map<string, KeyInfo> | null> {
  const need = new Set<string>();
  for (const it of items) {
    if (it?.id_type === "is_a" && typeof it.id_refentity === "string" && !items.some((x) => x?.table_name === it.id_refentity)) need.add(it.id_refentity);
    if (it?.id_type === undefined && (it?.type_prefix !== undefined || it?.type_digits !== undefined) && typeof it?.table_name === "string") need.add(it.table_name);
  }
  const info = new Map<string, EntityInfo>();
  let todo = [...need];
  for (let round = 0; todo.length && round < 5; round++) {
    const read = await readEntities(todo);
    if (!read) return null;
    for (const e of read) info.set(e.table_name, e);
    todo = [...new Set(read.filter((e) => e.id_type === "is_a" && e.id_refentity && !info.has(e.id_refentity)).map((e) => e.id_refentity as string))];
  }
  const kindOf = (t: string, seen = new Set<string>()): string | undefined => {
    const e = info.get(t);
    if (!e || seen.has(t)) return undefined;
    seen.add(t);
    if (e.id_type === "typeid" || e.id_type === "typenumber") return e.id_type;
    if (e.id_type === "is_a") return e.id_refentity ? kindOf(e.id_refentity, seen) : undefined;
    return "";
  };
  return new Map([...info.keys()].map((t) => [t, { id_type: info.get(t)!.id_type, kind: kindOf(t) }]));
}

/** The `computed_fields` rules of `entities` that write a file field (90293); `fields` holds the fields of those entities that are known. */
export function fileRuleProblems(entities: ReadonlyArray<any>, fields: ReadonlyArray<FieldRef>): string[] {
  const out: string[] = [];
  for (const e of entities) {
    for (const rule of Array.isArray(e?.computed_fields) ? e.computed_fields : []) {
      const f = fields.find((x) => x.table_name === e.table_name && x.field_name === rule?.name);
      if (f?.format === "file") out.push(`${e.table_name}: the computed_fields rule ${rule.name} writes a file field, which no rule may compute (90293); a file is uploaded (attachments-and-files.md, "File fields")`);
    }
  }
  return out;
}

/** The `create_entity` items checked against the `AsksToAct` record in the payload's folder (`writeModel` writes it). */
function asksToActFileProblems(file: string, items: ReadonlyArray<any>, known: ReadonlyMap<string, EntityInfo>): string[] {
  const path = join(dirname(file), ASKS_TO_ACT_FILE);
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    if ((e as { code?: string })?.code !== "ENOENT") return [`${path} could not be read as JSON: ${e instanceof Error ? e.message : e}`];
  }
  return asksToActProblems(items, record, known, path);
}

/** The entities named in `tables` with their bases up to the roots; null when a read failed. */
async function readFamilies(tables: ReadonlyArray<string>, readEntities: ReadEntities): Promise<Map<string, EntityInfo> | null> {
  const found = new Map<string, EntityInfo>();
  const asked = new Set<string>();
  for (let ask = [...new Set(tables)]; ask.length;) {
    ask.forEach((t) => asked.add(t));
    const read = await readEntities(ask);
    if (!read) return null;
    for (const e of read) found.set(e.table_name, e);
    ask = [...new Set(read.map((e) => e.id_refentity).filter((t): t is string => typeof t === "string" && t !== "" && !asked.has(t)))];
  }
  return found;
}

/** Runs the script and returns its exit code. */
export async function main(
  argv: string[], send: Send = spawnSend, printError: (line: string) => void = console.error,
  readPermissions: ReadPermissions = spawnRead, print: (line: string) => void = console.log,
  readEntities: ReadEntities = spawnReadEntities, readFields: ReadFields = spawnReadFields, readPrefixes: ReadPrefixes = spawnReadPrefixes,
  readFieldRefs: ReadFieldRefs = spawnReadFieldRefs, readParentFields: ReadParentFields = spawnReadParentFields,
  readBases: ReadBases = spawnReadBases, readAttachingEntities: ReadAttachingEntities = spawnReadAttachingEntities,
  readModuleEntities: ReadModuleEntities = spawnReadModuleEntities,
): Promise<number> {
  // --check and --raw come first, in either order; the tool and the file follow.
  const afterFlags = argv.findIndex((a) => a !== "--check" && a !== "--raw");
  const given = new Set(afterFlags < 0 ? argv : argv.slice(0, afterFlags));
  const check = given.has("--check"), raw = given.has("--raw");
  const [tool, file, ...rest] = afterFlags < 0 ? [] : argv.slice(afterFlags);
  if (!tool || !file || rest.length) {
    printError(USAGE);
    return 1;
  }
  let text: string;
  try {
    text = decodePayload(readFileSync(file));
  } catch (e) {
    printError(`${file}: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
  const problem = locateJsonError(text);
  if (problem) {
    printError(`${file}: invalid JSON at line ${problem.line}, column ${problem.column}: ${problem.message}\n${problem.excerpt}`);
    printError("Build the payload in a Bun script with jsonlogic-kit.ts and JSON.stringify, rather than typing nested rules by hand.");
    return 1;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    printError(`${file}: invalid JSON: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
  // Every check runs, and every problem is named, so one run reports what the platform would refuse one call at a time.
  const problems: string[] = [];
  const expanded = expandedVars(payload);
  if (expanded.length) {
    problems.push(
      `${expanded.length} variable name(s) are empty or start with ".": ${[...new Set(expanded)].slice(0, 5).join(", ")}. ` +
      `A shell expanded "$user_id", "$mode" or "$old.<field>" while the file was written: write it with a quoted heredoc (<<'EOF') or from a Bun script.`,
    );
  }
  const fields = fieldItems(tool, payload);
  const entityList = entityItems(tool, payload);
  // An is_a entity follows its root's key kind, and an update its own key type: read from the host when the payload lacks them.
  const keyHost = await keyInfoOf(entityList, readEntities);
  if (!keyHost) problems.push("the key types of the entities could not be read from the host, so their prefixes were not checked; check the connection and run it again.");
  problems.push(...keyProblems(tool, [...fields, ...entityList], keyHost ?? new Map()));
  problems.push(...iconProblems(entityItems(tool, payload), fields), ...entityIconProblems(tool, entityItems(tool, payload)), ...enumEntryProblems(fields));
  problems.push(...labelReadProblems(entityItems(tool, payload), fields), ...writeTierProblems(entityItems(tool, payload)));
  const prefixed = entityItems(tool, payload).filter((e) => typeof e.type_prefix === "string" && e.type_prefix !== "");
  if (prefixed.length) {
    const taken = await readPrefixes([...new Set(prefixed.map((e) => e.type_prefix as string))]);
    if (!taken) problems.push("the key prefixes in use could not be read from the host, so the entities were not checked for a taken prefix; check the connection and run it again.");
    else problems.push(...prefixProblems(prefixed, taken));
  }
  // One read covers the tables of a create_field payload (their label columns) and both sides of each rollup.
  const created = tool === "create_field" ? fields.filter((f) => typeof f.table_name === "string" && typeof f.field_name === "string") : [];
  const rollups = fields.filter((f) => typeof f.rollup?.link_field === "string" && f.rollup.include_hidden_rows !== true);
  let entities = new Map<string, EntityInfo>();
  const junctions = created.filter((f) => f.format === "multi-reference" && f.reference_table).map((f) => tableOf(f.reference_table));
  const tables = [...new Set([...created.map((f) => f.table_name), ...junctions, ...rollups.flatMap((f) => [f.table_name, f.rollup.link_field.split(".")[0]])])];
  if (tables.length) {
    const read = await readEntities(tables);
    if (!read) problems.push("the entities its fields belong to could not be read from the host, so the fields were not checked; check the connection and run it again.");
    else entities = new Map(read.map((e) => [e.table_name, e]));
  }
  problems.push(...madeFieldProblems(created, entities));
  if (tool === "create_field") problems.push(...formatProblems(created));
  // A relationship field on an attachable entity, or a kind of one, to an entity that switches it on: its family up to
  // the root and the entities the fields point at are read, only for fields whose entity can be one.
  const attachedCandidates = created.filter((f) => (f.format === "reference" || f.format === "parent") && f.reference_table
    && (entities.get(f.table_name)?.attachable === true || entities.get(f.table_name)?.id_type === "is_a"));
  if (attachedCandidates.length) {
    const known = new Map(entities);
    const asked = new Set(known.keys());
    let wanted = attachedCandidates.map((f) => tableOf(f.reference_table));
    let unread = false;
    for (let round = 0; round < 10 && !unread; round++) {
      const up = [...known.values()].map((e) => e.id_refentity).filter((t): t is string => typeof t === "string" && t !== "");
      const ask = [...new Set([...wanted, ...up])].filter((t) => !asked.has(t));
      if (!ask.length) break;
      ask.forEach((t) => asked.add(t));
      const read = await readEntities(ask);
      if (!read) unread = true;
      else for (const e of read) if (!known.has(e.table_name)) known.set(e.table_name, e);
      wanted = [];
    }
    if (unread) problems.push("the entities its reference and parent fields point at could not be read from the host, so the fields were not checked against attached_to; check the connection and run it again.");
    else problems.push(...attachedRelationshipProblems(attachedCandidates, known));
  }
  // A kind of tasks, files or comments needs an entity that switches it on: the bases up to their roots are read, then,
  // only when a root is attachable, the entities of the host that switch it on.
  const kinds = tool === "create_entity" ? entityList.filter((e) => e.id_type === "is_a" && typeof e.id_refentity === "string" && e.id_refentity) : [];
  const known = new Map<string, EntityInfo>();
  if (kinds.length) {
    const inPayload = new Set(entityList.map((e) => String(e.table_name)));
    let ask = [...new Set(kinds.map((e) => String(e.id_refentity)))].filter((t) => !inPayload.has(t));
    let unread = false;
    for (let round = 0; round < 10 && ask.length && !unread; round++) {
      const read = await readEntities(ask);
      if (!read) { unread = true; break; }
      for (const e of read) known.set(e.table_name, e);
      ask = [...new Set(read.map((e) => e.id_type === "is_a" ? e.id_refentity : undefined).filter((t): t is string => !!t))].filter((t) => !known.has(t) && !inPayload.has(t));
    }
    const roots = [...known.values(), ...entityList].filter((e: any) => e?.attachable === true).map((e: any) => String(e.table_name));
    if (unread) problems.push("the bases of the is_a entities could not be read from the host, so a kind of tasks, files or comments was not checked for an entity that switches it on; check the connection and run it again.");
    else if (roots.length) {
      const attaching = await readAttachingEntities(roots);
      if (!attaching) problems.push("the entities that switch tasks, files or comments on could not be read from the host, so a kind of one was not checked for an entity that switches it on; check the connection and run it again.");
      else problems.push(...attachedOwnerProblems(entityList, known, attaching));
    }
  }
  if (tool === "create_entity") problems.push(...asksToActFileProblems(file, entityList, known), ...taskPermissionProblems(entityList, known));
  // A multi-reference writes rows of its junction, whose label field must not be required.
  if (junctions.length) {
    const labelIds = [...new Set(junctions.map((j) => `${j}.${entities.get(j)?.label_column || "label"}`))];
    const labels = await readFieldRefs(labelIds);
    if (!labels) problems.push("the label fields of the junctions could not be read from the host, so the multi-references were not checked; check the connection and run it again.");
    else {
      const owners = [...new Set(created.filter((f) => f.format === "multi-reference").map((f) => String(f.table_name)))];
      const bases = await readBases(owners);
      if (!bases) problems.push("the families of the multi-references' entities could not be read from the host, so they were not checked; check the connection and run it again.");
      problems.push(...multiReferenceProblems(created, entities, labels, bases ?? []));
    }
  }
  // A reference filtered by a field the payload does not create: the field on the host must be a boolean or filter field.
  const filterIds = [...new Set(created.filter((f) => (f.format === "reference" || f.format === "parent") && splitReferenceTable(f.reference_table).field)
    .map((f) => { const { table, field } = splitReferenceTable(f.reference_table); return `${table}.${field}`; })
    .filter((id) => !created.some((x) => `${x.table_name}.${x.field_name}` === id)))];
  if (filterIds.length) {
    const named = await readFieldRefs(filterIds);
    if (!named) problems.push("the fields the reference filters name could not be read from the host, so they were not checked; check the connection and run it again.");
    else for (const n of named) if (n.format && !["boolean", "filter"].includes(n.format)) problems.push(`${n.table_name}.${n.field_name}: a reference filter names it, but it is a ${n.format} field; a filter names a boolean or filter field (91101) (multi-reference-and-filters.md, "Reference filters")`);
  }
  // An update_field that changes a format or a reference_table is checked against the field as the host has it.
  if (tool === "update_field") {
    const changing = fields.filter((f) => typeof f.format === "string" || f.reference_table !== undefined).map((f) => `${f.table_name}.${f.field_name}`);
    const was = changing.length ? await readFieldRefs(changing) : [];
    if (!was) problems.push("the fields could not be read from the host, so their format and reference_table changes were not checked; check the connection and run it again.");
    else problems.push(...changeProblems(fields, was));
  }
  // attachables_set names attachable entities of the host, on an entity whose class takes them.
  const attaching = entityList.filter((e) => Array.isArray(e.attachables_set) && e.attachables_set.length);
  if (attaching.length || entityList.some((e) => e.attachable === true)) {
    const names = [...new Set([...attaching.flatMap((e) => e.attachables_set.filter((x: unknown) => typeof x === "string")),
      ...(tool === "update_entity" ? attaching.map((e) => String(e.table_name)) : [])])];
    const hostRows = names.length ? await readEntities(names) : [];
    if (!hostRows) problems.push("the attachable entities could not be read from the host, so attachables_set was not checked; check the connection and run it again.");
    else problems.push(...attachProblems(entityList, hostRows));
  }
  // A computed_fields rule never writes a file field: the named fields are read from the host.
  const ruleIds = [...new Set(entityList.flatMap((e) => (Array.isArray(e.computed_fields) ? e.computed_fields : []).map((r: any) => `${e.table_name}.${r?.name}`)))];
  if (tool === "update_entity" && ruleIds.length) {
    const ruled = await readFieldRefs(ruleIds);
    if (!ruled) problems.push("the fields the computed_fields rules write could not be read from the host, so they were not checked; check the connection and run it again.");
    else problems.push(...fileRuleProblems(entityList, ruled));
  }
  problems.push(...nameProblems(tool === "create_entity" ? entityItems(tool, payload) : [], created, entities));
  if (created.length) {
    const existing = await readFields(created.map((f) => `${f.table_name}.${f.field_name}`));
    if (!existing) problems.push("the fields could not be read from the host, so the payload was not checked for fields that already exist; check the connection and run it again.");
    else problems.push(...existingFieldProblems(created, new Set(existing), entities));
  }
  // A default of a role name or the signed-in user, and the delete mode clear, are checked against the field's format: an update that does not carry it reads it from the host.
  const unformatted = fields.filter((f) => typeof f.format !== "string"
    && ((typeof f.default_value === "string" && USER_DEFAULT.test(f.default_value.trim())) || f.reference_delete_mode === "clear")).map((f) => `${f.table_name}.${f.field_name}`);
  const hostFormats = unformatted.length ? await readFieldRefs(unformatted) : [];
  if (!hostFormats) problems.push("the fields whose default names a user, or whose delete mode becomes clear, could not be read from the host, so they were not checked; check the connection and run it again.");
  const formatOf = new Map((hostFormats ?? []).map((r) => [`${r.table_name}.${r.field_name}`, r]));
  problems.push(...fieldProblems(fields.map((f) => {
    const host = formatOf.get(`${f.table_name}.${f.field_name}`);
    return host && typeof f.format !== "string" ? { ...f, format: host.format, reference_table: f.reference_table ?? host.reference_table } : f;
  }), entities));
  // A rollup reads a relationship field of its child: one among the items being written is read as they have it, the rest from the host.
  const written = new Set(fields.filter((f) => typeof f.format === "string").map((f) => `${f.table_name}.${f.field_name}`));
  const attachedRollups = fields.filter((f) => rollupRelationshipOf(f)?.[1] === ATTACHED_TO);
  if (attachedRollups.length) {
    const read = await readFamilies(attachedRollups.flatMap((f) => [String(f.table_name), rollupRelationshipOf(f)![0]]), readEntities);
    if (!read) problems.push("the entities of its rollups over attached_to could not be read from the host, so those rollups were not checked; check the connection and run it again.");
    else problems.push(...attachedRollupProblems(attachedRollups, read));
  }
  const unread = [...new Set(fields.map(rollupRelationshipOf).filter((l): l is [string, string] => !!l && l[1] !== ATTACHED_TO).map(([child, name]) => `${child}.${name}`).filter((id) => !written.has(id)))];
  const refs = unread.length ? await readFieldRefs(unread) : [];
  if (!refs) problems.push("the relationship fields its rollups read could not be read from the host, so their link_field was not checked; check the connection and run it again.");
  else problems.push(...rollupRelationshipProblems(fields, refs));
  problems.push(...lifecycleProblems(file, fields, tool));
  if (tool === "create_field") {
    // A chain of parent relationships can run through fields the host already has: one read fetches them.
    const hostParents = created.some((f) => f.format === "parent") ? await readParentFields() : [];
    if (!hostParents) problems.push("the parent fields could not be read from the host, so the payload was not checked for a chain of parent relationships; check the connection and run it again.");
    // A parent child with its own states takes restrict: a workflow_state the payload does not carry is read from the host.
    const states = [...new Set(created.filter((f) => f.format === "parent" && f.reference_delete_mode !== "restrict").map((f) => `${f.table_name}.workflow_state`))].filter((id) => !written.has(id));
    const hostStates = states.length ? await readFieldRefs(states) : [];
    if (!hostStates) problems.push("the workflow_state fields could not be read from the host, so the delete mode of the parent fields was not checked; check the connection and run it again.");
    problems.push(...relationshipFileProblems(file, created, [...(hostParents ?? []), ...(hostStates ?? [])]));
  }
  if (tool === "create_entity") problems.push(...labelColumnProblems(entityItems(tool, payload)));
  // A new entity of a module that orders its navigation with name_sort takes a value of the same width (data-modeling.md, "Navigation order").
  const moduleIds = tool === "create_entity"
    ? [...new Set(entityList.map((e) => e?.module_id).filter((m) => m !== undefined && m !== null && m !== "").map((m) => String(m)))]
    : [];
  if (moduleIds.length) {
    const moduleEntities = await readModuleEntities(moduleIds);
    if (!moduleEntities) problems.push("the entities of the module could not be read from the host, so the new entities were not checked against its navigation order; check the connection and run it again.");
    else problems.push(...navigationProblems(entityList, moduleEntities));
  }
  let checked = 0;
  if (PERMISSION_TOOLS.has(tool)) {
    const ruleNames = [...checkedPermissions(payload)];
    // An entity's view and edit permission must exist when the entity is created or changed (rbac.md, "Choosing an entity's permissions").
    const onEntities = entityItems(tool, payload).flatMap((e) => (["view_permission", "edit_permission"] as const)
      .filter((k) => typeof e?.[k] === "string" && e[k] !== "").map((k) => ({ where: `${e.table_name}.${k}`, name: String(e[k]) })));
    const names = [...new Set([...ruleNames, ...onEntities.map((x) => x.name)])];
    if (names.length) {
      const prefixes = [...new Set(names.filter((n) => n.includes(":")).map((n) => n.split(":")[0]))];
      const existing = await readPermissions(names, prefixes);
      const missing = existing ? names.filter((n) => !existing.includes(n)) : [];
      const near = (n: string) => { const c = existing ? closest(n, existing) : undefined; return c ? `${n} (did you mean ${c}?)` : n; };
      if (!existing) {
        problems.push("the permission names could not be read from the host, so the rules were not sent; check the connection and run it again.");
      } else if (missing.length) {
        const inRules = missing.filter((n) => ruleNames.includes(n));
        if (inRules.length) {
          problems.push(
            `${inRules.length} permission name(s) in the rules are not permissions on the host: ${inRules.map(near).join(", ")}` +
            `. The platform would save them, and each step they guard would be closed to everyone. The tier permissions are <slug>:read, <slug>:manage and <slug>:admin; viewer, manager and admin are role names.`,
          );
        }
        for (const { where, name } of onEntities.filter((x) => missing.includes(x.name) && !ruleNames.includes(x.name))) {
          const slug = name.split(":")[0];
          problems.push(
            `${where} is ${near(name)}, which is not a permission on the host, so the platform refuses the entity. A new entity is created with ${slug}:read and ${slug}:manage (${slug}:admin for a catalog entity); ` +
            `module-rbac-setup.ts --access creates ${slug}:write_<entity> for an entity a role that does part of the work writes, and switches its edit_permission. Never create that permission by hand (rbac.md, "Choosing an entity's permissions").`,
          );
        }
      } else checked = names.length;
    }
  }
  if (problems.length) {
    for (const p of problems) printError(`${file}: ${p}`);
    if (problems.length > 1) printError(`${file}: ${problems.length} problems, nothing sent; fix them all, then run it again.`);
    return 1;
  }
  if (check) {
    print(`${file}: valid for ${tool}${checked ? `; ${checked} permission name(s) found on the host` : ""}; nothing sent`);
    return 0;
  }
  return send(tool, JSON.stringify(withoutNone(tool, payload)), raw);
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
