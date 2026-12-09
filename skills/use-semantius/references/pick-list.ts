#!/usr/bin/env bun
/**
 * pick-list.ts — the records a `reference`, `parent` or `multi-reference` field offers, as the web app offers them: the
 * entity its `reference_table` names, narrowed by the boolean or filter field after the colon (`users:is_active` offers
 * the users whose `is_active` is true). A `multi-reference` offers what the junction's parent field that holds its values
 * offers (`role_permissions:permission_name` offers permissions; `entity_attachables:attachable` offers the entities
 * whose `is_attachable` is true). The filter narrows the pick list only: the platform does not check a write against
 * it, so a value a record already holds may be outside the list. Changes nothing.
 *
 * Usage:   bun pick-list.ts <table>.<field> [<table>.<field> …] [--search "<words>"] [--limit <n>] [--json]
 *          bun pick-list.ts --batch -        (a JSON array of "<table>.<field>" on stdin; the other flags apply to all)
 *          A field may be given as its read or write name too (`users.roles_get`, `users.roles_set`).
 *          --search keeps the records whose label contains any of the words; --limit reads that many (default 21).
 * Output:  per field, `<table>.<field>: <target> where <filter> is true` (or `all <target>`), then one line per record,
 *          `  <label>  [id <key>]`, at most limit-1 of them, then `  and more` when the limit came back, or `  none`.
 *          Show the user the labels only; the key is what a write sends. --json prints
 *          `[{ field, target, filter, key, records: [{ key, label }], more }]`.
 * Exit:    0 every field offers a record; 1 a field offers none (or none matched the search); 2 a bad call, a field
 *          that is not a reference, parent or multi-reference, a field or target this user may not see, or a failed read
 */

import { splitReferenceTable } from "./relationship-rules";

type Row = Record<string, any>;
type Reply = { code: number; out: string; err: string };
type Transport = (argv: string[], stdin: string) => Promise<Reply>;

const spawnTransport: Transport = async (argv, stdin) => {
  const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin.write(stdin);
  proc.stdin.end();
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out, err };
};
let transport: Transport = spawnTransport;

/** Tests only: replace the process that talks to the platform (`null` restores it). */
export const setTransport = (t: Transport | null): void => {
  transport = t ?? spawnTransport;
};

/** A request the platform refused, or a field the call cannot list; `code` is the exit code it ends with. */
export class PickListError extends Error {
  constructor(message: string, readonly code = 2) {
    super(message);
  }
}

/** One `postgrestRequest` GET. Throws a `PickListError` with what the platform said on a non-zero exit. */
async function get(path: string): Promise<Row[]> {
  const { code, out, err } = await transport(["semantius", "call", "crud", "postgrestRequest"], JSON.stringify({ method: "GET", path }));
  if (code !== 0) throw new PickListError(`GET ${path} failed (exit ${code}): ${(err || out).trim()}`);
  return out.trim() ? JSON.parse(out) : [];
}

const q = (v: string) => encodeURIComponent(v);


/**
 * The key column of platform entities whose catalog row a user without `admin` may not see, where it is not `id`.
 * Every other entity's key column is `id`.
 */
const KEY_OF: Record<string, string> = { entities: "table_name", permissions: "permission_name" };

export type PickList = { field: string; target: string; filter: string; key: string; records: Array<{ key: unknown; label: string }>; more: boolean };

/**
 * The field's `format` and `reference_table`, on the entity or, for an `is_a` / `has_a` entity, on the base that owns
 * it (an inherited field lives on its base); throws when the user may not see it.
 */
async function fieldOf(table: string, field: string): Promise<Row> {
  const seen = new Set<string>();
  for (let at: string | undefined = table; at && !seen.has(at); ) {
    seen.add(at);
    const [row] = await get(`/fields?table_name=eq.${q(at)}&field_name=eq.${q(field)}&select=format,reference_table`);
    if (row) return row;
    const [entity] = await get(`/entities?table_name=eq.${q(at)}&select=id_type,id_refentity`);
    at = entity && ["is_a", "has_a"].includes(String(entity.id_type)) && entity.id_refentity ? String(entity.id_refentity) : undefined;
  }
  throw new PickListError(`${table}.${field} is not a field this user may see; check the names with read_field`);
}

