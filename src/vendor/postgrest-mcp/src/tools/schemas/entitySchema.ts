/**
 * Shared schema for entities table
 * Used by both create_entity and update_entity tools
 */

import { z } from 'zod/v4'
import { SET_COLUMN_RULES } from './shared.ts'

export const entitySchema = z.looseObject({
  table_name: z.string().describe('Physical table name: lowercase letters, digits and _, starting with a letter, at most 41 bytes (90273), and not ending in _ext (reserved). A leading _ marks an internal table and is refused (90271). Also reserved: a name starting with is_, has_ or filter_ or ending in _label, _url or _get, the names of generated computed columns (90208); one ending in _blobs (90292) or _links (link entities); and the name of a function the API serves, such as get_schema or my_tasks (90209). Primary key. Changing it on update renames the physical table and carries the new name to the fields that reference the entity, its RACI events and its process gates. A rename is refused for an entity that built-in fields reference (users, roles, permissions, modules, entities; 90286), when a rollup function name would collide (90281), and when a queue trigger name would exceed 63 bytes (90506).'),
  singular: z.string().optional().describe('Singular form of table name (on create, auto-derived from table_name when blank)'),
  plural: z.string().optional().describe('Plural form of table name, auto-assigned to table_name'),
  singular_label: z.string().optional().describe('Human-readable singular noun for UI/reports (e.g. Customer), symmetric with plural_label. On create, when blank it is derived from singular (service becomes "Service"), so pass it whenever that is not the right noun. It does not set the title of the label field: that is label_column_label.'),
  plural_label: z.string().optional().describe('Human-readable plural label for UI/reports (e.g. Customers)'),
  icon_name: z.string().optional().describe('Icon shown for the entity: a Lucide icon name in kebab-case (e.g. "users"; latest Lucide release, names searchable in https://cdn.jsdelivr.net/npm/lucide-static/tags.json) or an icon URL'),
  name_sort: z.string().optional().describe('Sort key that orders entities in navigation'),
  description: z.string().optional().describe('What the entity represents'),
  module_id: z.number().int().describe('Module this entity belongs to'),
  view_permission: z
    .string()
    .optional()
    .describe(
      'Permission required to SELECT from this table, by name, and next to edit_permission to UPDATE and DELETE its rows; a select_rule, when set, takes its place. A holder of it, of edit_permission or of admin sees this entity in entities and fields and in get_schema (an is_a or has_a entity only when it sees every base too); nobody else does. It must already exist: this is a foreign key to permissions(permission_name), so an unregistered name is rejected with a foreign-key error rather than accepted. Create the permission first, then the entity. A rollup between two entities with different view permissions needs include_hidden_rows (90269).'
    ),
  edit_permission: z
    .string()
    .optional()
    .describe(
      'Permission required to INSERT/UPDATE/DELETE from this table, by name. Without a select_rule, UPDATE and DELETE also need view_permission: a holder of this permission alone updates and deletes nothing, without an error, and the inserts of these tools, which return the row, are refused with 42501, so give every editor the view permission too. With a select_rule, UPDATE and DELETE need the rule instead. A holder of it sees this entity in entities and fields, as a holder of view_permission does. Same foreign key as view_permission: the permission must already exist. A permission an entity names cannot be deleted while the entity stands.'
    ),
  id_column: z.string().optional().describe('Name of the primary key column (default id), created automatically. Set on create and locked afterwards (a change is refused with 90253); omit it on update.'),
  // Optional rather than .default(): this schema also serves update_entity, and
  // a default would send id_type with every update, which the database refuses
  // for any entity whose key type is not the default.
  id_type: z.enum(['auto_increment', 'bigint', 'text', 'uuid', 'typeid', 'typenumber', 'is_a', 'has_a', 'computed']).optional()
    .describe('Key type of the table, set on create and locked afterwards (changing it is refused with 90233); omit it on update. auto_increment (the default when omitted): a 64-bit number the database assigns. bigint: a 64-bit number the caller supplies on every insert. text: a text key the caller supplies. uuid: a time-ordered UUIDv7 the database assigns. typeid: a prefixed, sortable Typed Id such as acct_01h455vb4pex5vsknk084sn02q, assigned by the database; requires type_prefix. typenumber: a prefixed number a person can read and type, such as TASK-125, assigned by the database from a counter of the entity; requires type_prefix, and type_digits pads the number. A caller may supply a typeid or typenumber key itself, with the current prefix (90237) and, for typenumber, the current number of digits (90287). is_a: a subtype of the typeid, typenumber or is_a entity named in id_refentity; each record is exactly one type, shares the key of its base record and carries the subtype\'s own prefix (each typenumber subtype counts on its own); requires type_prefix and id_refentity. has_a: an optional extension of the typeid or typenumber entity named in id_refentity; a base record has at most one, and it takes the base record\'s key; requires id_refentity. computed: system tables only, refused for a new entity (90234). The id field itself is created automatically; never create it with create_field. is_a and has_a entities cannot set label_column, label_column_label, label_parent or order_column.'),
  type_prefix: z.string().optional()
    .describe('Key prefix, required when id_type is typeid, typenumber or is_a and empty otherwise. typeid: up to 63 lowercase letters and underscores, starting and ending with a letter (acct gives acct_01h455vb4pex5vsknk084sn02q). typenumber: a letter and up to 9 more letters or digits, case kept (TASK gives TASK-125; INC and inc are two prefixes). An is_a entity takes the kind of its root (90288). Unique among entities. A typeid or typenumber entity may change it later: new ids take the new prefix, existing ids keep theirs, and an id with a prefix the entity gave up is refused on insert. An is_a entity keeps the prefix it was created with (90245), because the prefix is what says which subtype a record is.'),
  type_digits: z.number().int().min(0).max(18).optional()
    .describe('typenumber only: minimum number of digits of the number, filled with leading zeros (0 to 18; 0 = no padding): 7 gives INC-0000042. A longer number is never cut. A change applies to new numbers only, and a key a caller supplies must have the current width (90287).'),
  // Optional with no default, like id_type: it is set on create only, and an
  // update that sent it would be refused (90241).
  id_refentity: z.string().optional()
    .describe('The entity an is_a or has_a entity is based on, whose key its records share. An is_a entity is based on a typeid, typenumber or is_a entity, a has_a entity on a typeid or typenumber entity. Set when the entity is created and never changed; empty for every other key type. Omit it on update (a change is refused with 90241).'),
  label_column: z.string().optional().describe('Name of the label/display column, created automatically'),
  // Optional with no default: an update that sent '' would reset the label
  // field's title to the derived default.
  label_column_label: z.string().optional()
    .describe('Title of the label field. Give it in the same call that creates the entity (e.g. "Offer #" for label_column offer_number); no update_field call is needed. Left empty, it is derived from label_column without the entity\'s own name (company_name on companies gives "Name", region_description on regions gives "Description"), except that a column ending in _number, _no, _id or _code keeps it (offer_number gives "Offer Number"). Always equal to the label field\'s title: changing either one changes both. is_a and has_a entities take it from their base (90242).'),
  label_parent: z.string().optional()
    .describe('Reference or parent field of this entity whose record label the composed _label is built from (the identity spine). Empty = self-identifying: the composed label is the local label. Not allowed on a junction entity, and the spine must stay acyclic. Changing it re-points the composed label; no data is migrated.'),
  order_column: z.string().optional()
    .describe('Name of an integer column that stores a fixed row order. Setting it creates an INTEGER NOT NULL column (default 0) on a managed entity, and a record inserted with no value or 0 gets MAX + 10 (10 for the first). Renaming or clearing it drops the old column and its data, so it must name a column the table does not already have (90278). Not available for is_a or has_a entities (90249). Empty = no fixed order.'),
  managed: z.boolean().optional().describe('When false, automatic DDL execution for table and field changes is disabled. Switching it from false back to true rebuilds the table\'s insert, select, update and delete policies from the current edit_permission, view_permission and select_rule.'),
  searchable: z.boolean().optional().describe('Whether table is included in full-text search (auto-computed)'),
  is_child: z.boolean().optional().describe('Whether table has any parent relationships (auto-computed)'),
  edit_mode: z.enum(['auto', 'sidebar', 'modal', 'page']).optional().describe('UI edit mode for records of this table: auto, sidebar, modal, or page'),
  cube_mode: z.enum(['disabled', 'auto']).optional().describe('Cube mode for OLAP cube generation. Default auto.'),
  audit_log: z.boolean().optional().describe('When TRUE, DML operations on this table are logged to audit_record_logs'),
  computed_fields: z.array(z.any()).optional().describe('Ordered list of {name, jsonlogic, description?} entries (name and jsonlogic are required), evaluated and stored on every insert and update: each entry derives the named field from the same record before the write. Saving applies the rules to existing records, and a record that cannot take its new value refuses the save (90908). A named field gets ctype computed (computed_label for the label column) and keeps its input_type, and it cannot be renamed while a rule names it (90275). A rule naming an unknown operator is refused on save (90909). A rule cannot name a rollup field (90907) or an audit field (updated_at, updated_by, created_at, created_by), which the database records itself (90297). Default []. On update the list replaces the stored list: send the full list; [] removes the rules.'),
  validation_rules: z.array(z.any()).optional().describe('Ordered list of {code, message, jsonlogic, hint?, description?} entries. code, message and jsonlogic are required; code must be a five-digit class 99 code such as "99001" (otherwise refused with 90905). Each rule must evaluate truthy for the write to succeed. Default []. On update the list replaces the stored list: send the full list; [] removes the rules.'),
  select_rule: z.record(z.string(), z.any()).optional()
    .describe('JsonLogic rule evaluated per row for the SELECT, UPDATE and DELETE RLS policies: true = the current user may see the record, and with edit_permission update or delete it. When set, it replaces view_permission for all three; INSERT needs edit_permission only. Empty = no per-row rule. Setting a rule on an entity that a rollup aggregates over needs include_hidden_rows on that rollup (90269).'),
  entity_type: z.enum(['operational_workflow', 'operational_record', 'catalog', 'junction', 'polymorph_junction', 'computed', 'unclassified']).optional()
    .describe('What kind of data this entity holds. operational_workflow: records move through a gated lifecycle (even one gated step such as draft to submitted counts). operational_record: everyday business records without such a lifecycle. catalog: reference or lookup data maintained by admins. junction: a pure connecting record between entities with no fields of its own; the platform labels its rows by the records they relate. polymorph_junction: the link entity <entity>_links of an attachable entity, which the data dictionary creates and maintains; never set it. computed: every field is derived and never written directly. unclassified: not classified yet (the default). Set it on create or change it on update like any other column.'),
  attachable: z.boolean().optional()
    .describe('Makes the records of this entity attachable to records of other entities, its targets, as comments, files and tasks are. The data dictionary creates the field attached_to (the record\'s optional parent, written <table>:<key> on insert and never changed, 91025), the link entity <entity>_links, the permissions <entity>:view_all and <entity>:manage_all and, when the entity has none, a select_rule. Requires attach_permission and attach_on_target_delete. Only for a managed entity that is not is_a or has_a, with a name of at most 22 bytes (91001, 91004); cannot change while the entity has records. To let an existing attachable entity such as tasks attach to this entity, use attachables_set instead.'),
  attach_permission: z.enum(['', 'view', 'edit']).optional()
    .describe('What attaching a record needs on the target record. view: to see it. edit: to see it and hold the edit permission of its entity. \'\' (the default) on an entity that is not attachable; an attachable entity requires view or edit.'),
  attach_on_target_delete: z.enum(['', 'cascade', 'restrict']).optional()
    .describe('What deleting a record\'s parent does to the record. cascade deletes it too; restrict refuses the delete while records have it as their parent. \'\' (the default) on an entity that is not attachable; an attachable entity requires cascade or restrict.'),
  attachables_set: z.array(z.string()).optional().nullable()
    .describe(`Set on a target entity: the attachable entities (e.g. ["comments", "files", "tasks"]) whose records may be attached to this entity's records. Write column of the multi-reference attachables, which is read as attachables_get; needs admin. ${SET_COLUMN_RULES} To add a single attachable, insert one row with postgrestRequest instead: POST /entity_attachables {"target": "<this table_name>", "attachable": "tasks"}.`),
  catalog_entity_code: z.string().optional()
    .describe('Stable canonical identity this entity realizes (domain-map code, e.g. "vendors"); the rename/dialect/silo join key. table_name holds the deployed name. Write-once: set on create or filled once while empty, then never changed. Empty = not generated from a catalog spec.'),
  catalog_owner_module: z.string().optional()
    .describe('For an embedded-master placeholder, the slug of the module that should own this entity. Soft pointer (not an FK); empty when this module is the owner or the entity is local.'),
  catalog_entity_aliases: z.array(z.any()).optional()
    .describe('Reuse/merge record: JSON array of {alias_code, source_domain, source_module, decided}. Append-only. Empty array = never a merge target.'),
})
