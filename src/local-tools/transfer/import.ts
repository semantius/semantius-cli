/**
 * import_entities / import_module: replay a transfer file onto the host as an
 * upsert.
 *
 * Every step reads the target first and writes only what differs, so an
 * import is idempotent: a re-run after a failure resumes cheaply, and a
 * re-import of unchanged data sends no write at all.
 *
 *   1. module, permissions, hierarchy, roles, grants (import_module only);
 *   2. schema: entities; fields, in the order of the platform's
 *      ensure_entities: plain fields, rollups (saving one needs the fields it
 *      names), filters (their rule names fields), multi-references (they read
 *      through a junction's fields), then the filters of references
 *      (`<table>:<field>` names a field that must exist); then the entity
 *      columns that name fields (computed fields, validation rules and
 *      select_rule among them, so every record is written under the rules, on
 *      a first import as on a re-import);
 *   3. the schema cache, when the schema changed on a cloud host;
 *   4. records, table by table in foreign-key order, keyed on the id column;
 *      fix_id_sequence after each table whose keys come from a counter.
 *
 * Metadata is matched by name, never by host id, and never written with
 * ON CONFLICT: an upsert would put create-only columns (origin, slug,
 * catalog_*) into its SET list and fire their triggers. A record's
 * references to users, roles and modules are matched by name too
 * (NAMED_REFERENCES); every other reference keeps its id.
 */

import { resolve } from 'node:path';
import { bulkInsertOptions } from '../../vendor/postgrest-mcp/src/utils/bulk.js';
import { resetSchemaCache } from '../../vendor/postgrest-mcp/src/utils/resetSchemaCache.js';
import { buildToolContext, setCurrentContext } from '../crud/context.js';
import { type Attached, attachmentCollisions } from './attachments.js';
import { type Catalog, loadCatalog } from './catalog.js';
import { type CheckResult, checkTransfer } from './check.js';
import { isEmptyFile, sameFile } from './file-content.js';
import {
  CORE_FIELD_FIXED,
  ENTITY_COLUMNS,
  ENTITY_CREATE_ONLY,
  ENTITY_DEFERRED,
  FIELD_COLUMNS,
  FIELD_CREATE_ONLY,
  FIELD_READ_ONLY,
  HIERARCHY_COLUMNS,
  MODULE_COLUMNS,
  MODULE_CREATE_ONLY,
  MODULE_DEFERRED,
  MODULE_PERMISSION_COLUMNS,
  MODULE_ROLE_COLUMNS,
  NAMED_REFERENCES,
  PERMISSION_COLUMNS,
  ROLE_COLUMNS,
  ROLE_CREATE_ONLY,
  type Row,
  type TransferContext,
  type TransferDoc,
  type TransferFile,
  assigneeCtype,
  isCoreCtype,
  isFilterField,
  isMultiReference,
  isPolyReference,
  linkedBy,
  nameIn,
  namedReference,
  omit,
  pick,
  readNamed,
  readTransferFile,
  recordRefInFile,
} from './format.js';
import {
  type Reference,
  type RollupField,
  SelfReferences,
  orderRollups,
  planWrites,
} from './graph.js';
import {
  type KeySpec,
  keyPrefix,
  needsSequence,
  padKey,
  typeNumberOf,
} from './keys.js';
import {
  type PostgrestClient,
  PostgrestError,
  columnList,
  eq,
} from './postgrest.js';

const INSERT_CHUNK = 100;
/**
 * A batch: the records compared with the target in one read, up to this
 * many rows or bytes of the file (file fields make a record large).
 */
const BATCH_ROWS = 2000;
const BATCH_BYTES = 16_000_000;
/** The most a write request carries; a larger record goes alone. */
const WRITE_BYTES = 1_000_000;
const IN_FLIGHT = 4;

type Status = 'created' | 'updated' | 'unchanged';

export interface Counts {
  created: number;
  updated: number;
  unchanged: number;
}

export interface InsertCounts {
  created: number;
  unchanged: number;
}

export interface EntityResult {
  table_name: string;
  entity?: Status;
  fields?: Counts;
  records?: {
    written: number;
    unchanged: number;
    rewritten?: number;
    /** Records of a base that are a subtype's, written under the subtype. */
    left_to_subtypes?: number;
  };
  sequence_next?: number | null;
}

export interface ImportResult {
  module?: Status;
  permissions?: Counts;
  permission_hierarchy?: InsertCounts;
  roles?: Counts;
  role_permissions?: InsertCounts;
  entity_attachables?: InsertCounts;
  entities: EntityResult[];
}

/**
 * The entries of a link entity `<entity>_links`: the platform keeps the
 * entity, so the file carries its rows only, {<entity>_id, attached_to}.
 * An older export carried the entity itself, with host ids: refused.
 */
function refuseOldLinkEntries(doc: TransferDoc): void {
  for (const { entity } of doc.entities) {
    if (linkedBy(entity.table_name) && Array.isArray(entity.fields)) {
      throw new Error(
        `${entity.table_name}: the file carries the definition of a link entity, which the platform keeps itself, so an older CLI exported it. Export it again.`,
      );
    }
  }
}

export async function importTransfer(
  ctx: TransferContext,
  args: { path: string; check?: boolean },
  kind: 'entities' | 'module',
): Promise<ImportResult | CheckResult> {
  const path = resolve(args.path);
  const file = await readTransferFile(path);
  const { doc } = file;
  if (kind === 'module' && !doc.module) {
    throw new Error(
      `${path} carries no module; import it with import_entities`,
    );
  }
  refuseLostRollups(doc);
  refuseOldLinkEntries(doc);

  if (args.check) {
    // A check right after a build meets the same stale cache a write would.
    ctx.pg.onSchemaMiss = schemaCacheRefresher(ctx).refreshOnce;
    return checkTransfer(ctx, file);
  }

  const moduleResult = kind === 'module' ? await importModule(ctx, doc) : {};
  const outcomes = new Map<string, EntityResult>(
    doc.entities.map((e) => [
      e.entity.table_name,
      { table_name: e.entity.table_name },
    ]),
  );
  const result: ImportResult = {
    ...moduleResult,
    entities: [...outcomes.values()],
  };

  const schemaChanged = await importSchema(ctx, doc, outcomes);
  if (doc.entity_attachables?.length) {
    result.entity_attachables = await importAttachables(ctx, doc);
  }
  const cache = schemaCacheRefresher(ctx);
  if (schemaChanged) await cache.refresh();
  ctx.pg.onSchemaMiss = cache.refreshOnce;

  await importRecords(ctx, file, outcomes);
  return result;
}

// ------------------------------------------------------------------ helpers

/**
 * The columns of `wanted` that differ from `current`, or undefined. `same`
 * says two values mean one thing although they differ.
 */
