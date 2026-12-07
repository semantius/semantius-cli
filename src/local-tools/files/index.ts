/**
 * The file tools of the utils server: upload_file, download_file and
 * list_attachments. They move files between the local disk and the file
 * fields of records, which the crud server's postgrestRequest cannot do: it
 * reads get_file_content as text, and takes a file only as base64 in a JSON
 * argument.
 *
 * A record is named as the platform names it, `<table>:<key>`, and the
 * platform's record_ref_canonical spells it: the key as its type prints it,
 * under the table of the record's most specific entity.
 */

import { existsSync, rmSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { type TableCatalog, loadCatalog } from '../transfer/catalog.js';
import { isEmptyFile, streamFile } from '../transfer/file-content.js';
import {
  type Row,
  type TransferContext,
  isFileField,
  linksOf,
  replaceFile,
  splitRecordRef,
} from '../transfer/format.js';
import { eq } from '../transfer/postgrest.js';

// ------------------------------------------------------------- records

/** The canonical `<table>:<key>` of a record reference, split. */
export async function canonicalRef(
  ctx: TransferContext,
  ref: string,
): Promise<{ table: string; key: string; ref: string }> {
  const canonical = await ctx.pg.rpc('record_ref_canonical', { p_ref: ref });
  const split = splitRecordRef(canonical);
  if (typeof canonical !== 'string' || !split) {
    throw new Error(
      `${ref} is not a record reference <table>:<key>: the table is no entity, or the key is no value of its key type`,
    );
  }
  return { ...split, ref: canonical };
}

/** A table's catalog entry, or an error naming it. */
async function catalogOf(
  ctx: TransferContext,
  table: string,
): Promise<TableCatalog> {
  const info = (await loadCatalog(ctx.pg, [table])).tables.get(table);
  if (!info) throw new Error(`${table} is not an entity of this host`);
  return info;
}

/** The file fields of a table, by name. */
const fileFieldsOf = (info: TableCatalog): string[] =>
  [...info.fields.values()]
    .filter(isFileField)
    .map((f) => f.field_name as string);

/** The attachable entities switched on for a table or one of its bases. */
async function attachablesOf(
  ctx: TransferContext,
  info: TableCatalog,
): Promise<string[]> {
  const rows = await ctx.pg.readIn('entity_attachables', 'target', info.chain, {
    key: 'id',
    unique: false,
  });
  return [...new Set(rows.map((r) => r.attachable as string))].sort();
}

/** The keys of attachable `attachable`'s records attached or linked to `ref`. */
async function attachedKeys(
  ctx: TransferContext,
  attachable: string,
  ref: string,
): Promise<Map<string, boolean>> {
  const column = `${attachable}_id`;
  const out = new Map<string, boolean>();
  for (const row of await ctx.pg.readAll(linksOf(attachable), {
    select: ['id', column, 'is_parent'],
    filters: [eq('attached_to', ref)],
    key: 'id',
  })) {
    out.set(String(row[column]), row.is_parent === true);
  }
  return out;
}

// ------------------------------------------------------------- names

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME_BYTES = 200;

/**
 * A name any OS takes for a file: the last path segment, without control
 * characters or the characters Windows refuses, without trailing dots and
 * spaces, a Windows device name prefixed, at most MAX_NAME_BYTES of UTF-8
 * (the extension kept). The same on every OS, so a folder written on one
 * copies to another.
 */
export function safeFileName(name: string, fallback: string): string {
  let base = name.split(/[\\/]/).pop() ?? '';
  base = [...base]
    .map((c) => (c.charCodeAt(0) < 32 || '<>:"|?*'.includes(c) ? '_' : c))
    .join('')
    .replace(/[. ]+$/, '');
  if (WINDOWS_DEVICE.test(base)) base = `_${base}`;
  const encoder = new TextEncoder();
  if (encoder.encode(base).length > MAX_NAME_BYTES) {
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 && base.length - dot <= 16 ? base.slice(dot) : '';
    let stem = base.slice(0, base.length - ext.length);
    while (encoder.encode(stem + ext).length > MAX_NAME_BYTES) {
      stem = stem.slice(0, -1);
    }
    base = stem + ext;
  }
  return base || fallback;
}

/** `name`, or `name (2).ext` …: unique in `taken` (case ignored) and on disk. */
function uniqueName(dir: string, name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    if (
      !taken.has(candidate.toLowerCase()) &&
      !existsSync(join(dir, candidate))
    ) {
      taken.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

/** The file name a Content-Disposition header gives, or undefined. */
export function dispositionName(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // A malformed escape: try the plain parameter.
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/i.exec(header)?.[1].trim();
}

// ------------------------------------------------------------- upload

export interface UploadArgs {
  path: string;
  record: string;
  field?: string;
  attachable?: string;
  file_name?: string;
  content_type?: string;
  name?: string;
}

/**
 * upload_file: a local file into a record's file field, or into a new record
 * of an attachable entity (files by default) attached to the record. The
 * stored sha256 and size are checked against the local file's.
 */
export async function uploadFile(
  ctx: TransferContext,
  args: UploadArgs,
): Promise<Row> {
  const path = resolve(args.path);
  const info = await stat(path).catch(() => undefined);
  if (!info) throw new Error(`no such file: ${path}`);
  if (!info.isFile()) throw new Error(`${path} is not a file`);
  const file = Bun.file(path);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  const fileName = args.file_name || basename(path);
  const value = {
    file_name: fileName,
    content_type: args.content_type || file.type || 'application/octet-stream',
    content: Buffer.from(bytes).toString('base64'),
  };
  const ref = await canonicalRef(ctx, args.record);
  ctx.progress(`uploading ${fileName} (${bytes.length} bytes)`);

  let table: string;
  let key: unknown;
  let field: string;
  let stored: Row | undefined;
  if (args.field) {
    const target = await catalogOf(ctx, ref.table);
    if (target.fields.get(args.field)?.format !== 'file') {
      throw new Error(
        `${ref.table}.${args.field} is not a file field; ${ref.table} has ${fileFieldsOf(target).join(', ') || 'none'}`,
      );
    }
    table = ref.table;
    field = args.field;
    const rows = await ctx.pg.request(
      'PATCH',
      `/${table}?${eq(target.idColumn, ref.key)}&select=${encodeURIComponent(`${target.idColumn},${field}`)}`,
      { body: { [field]: value }, prefer: 'return=representation' },
    );
    const row = Array.isArray(rows) ? (rows[0] as Row | undefined) : undefined;
    if (!row) {
      throw new Error(`${ref.ref}: no such record that this user may change`);
    }
    key = row[target.idColumn];
    stored = row[field] as Row;
  } else {
    table = args.attachable || 'files';
    const target = await catalogOf(ctx, table);
    if (target.entity.attachable !== true) {
      throw new Error(`${table} is not an attachable entity`);
    }
    const fields = fileFieldsOf(target);
    if (fields.length !== 1) {
      throw new Error(
        `${table} has ${fields.length ? `the file fields ${fields.join(', ')}` : 'no file field'}: name the field to write`,
      );
    }
    field = fields[0];
    const body: Row = { attached_to: ref.ref, [field]: value };
    const label = target.entity.label_column;
    if (typeof label === 'string' && label && target.fields.has(label)) {
      body[label] = args.name || fileName;
    }
    const rows = await ctx.pg.request(
      'POST',
      `/${table}?select=${encodeURIComponent(`${target.idColumn},${field}`)}`,
      { body, prefer: 'return=representation', retry: 'insert' },
    );
    const row = Array.isArray(rows) ? (rows[0] as Row) : (rows as Row);
    key = row[target.idColumn];
    stored = row[field] as Row;
  }

  if (stored?.sha256 !== sha256 || stored?.size !== bytes.length) {
    throw new Error(
      `${table}:${key} stored ${stored?.size} bytes with sha256 ${stored?.sha256}, not the ${bytes.length} bytes with sha256 ${sha256} sent`,
    );
  }
  return {
    record: `${table}:${key}`,
    field,
    file_name: fileName,
    content_type: value.content_type,
    size: bytes.length,
    sha256,
  };
}

// ------------------------------------------------------------- download

export interface DownloadArgs {
  record: string;
  field?: string;
  attachable?: string;
  path: string;
  overwrite?: boolean;
}

/** Whether `path` names a folder: one that exists, or one written with a trailing separator. */
async function isFolder(path: string): Promise<boolean> {
  if (/[\\/]$/.test(path)) return true;
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false;
}

/**
 * Stream one file to `dest` (a file) or into `folder` under the name the
 * host gives it: written to `<dest>.part` and renamed once complete and
 * checked against the ETag, so no partial file is ever left at the path.
 */
async function downloadOne(
  ctx: TransferContext,
  table: string,
  key: unknown,
  field: string,
  target: { dest: string } | { folder: string; taken: Set<string> },
  overwrite: boolean,
): Promise<Row> {
  const file = await streamFile(ctx.pg, table, key, field, () =>
    ctx.progress(`downloading ${table}:${key}`),
  );
  const fallback = `${key}-${field}`;
  const given = dispositionName(
    file.response.headers.get('content-disposition'),
  );
  const dest =
    'dest' in target
      ? target.dest
      : join(
          target.folder,
          uniqueName(
            target.folder,
            safeFileName(given ?? fallback, fallback),
            target.taken,
          ),
        );
  if (!overwrite && existsSync(dest)) {
    await file.response.body?.cancel();
    throw new Error(`${dest} exists; set overwrite to replace it`);
  }
  const part = `${dest}.part`;
  const removePart = () => rmSync(part, { force: true });
  process.on('exit', removePart);
  try {
    const sink = Bun.file(part).writer();
    try {
      for await (const chunk of file.chunks) {
        sink.write(chunk);
        await sink.flush();
      }
    } finally {
      await sink.end();
    }
    await replaceFile(part, dest);
  } catch (error) {
    removePart();
    throw error;
  } finally {
    process.off('exit', removePart);
  }
  return {
    path: dest,
    record: `${table}:${key}`,
    field,
    file_name: given,
    size: file.done.size,
    sha256: file.done.sha256,
  };
}

/**
 * download_file: a record's file field to a local path, or every file of an
 * attachable entity (files by default) attached to the record into a folder.
 */
export async function downloadFile(
  ctx: TransferContext,
  args: DownloadArgs,
): Promise<Row[]> {
  const ref = await canonicalRef(ctx, args.record);
  const path = resolve(args.path);
  const overwrite = !!args.overwrite;
  if (args.field) {
    if (await isFolder(args.path)) {
      await mkdir(path, { recursive: true });
      return [
        await downloadOne(
          ctx,
          ref.table,
          ref.key,
          args.field,
          { folder: path, taken: new Set() },
          overwrite,
        ),
      ];
    }
    return [
      await downloadOne(
        ctx,
        ref.table,
        ref.key,
        args.field,
        { dest: path },
        overwrite,
      ),
    ];
  }

  const table = args.attachable || 'files';
  const target = await catalogOf(ctx, table);
  const fields = fileFieldsOf(target);
  if (fields.length !== 1) {
    throw new Error(
      `${table} has ${fields.length ? `the file fields ${fields.join(', ')}` : 'no file field'}: name the field to read`,
    );
  }
  const keys = [...(await attachedKeys(ctx, table, ref.ref)).keys()];
  await mkdir(path, { recursive: true });
  const taken = new Set<string>();
  const out: Row[] = [];
  for await (const page of ctx.pg.pagesIn(table, target.idColumn, keys, {
    select: [target.idColumn, fields[0]],
    key: target.idColumn,
  })) {
    for (const row of page) {
      if (isEmptyFile(row[fields[0]])) continue;
      out.push(
        await downloadOne(
          ctx,
          table,
          row[target.idColumn],
          fields[0],
          { folder: path, taken },
          overwrite,
        ),
      );
    }
  }
  return out;
}

// ------------------------------------------------------------- list

export interface ListArgs {
  record: string;
  attachables?: string;
}

/** list_attachments: everything attached or linked to a record, by entity. */
export async function listAttachments(
  ctx: TransferContext,
  args: ListArgs,
): Promise<Row> {
  const ref = await canonicalRef(ctx, args.record);
  const info = await catalogOf(ctx, ref.table);
  const wanted = args.attachables
    ?.split(',')
    .map((a) => a.trim())
    .filter(Boolean);
  const attachables = (await attachablesOf(ctx, info)).filter(
    (a) => !wanted?.length || wanted.includes(a),
  );
  const attachments: Row[] = [];
  for (const attachable of attachables) {
    const keys = await attachedKeys(ctx, attachable, ref.ref);
    if (!keys.size) continue;
    const entity = await catalogOf(ctx, attachable);
    const records = (
      await ctx.pg.readIn(attachable, entity.idColumn, [...keys.keys()], {
        key: entity.idColumn,
      })
    ).map((row) => ({
      ...row,
      is_parent: keys.get(String(row[entity.idColumn])) ?? false,
    }));
    attachments.push({ entity: attachable, records });
  }
  return { record: ref.ref, attachables, attachments };
}
