/**
 * import_entities with `check`: every problem the records of a transfer file
 * have against the catalog, in one listing, and nothing written.
 *
 * The import stops at the first record the target refuses, so a file made by
 * hand costs one run per mistake. The check reads the file and the catalog
 * only, never a record it would have written: one bad value does not hide the
 * next, and a record with a bad value is still a record the others may name.
 *
 * It knows what the catalog says: the tables and their columns, the key types,
 * which fields need a value, which values an enum takes, and which records
 * exist. It does not evaluate validation_rules, an input_type_rule or a
 * select_rule: a record those refuse still stops the import, and a re-run of
 * the import resumes after it.
 *
 * It keeps every id of the file in memory, one string per record, where the
 * import streams. That is a choice, traded against one read of the target per
 * reference: a file too large for it is imported without the check.
 */

import { type Attached, attachmentCollisions } from './attachments.js';
import {
  type Catalog,
  type Definition,
  type TableCatalog,
  loadCatalog,
} from './catalog.js';
import { isBase64, isEmptyFile } from './file-content.js';
import {
  NAMED_REFERENCES,
  type Row,
  type TransferContext,
  type TransferFile,
  isFilterField,
  isPolyReference,
  linkedBy,
  nameIn,
  namedReference,
  readNamed,
  recordRefInFile,
} from './format.js';
import { type KeySpec, keyPrefix, keyProblem, padKey } from './keys.js';

export interface CheckResult {
  check: 'passed';
  note: string;
  entities: Array<{ table_name: string; records: number }>;
}

