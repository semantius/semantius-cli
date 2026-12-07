/**
 * export_entities / export_module: the metadata and the records of entities,
 * or of a whole module, into one transfer file (see format.ts).
 *
 * All the metadata is read up front; then the file is written, the records
 * of each table streamed page by page in id order. References to users, roles
 * and modules are written as {"external_id": …}, {"slug": …} and
 * {"module_name": …} (NAMED_REFERENCES), since their ids differ from host to
 * host.
 *
 * A record carries the columns the import writes: not the ones the platform
 * records or derives (created_by and updated_by, filter fields) and not a
 * multi-reference, which has no column (its values are the junction's
 * records). The order column, which has no field, is carried.
 *
 * Attachable entities: the pairs of entity_attachables that touch an exported
 * entity travel as a section of their own; a record reference (attached_to)
 * keeps its key, but names a user, a role or a module by name; and the links
 * an attachable entity's records have to records of the exported tables, the
 * rows of its link entity `<entity>_links` other than the parent link (which
 * the platform writes with the record), travel as an entry of that name,
 * without their host ids.
 *
 * A file field travels with its bytes: the stored metadata, without where the
 * bytes lived (entity, id, field), and `content`, base64, as the platform
 * takes a file on write. Small files are fetched several at once; a large one
 * is streamed into its record's line, so no file sits in memory whole. With
 * exclude_files the file columns are left out, and an import leaves the
 * target's files as they are.
 */

import { resolve } from 'node:path';
import { normalizeReference } from '../../vendor/postgrest-mcp/src/utils/postgrest.js';
import { findAttachments } from './attachments.js';
import {
  base64Of,
  fetchFile,
  isEmptyFile,
  portableMetadata,
  streamFile,
} from './file-content.js';
import {
  ENTITY_COLUMNS,
  FIELD_COLUMNS,
  HIERARCHY_COLUMNS,
  MODULE_COLUMNS,
  MODULE_ROLE_COLUMNS,
  NAMED_REFERENCES,
  PERMISSION_COLUMNS,
  ROLE_COLUMNS,
  type Row,
  SYSTEM_TABLES,
  type TransferContext,
  TransferWriter,
  byKeys,
  hasNoValue,
  isAuditReference,
  isFileField,
  isPolyReference,
  linksOf,
  namedReference,
  pick,
  readNamed,
  recordRefToFile,
  splitRecordRef,
} from './format.js';
import { eq } from './postgrest.js';

const RECORD_PAGE_SIZE = 5000;
/** A page of a table with file fields: its files are fetched page by page. */
const FILE_PAGE_SIZE = 200;
/** Up to this size a file is fetched into memory, several at once. */
const SMALL_FILE_BYTES = 1_048_576;
/** Small files held at once: their rows are written before the next ones are fetched. */
const FILE_GROUP_BYTES = 16 * 1_048_576;
const FILES_IN_FLIGHT = 8;

export interface ExportEntitiesArgs {
  names: string;
  exclude_schema?: boolean;
  exclude_data?: boolean;
  exclude_files?: boolean;
  include_attachments?: boolean;
  path: string;
}

export interface ExportModuleArgs {
  name: string;
  exclude_data?: boolean;
  exclude_files?: boolean;
  include_attachments?: boolean;
  path: string;
}

interface Include {
  schema: boolean;
  data: boolean;
  files: boolean;
  attachments: boolean;
}

export interface ExportResult {
  path: string;
  entities: Array<{
    table_name: string;
    fields?: number;
    records?: number;
    /** Records attached to the exported ones (include_attachments). */
    attachments?: true;
  }>;
  /** Records only linked to exported ones, with no parent among them: left out. */
  attachments_skipped?: number;
  /** Set when the export may be incomplete. */
  warning?: string;
}

function refuseAttachmentsWithoutData(args: {
  exclude_data?: boolean;
  include_attachments?: boolean;
}): void {
  if (args.exclude_data && args.include_attachments) {
    throw new Error(
      'include_attachments and exclude_data are both set: attachments are records',
    );
  }
}

/** The module of the platform's own entities: never exported with their schema. */
const CORE_MODULE = '_core';

/**
 * Entity columns left out when empty: a trigger derives them when they are
 * left empty, and ensure_entities refuses an empty one (22023).
 */
const DERIVED_ENTITY_COLUMNS = [
  'singular',
  'singular_label',
  'label_column_label',
];