function changes(
  wanted: Row,
  current: Row,
  columns: readonly string[],
  same?: (column: string, a: unknown, b: unknown) => boolean,
): Row | undefined {
  const out: Row = {};
  for (const column of columns) {
    if (wanted[column] === undefined) continue;
    // A column the target does not have (an older platform) is left alone.
    if (!(column in current)) continue;
    if (Bun.deepEquals(wanted[column], current[column])) continue;
    if (same?.(column, wanted[column], current[column])) continue;
    out[column] = wanted[column];
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A reference's or parent's delete mode: '' acts as restrict, and an older
 * export wrote restrict where the platform now stores ''.
 */
const deleteMode = (mode: unknown): unknown =>
  mode === '' || mode === null ? 'restrict' : mode;

/** The table part of a reference_table `<table>` or `<table>:<field>`. */
export const referenceTarget = (value: unknown): string =>
  String(value ?? '').split(':')[0];

/** Bulk inserts, INSERT_CHUNK rows per request; returns the created rows. */
async function insertRows(
  pg: PostgrestClient,
  table: string,
  rows: Row[],
  select?: string,
): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const chunk = rows.slice(i, i + INSERT_CHUNK);
    const { path, additionalHeaders } = bulkInsertOptions(`/${table}`, chunk);
    const url = select
      ? `${path}${path.includes('?') ? '&' : '?'}select=${select}`
      : path;
    const created = await pg.request('POST', url, {
      body: chunk,
      prefer: additionalHeaders?.prefer,
      retry: 'insert',
    });
    if (Array.isArray(created)) out.push(...(created as Row[]));
  }
  return out;
}

async function patch(
  pg: PostgrestClient,
  table: string,
  filters: string[],
  change: Row,
): Promise<void> {
  await pg.request('PATCH', `/${table}?${filters.join('&')}`, {
    body: change,
    prefer: 'return=minimal',
  });
}

function indexBy(rows: Row[], ...keys: string[]): Map<string, Row> {
  return new Map(
    rows.map((r) => [keys.map((k) => String(r[k])).join('\n'), r]),
  );
}

/** Prefix a failure with what the import was doing. */
function withContext<T>(what: string, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    const message = `${what}: ${error instanceof Error ? error.message : String(error)}`;
    throw error instanceof PostgrestError
      ? new PostgrestError(message, error.status, error.code)
      : new Error(message);
  });
}

// ------------------------------------------------------------------ module

async function importModule(
  ctx: TransferContext,
  doc: TransferDoc,
): Promise<Omit<ImportResult, 'entities'>> {
  const { pg } = ctx;
  const file = doc.module as Row;
  const name = file.module_name;
  if (typeof name !== 'string' || !name) {
    throw new Error('the module in the file has no module_name');
  }
  ctx.progress(`module ${name}`);

  // 1. The module, without the columns that name permissions and roles.
  const base = omit(file, MODULE_DEFERRED);
  let [target] = await pg.readAll('modules', {
    filters: [eq('module_name', name)],
    key: 'id',
    expected: 1,
  });
  let status: Status;
  if (!target) {
    [target] = await withContext(`creating module ${name}`, () =>
      insertRows(pg, 'modules', [base]),
    );
    if (!target) throw new Error(`creating module ${name} returned no row`);
    status = 'created';
  } else {
    const change = changes(
      base,
      target,
      MODULE_COLUMNS.filter(
        (c) => c !== 'module_name' && !MODULE_CREATE_ONLY.includes(c),
      ),
    );
    if (change) {
      await withContext(`updating module ${name}`, () =>
        patch(pg, 'modules', [eq('id', target.id)], change),
      );
    }
    status = change ? 'updated' : 'unchanged';
  }
  const moduleId = target.id;

  // 2. Permissions.
  const permissions: Counts = { created: 0, updated: 0, unchanged: 0 };
  const filePermissions = doc.permissions ?? [];
  const targetPermissions = indexBy(
    await pg.readIn(
      'permissions',
      'permission_name',
      filePermissions.map((p) => p.permission_name),
      { key: 'permission_name' },
    ),
    'permission_name',
  );
  const newPermissions: Row[] = [];
  for (const p of filePermissions) {
    const current = targetPermissions.get(String(p.permission_name));
    if (!current) {
      newPermissions.push({
        ...pick(p, PERMISSION_COLUMNS),
        module_id: moduleId,
      });
      continue;
    }
    const change = changes(
      p,
      current,
      PERMISSION_COLUMNS.filter((c) => c !== 'permission_name'),
    );
    if (change) {
      await withContext(`updating permission ${p.permission_name}`, () =>
        patch(
          pg,
          'permissions',
          [eq('permission_name', p.permission_name)],
          change,
        ),
      );
      permissions.updated++;
    } else {
      permissions.unchanged++;
    }
  }
  await withContext('creating permissions', () =>
    insertRows(pg, 'permissions', newPermissions),
  );
  permissions.created = newPermissions.length;

  // 3. Hierarchy: missing rows are inserted, never updated (origin is immutable).
  const fileHierarchy = doc.permission_hierarchy ?? [];
  const targetHierarchy = indexBy(
    await pg.readIn(
      'permission_hierarchy',
      'including_permission_name',
      fileHierarchy.map((h) => h.including_permission_name),
      { key: 'id', unique: false },
    ),
    'including_permission_name',
    'included_permission_name',
  );
  const newHierarchy = fileHierarchy
    .filter(
      (h) =>
        !targetHierarchy.has(
          `${h.including_permission_name}\n${h.included_permission_name}`,
        ),
    )
    .map((h) => pick(h, HIERARCHY_COLUMNS));
  await withContext('creating permission_hierarchy rows', () =>
    insertRows(pg, 'permission_hierarchy', newHierarchy),
  );

  // 4. Roles, by slug.
  const roles: Counts = { created: 0, updated: 0, unchanged: 0 };
  const fileRoles = doc.roles ?? [];
  const roleIds = new Map<string, unknown>();
  const targetRoles = indexBy(
    await pg.readIn(
      'roles',
      'slug',
      fileRoles.map((r) => r.slug),
      {
        key: 'id',
        unique: false,
      },
    ),
    'slug',
  );
  const newRoles: Row[] = [];
  for (const r of fileRoles) {
    const current = targetRoles.get(String(r.slug));
    if (!current) {
      newRoles.push({ ...pick(r, ROLE_COLUMNS), module_id: moduleId });
      continue;
    }
    roleIds.set(String(r.slug), current.id);
    const change = changes(
      r,
      current,
      ROLE_COLUMNS.filter((c) => !ROLE_CREATE_ONLY.includes(c)),
    );
    if (change) {
      await withContext(`updating role ${r.slug}`, () =>
        patch(pg, 'roles', [eq('id', current.id)], change),
      );
      roles.updated++;
    } else {
      roles.unchanged++;
    }
  }
  for (const created of await withContext('creating roles', () =>
    insertRows(pg, 'roles', newRoles, 'id,slug'),
  )) {
    roleIds.set(String(created.slug), created.id);
  }
  roles.created = newRoles.length;

  // Grants and default roles may name roles of other modules.
  const fileGrants = doc.role_permissions ?? [];
  const wantedSlugs = [
    ...fileGrants.map((g) => g.role_slug),
    ...Object.values(MODULE_ROLE_COLUMNS).map((c) => file[c]),
  ].filter((s): s is string => typeof s === 'string' && !roleIds.has(s));
  for (const role of await pg.readIn('roles', 'slug', wantedSlugs, {
    key: 'id',
    unique: false,
  })) {
    roleIds.set(String(role.slug), role.id);
  }
  const roleId = (slug: unknown, what: string) => {
    const id = roleIds.get(String(slug));
    if (id === undefined) {
      throw new Error(`${what}: no role with slug ${slug} on the target`);
    }
    return id;
  };

  // 5. Grants: missing ones are inserted. The platform records granted_by.
  const grantRows = fileGrants.map((g) => ({
    role_id: roleId(g.role_slug, `grant of ${g.permission_name}`),
    permission_name: g.permission_name,
  }));
  const targetGrants = indexBy(
    await pg.readIn(
      'role_permissions',
      'role_id',
      grantRows.map((g) => g.role_id),
      { key: 'id', unique: false },
    ),
    'role_id',
    'permission_name',
  );
  const newGrants = grantRows.filter(
    (g) => !targetGrants.has(`${g.role_id}\n${g.permission_name}`),
  );
  await withContext('creating role_permissions', () =>
    insertRows(pg, 'role_permissions', newGrants),
  );

  // 6. The module's permission and default-role columns.
  const deferred: Row = pick(file, MODULE_PERMISSION_COLUMNS);
  for (const [idColumn, slugColumn] of Object.entries(MODULE_ROLE_COLUMNS)) {
    if (!(slugColumn in file)) continue;
    const slug = file[slugColumn];
    deferred[idColumn] =
      slug === null ? null : roleId(slug, `module ${name}: ${slugColumn}`);
  }
  const [current] = await pg.readAll('modules', {
    filters: [eq('id', moduleId)],
    key: 'id',
    expected: 1,
  });
  const change = current && changes(deferred, current, Object.keys(deferred));
  if (change) {
    await withContext(`updating module ${name}`, () =>
      patch(pg, 'modules', [eq('id', moduleId)], change),
    );
    if (status === 'unchanged') status = 'updated';
  }

  return {
    module: status,
    permissions,
    permission_hierarchy: {
      created: newHierarchy.length,
      unchanged: fileHierarchy.length - newHierarchy.length,
    },
    roles,
    role_permissions: {
      created: newGrants.length,
      unchanged: grantRows.length - newGrants.length,
    },
  };
}

