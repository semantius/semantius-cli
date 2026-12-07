/**
 * What the import and its check need to know about the tables whose records a
 * transfer file carries, read from the target's catalog (and, for the check,
 * from the definitions the file brings with it).
 *
 * A record of an is_a or has_a entity shows the fields of the entities it is
 * based on as well as its own, and the catalog lists a field only under the
 * entity that owns it. So a table's fields are gathered up its chain of bases,
 * and a base knows the is_a entities below it: a read of a base lists their
 * records too, each under its own subtype's prefix.
 *
 * A reference's reference_table may name a filter as well, `<table>:<field>`:
 * the fields here carry only the table there, and the filter apart in
 * `reference_filter` (the vendored normalizeReference), so every reader can
 * take it for a table name.
 */

import { normalizeReference } from '../../vendor/postgrest-mcp/src/utils/postgrest.js';
import { type Row, hasNoValue, namedReference } from './format.js';
import { type KeySpec, hasPrefix, keyKindOf } from './keys.js';
import type { PostgrestClient } from './postgrest.js';

export interface TableCatalog {
  table: string;
  entity: Row;
  idColumn: string;
  /** auto_increment, bigint, text, uuid, typeid, typenumber, is_a or has_a. */
  idType: string;
  /** The key: its kind (the root's, for an is_a or has_a entity), prefix and digits. */
  key: KeySpec;
  /** For an is_a or has_a entity: the entity it is based on. */
  base?: string;
  /** The table, then the entities it is based on, nearest first. */
  chain: string[];
  /** Every field a record shows: the entity's own and those of its bases. */
  fields: Map<string, Row>;
  /** The names of the fields the entity owns itself. */
  own: Set<string>;
  /**
   * Columns the target sets or derives, at every level: audit (but created_at,
   * see insertOnly), rollup and computed columns, and the fields that have no
   * value of their own (filter, multi-reference).
   */
  skip: Set<string>;
  /**
   * Written on insert and never compared: created_at, which the platform keeps
   * when an insert sends it and never changes on an update.
   */
  insertOnly: Set<string>;
  /** Prefix → table of each is_a entity based on this one, at any depth. */
  subtypes: Map<string, string>;
  /** Whether the table exists on the target (the check also reads the file). */
  onTarget: boolean;
}

export interface Catalog {
  tables: Map<string, TableCatalog>;
  /** The keys of the tables above and of every table their fields reference. */
  keys: Map<string, KeySpec>;
  /** The target's own field rows, as stored: table → field name → field. */
  stored: Map<string, Map<string, Row>>;
}

/** An entity the file defines itself: the check reads it when the target lacks it. */
export interface Definition {
  entity: Row;
  fields: Row[];
}

const idTypeOf = (entity: Row): string =>
  String(entity.id_type || 'auto_increment');
const isBased = (entity: Row): boolean =>
  entity.id_type === 'is_a' || entity.id_type === 'has_a';
const baseOf = (entity: Row): string | undefined =>
  isBased(entity) &&
  typeof entity.id_refentity === 'string' &&
  entity.id_refentity
    ? entity.id_refentity
    : undefined;

/**
 * The entity columns a file's definition overrides on the target's row: the
 * prefix and the width a key must carry are the file's, because the import
 * patches them before it writes a record.
 */
const KEY_COLUMNS = ['type_prefix', 'type_digits'];

/**
 * The catalog of `tables`. A table that is neither on the target nor in
 * `defined` is left out of the result: the caller says what that means.
 * `extra`: tables only their keys are needed of (a record reference may name
 * any record of them).
 */