export async function exportEntities(
  ctx: TransferContext,
  args: ExportEntitiesArgs,
): Promise<ExportResult> {
  if (args.exclude_schema && args.exclude_data) {
    throw new Error(
      'exclude_schema and exclude_data are both set: the export would be empty',
    );
  }
  refuseAttachmentsWithoutData(args);
  const names = [
    ...new Set(
      args.names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
  if (!names.length) throw new Error('names lists no table');
  refuseSystemTables(names);

  const rows = await ctx.pg.readIn('entities', 'table_name', names, {
    key: 'table_name',
  });
  const found = new Map(rows.map((e) => [e.table_name as string, e]));
  const unknown = names.filter((n) => !found.has(n));
  if (unknown.length) {
    throw new Error(`unknown entities: ${unknown.join(', ')}`);
  }
  const links = rows.filter((e) => e.link_of);
  if (links.length) {
    throw new Error(
      `${links.map((e) => `${e.table_name} (the links of ${e.link_of})`).join(', ')}: a link entity is the platform's; its links travel with ${links.length === 1 ? 'that entity' : 'those entities'}`,
    );
  }
  if (!args.exclude_schema) {
    const core = await coreEntities(ctx, rows);
    if (core.length) {
      throw new Error(
        `${core.join(', ')}: the platform's own entities (module ${CORE_MODULE}) are exported without their schema, which every host has: set exclude_schema`,
      );
    }
  }
  return writeExport(
    ctx,
    args.path,
    {},
    names.map((n) => found.get(n) as Row),
    {
      schema: !args.exclude_schema,
      data: !args.exclude_data,
      files: !args.exclude_files,
      attachments: !!args.include_attachments,
    },
  );
}

export async function exportModule(
  ctx: TransferContext,
  args: ExportModuleArgs,
): Promise<ExportResult> {
  const { pg } = ctx;
  refuseAttachmentsWithoutData(args);
  const [module] = await pg.readAll('modules', {
    filters: [eq('module_name', args.name)],
    key: 'id',
    expected: 1,
  });
  if (!module) throw new Error(`unknown module: ${args.name}`);
  const moduleId = module.id;

  const permissions = (
    await pg.readAll('permissions', {
      filters: [eq('module_id', moduleId)],
      key: 'permission_name',
    })
  ).sort(byKeys('permission_name'));
  const permissionNames = permissions.map((p) => p.permission_name);

  // The rows that touch the module's permissions, from either side.
  const hierarchy = new Map<unknown, Row>();
  for (const side of [
    'including_permission_name',
    'included_permission_name',
  ]) {
    for (const row of await pg.readIn(
      'permission_hierarchy',
      side,
      permissionNames,
      { key: 'id', unique: false },
    )) {
      hierarchy.set(row.id, row);
    }
  }

  const roles = (
    await pg.readAll('roles', {
      filters: [eq('module_id', moduleId)],
      key: 'id',
    })
  ).sort(byKeys('slug'));
  const slugOf = new Map(roles.map((r) => [r.id, r.slug as string]));
  const grants = await pg.readIn(
    'role_permissions',
    'role_id',
    roles.map((r) => r.id),
    { key: 'id', unique: false },
  );

  // Default roles may belong to another module.
  const defaultRoleIds = Object.keys(MODULE_ROLE_COLUMNS)
    .map((c) => module[c])
    .filter((id) => id !== null && id !== undefined && !slugOf.has(id));
  for (const role of await pg.readIn('roles', 'id', defaultRoleIds, {
    key: 'id',
  })) {
    slugOf.set(role.id, role.slug as string);
  }

  const moduleDoc: Row = {};
  for (const column of MODULE_COLUMNS) {
    const idColumn = Object.keys(MODULE_ROLE_COLUMNS).find(
      (c) => MODULE_ROLE_COLUMNS[c] === column,
    );
    if (!idColumn) {
      if (module[column] !== undefined) moduleDoc[column] = module[column];
      continue;
    }
    const roleId = module[idColumn];
    if (roleId === undefined) continue;
    if (roleId !== null && !slugOf.has(roleId)) {
      throw new Error(
        `module ${args.name}: ${idColumn} ${roleId} names no role this user can read`,
      );
    }
    moduleDoc[column] = roleId === null ? null : slugOf.get(roleId);
  }

  const head: Row = {
    module: moduleDoc,
    permissions: permissions.map((p) => pick(p, PERMISSION_COLUMNS)),
    permission_hierarchy: [...hierarchy.values()]
      .map((h) => pick(h, HIERARCHY_COLUMNS))
      .sort(byKeys('including_permission_name', 'included_permission_name')),
    roles: roles.map((r) => pick(r, ROLE_COLUMNS)),
    role_permissions: grants
      .map((g) => ({
        role_slug: slugOf.get(g.role_id),
        permission_name: g.permission_name,
      }))
      .sort(byKeys('role_slug', 'permission_name')),
  };

  // The link entities <entity>_links are the platform's: it makes one for
  // each attachable entity (the vendored fetchModuleEntities leaves them out
  // the same way). Their links travel with the attachable entity.
  const entities = (
    await pg.readAll('entities', {
      filters: [eq('module_id', moduleId)],
      key: 'table_name',
    })
  )
    .filter((e) => !e.link_of)
    .sort(byKeys('table_name'));
  refuseSystemTables(entities.map((e) => e.table_name as string));
  const result = await writeExport(ctx, args.path, head, entities, {
    schema: true,
    data: !args.exclude_data,
    files: !args.exclude_files,
    attachments: !!args.include_attachments,
  });
  // The catalog shows a caller only the entities it may view: without admin,
  // an entity of the module can be missing without an error.
  if (!(await pg.rpc('has_permission', { p_permission_name: 'admin' }))) {
    result.warning =
      'You do not hold admin: entities and records of the module you may not view are not in the export.';
  }
  return result;
}

/** The entities of `rows` that belong to the platform's own module. */
async function coreEntities(
  ctx: TransferContext,
  rows: Row[],
): Promise<string[]> {
  const modules = await ctx.pg.readIn(
    'modules',
    'id',
    rows.map((e) => e.module_id),
    { key: 'id', select: ['id', 'module_name'] },
  );
  const core = new Set(
    modules.filter((m) => m.module_name === CORE_MODULE).map((m) => m.id),
  );
  return rows
    .filter((e) => core.has(e.module_id))
    .map((e) => e.table_name as string);
}

function refuseSystemTables(names: readonly string[]): void {
  const refused = names.filter((n) => SYSTEM_TABLES.has(n));
  if (refused.length) {
    throw new Error(
      `${refused.join(', ')}: metadata and system tables cannot be exported, their records would carry host ids`,
    );
  }
}

/** The shared part of both exports: entities, fields and records. */
async function writeExport(
  ctx: TransferContext,
  path: string,
  head: Row,
  entities: Row[],
  include: Include,
): Promise<ExportResult> {
  const { pg } = ctx;
  const tables = entities.map((e) => e.table_name as string);

  // The attachments, found before anything is written: the pairs they rely
  // on go into the head.
  const found =
    include.attachments && include.data
      ? await findAttachments(pg, entities)
      : undefined;
  const attached = found
    ? await pg.readIn('entities', 'table_name', [...found.keys.keys()], {
        key: 'table_name',
      })
    : [];
  const recordTables = [
    ...tables,
    ...attached.map((e) => e.table_name as string),
  ];

  const fieldsOf = new Map<string, Row[]>(recordTables.map((t) => [t, []]));
  for (const field of await pg.readIn('fields', 'table_name', recordTables, {
    key: 'id',
    unique: false,
  })) {
    fieldsOf.get(field.table_name as string)?.push(field);
  }
  for (const fields of fieldsOf.values()) {
    fields.sort(byKeys('field_order', 'field_name'));
  }

  const moduleNames = new Map<unknown, string>();
  if (include.schema) {
    const ids = entities.map((e) => e.module_id);
    for (const m of await pg.readIn('modules', 'id', ids, {
      key: 'id',
      select: ['id', 'module_name'],
    })) {
      moduleNames.set(m.id, m.module_name as string);
    }
  }

  // Per table, the columns its records carry, and among them its references
  // to users, roles and modules: column → table.
  const recordFields = new Map<string, Row[]>(
    recordTables.map((t) => [
      t,
      (fieldsOf.get(t) ?? []).filter(
        (f) => carried(f) && (include.files || !isFileField(f)),
      ),
    ]),
  );
  const namedColumns = new Map<string, NamedColumn[]>(
    recordTables.map((t) => [
      t,
      (recordFields.get(t) ?? [])
        .map(normalizeReference)
        .filter((f) => namedReference(f.reference_table))
        .map((f) => ({
          column: f.field_name as string,
          target: f.reference_table as string,
        })),
    ]),
  );
  // Per referenced table, id → key: each table read once. A record
  // reference may name a record of any of them.
  const polyColumns = new Map<string, string[]>(
    recordTables.map((t) => [
      t,
      (recordFields.get(t) ?? [])
        .filter(isPolyReference)
        .map((f) => f.field_name as string),
    ]),
  );
  const attachable = [...entities, ...attached].filter(
    (e) => e.attachable === true,
  );
  const names: Names = new Map();
  if (include.data) {
    const targets = new Set(
      [...namedColumns.values()].flat().map((c) => c.target),
    );
    if ([...polyColumns.values()].some((c) => c.length) || attachable.length) {
      for (const table of Object.keys(NAMED_REFERENCES)) targets.add(table);
    }
    for (const target of targets) {
      const { key } = NAMED_REFERENCES[target];
      names.set(
        target,
        new Map((await readNamed(pg, target)).map((r) => [r.id, r[key]])),
      );
    }
  }

  // Which attachable entity may attach to which exported one, either way.
  if (include.schema) {
    const pairs = new Map<string, Row>();
    for (const side of ['target', 'attachable']) {
      for (const row of await pg.readIn('entity_attachables', side, tables, {
        key: 'id',
        unique: false,
      })) {
        pairs.set(String(row.id), {
          target: row.target,
          attachable: row.attachable,
        });
      }
    }
    if (pairs.size) {
      head.entity_attachables = [...pairs.values()].sort(
        byKeys('target', 'attachable'),
      );
    }
  }
  if (found?.pairs.length) {
    const pairs = new Map<string, Row>(
      ((head.entity_attachables as Row[] | undefined) ?? []).map((p) => [
        `${p.target}\n${p.attachable}`,
        p,
      ]),
    );
    for (const p of found.pairs) pairs.set(`${p.target}\n${p.attachable}`, p);
    head.entity_attachables = [...pairs.values()].sort(
      byKeys('target', 'attachable'),
    );
  }

  const writer = await TransferWriter.open(resolve(path));
  const summary: ExportResult['entities'] = [];
  const exported = new Set(tables);
  try {
    writer.head(head);
    for (const entity of entities) {
      const table = entity.table_name as string;
      const fields = fieldsOf.get(table) ?? [];
      writer.entity(
        include.schema
          ? entityDoc(entity, moduleNames, fields)
          : { table_name: table },
        include.data,
      );
      const line: ExportResult['entities'][number] = { table_name: table };
      if (include.schema) line.fields = fields.length;
      if (include.data) {
        line.records = await writeRecords(
          ctx,
          writer,
          entity,
          recordFields.get(table) ?? [],
          namedColumns.get(table) ?? [],
          polyColumns.get(table) ?? [],
          names,
        );
      }
      writer.endEntity();
      summary.push(line);
      if (include.data && entity.attachable === true) {
        const links = await writeLinks(ctx, writer, table, exported, names);
        if (links) summary.push({ table_name: linksOf(table), records: links });
      }
    }
    // The attachments: records only (the target has their entities), then
    // their links to the records above.
    for (const entity of attached) {
      const table = entity.table_name as string;
      const idColumn = (entity.id_column as string) || 'id';
      const keys = [...(found?.keys.get(table)?.values() ?? [])];
      writer.entity({ table_name: table }, true);
      const records = await writeRecords(
        ctx,
        writer,
        entity,
        recordFields.get(table) ?? [],
        namedColumns.get(table) ?? [],
        polyColumns.get(table) ?? [],
        names,
        (select, pageSize) =>
          pg.pagesIn(table, idColumn, keys, {
            select,
            key: idColumn,
            pageSize,
          }),
      );
      writer.endEntity();
      summary.push({ table_name: table, records, attachments: true });
      const links = found?.links.get(table) ?? [];
      if (links.length) {
        writer.entity({ table_name: linksOf(table) }, true);
        await writer.records(
          links.map((r) => ({
            ...r,
            attached_to: recordRefToFile(r.attached_to, names),
          })),
        );
        writer.endEntity();
        summary.push({
          table_name: linksOf(table),
          records: links.length,
          attachments: true,
        });
      }
    }
    await writer.finish();
  } catch (error) {
    await writer.abort();
    throw error;
  }
  const result: ExportResult = { path: writer.path, entities: summary };
  if (found?.skipped) result.attachments_skipped = found.skipped;
  return result;
}

function entityDoc(
  entity: Row,
  moduleNames: Map<unknown, string>,
  fields: Row[],
): Row {
  const doc: Row = {};
  for (const column of ENTITY_COLUMNS) {
    if (column === 'module_name') {
      const name = moduleNames.get(entity.module_id);
      if (name === undefined) {
        throw new Error(
          `entity ${entity.table_name}: its module ${entity.module_id} cannot be read`,
        );
      }
      doc.module_name = name;
    } else if (
      entity[column] !== undefined &&
      !(DERIVED_ENTITY_COLUMNS.includes(column) && entity[column] === '')
    ) {
      doc[column] = entity[column];
    }
  }
  doc.fields = fields.map((f) => {
    const field = pick(f, FIELD_COLUMNS);
    // An empty title is derived from the field name.
    if (field.title === '') Reflect.deleteProperty(field, 'title');
    return field;
  });
  return doc;
}

/** Whether a field's values travel in the records: see the header. */
const carried = (f: Row): boolean => !hasNoValue(f) && !isAuditReference(f);

/** A column that references a table of NAMED_REFERENCES. */
interface NamedColumn {
  column: string;
  target: string;
}

/** Per table of NAMED_REFERENCES, the key of each row by its id. */
type Names = Map<string, Map<unknown, unknown>>;

/**
 * The links of attachable entity `table` to records of the exported tables:
 * an entry `<table>_links` of {<table>_id, attached_to} rows, without the
 * parent links (the platform writes each with its record) and without ids
 * (host ids). Returns how many, 0 when none and no entry was written.
 */
async function writeLinks(
  ctx: TransferContext,
  writer: TransferWriter,
  table: string,
  exported: ReadonlySet<string>,
  names: Names,
): Promise<number> {
  const links = linksOf(table);
  const column = `${table}_id`;
  let count = 0;
  for await (const page of ctx.pg.pages(links, {
    select: ['id', column, 'attached_to'],
    filters: ['is_parent=is.false'],
    key: 'id',
    pageSize: RECORD_PAGE_SIZE,
  })) {
    const rows = page
      .filter((r) => exported.has(splitRecordRef(r.attached_to)?.table ?? ''))
      .map((r) => ({
        [column]: r[column],
        attached_to: recordRefToFile(r.attached_to, names),
      }));
    if (!rows.length) continue;
    if (!count) writer.entity({ table_name: links }, true);
    await writer.records(rows);
    count += rows.length;
  }
  if (count) writer.endEntity();
  return count;
}

/** Stream one table's records into the file; returns how many. */
async function writeRecords(
  ctx: TransferContext,
  writer: TransferWriter,
  entity: Row,
  fields: Row[],
  namedColumns: NamedColumn[],
  polyColumns: string[],
  names: Names,
  /** The pages to write: every record of the table unless given. */
  source?: (select: string[], pageSize: number) => AsyncIterable<Row[]>,
): Promise<number> {
  const table = entity.table_name as string;
  const idColumn = (entity.id_column as string) || 'id';
  const order =
    typeof entity.order_column === 'string' ? entity.order_column : '';
  const columns = [
    ...new Set([
      idColumn,
      ...fields.map((f) => f.field_name as string),
      ...(order ? [order] : []),
    ]),
  ];
  const files = fields.filter(isFileField).map((f) => f.field_name as string);
  let count = 0;
  const pageSize = files.length ? FILE_PAGE_SIZE : RECORD_PAGE_SIZE;
  for await (const page of source?.(columns, pageSize) ??
    ctx.pg.pages(table, { select: columns, key: idColumn, pageSize })) {
    if (namedColumns.length) {
      for (const row of page) {
        for (const { column, target } of namedColumns) {
          const id = row[column];
          if (id === null || id === undefined) continue;
          const { key, noun } = NAMED_REFERENCES[target];
          const name = names.get(target)?.get(id);
          if (name === undefined || name === null) {
            throw new Error(
              `${table}.${column}: ${noun} ${id} is not among the ${target} this user can read`,
            );
          }
          row[column] = { [key]: name };
        }
      }
    }
    for (const row of page) {
      for (const column of polyColumns) {
        row[column] = recordRefToFile(row[column], names);
      }
    }
    if (files.length)
      await writeWithFiles(ctx, writer, table, idColumn, files, page);
    else await writer.records(page);
    count += page.length;
    ctx.progress(`${table}: ${count} records exported`);
  }
  return count;
}

/** Whether a stored file is small enough to be fetched into memory. */
const isSmall = (value: unknown): boolean =>
  typeof (value as Row)?.size === 'number' &&
  ((value as Row).size as number) <= SMALL_FILE_BYTES;

/**
 * Write a page of rows with file fields: their bytes into `content`. The
 * small files of a group of rows are fetched FILES_IN_FLIGHT at a time and
 * the group written; a large file is streamed into its row's line.
 */
async function writeWithFiles(
  ctx: TransferContext,
  writer: TransferWriter,
  table: string,
  idColumn: string,
  files: readonly string[],
  page: Row[],
): Promise<void> {
  const smallBytes = (row: Row) =>
    files.reduce(
      (sum, c) =>
        sum +
        (!isEmptyFile(row[c]) && isSmall(row[c])
          ? ((row[c] as Row).size as number)
          : 0),
      0,
    );
  let group: Row[] = [];
  let bytes = 0;
  for (const row of page) {
    const size = smallBytes(row);
    if (group.length && bytes + size > FILE_GROUP_BYTES) {
      await writeFileGroup(ctx, writer, table, idColumn, files, group);
      group = [];
      bytes = 0;
    }
    group.push(row);
    bytes += size;
  }
  await writeFileGroup(ctx, writer, table, idColumn, files, group);
}

async function writeFileGroup(
  ctx: TransferContext,
  writer: TransferWriter,
  table: string,
  idColumn: string,
  files: readonly string[],
  rows: Row[],
): Promise<void> {
  // The small files, FILES_IN_FLIGHT at a time.
  const small = rows.flatMap((row) =>
    files
      .filter((c) => !isEmptyFile(row[c]) && isSmall(row[c]))
      .map((column) => ({ row, column })),
  );
  for (let i = 0; i < small.length; i += FILES_IN_FLIGHT) {
    await Promise.all(
      small.slice(i, i + FILES_IN_FLIGHT).map(async ({ row, column }) => {
        const file = await fetchFile(ctx.pg, table, row[idColumn], column);
        row[column] = {
          ...portableMetadata(row[column] as Row),
          size: file.size,
          sha256: file.sha256,
          content: Buffer.from(file.bytes).toString('base64'),
        };
      }),
    );
  }
  // Rows in order: a large file is streamed into its line.
  let plain: Row[] = [];
  for (const row of rows) {
    const large = files.filter((c) => !isEmptyFile(row[c]) && !isSmall(row[c]));
    if (!large.length) {
      plain.push(row);
      continue;
    }
    if (plain.length) await writer.records(plain);
    plain = [];
    await writer.recordParts(
      await streamedRow(ctx, table, row, idColumn, large),
    );
  }
  if (plain.length) await writer.records(plain);
}

/**
 * A row as parts of its line: each large file as its metadata, its content
 * streamed as base64, then its size and sha256, known once streamed.
 */
async function streamedRow(
  ctx: TransferContext,
  table: string,
  row: Row,
  idColumn: string,
  large: readonly string[],
): Promise<Array<string | AsyncIterable<string> | (() => string)>> {
  const parts: Array<string | AsyncIterable<string> | (() => string)> = [];
  const entries = Object.entries(row);
  parts.push('{');
  for (let i = 0; i < entries.length; i++) {
    const [column, value] = entries[i];
    parts.push(`${i ? ',' : ''}${JSON.stringify(column)}:`);
    if (!large.includes(column)) {
      parts.push(JSON.stringify(value));
      continue;
    }
    // Size and sha256 follow the content, once it is read.
    const {
      size: _size,
      sha256: _sha256,
      ...meta
    } = portableMetadata(value as Row);
    const file = await streamFile(ctx.pg, table, row[idColumn], column, () =>
      ctx.progress(`${table}: downloading ${row[idColumn]}`),
    );
    const head = JSON.stringify(meta).slice(0, -1);
    parts.push(`${head}${head.length > 1 ? ',' : ''}"content":"`);
    parts.push(base64Of(file.chunks));
    parts.push(
      () =>
        `","size":${file.done.size},"sha256":${JSON.stringify(file.done.sha256)}}`,
    );
  }
  parts.push('}');
  return parts;
}