// ------------------------------------------------------------------ schema

/** Entities with their schema in the file (not exported with exclude_schema). */
function schemaEntries(doc: TransferDoc) {
  return doc.entities
    .map((e) => e.entity)
    .filter((e): e is Row & { table_name: string; fields: Row[] } =>
      Array.isArray(e.fields),
    );
}

function markUpdated(outcome: EntityResult | undefined): void {
  if (outcome && outcome.entity === 'unchanged') outcome.entity = 'updated';
}

const hasRollup = (f: Row): boolean =>
  !!f.rollup && Object.keys(f.rollup as object).length > 0;

/**
 * The marker without a definition comes from a CLI that did not export
 * rollups. Imported, it would be a plain column frozen at the exported values.
 */
function refuseLostRollups(doc: TransferDoc): void {
  for (const e of schemaEntries(doc)) {
    for (const f of e.fields) {
      if (f.ctype === 'rollup' && !hasRollup(f)) {
        throw new Error(
          `${e.table_name}.${f.field_name}: the file marks it as a rollup but carries no definition, so an older CLI exported it. Export it again, or add the definition under "rollup" in the file.`,
        );
      }
    }
  }
}

/** Entities, then fields, then the entity columns that name fields. */
async function importSchema(
  ctx: TransferContext,
  doc: TransferDoc,
  outcomes: Map<string, EntityResult>,
): Promise<boolean> {
  const { pg } = ctx;
  // A link entity is the platform's, made with its attachable entity.
  const names = doc.entities
    .map((e) => e.entity.table_name)
    .filter((n) => !linkedBy(n));
  const targetEntities = indexBy(
    await pg.readIn('entities', 'table_name', names, { key: 'table_name' }),
    'table_name',
  );
  const entities = schemaEntries(doc);
  const withSchema = new Set(entities.map((e) => e.table_name));
  const absent = names.filter(
    (n) => !withSchema.has(n) && !targetEntities.has(n),
  );
  if (absent.length) {
    throw new Error(
      `${absent.join(', ')}: not on the target, and the file carries no schema for them`,
    );
  }
  if (!entities.length) return false;
  ctx.progress('schema');

  const moduleNames = [...new Set(entities.map((e) => e.module_name))];
  for (const e of entities) {
    if (typeof e.module_name !== 'string') {
      throw new Error(`entity ${e.table_name} has no module_name`);
    }
  }
  const modules = indexBy(
    await pg.readIn('modules', 'module_name', moduleNames, {
      key: 'id',
      select: ['id', 'module_name'],
    }),
    'module_name',
  );
  const noModule = entities.filter((e) => !modules.has(String(e.module_name)));
  if (noModule.length) {
    const missing = noModule
      .map((e) => `module ${e.module_name} (of ${e.table_name})`)
      .join(', ');
    throw new Error(`${missing} not on the target`);
  }

  let changed = false;

  // 1. Entities.
  const writable = ENTITY_COLUMNS.filter(
    (c) => c !== 'module_name' && !ENTITY_DEFERRED.includes(c),
  );
  const updatable = writable.filter(
    (c) => c !== 'table_name' && !ENTITY_CREATE_ONLY.includes(c),
  );
  const newEntities: Row[] = [];
  for (const e of entities) {
    const row = {
      ...pick(e, writable),
      module_id: modules.get(String(e.module_name))?.id,
    };
    const outcome = outcomes.get(e.table_name) as EntityResult;
    const current = targetEntities.get(e.table_name);
    if (!current) {
      newEntities.push(row);
      outcome.entity = 'created';
      continue;
    }
    const change = changes(row, current, [...updatable, 'module_id']);
    if (change) {
      await withContext(`updating entity ${e.table_name}`, () =>
        patch(pg, 'entities', [eq('table_name', e.table_name)], change),
      );
      changed = true;
    }
    outcome.entity = change ? 'updated' : 'unchanged';
  }
  if (newEntities.length) {
    await withContext('creating entities', () =>
      insertRows(pg, 'entities', newEntities),
    );
    changed = true;
  }

  // 2. Fields, in the order of ensure_entities: plain, rollups, filters,
  //    multi-references, then the filters of references. The platform
  //    creates the core fields with the entity, so they are only ever
  //    patched, and never in their fixed columns. A rollup goes last of the
  //    columns, new or changed, its whole patch with it (the platform checks
  //    the format and the definition together): saving one needs its link and
  //    value fields, and computed_fields may read it. A filter's rule and a
  //    multi-reference's junction name fields as well. A reference is created
  //    with its table only: the field its filter names may come later.
  const targetFields = indexBy(
    await pg.readIn('fields', 'table_name', [...withSchema], {
      key: 'id',
      unique: false,
    }),
    'table_name',
    'field_name',
  );
  const insertable = FIELD_COLUMNS.filter((c) => !FIELD_READ_ONLY.includes(c));
  /** The fields patchField updated: table 
 field_name. */
  const patched = new Set<string>();
  const sameField = (column: string, a: unknown, b: unknown): boolean =>
    column === 'reference_delete_mode' && deleteMode(a) === deleteMode(b);
  const patchField = async (
    table: string,
    f: Row,
    current: Row,
    counts: Counts,
  ): Promise<void> => {
    const fixed = [
      'field_name',
      // Its entity part is fixed (90289), its filter part waits for the last
      // pass, and a multi-reference's is fixed whole.
      'reference_table',
      ...FIELD_CREATE_ONLY,
      ...(isCoreCtype(f.ctype) || isCoreCtype(current.ctype)
        ? CORE_FIELD_FIXED
        : []),
    ];
    const change =
      changes(
        f,
        current,
        FIELD_COLUMNS.filter((c) => !fixed.includes(c) && c !== 'ctype'),
        sameField,
      ) ?? {};
    // The one marker a client writes: assignee, set or cleared.
    if (
      f.ctype !== undefined &&
      assigneeCtype(f.ctype) &&
      assigneeCtype(current.ctype) &&
      (f.ctype || '') !== (current.ctype || '')
    ) {
      change.ctype = f.ctype || '';
    }
    if (Object.keys(change).length) {
      await withContext(`updating field ${table}.${f.field_name}`, () =>
        patch(
          pg,
          'fields',
          [eq('table_name', table), eq('field_name', f.field_name)],
          change,
        ),
      );
      counts.updated++;
      patched.add(`${table}\n${f.field_name}`);
      changed = true;
    } else {
      counts.unchanged++;
    }
  };
  /** A new field's row: its table only in reference_table, empty definitions left out. */
  const newField = (table: string, f: Row): Row => {
    const row: Row = { table_name: table, ...pick(f, insertable) };
    // `rollup: {}` and `filter: {}` are the columns' defaults, and a target
    // on an older platform has no such column to send them to.
    for (const column of ['rollup', 'filter']) {
      const value = row[column];
      if (!value || !Object.keys(value as object).length) delete row[column];
    }
    if (f.format === 'reference' || f.format === 'parent') {
      row.reference_table = referenceTarget(f.reference_table);
    }
    if (assigneeCtype(f.ctype) && f.ctype) row.ctype = f.ctype;
    return row;
  };
  const createFields = async (what: string, rows: Row[]): Promise<void> => {
    if (!rows.length) return;
    await withContext(`creating ${what}`, () => insertRows(pg, 'fields', rows));
    changed = true;
  };

  const plain: Row[] = [];
  const filters: Row[] = [];
  const multi: Row[] = [];
  const later: Array<{
    table: string;
    field: Row;
    current?: Row;
    counts: Counts;
  }> = [];
  const rollups: Array<RollupField & { current?: Row; counts: Counts }> = [];
  const references: Array<{
    table: string;
    field: Row;
    current?: Row;
    counts: Counts;
  }> = [];
  for (const e of entities) {
    const counts: Counts = { created: 0, updated: 0, unchanged: 0 };
    (outcomes.get(e.table_name) as EntityResult).fields = counts;
    for (const f of e.fields) {
      const current = targetFields.get(`${e.table_name}\n${f.field_name}`);
      if (
        (f.format === 'reference' || f.format === 'parent') &&
        (current || !isCoreCtype(f.ctype))
      ) {
        references.push({ table: e.table_name, field: f, current, counts });
      }
      if (!current && isCoreCtype(f.ctype)) continue;
      if (hasRollup(f)) {
        rollups.push({ table: e.table_name, field: f, current, counts });
      } else if (isFilterField(f) || isMultiReference(f)) {
        later.push({ table: e.table_name, field: f, current, counts });
        if (!current) {
          (isFilterField(f) ? filters : multi).push(newField(e.table_name, f));
          counts.created++;
        }
      } else if (current) {
        await patchField(e.table_name, f, current, counts);
      } else {
        plain.push(newField(e.table_name, f));
        counts.created++;
      }
    }
  }
  await createFields('fields', plain);
  for (const { table, field, current, counts } of orderRollups(rollups)) {
    if (current) {
      await patchField(table, field, current, counts);
      continue;
    }
    await createFields(`rollup field ${table}.${field.field_name}`, [
      { table_name: table, ...pick(field, insertable) },
    ]);
    counts.created++;
  }
  await createFields('filter fields', filters);
  await createFields('multi-reference fields', multi);
  for (const { table, field, current, counts } of later) {
    if (current) await patchField(table, field, current, counts);
  }

  // The filter part of reference_table: written once every field it may name
  // exists. The table part cannot change (90289): a file that changes it is
  // refused before anything is sent.
  for (const { table, field, current, counts } of references) {
    const wanted = String(field.reference_table ?? '');
    const stored = String(
      current?.reference_table ?? referenceTarget(field.reference_table),
    );
    if (wanted === stored || field.reference_table === undefined) continue;
    if (referenceTarget(wanted) !== referenceTarget(stored)) {
      throw new Error(
        `field ${table}.${field.field_name} points at ${referenceTarget(stored)} on the target and at ${referenceTarget(wanted)} in the file; the table of a reference is fixed once created (90289): delete the field and create it anew`,
      );
    }
    await withContext(`updating field ${table}.${field.field_name}`, () =>
      patch(
        pg,
        'fields',
        [eq('table_name', table), eq('field_name', field.field_name)],
        { reference_table: wanted },
      ),
    );
    changed = true;
    // A field patched for its filter alone was counted unchanged.
    if (current && !patched.has(`${table}\n${field.field_name}`)) {
      counts.unchanged--;
      counts.updated++;
    }
  }

  // 3. The entity columns that name fields.
  const current = indexBy(
    await pg.readIn('entities', 'table_name', [...withSchema], {
      key: 'table_name',
    }),
    'table_name',
  );
  for (const e of entities) {
    const target = current.get(e.table_name);
    const change = target && changes(e, target, ENTITY_DEFERRED);
    if (!change) continue;
    await withContext(`updating entity ${e.table_name}`, () =>
      patch(pg, 'entities', [eq('table_name', e.table_name)], change),
    );
    markUpdated(outcomes.get(e.table_name));
    changed = true;
  }
  return changed;
}