/** The platform's is_nullable: every other column is NOT NULL. */
const NULLABLE: ReadonlySet<string> = new Set([
  'reference',
  'multi-reference',
  'date',
  'time',
  'date-time',
  'uuid',
]);
const NULLABLE_TEXT = 'a reference, date, time, date-time or uuid field';
const INTEGERS: ReadonlySet<string> = new Set([
  'integer',
  'int32',
  'int64',
  'rating',
]);
const NUMBERS: ReadonlySet<string> = new Set(['number', 'float', 'double']);
/** The JSONB formats: an empty object, array, null or "" is missing in one. */
const JSON_COLUMNS: ReadonlySet<string> = new Set([
  'json',
  'jsonlogic',
  'jsonlogic-select',
  'jsonlogic-filter',
  'jsonlogic-validation',
  'jsonlogic-computed',
  'jsonlogic-input-type',
  'jsonlogic-rollup',
  'object',
  'array',
  'file',
]);
/** Formats whose column is not TEXT and has no "missing" value to refuse. */
const NO_REQUIRED_TEST: ReadonlySet<string> = new Set([
  ...NUMBERS,
  'integer',
  'int32',
  'int64',
  'boolean',
  'uuid',
  'binary',
  'time',
  'duration',
]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Each of `formats` with `value`, as entries of an object. */
const each = (formats: string[], value: string | null) =>
  Object.fromEntries(formats.map((f) => [f, value]));

/**
 * The empty value of each field format, as a file writes it, for a field a record's state leaves empty. `null` marks a
 * format with none: a parent and `attached_to` (`reference-polymorph`) always name a record, and a binary, duration,
 * multi-reference or filter is never empty in a record. A format not listed has no empty value named. The use-semantius
 * skill's seed script holds the same table (`semantius-plugin/skills/use-semantius/references/seed-lib.ts`,
 * `EMPTY_VALUES`).
 */
const EMPTY_VALUES: Record<string, string | null> = {
  ...each(['reference', 'date', 'time', 'date-time', 'uuid'], 'null'),
  ...each(
    [
      'string',
      'text',
      'multiline',
      'markdown',
      'html',
      'code',
      'enum',
      'color',
      'icon',
      'email',
      'uri',
      'url',
      'jsonata',
      'password',
      'uri-reference',
      'iri',
      'iri-reference',
      'uri-template',
      'idn-email',
      'hostname',
      'idn-hostname',
      'ipv4',
      'ipv6',
      'regex',
      'json-pointer',
      'json-pointer-uri-fragment',
      'relative-json-pointer',
      'byte',
    ],
    '""',
  ),
  ...each(
    ['integer', 'int32', 'int64', 'number', 'float', 'double', 'rating'],
    '0',
  ),
  boolean: 'false',
  ...each(
    [
      'json',
      'object',
      'jsonlogic',
      'jsonlogic-select',
      'jsonlogic-filter',
      'jsonlogic-validation',
      'jsonlogic-computed',
      'jsonlogic-input-type',
      'jsonlogic-rollup',
      'file',
    ],
    '{}',
  ),
  array: '[]',
  ...each(
    [
      'parent',
      'reference-polymorph',
      'binary',
      'duration',
      'multi-reference',
      'filter',
    ],
    null,
  ),
};

/** The empty value of `format` (`EMPTY_VALUES`), or undefined for a format with none or not listed. */
const emptyValueOf = (format: string): string | undefined =>
  EMPTY_VALUES[format] ?? undefined;

/** A field every record writes a value in: a parent, or a required field that no input_type_rule lifts. */
const takesValue = (field: Row): boolean =>
  field.format === 'parent' ||
  (field.input_type === 'required' && emptyRule(field.input_type_rule));

/** The empty value of a field that may be empty, or undefined for one that takes a value or has no empty value. */
const emptyOf = (field: Row): string | undefined =>
  takesValue(field) ? undefined : emptyValueOf(String(field.format ?? ''));

/** `; an empty <format> field is <value>`, or nothing for a field with no empty value. */
const emptyHint = (field: Row): string => {
  const empty = emptyOf(field);
  return empty === undefined
    ? ''
    : `; an empty ${String(field.format)} field is ${empty}`;
};

const SHOWN_RECORDS = 5;
const SHOWN_VALUES = 12;

interface Problem {
  where: string;
  problem: string;
  records: string[];
  count: number;
}

/** Problems with one cause are one entry, with the records they affect. */
class Problems {
  private readonly entries = new Map<string, Problem>();

  add(where: string, problem: string, record?: string): void {
    const key = `${where}\n${problem}`;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { where, problem, records: [], count: 0 };
      this.entries.set(key, entry);
    }
    if (record === undefined) return;
    entry.count++;
    if (entry.records.length < SHOWN_RECORDS) entry.records.push(record);
  }

  get size(): number {
    return this.entries.size;
  }

  text(path: string): string {
    const lines = [...this.entries.values()].map((p, i) => {
      const more = p.count - p.records.length;
      const records = p.count
        ? ` (${p.count} record${p.count === 1 ? '' : 's'}: ${p.records.join(', ')}${more > 0 ? `, and ${more} more` : ''})`
        : '';
      return `${i + 1}. ${p.where}: ${p.problem}${records}`;
    });
    return [
      `the check found ${this.size} problem${this.size === 1 ? '' : 's'} in ${path}; nothing was written:`,
      ...lines,
      'Fix every one of them, then run the check again.',
    ].join('\n');
  }
}

/** A check that listed problems: its message is the whole listing. */
export class CheckFailed extends Error {}

const show = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

const emptyRule = (rule: unknown): boolean =>
  rule === null ||
  rule === undefined ||
  rule === '' ||
  (typeof rule === 'object' && Object.keys(rule as object).length === 0);

const enumValues = (field: Row): Array<{ value: string; label: string }> =>
  (Array.isArray(field.enum_values) ? field.enum_values : []).map((e) =>
    e && typeof e === 'object'
      ? {
          value: String((e as Row).value),
          label: String((e as Row).label ?? (e as Row).value),
        }
      : { value: String(e), label: String(e) },
  );

/** Whether the platform's required check (dd_required_test) applies to a field. */
function requiredApplies(field: Row): boolean {
  return (
    field.input_type === 'required' &&
    !field.is_pk &&
    emptyRule(field.input_type_rule) &&
    field.format !== 'parent' &&
    !NO_REQUIRED_TEST.has(String(field.format))
  );
}

