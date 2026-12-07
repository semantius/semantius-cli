/**
 * include_attachments: the records of attachable entities (tasks, files,
 * comments, and the model's own attachable entities) attached to the records
 * an export carries, and their attachments in turn.
 *
 * The link entity `<A>_links` of attachable entity A is the index: the
 * platform writes a parent link (is_parent) for every record attached on
 * insert, and a client adds the other links there. One scan per attachable
 * entity and exported table, `attached_to=like.<table>:*` (the prefix the
 * platform's own lookups use, served by its text_pattern_ops index), finds
 * every record attached to that table. A record is taken when its parent is
 * an exported record (the owner's choice): its access follows that parent
 * after the import, where a record without one belongs to whoever created it,
 * which an import cannot keep. Records only linked to an exported record are
 * left out and counted. Links of a taken record to exported records travel
 * as link rows.
 *
 * A record reference names the record's most specific entity, so the
 * subtypes of an exported table are scanned too.
 */

import { type Row, linksOf } from './format.js';
import { type PostgrestClient, likePrefix } from './postgrest.js';

/** A large page: a LIKE scan paged by id reads every match again per page. */
const SCAN_PAGE_SIZE = 10_000;

export interface Attachments {
  /** Attachable entity → its keys taken, by their string; in discovery order. */
  keys: Map<string, Map<string, unknown>>;
  /** Attachable entity → its links ({<A>_id, attached_to}) to carried records. */
  links: Map<string, Row[]>;
  /** The entity_attachables pairs the attachments rely on. */
  pairs: Array<{ target: string; attachable: string }>;
  /** Records only linked to a carried record, with no parent among them. */
  skipped: number;
}

const isA = (e: Row): boolean => e.id_type === 'is_a';

/**
 * The attachments of the records of `exported` (entity rows of the tables
 * exported with all their records).
 */