/**
 * The pairs of entity_attachables the target lacks, inserted once both
 * entities exist and before any record: a record attached to a target that has
 * not switched its entity on is refused (91019). A pair is never removed.
 */
async function importAttachables(
  ctx: TransferContext,
  doc: TransferDoc,
): Promise<InsertCounts> {
  const { pg } = ctx;
  const pairs = doc.entity_attachables ?? [];
  const current = indexBy(
    await pg.readIn(
      'entity_attachables',
      'attachable',
      pairs.map((p) => p.attachable),
      { key: 'id', unique: false },
    ),
    'target',
    'attachable',
  );
  const missing = [
    ...new Map(
      pairs
        .filter((p) => !current.has(`${p.target}\n${p.attachable}`))
        .map((p) => [
          `${p.target}\n${p.attachable}`,
          { target: p.target, attachable: p.attachable },
        ]),
    ).values(),
  ];
  await withContext('creating entity_attachables rows', () =>
    insertRows(pg, 'entity_attachables', missing),
  );
  return { created: missing.length, unchanged: pairs.length - missing.length };
}

/**
 * A cloud host's PostgREST cache does not see a new table or column until it
 * is told to reload (self-hosted reloads by itself). Refreshed once after the
 * schema changed, and at most once more when a write still meets a stale
 * cache (a re-run after a failure has no schema change to trigger it).
 */
function schemaCacheRefresher(ctx: TransferContext) {
  const { pg } = ctx;
  const refresh = async (): Promise<void> => {
    if (pg.host.mode !== 'cloud') return;
    ctx.progress('refreshing the schema cache');
    setCurrentContext(pg.host, buildToolContext(pg.host, pg.token));
    try {
      await resetSchemaCache('', pg.token);
    } catch {
      // The writes wait out a stale cache (schemaWait) and report it.
    }
  };
  let again: Promise<void> | undefined;
  return {
    refresh,
    refreshOnce: (): Promise<void> => {
      again ??= refresh();
      return again;
    },
  };
}

// ----------------------------------------------------------------- records