/** Whether `value` is what a required field of `format` may not hold. */
function isMissing(format: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (format === 'rating') return value === 0;
  if (JSON_COLUMNS.has(format)) {
    return (
      value === '' ||
      (typeof value === 'object' && Object.keys(value as object).length === 0)
    );
  }
  return typeof value === 'string' && value.trim() === '';
}

/** Why `value` does not fit a field, or undefined. Relationships are checked apart. */
function valueProblem(field: Row, value: unknown): string | undefined {
  const format = String(field.format ?? '');
  if (value === null) {
    if (format === 'parent') {
      return 'is null; a parent field always names a record';
    }
    if (!NULLABLE.has(format)) {
      return `is null; only ${NULLABLE_TEXT} takes null${emptyHint(field)}`;
    }
    return requiredApplies(field) ? 'is required and null' : undefined;
  }
  if (requiredApplies(field) && isMissing(format, value)) {
    return 'is required and empty';
  }
  if (format === 'enum') {
    if (value === '') return undefined;
    const entries = enumValues(field);
    if (!entries.length || entries.some((e) => e.value === String(value))) {
      return undefined;
    }
    const label = entries.find(
      (e) => e.label.toLowerCase() === String(value).toLowerCase(),
    );
    const values = entries.map((e) => e.value);
    const listed =
      values.length > SHOWN_VALUES
        ? `${values.slice(0, SHOWN_VALUES).join(', ')}, …`
        : values.join(', ');
    const hint = !label
      ? ''
      : label.label === label.value
        ? `; did you mean ${JSON.stringify(label.value)}?`
        : `; write the value ${JSON.stringify(label.value)}, not the label`;
    return `${JSON.stringify(value)} is not one of its values (${listed})${hint}`;
  }
  if (format === 'file') {
    if (isEmptyFile(value)) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) {
      return 'is not a file: an object with its bytes in "content", base64';
    }
    const file = value as Row;
    if ('content' in file) {
      return isBase64(file.content)
        ? undefined
        : 'has a "content" that is not base64';
    }
    // Stored metadata keeps a file the target has; a new record gets none.
    return typeof file.sha256 === 'string'
      ? undefined
      : 'is not a file: it has no "content" with its bytes (90294)';
  }
  // A value written as "" where the field's empty value is another one gets that value named.
  const asEmpty = value === '' ? emptyHint(field) : '';
  if (format === 'boolean') {
    return typeof value === 'boolean'
      ? undefined
      : `${JSON.stringify(value)} is not true or false${asEmpty}`;
  }
  if (INTEGERS.has(format)) {
    const whole =
      (typeof value === 'number' && Number.isInteger(value)) ||
      (typeof value === 'string' && /^-?\d+$/.test(value));
    if (!whole) {
      return `${JSON.stringify(value)} is not a whole number${asEmpty}`;
    }
    if (format === 'rating' && (Number(value) < 0 || Number(value) > 5)) {
      return `${JSON.stringify(value)} is not a rating from 0 to 5`;
    }
    return undefined;
  }
  if (NUMBERS.has(format)) {
    const numeric =
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' &&
        value.trim() !== '' &&
        Number.isFinite(Number(value)));
    return numeric
      ? undefined
      : `${JSON.stringify(value)} is not a number${asEmpty}`;
  }
  if (format === 'date') {
    const ok =
      typeof value === 'string' &&
      DATE.test(value) &&
      !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
    return ok
      ? undefined
      : `${JSON.stringify(value)} is not a date such as 2026-09-15${asEmpty}`;
  }
  if (format === 'date-time') {
    const ok = typeof value === 'string' && !Number.isNaN(Date.parse(value));
    return ok
      ? undefined
      : `${JSON.stringify(value)} is not a date and time such as 2026-09-15T14:30:00Z${asEmpty}`;
  }
  if ((format === 'time' || format === 'uuid') && value === '') {
    return `"" is not a ${format}${asEmpty}`;
  }
  return undefined;
}

/** The table part of a reference_table `<table>` or `<table>:<field>`. */
const tableOf = (value: unknown): string => String(value ?? '').split(':')[0];

