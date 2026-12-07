/**
 * The bytes of file fields (format `file`).
 *
 * A file field holds metadata in its row; the platform keeps the bytes in
 * the table's `<t>_blobs` and hands them out through the RPC get_file_content
 * (raw bytes, any Accept, the sha256 as ETag). A client writes a file as the
 * metadata with the bytes, base64, in `content`; sending back the stored
 * metadata keeps the stored bytes; {}, [], null and "" mean no file. These
 * rules are the platform's trigger common.file_blobs (0160_dd_functions.sql).
 */

import type { Row } from './format.js';
import type { PostgrestClient } from './postgrest.js';

/** Keys the platform sets on a stored file value, whatever was sent. */
export const FILE_STORED_KEYS = ['size', 'sha256', 'entity', 'id', 'field'];
/** Keys that name where the bytes live: another record names other ones. */
const FILE_PLACE_KEYS = ['entity', 'id', 'field'];

/** Whether a file field's value means "no file". */
export function isEmptyFile(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (typeof value === 'object' && Object.keys(value as object).length === 0)
  );
}

/** The RPC path that answers a file's bytes. */
export function fileContentPath(
  entity: string,
  id: unknown,
  field: string,
): string {
  const q = (v: unknown) => encodeURIComponent(String(v));
  return `/rpc/get_file_content?entity=${q(entity)}&id=${q(id)}&field=${q(field)}`;
}

/** The sha256 an ETag names, unquoted; undefined without one. */
export function etagOf(response: Response): string | undefined {
  const tag = response.headers.get('etag');
  return tag ? tag.replace(/^W\//, '').replace(/^"|"$/g, '') : undefined;
}

/** A file's bytes, their size and sha256, read whole. */
export interface FileBytes {
  bytes: Uint8Array;
  size: number;
  sha256: string;
  response: Response;
}

/**
 * GET a file's bytes into memory and check them against the ETag (a
 * truncated answer fails). For small files: see streamFile for large ones.
 */
export async function fetchFile(
  pg: PostgrestClient,
  entity: string,
  id: unknown,
  field: string,
): Promise<FileBytes> {
  const response = await pg.raw(fileContentPath(entity, id, field));
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  checkEtag(response, sha256, `${entity} ${id} ${field}`);
  return { bytes, size: bytes.length, sha256, response };
}

function checkEtag(response: Response, sha256: string, what: string): void {
  const etag = etagOf(response);
  if (etag && etag !== sha256) {
    throw new Error(
      `the file of ${what} arrived with sha256 ${sha256}, not the ${etag} the host named: the download was cut short or changed`,
    );
  }
}

/** A file streamed: its chunks, then its size and sha256 once they are read. */
export interface FileStream {
  chunks: AsyncIterable<Uint8Array>;
  /** Set when every chunk has been read and checked against the ETag. */
  done: { size: number; sha256: string };
  response: Response;
}

/**
 * GET a file's bytes as a stream. The size and sha256 are known, and checked
 * against the ETag, once the last chunk is read: reading past a mismatch
 * throws, so a caller writing the chunks out must discard what it wrote.
 */
export async function streamFile(
  pg: PostgrestClient,
  entity: string,
  id: unknown,
  field: string,
  onChunk?: () => void,
): Promise<FileStream> {
  const response = await pg.raw(fileContentPath(entity, id, field));
  const done = { size: 0, sha256: '' };
  const body = response.body;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    const hasher = new Bun.CryptoHasher('sha256');
    if (body) {
      for await (const chunk of body) {
        hasher.update(chunk);
        done.size += chunk.length;
        onChunk?.();
        yield chunk;
      }
    }
    done.sha256 = hasher.digest('hex');
    checkEtag(response, done.sha256, `${entity} ${id} ${field}`);
  }
  return { chunks: chunks(), done, response };
}

/** Base64 of a byte stream, in pieces cut at multiples of 3 bytes. */
export async function* base64Of(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<string> {
  let carry: Uint8Array = new Uint8Array(0);
  for await (const chunk of chunks) {
    const all = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const cut = all.length - (all.length % 3);
    if (cut)
      yield Buffer.from(all.buffer, all.byteOffset, cut).toString('base64');
    carry = all.slice(cut);
  }
  if (carry.length) yield Buffer.from(carry).toString('base64');
}

/** A stored file's metadata as a file carries it: without where it lived. */
export function portableMetadata(stored: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(stored)) {
    if (!FILE_PLACE_KEYS.includes(key) && key !== 'content') out[key] = value;
  }
  return out;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Whether `content` is base64, as the platform decodes it (22023 otherwise). */
export function isBase64(content: unknown): content is string {
  return (
    typeof content === 'string' &&
    content.length % 4 === 0 &&
    BASE64.test(content)
  );
}

/** The sha256 of a file value: its own, or its content's. */
function sha256Of(value: Row): string | undefined {
  if (typeof value.sha256 === 'string') return value.sha256;
  if (!isBase64(value.content)) return undefined;
  return new Bun.CryptoHasher('sha256')
    .update(Buffer.from(value.content, 'base64'))
    .digest('hex');
}

/**
 * Whether the file the target stores is the one the file value names: the
 * same bytes and the same metadata of its own. The platform keeps a stored
 * file only when it is sent back exactly (entity, id and field aside), so a
 * changed file_name must send its content again.
 */
export function sameFile(wanted: unknown, stored: unknown): boolean {
  if (isEmptyFile(wanted) || isEmptyFile(stored)) {
    return isEmptyFile(wanted) && isEmptyFile(stored);
  }
  if (typeof wanted !== 'object' || typeof stored !== 'object') return false;
  const a = wanted as Row;
  const b = stored as Row;
  if (sha256Of(a) !== b.sha256) return false;
  const own = (v: Row) => {
    const out: Row = {};
    for (const [key, value] of Object.entries(v)) {
      if (!FILE_STORED_KEYS.includes(key) && key !== 'content')
        out[key] = value;
    }
    return out;
  };
  return Bun.deepEquals(own(a), own(b));
}