export async function loadCatalog(
  pg: PostgrestClient,
  tables: readonly string[],
  defined: ReadonlyMap<string, Definition> = new Map(),
  extra: readonly string[] = [],
): Promise<Catalog> {
  const entities = new Map<string, Row>();
  const onTarget = new Set<string>();
  const load = async (names: readonly string[]): Promise<void> => {
    const wanted = [...new Set(names)].filter((n) => !entities.has(n));
    for (const entity of await pg.readIn('entities', 'table_name', wanted, {
      key: 'table_name',
    })) {
      const name = entity.table_name as string;
      const definition = defined.get(name)?.entity ?? {};
      const overlay: Row = {};
      for (const column of KEY_COLUMNS) {
        if (definition[column] !== undefined)
          overlay[column] = definition[column];
      }
      entities.set(name, { ...entity, ...overlay });
      onTarget.add(name);
    }
    for (const name of wanted) {
      const definition = defined.get(name);
      if (!entities.has(name) && definition) {
        entities.set(name, { ...definition.entity, table_name: name });
      }
    }
  };
  /** Load `names` and every entity up their chains of bases. */
  const loadWithBases = async (names: readonly string[]): Promise<void> => {
    await load(names);
    for (;;) {
      const bases = [...entities.values()]
        .map(baseOf)
        .filter((b): b is string => !!b && !entities.has(b));
      if (!bases.length) break;
      const before = entities.size;
      await load(bases);
      if (entities.size === before) break;
    }
  };

  // The tables and the entities the file defines, then up their chains of
  // bases.
  await loadWithBases([...tables, ...defined.keys()]);

  // Down: the is_a entities based on a table of the file, at any depth.
  const subtypeRows = new Map<string, Row>();
  for (const [name, definition] of defined) {
    if (definition.entity.id_type === 'is_a') {
      subtypeRows.set(name, { ...definition.entity, table_name: name });
    }
  }
  const walked = new Set<string>();
  for (let level = tables.filter((t) => entities.has(t)); level.length; ) {
    const roots = level.filter((t) =>
      ['typeid', 'typenumber', 'is_a'].includes(
        idTypeOf(entities.get(t) ?? subtypeRows.get(t) ?? {}),
      ),
    );
    const found = await pg.readIn('entities', 'id_refentity', roots, {
      key: 'table_name',
      unique: false,
      filters: ['id_type=eq.is_a'],
    });
    level = [];
    for (const entity of found) {
      const name = entity.table_name as string;
      if (walked.has(name)) continue;
      walked.add(name);
      subtypeRows.set(name, entity);
      level.push(name);
    }
  }
  const subtypesOf = (table: string): Map<string, string> => {
    const out = new Map<string, string>();
    const below = [table];
    for (let i = 0; i < below.length; i++) {
      for (const [name, entity] of subtypeRows) {
        if (entity.id_refentity !== below[i] || below.includes(name)) continue;
        below.push(name);
        if (entity.type_prefix) out.set(String(entity.type_prefix), name);
      }
    }
    return out;
  };

  // Fields: the target's, overlaid with what the file defines.
  const fieldsOf = new Map<string, Map<string, Row>>();
  const stored = new Map<string, Map<string, Row>>();
  for (const name of entities.keys()) fieldsOf.set(name, new Map());
  for (const field of await pg.readIn(
    'fields',
    'table_name',
    [...entities.keys()].filter((n) => onTarget.has(n)),
    { key: 'id', unique: false },
  )) {
    const table = field.table_name as string;
    fieldsOf.get(table)?.set(field.field_name as string, field);
    if (!stored.has(table)) stored.set(table, new Map());
    stored.get(table)?.set(field.field_name as string, field);
  }
  for (const [name, definition] of defined) {
    const own = fieldsOf.get(name);
    if (!own) continue;
    for (const field of definition.fields) {
      const fieldName = field.field_name as string;
      own.set(fieldName, { ...own.get(fieldName), ...field });
    }
  }
  // After the overlay: the file's definitions name filters the same way.
  for (const own of fieldsOf.values()) {
    for (const [name, field] of own) own.set(name, normalizeReference(field));
  }

  const chainOf = (table: string): string[] => {
    const chain = [table];
    for (let entity = entities.get(table); entity; ) {
      const base = baseOf(entity);
      if (!base || chain.includes(base) || !entities.has(base)) break;
      chain.push(base);
      entity = entities.get(base);
    }
    return chain;
  };

  const keyOf = (name: string): KeySpec => {
    const entity = entities.get(name) as Row;
    const chain = chainOf(name);
    const root = entities.get(chain[chain.length - 1]) ?? entity;
    const kind = keyKindOf(idTypeOf(entity), idTypeOf(root));
    return {
      idColumn: (entity.id_column as string) || 'id',
      idType: idTypeOf(entity),
      kind,
      prefix: hasPrefix(kind) ? String(entity.type_prefix ?? '') : '',
      digits: kind === 'typenumber' ? Number(root.type_digits ?? 0) || 0 : 0,
      onTarget: onTarget.has(name),
    };
  };

  const result = new Map<string, TableCatalog>();
  for (const table of tables) {
    const entity = entities.get(table);
    if (!entity) continue;
    const chain = chainOf(table);
    const fields = new Map<string, Row>();
    const skip = new Set<string>();
    const insertOnly = new Set<string>();
    // Bases first, so a field of the entity itself wins over one it inherits.
    for (const level of [...chain].reverse()) {
      for (const [name, field] of fieldsOf.get(level) ?? []) {
        fields.set(name, field);
        if (field.ctype === 'audit' && name === 'created_at') {
          insertOnly.add(name);
        } else if (
          field.ctype === 'audit' ||
          field.ctype === 'rollup' ||
          hasNoValue(field)
        ) {
          skip.add(name);
        }
      }
      const computed = entities.get(level)?.computed_fields;
      for (const rule of Array.isArray(computed) ? (computed as Row[]) : []) {
        if (typeof rule?.name === 'string') skip.add(rule.name);
      }
    }
    // The order column is a column of the table with no field of its own.
    const order = entity.order_column;
    if (typeof order === 'string' && order && !fields.has(order)) {
      fields.set(order, orderField(table, order));
    }
    const key = keyOf(table);
    result.set(table, {
      table,
      entity,
      idColumn: key.idColumn,
      idType: key.idType,
      key,
      base: baseOf(entity),
      chain,
      fields,
      own: new Set(fieldsOf.get(table)?.keys()),
      skip,
      insertOnly,
      subtypes: hasPrefix(key.kind) ? subtypesOf(table) : new Map(),
      onTarget: onTarget.has(table),
    });
  }

  // The keys references point at: the tables above, their bases, and beyond.
  // A reference to a user, a role or a module names it, and needs no key.
  const referenced = new Set<string>(extra);
  for (const table of result.values()) {
    for (const field of table.fields.values()) {
      if (
        (field.format === 'reference' || field.format === 'parent') &&
        typeof field.reference_table === 'string' &&
        !namedReference(field.reference_table)
      ) {
        referenced.add(field.reference_table);
      }
    }
  }
  await loadWithBases([...referenced].filter((n) => !namedReference(n)));
  const keys = new Map<string, KeySpec>();
  for (const name of entities.keys()) keys.set(name, keyOf(name));
  return { tables: result, keys, stored };
}

/** The order column as a field: an integer the import writes like any other. */
export function orderField(table: string, column: string): Row {
  return {
    table_name: table,
    field_name: column,
    format: 'integer',
    ctype: '',
    input_type: 'default',
  };
}