/** Why the platform refuses `name` for a new entity, or undefined. */
function tableNameProblem(name: string): string | undefined {
  if (name.startsWith('_')) return 'starts with "_", which is reserved (90271)';
  if (new TextEncoder().encode(name).length > 41) {
    return 'is longer than 41 bytes (90273)';
  }
  if (name.endsWith('_blobs')) {
    return 'ends in _blobs, the name of the table that holds the bytes of file fields (90292)';
  }
  if (name.endsWith('_links')) {
    return 'ends in _links, the name of the link entity of an attachable entity';
  }
  if (/^(is|has|filter)_/.test(name) || /_(label|url|get)$/.test(name)) {
    return 'is shaped like the name of a generated column: it starts with is_, has_ or filter_, or ends in _label, _url or _get (90208)';
  }
  return undefined;
}

/** Why the platform refuses a new field's name, or undefined. */
function fieldNameProblem(field: Row): string | undefined {
  const name = String(field.field_name ?? '');
  if (/_(get|set)$/.test(name)) {
    return 'ends in _get or _set, the suffixes of the columns of a multi-reference (91105)';
  }
  if (isFilterField(field) && !/^(is|has|filter)_/.test(name)) {
    return 'is a filter, whose name must start with is_, has_ or filter_ (90928)';
  }
  return undefined;
}

/** The formats a field keeps once created: the platform refuses a change into or out of them. */
const FIXED_FORMATS: ReadonlySet<string> = new Set([
  'reference',
  'parent',
  'multi-reference',
  'file',
  'filter',
]);

/**
 * What the platform refuses in the file's definitions: names it reserves, a
 * parent that clears, and a change it does not allow to a field that exists.
 * The import would stop at the first of them, on the schema step.
 */
function schemaProblems(
  problems: Problems,
  defined: ReadonlyMap<string, Definition>,
  catalog: Catalog,
): void {
  for (const [table, { fields }] of defined) {
    const onTarget = catalog.keys.get(table)?.onTarget ?? false;
    if (!onTarget) {
      const wrong = tableNameProblem(table);
      if (wrong) problems.add(table, `the table name ${wrong}`);
    }
    const stored = catalog.stored.get(table);
    for (const field of fields) {
      const name = String(field.field_name ?? '');
      const where = `${table}.${name}`;
      if (
        field.format === 'parent' &&
        field.reference_delete_mode === 'clear'
      ) {
        problems.add(
          where,
          'is a parent field with delete mode clear, which its NOT NULL column cannot take (90282)',
        );
      }
      const current = stored?.get(name);
      if (!current) {
        const wrong = fieldNameProblem(field);
        if (wrong) problems.add(where, `the field name ${wrong}`);
        continue;
      }
      const format = String(field.format ?? current.format);
      const was = String(current.format ?? '');
      if (
        format !== was &&
        (FIXED_FORMATS.has(format) || FIXED_FORMATS.has(was))
      ) {
        problems.add(
          where,
          `is a ${was} field on the target, and the file makes it a ${format} field; that format is fixed once created (90289, 90290, 90925, 91104): delete the field and create it anew`,
        );
        continue;
      }
      if (field.reference_table === undefined) continue;
      const wanted = String(field.reference_table);
      const has = String(current.reference_table ?? '');
      const fixed =
        format === 'multi-reference'
          ? wanted !== has && !has.startsWith(`${wanted}:`)
          : (format === 'reference' || format === 'parent') &&
            tableOf(wanted) !== tableOf(has);
      if (fixed) {
        problems.add(
          where,
          `reads ${has} on the target, and the file says ${wanted}; ${format === 'multi-reference' ? 'its junction' : 'the table it points at'} is fixed once created (90289): delete the field and create it anew`,
        );
      }
    }
  }
}

/** A relationship value that the file's own records did not answer. */
interface Lookup {
  /** Where it is named: "table.column". */
  where: string;
  record: string;
  /** The value as the file writes it, a sample id in its short form. */
  written: string;
}