/** The entity and filter a field offers its values from: for a multi-reference, those of the junction's field that holds them. */
export async function sourceOf(table: string, field: string): Promise<{ target: string; filter: string }> {
  // No field name ends in _get or _set (91105): those are a multi-reference's read and write.
  const name = field.replace(/_(get|set)$/, "");
  const f = await fieldOf(table, name);
  if (f.format === "reference" || f.format === "parent") {
    const { table: target, field: filter } = splitReferenceTable(f.reference_table);
    return { target, filter };
  }
  if (f.format !== "multi-reference") throw new PickListError(`${table}.${name} is a ${f.format} field; only a reference, parent or multi-reference field offers records to pick`);
  const { table: junction, field: named } = splitReferenceTable(f.reference_table);
  let holder = named;
  if (!holder) {
    // A junction stored without its field: the parent field that does not point back at the field's own entity.
    const parents = await get(`/fields?table_name=eq.${q(junction)}&format=eq.parent&select=field_name,reference_table`);
    const away = parents.filter((p) => splitReferenceTable(p.reference_table).table !== table);
    if (away.length !== 1) throw new PickListError(`${table}.${name} reads through ${junction}, whose field that holds the values cannot be told apart; read it with read_field`);
    holder = String(away[0].field_name);
  }
  const values = await fieldOf(junction, holder);
  const { table: target, field: filter } = splitReferenceTable(values.reference_table);
  return { target, filter };
}

/** The records `<table>.<field>` offers, read as `limit` rows: `more` when that many came back, and one fewer kept. */
export async function pickList(spec: string, opts: { search?: string; limit?: number } = {}): Promise<PickList> {
  const dot = spec.indexOf(".");
  if (dot <= 0 || dot === spec.length - 1) throw new PickListError(`${spec}: give a field as <table>.<field>`);
  const [table, field] = [spec.slice(0, dot), spec.slice(dot + 1)];
  const { target, filter } = await sourceOf(table, field);
  const [entity] = await get(`/entities?table_name=eq.${q(target)}&select=id_column,label_column`);
  const key = String(entity?.id_column || KEY_OF[target] || "id");
  const limit = Math.max(2, Math.floor(opts.limit ?? 21));
  const words = (opts.search ?? "").split(/\s+/).map((w) => w.replace(/[(),*]/g, "")).filter(Boolean);
  const parts = [`select=${q(key)},_label`, `order=_label.asc`, `limit=${limit}`];
  if (filter) parts.push(`${q(filter)}=eq.true`);
  if (words.length) parts.push(`or=(${words.map((w) => `_label.ilike.*${q(w)}*`).join(",")})`);
  let rows: Row[];
  try {
    rows = await get(`/${q(target)}?${parts.join("&")}`);
  } catch (e) {
    const hidden = !entity ? ` ${target}'s catalog row is hidden from this user, so its key column was taken as ${key}.` : "";
    throw new PickListError(`${table}.${field}: the records of ${target} could not be read.${hidden} ${(e as Error).message}`);
  }
  const more = rows.length >= limit;
  return {
    field: `${table}.${field}`, target, filter, key, more,
    records: rows.slice(0, more ? limit - 1 : rows.length).map((r) => ({ key: r[key], label: String(r._label ?? r[key] ?? "") })),
  };
}

/** The lines `pick-list.ts` prints for one field. */
export function render(p: PickList): string[] {
  const out = [`${p.field}: ${p.filter ? `${p.target} where ${p.filter} is true` : `all ${p.target}`}`];
  for (const r of p.records) out.push(`  ${r.label}  [${p.key} ${typeof r.key === "string" ? r.key : JSON.stringify(r.key)}]`);
  if (!p.records.length) out.push("  none");
  else if (p.more) out.push("  and more");
  return out;
}

/** Runs the script and returns its exit code. */
export async function main(argv: string[], print: (line: string) => void = console.log, printError: (line: string) => void = console.error, stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<number> {
  const usage = 'Usage: bun pick-list.ts <table>.<field> [<table>.<field> …] [--search "<words>"] [--limit <n>] [--json] | --batch -';
  const specs: string[] = [];
  let search: string | undefined, limit: number | undefined, json = false, batch = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--search") search = argv[++i];
    else if (a === "--limit") limit = Number(argv[++i]);
    else if (a === "--json") json = true;
    else if (a === "--batch") { batch = true; if (argv[++i] !== "-") { printError(`${usage}   (--batch takes - and reads stdin)`); return 2; } }
    else if (a.startsWith("--")) { printError(`${usage}   (unknown flag ${a})`); return 2; }
    else specs.push(a);
  }
  if (batch) {
    try {
      const list = JSON.parse(await stdin());
      if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) throw new Error("not an array of strings");
      specs.push(...list);
    } catch (e) {
      printError(`${usage}   (stdin is a JSON array of "<table>.<field>": ${(e as Error).message})`);
      return 2;
    }
  }
  if (!specs.length || (limit !== undefined && !(limit >= 2))) {
    printError(`${usage}   (${specs.length ? "--limit is a number from 2" : "name at least one field"})`);
    return 2;
  }
  const results = await Promise.allSettled(specs.map((s) => pickList(s, { search, limit })));
  let code = 0;
  const lists: PickList[] = [];
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      printError(`${specs[i]}: ${r.reason instanceof Error ? r.reason.message : r.reason}`);
      code = 2;
      return;
    }
    lists.push(r.value);
    if (!r.value.records.length && code === 0) code = 1;
  });
  if (json) print(JSON.stringify(lists, null, 2));
  else for (const p of lists) for (const line of render(p)) print(line);
  return code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