interface TableState {
  table: string;
  index: number;
  count: number;
  idColumn: string;
  key: KeySpec;
  /**
   * Target catalog: field name → field. For an is_a or has_a entity it holds
   * the fields of its bases too, as a record of it shows them.
   */
  catalog: Map<string, Row>;
  /** Audit, computed, rollup, filter and multi-reference columns: the platform sets them. */
  skip: Set<string>;
  /** created_at: written on insert, never compared (an update keeps it). */
  insertOnly: Set<string>;
  /**
   * Set for an entity based on another. The platform refuses an upsert on one
   * (42P10), so its new records are inserted and its changed ones patched.
   */
  based?: 'is_a' | 'has_a';
  /** The fields the entity owns itself: all an extension (has_a) writes. */
  own: Set<string>;
  /**
   * Prefix → table of the is_a entities based on this one. A read of a base
   * lists their records too, so an export carries each of them twice: under
   * the base and under its own table, which is where it is written.
   */
  subtypes: Map<string, string>;
  /** A rollup aggregates over this table: see writeTable. */
  aggregated: boolean;
  /** Columns written, from the first record. */
  columns?: string[];
  /** The written columns that reference a user, a role or a module. */
  namedColumns: string[];
  /**
   * The key and the references that hold a Typed Id: a sample id in one of
   * them (`cand_sr1`) is padded to its Typed Id (sample-id.ts).
   */
  padColumns: string[];
  result: NonNullable<EntityResult['records']>;
  /** Whether a record was written, and the highest number among its keys. */
  wrote?: boolean;
  maxNumber?: bigint;
  /** The written record references (`<table>:<key>`, such as attached_to). */
  polyColumns: string[];
  /** The file fields: compared by their bytes' sha256 and metadata. */
  fileColumns: Set<string>;
  /**
   * Set for the rows of a link entity `<entity>_links`: {<entity>_id,
   * attached_to}, no id. The missing ones are inserted, none is changed.
   */
  link?: { column: string };
}

const INSTANT =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** A date-time as [milliseconds of its whole second, fraction digits], or undefined. */
function instantOf(value: unknown): [number, string] | undefined {
  if (typeof value !== 'string') return undefined;
  const match = INSTANT.exec(value.trim());
  if (!match) return undefined;
  const zone = match[4].toUpperCase();
  const offset =
    zone === 'Z'
      ? 'Z'
      : `${zone.slice(0, 3)}:${zone.replace(':', '').slice(3) || '00'}`;
  const second = Date.parse(`${match[1]}T${match[2]}${offset}`);
  if (Number.isNaN(second)) return undefined;
  return [second, (match[3] ?? '').padEnd(9, '0')];
}

/**
 * Whether two date-times name one instant. The target answers
 * "2026-09-15T14:30:00+00:00" for what a file written by hand calls
 * "2026-09-15T14:30:00Z": compared as text, that record would be written again
 * on every run, as an update the target's rules may refuse where they allowed
 * the insert. The fraction is compared digit by digit, not as milliseconds.
 */
function sameInstant(a: unknown, b: unknown): boolean {
  const x = instantOf(a);
  const y = instantOf(b);
  return !!x && !!y && x[0] === y[0] && x[1] === y[1];
}

/**
 * A small pool: at most `limit` tasks at once, the first error wins. `settle`
 * waits for every task still running, so no batch is left writing after the
 * import has reported its error.
 */
class InFlight {
  private readonly running = new Set<Promise<void>>();
  private error: unknown;
  private failed = false;

  constructor(private readonly limit: number) {}

  async add(task: () => Promise<void>): Promise<void> {
    while (this.running.size >= this.limit) await Promise.race(this.running);
    this.check();
    const run: Promise<void> = task()
      .catch((error) => {
        if (!this.failed) {
          this.failed = true;
          this.error = error;
        }
      })
      .finally(() => this.running.delete(run));
    this.running.add(run);
  }

  async settle(): Promise<void> {
    await Promise.all(this.running);
  }

  check(): void {
    if (this.failed) throw this.error;
  }
}

async function importRecords(
  ctx: TransferContext,
  file: TransferFile,
  outcomes: Map<string, EntityResult>,
): Promise<void> {
  const { pg } = ctx;
  const entries = file.doc.entities
    .map((e, index) => ({ table: e.entity.table_name, index }))
    .filter((e) => file.recordCount(e.index) > 0);
  if (!entries.length) return;
  const tables = entries.map((e) => e.table);

  // Which tables each attachable entity of the file may attach to: its
  // records' references name records of them.
  const attachables = tables.filter((t) => !linkedBy(t));
  const pairs = [
    ...(file.doc.entity_attachables ?? []),
    ...(await pg.readIn('entity_attachables', 'attachable', attachables, {
      key: 'id',
      unique: false,
    })),
  ];
  const targetsOf = new Map<string, Set<string>>();
  for (const p of pairs) {
    const set = targetsOf.get(String(p.attachable)) ?? new Set<string>();
    set.add(String(p.target));
    targetsOf.set(String(p.attachable), set);
  }

  // The target's catalog, after the schema step; with the keys of every
  // table a record reference may name.
  const catalog = await loadCatalog(
    pg,
    tables,
    new Map(),
    [...targetsOf.values()].flatMap((t) => [...t]),
  );
  // Every rollup on the target, not just the file's: the parent may not be in it.
  const aggregated = new Set(
    (
      await pg.readAll('fields', {
        filters: [eq('ctype', 'rollup')],
        key: 'id',
      })
    )
      .map((f) => (f.rollup as Row | undefined)?.link_field)
      .map((link) => String(link).split('.')[0]),
  );

  const states = new Map<string, TableState>();
  const references: Reference[] = [];
  for (const { table, index } of entries) {
    const info = catalog.tables.get(table);
    if (!info) throw new Error(`${table} is not on the target`);
    const based =
      info.idType === 'is_a' || info.idType === 'has_a'
        ? info.idType
        : undefined;
    const result = { written: 0, unchanged: 0 };
    (outcomes.get(table) as EntityResult).records = result;
    states.set(table, {
      table,
      index,
      count: file.recordCount(index),
      idColumn: info.idColumn,
      key: info.key,
      catalog: info.fields,
      skip: info.skip,
      insertOnly: info.insertOnly,
      based,
      own: info.own,
      subtypes: info.subtypes,
      aggregated: aggregated.has(table),
      namedColumns: [],
      padColumns: [],
      fileColumns: new Set(
        [...info.fields.values()]
          .filter((f) => f.format === 'file')
          .map((f) => f.field_name as string),
      ),
      polyColumns: [...info.fields.values()]
        .filter(
          (f) => isPolyReference(f) && !info.skip.has(f.field_name as string),
        )
        .map((f) => f.field_name as string),
      link: linkedBy(table) ? { column: `${linkedBy(table)}_id` } : undefined,
      result,
    });
    for (const [name, f] of info.fields) {
      // An extension's record writes its own fields only; the fields of its
      // base belong to the base record.
      if (based === 'has_a' && !info.own.has(name)) continue;
      if (
        (f.format === 'reference' || f.format === 'parent') &&
        typeof f.reference_table === 'string' &&
        !info.skip.has(name)
      ) {
        references.push({
          table,
          column: name,
          target: f.reference_table,
          format: f.format,
        });
      }
    }
    // An extension attaches to its base record, which must be there first.
    if (based === 'has_a' && info.base) {
      references.push({
        table,
        column: info.idColumn,
        target: info.base,
        format: 'parent',
      });
    }
    // A record is attached when it is inserted, and never moves (91025): the
    // records it may name are written first.
    for (const target of targetsOf.get(table) ?? []) {
      references.push({
        table,
        column: 'attached_to',
        target,
        format: 'parent',
      });
    }
    // Links name records of any table: they go last.
    if (linkedBy(table)) {
      for (const other of tables) {
        if (other !== table && !linkedBy(other)) {
          references.push({
            table,
            column: 'attached_to',
            target: other,
            format: 'parent',
          });
        }
      }
    }
  }
  // A reference to a base may name a record of an is_a entity based on it,
  // so those of the file are written first as well.
  for (const reference of [...references]) {
    for (const info of catalog.tables.values()) {
      if (
        info.idType === 'is_a' &&
        info.table !== reference.table &&
        info.table !== reference.target &&
        info.chain.includes(reference.target)
      ) {
        references.push({ ...reference, target: info.table });
      }
    }
  }

  // Which columns hold a Typed Id: the key of an entity keyed by one, and the
  // references to one, in the file or already on the target.
  const typeidKey = (table: string): boolean =>
    catalog.keys.get(table)?.kind === 'typeid';
  for (const state of states.values()) {
    state.padColumns = [
      ...new Set([
        ...(typeidKey(state.table) ? [state.idColumn] : []),
        ...references
          .filter((r) => r.table === state.table && typeidKey(r.target))
          .map((r) => r.column),
      ]),
    ];
  }

  const plan = planWrites(tables, references);
  const writer = new RecordWriter(
    ctx,
    file,
    outcomes,
    new Set(tables),
    catalog,
  );
  await writer.refuseCollisions(states.values());
  for (const step of plan.steps) {
    const state = states.get(step.table) as TableState;
    const relink = await withContext(`records of ${step.table}`, () =>
      writer.writeTable(
        state,
        step.pass,
        plan.deferred.get(step.table) ?? [],
        step.pass === 1 ? (plan.selfReferences.get(step.table) ?? []) : [],
      ),
    );
    // A reference to a later row of the same table was written null: every
    // row exists now, so write them in full. A table in a cycle gets its
    // second pass from the plan anyway.
    const planned = plan.steps.some(
      (s) => s.table === step.table && s.pass === 2,
    );
    if (relink && !planned) {
      await withContext(`records of ${step.table}`, () =>
        writer.writeTable(state, 2, [], []),
      );
    }
  }
}