/** A table of the file with its place in it. */
interface Entry {
  info: TableCatalog;
  index: number;
}

/**
 * Check the records of `file` against the catalog of the target (and, for a
 * table the file defines itself, against that definition). Throws CheckFailed
 * with the listing when there is a problem; writes nothing either way.
 */
export async function checkTransfer(
  ctx: TransferContext,
  file: TransferFile,
): Promise<CheckResult> {
  const { pg } = ctx;
  const problems = new Problems();
  const listed = file.doc.entities
    .map((e, index) => ({ table: e.entity.table_name, index }))
    .filter((e) => file.recordCount(e.index) > 0);
  // The links of an attachable entity are checked apart: their entity is the
  // platform's, made with the attachable one, which may be new.
  const linkEntries = listed.filter((e) => linkedBy(e.table));
  const recordEntries = listed.filter((e) => !linkedBy(e.table));
  const withRecords = new Set(recordEntries.map((e) => e.table));
  const defined = new Map<string, Definition>();
  for (const { entity } of file.doc.entities) {
    if (Array.isArray(entity.fields)) {
      defined.set(entity.table_name, {
        entity,
        fields: entity.fields as Row[],
      });
    }
  }
  // Which tables each attachable entity may attach to: the file's pairs and
  // the target's.
  const filePairs = file.doc.entity_attachables ?? [];
  const attachableTables = [
    ...new Set([
      ...withRecords,
      ...linkEntries.map((e) => linkedBy(e.table) as string),
      ...filePairs.map((p) => p.attachable),
    ]),
  ];
  const targetsOf = new Map<string, Set<string>>();
  for (const p of [
    ...filePairs,
    ...(await pg.readIn('entity_attachables', 'attachable', attachableTables, {
      key: 'id',
      unique: false,
    })),
  ]) {
    const set = targetsOf.get(String(p.attachable)) ?? new Set<string>();
    set.add(String(p.target));
    targetsOf.set(String(p.attachable), set);
  }
  const catalog = await loadCatalog(pg, [...withRecords], defined, [
    ...attachableTables,
    ...filePairs.map((p) => p.target),
    ...[...targetsOf.values()].flatMap((t) => [...t]),
  ]);
  schemaProblems(problems, defined, catalog);
  for (const p of filePairs) {
    for (const side of [p.target, p.attachable]) {
      if (!defined.has(side) && !catalog.keys.get(side)?.onTarget) {
        problems.add(
          'entity_attachables',
          `${p.target} / ${p.attachable}: ${side} is not on the target, and the file does not define it`,
        );
      }
    }
  }
  const entries: Entry[] = [];
  for (const { table, index } of recordEntries) {
    const info = catalog.tables.get(table);
    if (info) entries.push({ info, index });
    else {
      problems.add(
        table,
        'the table is not on the target, and the file does not define it',
      );
    }
  }

  const padFor = (table: string, value: unknown): unknown => {
    const key = catalog.keys.get(table);
    return key ? padKey(key.kind, value) : value;
  };

  /**
   * The subtype a record listed under a base belongs to, when the file
   * carries that subtype's records: the import writes it there, so the base's
   * entry neither checks nor counts it.
   */
  const subtypeOf = (info: TableCatalog, id: unknown): string | undefined => {
    if (!info.subtypes.size) return undefined;
    const prefix = keyPrefix(info.key.kind, id);
    return prefix === undefined || prefix === info.key.prefix
      ? undefined
      : info.subtypes.get(prefix);
  };

  // ---- pass 1: the ids of every table, so pass 2 can look any record up
  const ids = new Map<string, Set<string>>();
  for (const { info, index } of entries) {
    const seen = new Set<string>();
    ids.set(info.table, seen);
    const where = `${info.table}.${info.idColumn}`;
    let position = 0;
    for await (const { row } of file.records(index)) {
      position++;
      const raw = row[info.idColumn];
      if (raw === null || raw === undefined) {
        problems.add(where, 'the record has no id', `record ${position}`);
        continue;
      }
      const id = padFor(info.table, raw);
      const wrong = keyProblem(info.key, id, false);
      if (wrong) {
        problems.add(where, wrong, show(raw));
        continue;
      }
      const subtype = subtypeOf(info, id);
      if (subtype) {
        if (!withRecords.has(subtype)) {
          problems.add(
            where,
            `is a record of ${subtype}, and the file carries no records of ${subtype}; a record is written at its own table`,
            show(raw),
          );
        }
        continue;
      }
      // A has_a key names its base record, under the base's prefix.
      const own = info.idType !== 'has_a' && keyProblem(info.key, id, true);
      if (own) {
        problems.add(where, `${own} of ${info.table}`, show(raw));
        continue;
      }
      if (seen.has(String(id))) {
        problems.add(where, 'is the id of more than one record', show(raw));
        continue;
      }
      seen.add(String(id));
    }
  }
  /** Whether the file carries `id` as a record of `table`, or of a subtype of it. */
  const inFile = (table: string, id: unknown): boolean =>
    entries.some(
      ({ info }) =>
        (info.table === table ||
          (info.idType === 'is_a' && info.chain.includes(table))) &&
        ids.get(info.table)?.has(String(id)),
    );

  // ---- pass 2: columns and values
  /** Per pointed-at table, the values the file did not answer. */
  const lookups = new Map<string, Map<string, Lookup[]>>();
  const lookUp = (table: string, id: unknown, at: Lookup): void => {
    let values = lookups.get(table);
    if (!values) {
      values = new Map();
      lookups.set(table, values);
    }
    const list = values.get(String(id)) ?? [];
    list.push(at);
    values.set(String(id), list);
  };
  /** Per table of NAMED_REFERENCES, the names the records give. */
  const named = new Map<string, Map<string, Lookup[]>>();
  const lookUpName = (table: string, name: string, at: Lookup): void => {
    let names = named.get(table);
    if (!names) {
      names = new Map();
      named.set(table, names);
    }
    const list = names.get(name) ?? [];
    list.push(at);
    names.set(name, list);
  };

  /**
   * A record reference `<table>:<key>` of attachable entity `attachable`:
   * its form, whether the entity may attach to that table (91019), and
   * whether the record exists, in the file or on the target (91018).
   */
  const recordRef = (
    attachable: string,
    where: string,
    record: string,
    value: unknown,
    empty: boolean,
  ): void => {
    if (value === '' && empty) return;
    let ref: ReturnType<typeof recordRefInFile>;
    try {
      ref = recordRefInFile(value);
    } catch (error) {
      problems.add(where, (error as Error).message, record);
      return;
    }
    if (!ref) {
      problems.add(
        where,
        `${JSON.stringify(value)} is not a record reference <table>:<key>${empty ? ' nor "" (attached to nothing)' : ''}`,
        record,
      );
      return;
    }
    const key = catalog.keys.get(ref.table);
    const targets = targetsOf.get(attachable);
    if (!targets?.has(ref.table) && key?.idType !== 'is_a') {
      problems.add(
        where,
        `names a record of ${ref.table}, which has not switched ${attachable} on in entity_attachables (91019)`,
        record,
      );
      return;
    }
    if ('name' in ref) {
      lookUpName(ref.table, ref.name, { where, record, written: ref.name });
      return;
    }
    if (!key) {
      problems.add(
        where,
        `names ${ref.table}, which is not an entity of the target`,
        record,
      );
      return;
    }
    const id = padFor(ref.table, ref.key);
    const wrong = keyProblem(key, id, false);
    if (wrong) {
      problems.add(
        where,
        `${ref.key} ${wrong}, the key of ${ref.table}`,
        record,
      );
    } else if (!inFile(ref.table, id)) {
      lookUp(ref.table, id, { where, record, written: String(value) });
    }
  };

  /** Per attachable table keyed by a counter: its records and where they attach. */
  const attached = new Map<
    string,
    Array<{ id: unknown; value: unknown; record: string }>
  >();
  const counted = (info: TableCatalog): boolean =>
    info.key.kind === 'number' || info.key.kind === 'typenumber';

  for (const { info, index } of entries) {
    // An extension writes its own fields; its base's belong to the base record.
    const written = (column: string): boolean =>
      !info.skip.has(column) &&
      (info.idType !== 'has_a' || info.own.has(column));
    let columns: string[] | undefined;
    let position = 0;
    for await (const { row } of file.records(index)) {
      position++;
      const rawId = row[info.idColumn];
      const record =
        rawId === null || rawId === undefined
          ? `record ${position}`
          : show(rawId);
      if (subtypeOf(info, padFor(info.table, rawId))) continue;

      if (!columns) {
        columns = Object.keys(row);
        if (!columns.includes(info.idColumn)) {
          problems.add(
            info.table,
            `the records carry no ${info.idColumn}, the id column`,
          );
        }
        for (const c of columns) {
          if (c !== info.idColumn && !info.fields.has(c)) {
            problems.add(
              `${info.table}.${c}`,
              `${info.table} has no such column`,
            );
          }
        }
        const sent = new Set(columns);
        for (const [name, field] of info.fields) {
          if (sent.has(name) || name === info.idColumn || !written(name)) {
            continue;
          }
          if (field.format === 'parent') {
            problems.add(
              `${info.table}.${name}`,
              'is a parent field and the records do not carry it',
            );
          } else if (
            requiredApplies(field) &&
            String(field.default_value ?? '') === ''
          ) {
            problems.add(
              `${info.table}.${name}`,
              'is required, has no default, and the records do not carry it',
            );
          }
        }
      }
      for (const c of Object.keys(row)) {
        if (!columns.includes(c)) {
          problems.add(
            `${info.table}.${c}`,
            info.fields.has(c)
              ? 'is not a column of the first record, so the import would not write it; every record carries the same columns: add it to the records that lack it, never take it out of the records that carry it'
              : `${info.table} has no such column: take it out of the records that carry it`,
            record,
          );
        }
      }

      // An extension attaches to the base record its id names.
      if (
        info.idType === 'has_a' &&
        info.base &&
        !keyProblem(info.key, padKey(info.key.kind, rawId), false)
      ) {
        const id = padKey(info.key.kind, rawId);
        if (!inFile(info.base, id)) {
          lookUp(info.base, id, {
            where: `${info.table}.${info.idColumn}`,
            record,
            written: show(rawId),
          });
        }
      }

      for (const c of columns) {
        if (c === info.idColumn || !written(c)) continue;
        const field = info.fields.get(c);
        if (!field) continue;
        const where = `${info.table}.${c}`;
        if (!(c in row)) {
          const empty = emptyOf(field);
          problems.add(
            where,
            `is missing from the record; every record carries the same columns: write its value on the records that leave it out${empty === undefined ? '' : ` (${empty} where the record's state leaves it empty)`}, never take the column out of the other records`,
            record,
          );
          continue;
        }
        const value = row[c];
        if (isPolyReference(field)) {
          recordRef(info.table, where, record, value, true);
          if (c === 'attached_to' && counted(info)) {
            const list = attached.get(info.table) ?? [];
            list.push({ id: padFor(info.table, rawId), value, record });
            attached.set(info.table, list);
          }
          continue;
        }
        const relationship =
          field.format === 'reference' || field.format === 'parent';
        if (!relationship || value === null) {
          const wrong = valueProblem(field, value);
          if (wrong) problems.add(where, wrong, record);
          continue;
        }
        const target = String(field.reference_table ?? '');
        const reference = namedReference(target);
        if (reference) {
          const name = nameIn(reference, value);
          if (name === undefined) {
            problems.add(
              where,
              `${JSON.stringify(value)} is not {"${reference.key}": …}, which a reference to a ${reference.noun} takes`,
              record,
            );
          } else {
            lookUpName(target, name, { where, record, written: name });
          }
          continue;
        }
        const key = catalog.keys.get(target);
        if (!key) {
          problems.add(
            where,
            `points at ${target}, which is not an entity of the target`,
          );
          continue;
        }
        const id = padFor(target, value);
        const wrong = keyProblem(key, id, false);
        if (wrong) {
          problems.add(
            where,
            `${JSON.stringify(value)} ${wrong}, the key of ${target}`,
            record,
          );
          continue;
        }
        if (!inFile(target, id)) {
          lookUp(target, id, { where, record, written: show(value) });
        }
      }
    }
  }

  // ---- the links of attachable entities: {<entity>_id, attached_to}
  for (const { table, index } of linkEntries) {
    const attachable = linkedBy(table) as string;
    const column = `${attachable}_id`;
    let position = 0;
    for await (const { row } of file.records(index)) {
      position++;
      const record = `link ${position}`;
      const id = padFor(attachable, row[column]);
      if (id === null || id === undefined) {
        problems.add(`${table}.${column}`, 'the link names no record', record);
      } else if (!inFile(attachable, id)) {
        lookUp(attachable, id, {
          where: `${table}.${column}`,
          record,
          written: show(row[column]),
        });
      }
      recordRef(
        attachable,
        `${table}.attached_to`,
        record,
        row.attached_to,
        false,
      );
    }
  }

  // ---- what the file did not answer: one read of the target per table
  for (const [table, values] of lookups) {
    const key = catalog.keys.get(table) as KeySpec | undefined;
    const found = new Set<string>();
    if (key?.onTarget) {
      for (const row of await pg.readIn(
        table,
        key.idColumn,
        [...values.keys()],
        { select: [key.idColumn], key: key.idColumn, schemaWait: true },
      )) {
        found.add(String(row[key.idColumn]));
      }
    }
    for (const [id, named] of values) {
      if (found.has(id)) continue;
      for (const at of named) {
        problems.add(
          at.where,
          `names ${at.written}, which is no record of ${table} in the file or on the target`,
          at.record,
        );
      }
    }
  }
  for (const [table, names] of named) {
    const { key, noun } = NAMED_REFERENCES[table];
    const known = new Set(
      (await readNamed(pg, table))
        .filter((r) => typeof r[key] === 'string')
        .map((r) => r[key] as string),
    );
    for (const [name, at] of names) {
      if (known.has(name)) continue;
      for (const { where, record } of at) {
        problems.add(
          where,
          `no ${noun} with ${key} ${JSON.stringify(name)} on the target`,
          record,
        );
      }
    }
  }

  // ---- attached records whose key the target holds attached elsewhere
  const idsByName = new Map<string, Map<string, unknown>>();
  for (const [table, list] of attached) {
    const info = catalog.tables.get(table) as TableCatalog;
    if (!info.onTarget) continue;
    const records: Attached[] = [];
    for (const { id, value } of list) {
      let ref: ReturnType<typeof recordRefInFile>;
      try {
        ref = recordRefInFile(value);
      } catch {
        continue; // reported above
      }
      let attachedTo = '';
      if (ref && 'name' in ref) {
        let ids = idsByName.get(ref.table);
        if (!ids) {
          const { key } = NAMED_REFERENCES[ref.table];
          ids = new Map(
            (await readNamed(pg, ref.table)).map((r) => [String(r[key]), r.id]),
          );
          idsByName.set(ref.table, ids);
        }
        attachedTo = `${ref.table}:${ids.get(ref.name)}`;
      } else if (ref) {
        attachedTo = `${ref.table}:${padFor(ref.table, ref.key)}`;
      }
      records.push({
        id,
        attachedTo,
        written: typeof value === 'string' ? value : JSON.stringify(value),
      });
    }
    for (const message of await attachmentCollisions(
      pg,
      table,
      info.idColumn,
      records,
    )) {
      problems.add(
        `${table}.${info.idColumn}`,
        `${message}; an import would overwrite it`,
      );
    }
  }

  if (problems.size) throw new CheckFailed(problems.text(file.path));
  return {
    check: 'passed',
    note: 'Nothing was written. Run the import without "check" to write the records.',
    entities: listed.map((e) => ({
      table_name: e.table,
      records: file.recordCount(e.index),
    })),
  };
}