export async function findAttachments(
  pg: PostgrestClient,
  exported: readonly Row[],
): Promise<Attachments> {
  const carried = new Set(exported.map((e) => e.table_name as string));
  const entities = new Map(exported.map((e) => [e.table_name as string, e]));

  // The exported tables' is_a subtypes, at any depth: a reference names them.
  const refNames = new Set(carried);
  for (let level = [...carried]; level.length; ) {
    const found = await pg.readIn('entities', 'id_refentity', level, {
      key: 'table_name',
      unique: false,
      filters: ['id_type=eq.is_a'],
    });
    level = [];
    for (const e of found) {
      const name = e.table_name as string;
      entities.set(name, e);
      if (!refNames.has(name)) {
        refNames.add(name);
        level.push(name);
      }
    }
  }
  // Up their chains: an attachable switched on for a base attaches to its
  // subtypes' records too.
  for (;;) {
    const bases = [...entities.values()]
      .filter((e) => isA(e) || e.id_type === 'has_a')
      .map((e) => e.id_refentity as string)
      .filter((b) => b && !entities.has(b));
    if (!bases.length) break;
    const before = entities.size;
    for (const e of await pg.readIn('entities', 'table_name', bases, {
      key: 'table_name',
    })) {
      entities.set(e.table_name as string, e);
    }
    if (entities.size === before) break;
  }
  const chainOf = (table: string): string[] => {
    const chain = [table];
    for (let e = entities.get(table); e && isA(e); ) {
      const base = e.id_refentity as string;
      if (!base || chain.includes(base)) break;
      chain.push(base);
      e = entities.get(base);
    }
    return chain;
  };

  const pairsOf = new Map<string, string[]>();
  const attachablesFor = async (targets: readonly string[]) => {
    const wanted = targets.filter((t) => !pairsOf.has(t));
    for (const t of wanted) pairsOf.set(t, []);
    for (const p of await pg.readIn('entity_attachables', 'target', wanted, {
      key: 'id',
      unique: false,
    })) {
      pairsOf.get(p.target as string)?.push(p.attachable as string);
    }
  };

  const result: Attachments = {
    keys: new Map(),
    links: new Map(),
    pairs: [],
    skipped: 0,
  };
  const pairs = new Map<string, { target: string; attachable: string }>();
  const linked = new Map<string, Map<string, unknown>>();
  const candidates = new Map<string, Row[]>();
  const take = (attachable: string, id: unknown): boolean => {
    let keys = result.keys.get(attachable);
    if (!keys) {
      keys = new Map();
      result.keys.set(attachable, keys);
    }
    if (keys.has(String(id))) return false;
    keys.set(String(id), id);
    return true;
  };
  const note = (attachable: string, row: Row, column: string) => {
    const list = candidates.get(attachable) ?? [];
    list.push({ [column]: row[column], attached_to: row.attached_to });
    candidates.set(attachable, list);
    const ids = linked.get(attachable) ?? new Map<string, unknown>();
    ids.set(String(row[column]), row[column]);
    linked.set(attachable, ids);
  };

  // Level 1: what is attached to the exported records.
  let fresh = new Map<string, unknown[]>();
  for (const name of refNames) {
    const chain = chainOf(name);
    await attachablesFor(chain);
    for (const target of chain) {
      for (const attachable of pairsOf.get(target) ?? []) {
        if (carried.has(attachable)) continue;
        pairs.set(`${target}\n${attachable}`, { target, attachable });
        const column = `${attachable}_id`;
        for await (const page of pg.pages(linksOf(attachable), {
          select: ['id', column, 'attached_to', 'is_parent'],
          filters: [likePrefix('attached_to', name)],
          key: 'id',
          pageSize: SCAN_PAGE_SIZE,
        })) {
          for (const row of page) {
            if (row.is_parent !== true) note(attachable, row, column);
            else if (take(attachable, row[column])) {
              fresh.set(attachable, [
                ...(fresh.get(attachable) ?? []),
                row[column],
              ]);
            }
          }
        }
      }
    }
  }

  // Then what is attached to those, until nothing new turns up. An
  // attachable entity is never is_a (91002), so its references are exact.
  while (fresh.size) {
    const next = new Map<string, unknown[]>();
    await attachablesFor([...fresh.keys()]);
    for (const [target, ids] of fresh) {
      for (const attachable of pairsOf.get(target) ?? []) {
        if (carried.has(attachable)) continue;
        pairs.set(`${target}\n${attachable}`, { target, attachable });
        const column = `${attachable}_id`;
        for await (const page of pg.pagesIn(
          linksOf(attachable),
          'attached_to',
          ids.map((id) => `${target}:${id}`),
          {
            select: ['id', column, 'attached_to', 'is_parent'],
            key: 'id',
            unique: false,
          },
        )) {
          for (const row of page) {
            if (row.is_parent !== true) note(attachable, row, column);
            else if (take(attachable, row[column])) {
              next.set(attachable, [
                ...(next.get(attachable) ?? []),
                row[column],
              ]);
            }
          }
        }
      }
    }
    fresh = next;
  }

  // The links of taken records travel; a record only linked is left out.
  for (const [attachable, rows] of candidates) {
    const keys = result.keys.get(attachable) ?? new Map();
    const column = `${attachable}_id`;
    const kept = rows.filter((r) => keys.has(String(r[column])));
    if (kept.length) result.links.set(attachable, kept);
    for (const id of linked.get(attachable)?.keys() ?? []) {
      if (!keys.has(id)) result.skipped++;
    }
  }
  result.pairs = [...pairs.values()];
  return result;
}

/** A record of an attachable table and where the file attaches it. */
export interface Attached {
  id: unknown;
  /** As the target writes it (a user, a role or a module by its id there). */
  attachedTo: string;
  /** As the file writes it, for the message. */
  written: string;
}

/**
 * The records the target already holds under the same key, attached to
 * another record: an import would overwrite them. Their keys come from a
 * counter, so the same key on another host is another record (a Typed Id is
 * the same record on every host, and the caller leaves it out). Messages.
 */
export async function attachmentCollisions(
  pg: PostgrestClient,
  table: string,
  idColumn: string,
  records: readonly Attached[],
): Promise<string[]> {
  if (!records.length) return [];
  const wanted = new Map(records.map((r) => [String(r.id), r]));
  const out: string[] = [];
  for await (const page of pg.pagesIn(
    table,
    idColumn,
    [...wanted.values()].map((r) => r.id),
    {
      select: [idColumn, 'attached_to'],
      key: idColumn,
      schemaWait: true,
    },
  )) {
    for (const row of page) {
      const file = wanted.get(String(row[idColumn]));
      const stored = String(row.attached_to ?? '');
      if (file && stored !== file.attachedTo) {
        out.push(
          `${row[idColumn]} is a record of the target attached to ${stored || 'nothing'}; the file attaches it to ${file.written || 'nothing'}`,
        );
      }
    }
  }
  return out;
}