class RecordWriter {
  /** Per table of NAMED_REFERENCES, the target's ids by key. */
  private readonly ids = new Map<string, Promise<Map<string, unknown>>>();
  /** The size of each record's line in the file, for the write requests. */
  private readonly bytes = new WeakMap<Row, number>();
  private probe?: Promise<unknown>;

  constructor(
    private readonly ctx: TransferContext,
    private readonly file: TransferFile,
    private readonly outcomes: Map<string, EntityResult>,
    /** The tables the file carries records of. */
    private readonly withRecords: ReadonlySet<string>,
    private readonly catalog: Catalog,
  ) {}

  /**
   * Whether a record listed under a base is a subtype's. It is written under
   * the subtype's own table, where the file carries it with the subtype's
   * fields; inserted into the base it would be refused (90237).
   */
  private isSubtypeRecord(state: TableState, row: Row): boolean {
    if (!state.subtypes.size) return false;
    const prefix = keyPrefix(
      state.key.kind,
      padKey(state.key.kind, row[state.idColumn]),
    );
    if (prefix === undefined || prefix === state.key.prefix) return false;
    const subtype = state.subtypes.get(prefix);
    if (!subtype) return false;
    if (!this.withRecords.has(subtype)) {
      throw new Error(
        `record ${JSON.stringify(row[state.idColumn])} is a record of ${subtype}, and the file carries no records of ${subtype}: a record is written at its own table, so export ${subtype} together with ${state.table}`,
      );
    }
    return true;
  }

  /** Whether the target holds another value in `column` than the file. */
  private differs(
    state: TableState,
    column: string,
    wanted: unknown,
    stored: unknown,
  ): boolean {
    if (state.insertOnly.has(column)) return false;
    if (state.fileColumns.has(column)) return !sameFile(wanted, stored);
    if (Bun.deepEquals(wanted, stored)) return false;
    return !(
      state.catalog.get(column)?.format === 'date-time' &&
      sameInstant(wanted, stored)
    );
  }

  /**
   * One pass over a table's records. Returns whether a reference to a later
   * row of the same table was written null, so a second pass must follow.
   */
  async writeTable(
    state: TableState,
    pass: 1 | 2,
    deferred: readonly string[],
    selfReferences: readonly Reference[],
  ): Promise<boolean> {
    const self = selfReferences.length
      ? new SelfReferences(state.table, state.idColumn, selfReferences)
      : undefined;
    // Batches of a self-referencing table wait for each other: a later
    // batch may point at rows of an earlier one. So do those of a table a
    // rollup aggregates over: with two at once, the platform can deadlock, or
    // leave a parent's total wrong with no error.
    const flight = new InFlight(self || state.aggregated ? 1 : IN_FLIGHT);
    const count = pass === 1 ? 'first' : 'second';
    let columns: string[] | undefined;
    let batch: Row[] = [];
    let bytes = 0;
    const flush = async () => {
      const rows = batch;
      const large = bytes > BATCH_BYTES;
      batch = [];
      bytes = 0;
      if (!rows.length) return;
      // A batch beyond the budget holds a large record: it runs alone.
      if (large) await flight.settle();
      await flight.add(() =>
        this.writeBatch(state, rows, columns as string[], count, self),
      );
      if (large) await flight.settle();
    };

    try {
      for await (const line of this.file.records(state.index)) {
        if (this.isSubtypeRecord(state, line.row)) {
          if (pass === 1) {
            state.result.left_to_subtypes =
              (state.result.left_to_subtypes ?? 0) + 1;
          }
          continue;
        }
        const row = await this.prepare(state, line.row);
        columns ??= (state.columns as string[]).filter(
          (c) => pass === 2 || !deferred.includes(c),
        );
        this.bytes.set(row, line.bytes);
        batch.push(row);
        bytes += line.bytes;
        if (batch.length >= BATCH_ROWS || bytes >= BATCH_BYTES) await flush();
      }
      await flush();
    } finally {
      await flight.settle();
    }
    flight.check();

    // Rows held back for a parent later in the file: every other row exists now.
    if (self?.size && columns) {
      for (const chunk of self.drain(BATCH_ROWS)) {
        await this.upsert(state, chunk, columns);
      }
    }

    if (pass === 1 && state.wrote && needsSequence(state.key)) {
      const next = await this.fixSequence(state.table);
      if (
        typeof next === 'number' &&
        state.maxNumber !== undefined &&
        BigInt(next) <= state.maxNumber
      ) {
        throw new Error(
          `fix_id_sequence left the counter at ${next}, not past the highest number written, ${state.maxNumber}`,
        );
      }
      (this.outcomes.get(state.table) as EntityResult).sequence_next = next;
    }
    return self?.relink ?? false;
  }

  /**
   * Stop before anything is written when the target holds a key of the
   * file's attached records attached to another record: the upsert would
   * overwrite that record (attachmentCollisions). Only keys a counter hands
   * out collide; a Typed Id names one record on every host.
   */
  async refuseCollisions(states: Iterable<TableState>): Promise<void> {
    const found: string[] = [];
    for (const state of states) {
      if (
        state.link ||
        !state.polyColumns.includes('attached_to') ||
        (state.key.kind !== 'number' && state.key.kind !== 'typenumber')
      ) {
        continue;
      }
      const records: Attached[] = [];
      for await (const line of this.file.records(state.index)) {
        if (!('attached_to' in line.row)) break;
        const row = await this.prepare(state, line.row);
        records.push({
          id: row[state.idColumn],
          attachedTo: String(row.attached_to ?? ''),
          written:
            typeof line.row.attached_to === 'string'
              ? line.row.attached_to
              : JSON.stringify(line.row.attached_to),
        });
      }
      for (const message of await attachmentCollisions(
        this.ctx.pg,
        state.table,
        state.idColumn,
        records,
      )) {
        found.push(`${state.table}: ${message}`);
      }
    }
    if (found.length) {
      const more = found.length > 10 ? `\n… and ${found.length - 10} more` : '';
      throw new Error(
        `the target already holds records under keys of the file's attached records, attached to other records; the import would overwrite them, so nothing was written:\n${found.slice(0, 10).join('\n')}${more}`,
      );
    }
  }

  /** The columns a table's records write, from its first record. */
  private planColumns(state: TableState, row: Row): void {
    const keys = Object.keys(row);
    if (state.link) {
      const { column } = state.link;
      if (!keys.includes(column) || !keys.includes('attached_to')) {
        throw new Error(`the links carry no ${column} or no attached_to`);
      }
      state.columns = [column, 'attached_to'];
    } else {
      if (!keys.includes(state.idColumn)) {
        throw new Error(
          `the records carry no ${state.idColumn}, the target's id column`,
        );
      }
      const unknown = keys.filter(
        (k) => k !== state.idColumn && !state.catalog.has(k),
      );
      if (unknown.length) {
        throw new Error(`the target has no column ${unknown.join(', ')}`);
      }
      // An extension (has_a) writes its key and its own fields: a record read
      // at its table shows the base's fields too, which the base record holds.
      state.columns = keys.filter(
        (k) =>
          k === state.idColumn ||
          (!state.skip.has(k) && (state.based !== 'has_a' || state.own.has(k))),
      );
    }
    const written = state.columns;
    state.namedColumns = written.filter((c) =>
      namedReference(state.catalog.get(c)?.reference_table),
    );
    state.padColumns = state.padColumns.filter((c) => written.includes(c));
    state.polyColumns = state.polyColumns.filter((c) => written.includes(c));
  }

  /**
   * A record reference as the target writes it: a user, a role or a module
   * by the target's id for its name, any other key padded where it is a
   * sample id of a Typed Id table. '' (attached to nothing) stays.
   */
  private async recordRef(value: unknown, column: string): Promise<unknown> {
    if (value === '' || value === null) return value;
    const ref = recordRefInFile(value);
    if (!ref) {
      throw new Error(
        `${column}: ${JSON.stringify(value)} is not a record reference <table>:<key>`,
      );
    }
    if ('name' in ref) {
      const named = NAMED_REFERENCES[ref.table];
      const id = (await this.idsOf(ref.table)).get(ref.name);
      if (id === undefined) {
        throw new Error(
          `${column}: no ${named.noun} with ${named.key} ${JSON.stringify(ref.name)} on the target`,
        );
      }
      return `${ref.table}:${id}`;
    }
    const kind = this.catalog.keys.get(ref.table)?.kind ?? 'number';
    return `${ref.table}:${padKey(kind, ref.key)}`;
  }

  /**
   * Check the record against the target's columns; map the references to
   * users, roles and modules to the target's ids.
   */
  private async prepare(state: TableState, row: Row): Promise<Row> {
    if (!state.columns) this.planColumns(state, row);
    const columns = state.columns as string[];
    for (const column of columns) {
      if (!(column in row)) {
        throw new Error(
          `record ${JSON.stringify(row[state.idColumn])} has no ${column}`,
        );
      }
    }
    if (
      !state.namedColumns.length &&
      !state.padColumns.length &&
      !state.polyColumns.length
    ) {
      return row;
    }

    const mapped = { ...row };
    for (const column of state.padColumns) {
      mapped[column] = padKey('typeid', row[column]);
    }
    for (const column of state.polyColumns) {
      mapped[column] = await this.recordRef(row[column], column);
    }

    for (const column of state.namedColumns) {
      const value = row[column];
      if (value === null) continue;
      const table = state.catalog.get(column)?.reference_table as string;
      const named = NAMED_REFERENCES[table];
      const name = nameIn(named, value);
      if (name === undefined) {
        throw new Error(
          `${column}: expected {"${named.key}": …} for a ${named.noun}, got ${JSON.stringify(value)}`,
        );
      }
      const id = (await this.idsOf(table)).get(name);
      if (id === undefined) {
        throw new Error(
          `${column}: no ${named.noun} with ${named.key} ${JSON.stringify(name)} on the target`,
        );
      }
      mapped[column] = id;
    }
    return mapped;
  }

  /**
   * The target's ids of a NAMED_REFERENCES table by key, read once: after
   * import_module has written the file's module and roles, so a record may
   * name them.
   */
  private idsOf(table: string): Promise<Map<string, unknown>> {
    let ids = this.ids.get(table);
    if (!ids) {
      const { key } = NAMED_REFERENCES[table];
      ids = readNamed(this.ctx.pg, table).then(
        (rows) =>
          new Map(
            rows
              .filter((r) => typeof r[key] === 'string')
              .map((r) => [r[key] as string, r.id]),
          ),
      );
      this.ids.set(table, ids);
    }
    return ids;
  }

  /**
   * Diff a batch against the target and upsert the new and changed rows.
   * A dense batch is read back by id range, a sparse one by in.() lists:
   * its range could span any number of target rows.
   */
  private async writeBatch(
    state: TableState,
    rows: Row[],
    columns: string[],
    count: 'first' | 'second',
    self: SelfReferences | undefined,
  ): Promise<void> {
    if (state.link) {
      await this.writeLinks(state, rows, state.link.column);
      return;
    }
    const { pg } = this.ctx;
    const { table, idColumn } = state;
    const ids = rows.map((r) => r[idColumn]);
    const numeric = ids.every((id) => Number.isInteger(id));
    const low = numeric ? Math.min(...(ids as number[])) : 0;
    const high = numeric ? Math.max(...(ids as number[])) : 0;
    const dense = numeric && high - low + 1 <= 2 * rows.length;
    const current = indexBy(
      dense
        ? await pg.readAll(table, {
            select: columns,
            filters: [`${idColumn}=gte.${low}`, `${idColumn}=lte.${high}`],
            key: idColumn,
            pageSize: BATCH_ROWS,
            expected: high - low + 1,
            schemaWait: true,
          })
        : await pg.readIn(table, idColumn, ids, {
            select: columns,
            key: idColumn,
            pageSize: BATCH_ROWS,
            schemaWait: true,
          }),
      idColumn,
    );

    const changed = rows.filter((row) => {
      const target = current.get(String(row[idColumn]));
      return (
        !target ||
        columns.some((c) => this.differs(state, c, row[c], target[c]))
      );
    });
    if (count === 'first') {
      state.result.written += changed.length;
      state.result.unchanged += rows.length - changed.length;
    } else {
      state.result.rewritten = (state.result.rewritten ?? 0) + changed.length;
    }

    // A file the target already stores is sent back as it stores it: the
    // platform keeps the bytes, and the content is not sent again.
    let writing = state.fileColumns.size
      ? changed.map((row) => this.keepFiles(state, row, current))
      : changed;
    if (self) {
      // A parent later in the file may already be on the target.
      const batchHigh = self.observe(rows);
      const unknown = self.unknownParents(changed, batchHigh);
      const found = new Set(
        (
          await pg.readIn(table, idColumn, unknown, {
            select: [idColumn],
            key: idColumn,
            schemaWait: true,
          })
        ).map((r) => String(r[idColumn])),
      );
      writing = self.split(
        writing,
        batchHigh,
        (id) => current.has(String(id)) || found.has(String(id)),
      );
    }
    if (writing.length) await this.upsert(state, writing, columns);
    const done = state.result.written + state.result.unchanged;
    this.ctx.progress(
      `${table}: ${Math.min(done, state.count)}/${state.count} records`,
    );
  }

  /**
   * Insert the links the target lacks. A link is a pair with no id of its
   * own in the file; the platform refuses a change of one (91026) and writes
   * the parent links itself, so a file's link that is a parent link on the
   * target is already there.
   */
  private async writeLinks(
    state: TableState,
    rows: Row[],
    column: string,
  ): Promise<void> {
    const { pg } = this.ctx;
    const pair = (r: Row) => `${r[column]}\n${r.attached_to}`;
    const existing = new Set(
      (
        await pg.readIn(
          state.table,
          column,
          rows.map((r) => r[column]),
          {
            select: ['id', column, 'attached_to'],
            key: 'id',
            unique: false,
            schemaWait: true,
          },
        )
      ).map(pair),
    );
    const missing = new Map<string, Row>();
    for (const row of rows) {
      if (!existing.has(pair(row))) {
        missing.set(pair(row), pick(row, [column, 'attached_to']));
      }
    }
    state.result.written += missing.size;
    state.result.unchanged += rows.length - missing.size;
    if (missing.size) {
      await pg.request(
        'POST',
        `/${state.table}?columns=${columnList([column, 'attached_to'])}`,
        {
          body: [...missing.values()],
          prefer: 'return=minimal',
          retry: 'insert',
          schemaWait: true,
        },
      );
    }
    this.ctx.progress(
      `${state.table}: ${state.result.written + state.result.unchanged}/${state.count} links`,
    );
  }

  /** Upsert rows known to be new or changed, keyed on the id column. */
  private async upsert(
    state: TableState,
    rows: Row[],
    columns: string[],
  ): Promise<void> {
    const { table, idColumn } = state;
    if (state.based) {
      await this.writeBased(state, rows, columns);
      return;
    }
    await this.probeSequence(state);
    for (const part of this.byBytes(rows)) {
      await this.ctx.pg.request(
        'POST',
        `/${table}?on_conflict=${encodeURIComponent(idColumn)}&columns=${columnList(columns)}`,
        {
          body: part.map((row) => pick(row, columns)),
          prefer: 'resolution=merge-duplicates,missing=default,return=minimal',
          schemaWait: true,
        },
      );
    }
    this.wrote(state, rows);
  }

  /** `rows` in groups of at most WRITE_BYTES (a larger record alone). */
  private byBytes(rows: Row[]): Row[][] {
    const out: Row[][] = [];
    let part: Row[] = [];
    let size = 0;
    for (const row of rows) {
      const bytes = this.bytes.get(row) ?? 0;
      if (part.length && size + bytes > WRITE_BYTES) {
        out.push(part);
        part = [];
        size = 0;
      }
      part.push(row);
      size += bytes;
    }
    if (part.length) out.push(part);
    return out;
  }

  /**
   * `row` with each file the target already stores (the same bytes and
   * metadata) replaced by the target's own value, without content.
   */
  private keepFiles(
    state: TableState,
    row: Row,
    current: Map<string, Row>,
  ): Row {
    const target = current.get(String(row[state.idColumn]));
    if (!target) return row;
    let out = row;
    for (const column of state.fileColumns) {
      if (
        column in row &&
        !isEmptyFile(row[column]) &&
        sameFile(row[column], target[column])
      ) {
        if (out === row) {
          out = { ...row };
          this.bytes.set(out, 0);
        }
        out[column] = target[column];
      }
    }
    return out;
  }

  /**
   * Before the first record anywhere: a target without a working
   * fix_id_sequence would keep records behind a stale counter.
   */
  private async probeSequence(state: TableState): Promise<void> {
    if (!needsSequence(state.key)) return;
    this.probe ??= this.fixSequence(state.table);
    await this.probe;
  }

  /** Note the rows written: the highest number among their keys. */
  private wrote(state: TableState, rows: readonly Row[]): void {
    if (!rows.length) return;
    state.wrote = true;
    for (const row of rows) {
      const id = row[state.idColumn];
      const number =
        state.key.kind === 'number'
          ? Number.isInteger(id)
            ? BigInt(id as number)
            : typeof id === 'string' && /^-?\d+$/.test(id)
              ? BigInt(id)
              : undefined
          : keyPrefix('typenumber', id) === state.key.prefix
            ? typeNumberOf(id)
            : undefined;
      if (
        number !== undefined &&
        (state.maxNumber === undefined || number > state.maxNumber)
      ) {
        state.maxNumber = number;
      }
    }
  }

  /**
   * Write the records of an is_a or has_a entity. The platform refuses an
   * upsert on one (42P10, when the statement is planned), so the new records
   * go in one plain insert and each changed one in a PATCH of its own, with
   * the columns that differ. An is_a record is inserted here, at its own
   * table, with its bases' fields in the same row; a has_a record attaches to
   * the base record its id names. An is_a entity of a Typed Number family has
   * a counter of its own, which fix_id_sequence moves like the root's.
   */
  private async writeBased(
    state: TableState,
    rows: Row[],
    columns: string[],
  ): Promise<void> {
    const { pg } = this.ctx;
    const { table, idColumn } = state;
    const stored = indexBy(
      await pg.readIn(
        table,
        idColumn,
        rows.map((r) => r[idColumn]),
        {
          select: columns,
          key: idColumn,
          pageSize: BATCH_ROWS,
          schemaWait: true,
        },
      ),
      idColumn,
    );
    const fresh = rows.filter((r) => !stored.has(String(r[idColumn])));
    if (fresh.length) {
      await this.probeSequence(state);
      for (const part of this.byBytes(fresh)) {
        await pg.request('POST', `/${table}?columns=${columnList(columns)}`, {
          body: part.map((row) => pick(row, columns)),
          prefer: 'return=minimal',
          retry: 'insert',
          schemaWait: true,
        });
      }
      this.wrote(state, fresh);
    }
    for (const row of rows) {
      const before = stored.get(String(row[idColumn]));
      if (!before) continue;
      const change: Row = {};
      for (const column of columns) {
        if (
          column !== idColumn &&
          this.differs(state, column, row[column], before[column])
        ) {
          change[column] = row[column];
        }
      }
      if (!Object.keys(change).length) continue;
      await pg.request('PATCH', `/${table}?${eq(idColumn, row[idColumn])}`, {
        body: change,
        prefer: 'return=minimal',
        schemaWait: true,
      });
    }
  }

  /**
   * POST /rpc/fix_id_sequence: the next id the sequence hands out, or null
   * when there is nothing to fix. A missing function (PGRST202) means the
   * platform is too old; 42501 (permission denied) is reported as is.
   */
  private async fixSequence(table: string): Promise<number | null> {
    let next: unknown;
    try {
      next = await this.ctx.pg.rpc('fix_id_sequence', { p_table: table });
    } catch (error) {
      if (error instanceof PostgrestError && error.code === 'PGRST202') {
        throw new Error(
          'the target platform lacks fix_id_sequence: it is too old (0.5.0-beta1 databases lack it until they are rebuilt) and must be rebuilt or upgraded before records can be imported. No record was written.',
        );
      }
      throw error;
    }
    if (next === null || next === undefined) return null;
    const number = typeof next === 'string' ? Number(next) : next;
    if (typeof number !== 'number' || Number.isNaN(number)) {
      throw new Error(
        `fix_id_sequence answered ${JSON.stringify(next)}, not a number`,
      );
    }
    return number;
  }
}
