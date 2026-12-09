#!/usr/bin/env bun
/**
 * seed-lib.ts — what stands before and after the import of a sample-data file (`references/seed-data.md`).
 *
 * Sample data is one records file. Its import copy, which `--prepare` writes beside it, is checked and written by the
 * CLI's import:
 *   semantius call utils/import_entities '{"path":".tmp_deploy/seed_<slug>.import.json","check":true}'   lists every problem, writes nothing
 *   semantius call utils/import_entities '{"path":".tmp_deploy/seed_<slug>.import.json"}'                writes; a re-run writes only what differs
 *
 * This script:
 *   bun seed-lib.ts --describe <table>[,<table>…]   the file's skeleton and what a record of each table carries, with the
 *                                                   tasks, comments and files the tables switch on added
 *   bun seed-lib.ts --prepare <file>                before the import: the file is valid JSON (a mistake is named with
 *                                                   its line, through jq) with "version": 1 (`checkVersion`), every email
 *                                                   address is at a subdomain of example.com, so sample data never reaches
 *                                                   a real inbox, and each sample file a record names is one of
 *                                                   sample-files/. Each record of tasks, comments or files, or of a kind of
 *                                                   one, is attached to a record of the file (`checkAttached`), and each
 *                                                   record carries every column --describe lists (`checkColumns`); both
 *                                                   read the tables' entities from the host and answer together.
 *                                                   It writes the import copy,
 *                                                   `<name>.import.json` for `<name>.json`, with the bytes of those files.
 *                                                   It starts every run of the seed command, so it also counts the runs:
 *                                                   an eleventh run without a finished report prints SEED STOPPED, exit 5
 *   bun seed-lib.ts --report <file>               after the import: the records on the host, the columns the platform
 *                                                   filled, and how parent and child states stand to each other
 *   bun seed-lib.ts --clear <file>                  deletes the file's records again, children first
 *
 * A record of an entity with a Typed Id key names itself `<prefix>_sr<n>` (`candidate_sr1`), in its id and in every
 * relationship to it. The import stores `<prefix>_0sr<n>` padded with `x` to 26 characters, and `--report` and
 * `--clear` pad the same way, because the platform refuses a read by the short form. A record of an entity with a
 * Typed Number key takes its number as the key prints it (`INC-1`, `INC-0000001` with seven digits).
 *
 * The platform's tasks, comments and files hold the records of every module, so a seed takes ids there that no other
 * record has: a Typed Number from the first one free on the host (`fix_id_sequence`, which moves a counter that is
 * behind and never lowers it), a Typed Id from `<module id>001`, the sample ids of the file's module.
 *
 * Filter and multi-reference fields are never in a sample record: a filter is computed, and a multi-reference's values
 * are records of its junction. A file field takes a sample file, `{"sample": "<name>", "file_name": "…"}`, which
 * `--prepare` fills in from sample-files/. A record of tasks, comments or files, or of a kind of one, names the record
 * of the file it belongs to in `attached_to` (`<table>:<id>`). A relationship's `reference_table` is read without its
 * pick-list filter (`users:is_active` names `users`), and a relationship to an entity the file does not seed lists
 * records to name through `pick-list.ts`.
 */

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { pickList, setTransport as setPickListTransport } from "./pick-list";
import { splitReferenceTable } from "./relationship-rules";

type Row = Record<string, any>;

// ─────────────────────────────── transport ───────────────────────────────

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
  setPickListTransport(t);
  metaCache.clear();
  moduleLoads.clear();
};

/** One `postgrestRequest` call. Throws on a non-zero exit, with what the platform said. */
export async function pgRequest(method: string, path: string, body?: unknown): Promise<any> {
  const payload: Row = { method, path };
  if (body !== undefined) payload.body = body;
  const { code, out, err } = await transport(["semantius", "call", "crud", "postgrestRequest"], JSON.stringify(payload));
  if (code !== 0) throw new Error(`${method} ${path} failed (exit ${code}): ${(err || out).trim()}`);
  return out.trim() ? JSON.parse(out) : null;
}

const chunk = <T>(rows: ReadonlyArray<T>, size = 100): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
};

/** PostgREST `in.()` value quoting: plain when safe, else double-quoted with `\` and `"` escaped. */
const PG_PLAIN = /^[A-Za-z0-9_$.\-:@]+$/;
export const pgQuote = (v: string | number): string => {
  const s = String(v);
  return PG_PLAIN.test(s) ? s : `"${s.replace(/[\\"]/g, "\\$&")}"`;
};

/** `col=in.(v1,v2,…)`, each value quoted and percent-encoded. */
export function inFilter(column: string, values: ReadonlyArray<string | number>): string {
  if (!values.length) throw new Error(`inFilter ${column}: empty value list`);
  return `${column}=in.(${values.map((v) => encodeURIComponent(pgQuote(v))).join(",")})`;
}

// ─────────────────────────────── reading the file ───────────────────────────────

/** What a JSON lint says about a file: nothing when it reads it, else its message, which names a line and column. */
type Lint = (path: string) => { found: boolean; message: string };

/** `jq empty <file>`: the parser of the runtime says a file is not JSON, `jq` says where (preflight installs it). */
const jqLint: Lint = (path) => {
  try {
    const p = Bun.spawnSync(["jq", "empty", path], { stdout: "pipe", stderr: "pipe" });
    return { found: true, message: p.exitCode === 0 ? "" : p.stderr.toString().trim() };
  } catch {
    return { found: false, message: "" };
  }
};
let lint: Lint = jqLint;

/** Tests only: replace the lint (`null` restores `jq`). */
export const setLint = (l: Lint | null): void => { lint = l ?? jqLint; };

/** The offset right after the first JSON object or array of `text`, or -1 when it never closes. */
function endOfFirstValue(text: string): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth <= 0) return i + 1;
    }
  }
  return -1;
}

/**
 * The parsed records file. A file that is not JSON is refused with the place of the mistake: the line and column
 * `jq` names, with that line and the one before it, where a missing comma or bracket usually is.
 */
function readJsonFile(path: string): any {
  let text: string;
  try { text = readFileSync(path, "utf8").replace(/^﻿/, ""); }
  catch (e) { throw new Error(`${path} cannot be read: ${e instanceof Error ? e.message : e}`); }
  try { return JSON.parse(text); }
  catch (e) {
    const lines = text.split(/\r?\n/);
    const around = (line: number): string =>
      [line - 1, line].filter((n) => n >= 1 && n <= lines.length).map((n) => `  ${String(n).padStart(4)} | ${lines[n - 1].slice(0, 200)}`).join("\n");
    const { found, message } = lint(path);
    const at = /line (\d+), column (\d+)/.exec(message);
    let where: string;
    if (at) {
      where = `${message.replace(/^jq: /, "").replace(/^(error: |parse error: )/, "")}\n${around(Number(at[1]))}`;
    } else {
      // jq reads several JSON values one after another, so it accepts a document with something after its end
      const end = endOfFirstValue(text);
      const after = end < 0 ? -1 : text.slice(end).search(/\S/);
      if (after >= 0) {
        const line = text.slice(0, end + after).split("\n").length;
        where = `the document is closed before line ${line}, column ${end + after - text.lastIndexOf("\n", end + after - 1)}, and something follows it; a records file is one object, closed once\n${around(line)}`;
      } else {
        where = `${e instanceof Error ? e.message : e}${found ? "" : "; jq was not found to say where (preflight.md → check 2)"}`;
      }
    }
    throw new Error(
      `${path} is not valid JSON: ${where}\n` +
      "Fix that place with your file-edit tool, then run the command again. The usual causes: a closing bracket or brace too many or too few, " +
      'a missing comma between two records, a comma after the last record, a double quote inside a text that is not written \\".',
    );
  }
}

// ─────────────────────────────── sample ids ───────────────────────────────

const TYPEID_KEYS = new Set(["typeid", "is_a", "has_a"]);
const SAMPLE_ID = /^([a-z](?:[a-z_]{0,61}[a-z])?)_sr([0-9]{1,23})$/;

/** A sample id (`candidate_sr1`) as the import stores it (`candidate_0sr1xxxxxxxxxxxxxxxxxxxxxx`); anything else unchanged. */
export function padSampleId(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const m = SAMPLE_ID.exec(value);
  if (!m) return value;
  const body = `0sr${m[2]}`;
  return `${m[1]}_${body}${"x".repeat(26 - body.length)}`;
}

// ─────────────────────────────── sample files ───────────────────────────────

/** The sample files a file field takes, beside this script. */
export const SAMPLE_DIR = join(import.meta.dir, "sample-files");

const CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".eml": "message/rfc822",
  ".csv": "text/csv",
  ".txt": "text/plain",
};

/** The sample files, each with what it is and the records it suits: a record takes the one that is what its file is. */
export const SAMPLE_FILES: ReadonlyArray<{ name: string; what: string }> = [
  { name: "contract.pdf", what: "a signed master services agreement, 2 pages: contracts, agreements, signed orders" },
  { name: "invoice.pdf", what: "an invoice with line items, tax and a total: invoices, bills, payments" },
  { name: "quote.pdf", what: "a price quote with line items and a valid-until date: quotes, proposals, purchase requests" },
  { name: "report.pdf", what: "a quarterly status report with milestones, budget and risks: reports, reviews, audits" },
  { name: "resume.pdf", what: "a resume: candidates, applicants, employees" },
  { name: "certificate.pdf", what: "a training certificate of completion: certifications, training, compliance" },
  { name: "letter.docx", what: "a business letter about a contract renewal: correspondence, notices" },
  { name: "meeting-notes.docx", what: "meeting notes with attendees, decisions and action items: meetings, projects, accounts" },
  { name: "policy.docx", what: "a travel and expense policy: policies, procedures, compliance" },
  { name: "budget.xlsx", what: "an annual budget by quarter, with formulas: budgets, plans, cost centers" },
  { name: "price-list.xlsx", what: "a supplier's price list of 15 products: products, catalogs, vendors" },
  { name: "presentation.pptx", what: "a 4-slide quarterly business review: reviews, proposals, pitches" },
  { name: "receipt.jpg", what: "a photo of a store receipt: expenses, purchases, reimbursements" },
  { name: "product.jpg", what: "a product photo: products, items, listings" },
  { name: "screenshot.png", what: "a screenshot of an error message: tickets, incidents, bugs" },
  { name: "diagram.png", what: "a process diagram: processes, designs, projects" },
  { name: "email.eml", what: "a customer's email about a damaged shipment: complaints, cases, requests" },
  { name: "export.csv", what: "an export of 20 orders: imports, data, reports" },
  { name: "error-log.txt", what: "an application log with errors: incidents, problems, tickets" },
];

/** A file field's value that names a sample file: `{"sample": "<name>", "file_name": "…"}`. */
const isSampleRef = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value) && "sample" in value;

/** What is wrong with a value that names a sample file, or undefined. */
function sampleProblem(value: Row): string | undefined {
  const extra = Object.keys(value).filter((k) => k !== "sample" && k !== "file_name");
  if (extra.length) return `takes only "sample" and "file_name", not ${extra.map((k) => JSON.stringify(k)).join(", ")}`;
  const name = String(value.sample);
  if (!SAMPLE_FILES.some((s) => s.name === name)) return `${JSON.stringify(value.sample)} is not a sample file`;
  if (typeof value.file_name !== "string" || !value.file_name.trim()) return "has no file_name";
  if (extname(value.file_name).toLowerCase() !== extname(name)) return `file_name ${JSON.stringify(value.file_name)} does not end in ${extname(name)}, the extension of ${name}`;
  return undefined;
}

const sampleBytes = new Map<string, string>();
/** The value the import writes for a sample file: its name for this record, its content type, and its bytes. */
function sampleFile(value: Row): Row {
  const name = String(value.sample);
  if (!sampleBytes.has(name)) sampleBytes.set(name, readFileSync(join(SAMPLE_DIR, name)).toString("base64"));
  return { file_name: value.file_name, content_type: CONTENT_TYPES[extname(name)], content: sampleBytes.get(name) };
}

// ─────────────────────────────── table descriptions ───────────────────────────────

/** A field as `describeTables` reads it: `reference_table` without the filter after its colon, which `reference_filter` holds. */
type FieldMeta = {
  table_name: string; field_name: string; format: string; input_type: string; input_type_rule: unknown; enum_values: unknown;
  default_value: unknown; ctype: string; reference_table: string; reference_filter: string; rollup?: { link_field?: string } | null;
};
type TableMeta = { table: string; entity: Row; fields: Map<string, FieldMeta>; base?: TableMeta };

const ENTITY_COLS = "table_name,module_id,id_type,type_prefix,type_digits,id_refentity,label_column,computed_fields,select_rule,attachable,attachables_get";
const FIELD_COLS = "table_name,field_name,format,input_type,input_type_rule,enum_values,default_value,ctype,reference_table,rollup";
const metaCache = new Map<string, TableMeta>();
/** The module reads in progress, by module id, so two tables of one module asked for together read it once. */
const moduleLoads = new Map<string, Promise<void>>();

/** The entity and fields of `table`, read once with every other entity of its module. */
async function metaOf(table: string): Promise<TableMeta> {
  if (!metaCache.has(table)) await loadModuleOf(table);
  const meta = metaCache.get(table)!;
  // also for a table read alongside another of its module, which the cache then holds without its base
  if (["is_a", "has_a"].includes(String(meta.entity.id_type)) && meta.entity.id_refentity && !meta.base) {
    meta.base = await metaOf(String(meta.entity.id_refentity));
  }
  return meta;
}

async function loadModuleOf(table: string): Promise<void> {
  const [entity] =(await pgRequest("GET", `/entities?select=${ENTITY_COLS}&table_name=eq.${encodeURIComponent(table)}`)) ?? [];
  if (!entity) throw new Error(`${table} is not an entity on this host; check the table name (read_entity lists them)`);
  if (entity.module_id === null || entity.module_id === undefined) return loadEntities(table, entity);
  const key = String(entity.module_id);
  if (!moduleLoads.has(key)) moduleLoads.set(key, loadEntities(table, entity));
  await moduleLoads.get(key);
  if (!metaCache.has(table)) await loadEntities(table, entity);
}

async function loadEntities(table: string, entity: Row): Promise<void> {
  const entities: Row[] = entity.module_id === null || entity.module_id === undefined
    ? [entity]
    : (await pgRequest("GET", `/entities?select=${ENTITY_COLS}&module_id=eq.${encodeURIComponent(String(entity.module_id))}`)) ?? [];
  if (!entities.some((e) => e?.table_name === table)) entities.push(entity);
  const fields: Row[] = [];
  for (const part of chunk(entities.map((e) => String(e.table_name)), 40)) {
    fields.push(...((await pgRequest("GET", `/fields?select=${FIELD_COLS}&${inFilter("table_name", part)}`)) ?? []));
  }
  for (const e of entities) {
    if (metaCache.has(e.table_name)) continue;
    metaCache.set(e.table_name, {
      table: e.table_name, entity: e,
      fields: new Map(fields.filter((f) => f.table_name === e.table_name).map((f) => {
        const { table, field } = splitReferenceTable(f.reference_table);
        return [String(f.field_name), { ...f, reference_table: table, reference_filter: field } as FieldMeta];
      })),
    });
  }
}

const idTypeOf = (m: TableMeta): string => String(m.entity.id_type || "auto_increment");
/** Own fields plus, for an `is_a` / `has_a` entity, the fields of its bases. */
const fieldsOf = (m: TableMeta): Map<string, FieldMeta> => (m.base ? new Map([...fieldsOf(m.base), ...m.fields]) : m.fields);
/** The fields a record of the table writes: an extension (`has_a`) writes its own, its base's belong to the base record. */
const writtenFields = (m: TableMeta): Map<string, FieldMeta> => (idTypeOf(m) === "has_a" ? m.fields : fieldsOf(m));
const rulesOf = (m: TableMeta): Row[] => [
  ...(Array.isArray(m.entity?.computed_fields) ? m.entity.computed_fields : []), ...(m.base ? rulesOf(m.base) : []),
];
const emptyRule = (r: unknown): boolean => !r || (typeof r === "object" && !Array.isArray(r) && Object.keys(r as object).length === 0);

/** A rule that reads its own field keeps what an insert sends there (an approval stamp on a record past its step). */
const keepsSent = (rule: Row, col: string): boolean => {
  const t = JSON.stringify(rule?.jsonlogic ?? null);
  return t.includes(`"var":"${col}"`) || t.includes(`"var":["${col}"`);
};

/**
 * Whether the platform fills `col`, so a record never carries it. A stamp an insert keeps is not one of them. A field
 * shown `readonly` with no rule is never imported into (`fields.md` → "input_type"): the platform sets it, as a file's size.
 */
function platformFills(m: TableMeta, col: string): boolean {
  const f = fieldsOf(m).get(col);
  if (f && ["audit", "core", "rollup"].includes(f.ctype)) return true;
  const rule = rulesOf(m).find((r) => r?.name === col);
  if (rule) return isInsertStamp(rule) || !keepsSent(rule, col);
  return f?.ctype === "computed" || (f?.input_type === "readonly" && emptyRule(f.input_type_rule));
}

const MODE_INSERT = JSON.stringify({ "==": [{ var: "$mode" }, "insert"] });

/** The states in which `rule` keeps a stamp an insert sends (`rbac.md` → "Controls on a gate", control 5), or null. */
function keptStates(rule: Row): string[] | null {
  const own = JSON.stringify({ "!=": [{ var: rule?.name }, null] });
  let found: string[] | null = null;
  const walk = (n: any): void => {
    if (found || !n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (Array.isArray(n.and)) {
      const parts = n.and.map((x: any) => JSON.stringify(x));
      const states = n.and.find((x: any) => Array.isArray(x?.in) && JSON.stringify(x.in[0]) === '{"var":"workflow_state"}' && Array.isArray(x.in[1]));
      if (parts.includes(MODE_INSERT) && parts.includes(own) && states) { found = states.in[1].map(String); return; }
    }
    Object.values(n).forEach(walk);
  };
  walk(rule?.jsonlogic);
  return found;
}

/** A rule that stamps the user who inserts the record and keeps them: `{"if": [$mode == insert, $user_id, …]}`. */
const isInsertStamp = (rule: Row): boolean => {
  const j = rule?.jsonlogic;
  return Array.isArray(j?.if) && JSON.stringify(j.if[0]) === MODE_INSERT && JSON.stringify(j.if[1]) === '{"var":"$user_id"}';
};

const enumValues = (f: FieldMeta): string[] =>
  (Array.isArray(f.enum_values) ? f.enum_values : []).map((e: any) => (e && typeof e === "object" ? String(e.value) : String(e)));

/**
 * The empty value of each field format (`fields.md` → "Field Format Quick Reference"), as a file writes it, for a
 * column the record's state leaves empty (`seed-data.md` → "Columns"). `null` marks a format with none: a parent and
 * `attached_to` (`reference-polymorph`) always name a record, and a binary, duration, multi-reference or filter is never
 * empty in a record. A format not listed has no empty value named. The CLI's import check holds the same table
 * (`semantius-cli`, `src/local-tools/transfer/check.ts`, `EMPTY_VALUES`).
 */
const EMPTY_VALUES: Record<string, string | null> = {
  ...Object.fromEntries(["reference", "date", "time", "date-time", "uuid"].map((f) => [f, "null"])),
  ...Object.fromEntries([
    "string", "text", "multiline", "markdown", "html", "code", "enum", "color", "icon", "email", "uri", "url",
    "jsonata", "password", "uri-reference", "iri", "iri-reference", "uri-template", "idn-email", "hostname", "idn-hostname",
    "ipv4", "ipv6", "regex", "json-pointer", "json-pointer-uri-fragment", "relative-json-pointer", "byte",
  ].map((f) => [f, '""'])),
  ...Object.fromEntries(["integer", "int32", "int64", "number", "float", "double", "rating"].map((f) => [f, "0"])),
  boolean: "false",
  ...Object.fromEntries([
    "json", "object", "jsonlogic", "jsonlogic-select", "jsonlogic-filter", "jsonlogic-validation", "jsonlogic-computed",
    "jsonlogic-input-type", "jsonlogic-rollup", "file",
  ].map((f) => [f, "{}"])),
  array: "[]",
  ...Object.fromEntries(["parent", "reference-polymorph", "binary", "duration", "multi-reference", "filter"].map((f) => [f, null])),
};
/** The empty value of `format` (`EMPTY_VALUES`), or undefined for a format with none or not listed. */
const emptyValueOf = (format: string): string | undefined => EMPTY_VALUES[format] ?? undefined;
/** A required field that no `input_type_rule` lifts. */
const plainRequired = (f: FieldMeta): boolean => f.input_type === "required" && emptyRule(f.input_type_rule);
/** The record reference of a record of tasks, comments or files (or of a kind of one) to the record it belongs to. */
const isAttachedTo = (f: FieldMeta): boolean => f.ctype === "attached_to";
/** A field a sample record never carries: a filter (computed), or a multi-reference (its junction's records). */
const notInRecord = (f: FieldMeta): boolean =>
  ["filter", "multi-reference"].includes(f.format) || f.ctype === "filter" || (f.format === "reference-polymorph" && !isAttachedTo(f));
const isRelationship = (f: FieldMeta): boolean => (f.format === "reference" || f.format === "parent") && !!f.reference_table;
/**
 * The columns `--describe` lists for a record of the table that a record can write: every field it writes but the id,
 * what the platform fills, what no record carries, and a binary column, whose bytes no sample record holds.
 */
const recordColumns = (m: TableMeta): FieldMeta[] =>
  [...writtenFields(m).values()].filter((f) => f.field_name !== "id" && f.format !== "binary" && !notInRecord(f) && !platformFills(m, f.field_name) && !["id", "audit", "core"].includes(f.ctype));
/** The attachable entities (tasks, comments, files) an entity switches on, its base's included. */
const attachablesOf = (m: TableMeta): string[] => (Array.isArray(m.entity.attachables_get) ? m.entity.attachables_get.map(String) : []);
/** A record reference `<table>:<key>` with a sample key padded as the import stores it; "" for none. */
const padRef = (value: unknown): string => {
  const text = String(value ?? "");
  const at = text.indexOf(":");
  return at < 0 ? text : `${text.slice(0, at)}:${padSampleId(text.slice(at + 1))}`;
};

/**
 * The tables whose rows a record names by a key, never by an id, as the import matches them on the host: a user by
 * `external_id`, a role by `slug`, a module by `module_name` (`seed-data.md` → "Users, roles and modules").
 */
const NAMED_BY = new Map([["users", "external_id"], ["roles", "slug"], ["modules", "module_name"]]);
/** Whether a relationship names its row by a key (`NAMED_BY`) rather than by the row's id. */
const isNamed = (f: FieldMeta): boolean => isRelationship(f) && NAMED_BY.has(f.reference_table);

/** The table whose keys an `is_a` table's keys follow: its family's root. */
const rootOf = (m: TableMeta): TableMeta => (idTypeOf(m) === "is_a" && m.base ? rootOf(m.base) : m);
/** A Typed Number as the key prints it: the prefix, "-", and the number padded to the root's digits. */
const typedNumber = (m: TableMeta, n: number): string => `${m.entity.type_prefix}-${String(n).padStart(Number(rootOf(m).entity.type_digits ?? 0), "0")}`;
/** Whether `m`'s keys are Typed Numbers: its own key type, or its family root's. */
const isTypedNumber = (m: TableMeta): boolean => idTypeOf(rootOf(m)) === "typenumber";

/** How a record names itself, or a record of `m` is named by another. */
function idExample(m: TableMeta, n = 1): string {
  const type = idTypeOf(m);
  if (type === "has_a" && m.base) return idExample(m.base, n);
  if (isTypedNumber(m)) return `"${typedNumber(m, n)}"`;
  if (type === "typeid" || type === "is_a") return `"${m.entity.type_prefix}_sr${n}"`;
  if (type === "uuid") return "a UUID";
  if (type === "text") return "its text key";
  return String(n);
}

/**
 * Where the ids of a table that holds the records of every module start (the platform's tasks, comments and files): a
 * number free on the host, or the file's module's sample range; or why the first free number could not be read.
 */
type IdStart = { n: number; why: string } | { error: string };

function idLine(m: TableMeta, start?: IdStart): string {
  const type = idTypeOf(m);
  if (start && "error" in start) return `the first number free on the host could not be read (${start.error}): seed no records of ${m.table}`;
  const n = start?.n ?? 1;
  const why = start ? `; ${start.why}` : "";
  if (type === "has_a" && m.base) return `the id of the ${m.base.table} record it extends, such as ${idExample(m.base)}; that record is in the file or on the host`;
  if (isTypedNumber(m)) return `${idExample(m, n)}, ${idExample(m, n + 1)}, … (a Typed Number: the prefix ${m.entity.type_prefix}, "-", a number from ${n}${Number(rootOf(m).entity.type_digits ?? 0) ? `, padded to ${rootOf(m).entity.type_digits} digits` : ""}${why})`;
  if (type === "typeid" || type === "is_a") return `${idExample(m, n)}, ${idExample(m, n + 1)}, … (a sample id: the prefix ${m.entity.type_prefix}, "_sr", a number from ${n}${why})`;
  if (type === "uuid") return "a UUID on every record";
  if (type === "text") return "a text key on every record";
  if (type === "bigint") return "a whole number on every record";
  return `${n}, ${n + 1}, ${n + 2}, … (a whole number${why})`;
}

/** The first id of a table that holds the records of every module, so the file's ids are no other record's. */
async function idStartOf(m: TableMeta, moduleId: number): Promise<IdStart | undefined> {
  const type = idTypeOf(m);
  if (isTypedNumber(m) || type === "auto_increment") {
    try {
      const n = Number(await pgRequest("POST", "/rpc/fix_id_sequence", { p_table: m.table }));
      if (Number.isInteger(n) && n > 0) return { n, why: `the first number free on the host, since ${m.table} holds the records of every module` };
      return { error: "the host answered with no number" };
    } catch (e) {
      return { error: (e instanceof Error ? e.message : String(e)).split("\n")[0] };
    }
  }
  if (type === "typeid" || type === "is_a") {
    return { n: moduleId * 1000 + 1, why: `${m.table} holds the records of every module, and the sample ids of module ${moduleId} start at ${moduleId * 1000 + 1}` };
  }
  return undefined;
}

/** The parent and child tables among `metas` that both carry `workflow_state`, with the field that relates them. */
function statePairs(metas: ReadonlyArray<TableMeta>): Array<{ parent: TableMeta; child: TableMeta; field: string }> {
  const out: Array<{ parent: TableMeta; child: TableMeta; field: string }> = [];
  const has = (m: TableMeta) => fieldsOf(m).has("workflow_state");
  for (const child of metas) {
    if (!has(child)) continue;
    for (const f of writtenFields(child).values()) {
      if (!isRelationship(f) || f.reference_table === child.table) continue;
      const parent = metas.find((m) => m.table === f.reference_table);
      if (parent && has(parent)) out.push({ parent, child, field: f.field_name });
    }
  }
  return out;
}

/** The file's skeleton and, for each table, what a record carries. */
export async function describeTables(names: ReadonlyArray<string>): Promise<string> {
  const asked = names.map((n) => n.trim().replace(/^\//, "")).filter(Boolean);
  // Each round trip to the host costs seconds: the tables are read together, then the tables they relate to and the
  // users, roles and modules they name.
  const askedMetas = await Promise.all(asked.map((t) => metaOf(t)));
  // The tasks, comments and files the tables switch on are seeded with them, unless the file seeds a kind of one.
  const added = [...new Set(askedMetas.flatMap(attachablesOf))]
    .filter((a) => !asked.includes(a) && !askedMetas.some((m) => rootOf(m).table === a));
  const tables = [...asked, ...added];
  const metas = [...askedMetas, ...(await Promise.all(added.map((t) => metaOf(t))))];
  // The module of the file: the one most of the tables asked for belong to. A table of another module that holds the
  // records of every module (the platform's tasks, comments and files) takes ids no other record has.
  const byModule = new Map<string, number>();
  for (const m of askedMetas) byModule.set(String(m.entity.module_id ?? ""), (byModule.get(String(m.entity.module_id ?? "")) ?? 0) + 1);
  const fileModule = [...byModule.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const holdsEveryModule = (m: TableMeta): boolean => rootOf(m).entity.attachable === true && String(m.entity.module_id ?? "") !== fileModule;
  const described = metas.flatMap((m) => [...writtenFields(m).values()].filter((f) => f.field_name !== "id" && !notInRecord(f) && !(platformFills(m, f.field_name) || ["id", "audit", "core"].includes(f.ctype))));
  const targets = [...new Set(described.filter((f) => isRelationship(f) && !isNamed(f)).map((f) => f.reference_table))];
  // A role an assignee field names would put the sample record in the queue of each of its members: such a field stays null.
  const named = (table: string): boolean => described.some((f) => isNamed(f) && f.reference_table === table && !(f.ctype === "assignee" && table === "roles"));
  // The filters the references to users narrow their pick list by, each read as a column of the users listed.
  const userFilters = [...new Set(described.filter((f) => isNamed(f) && f.reference_table === "users" && f.reference_filter && f.reference_filter !== "is_active").map((f) => f.reference_filter))];
  // A relationship to an entity the file does not seed names a record the host holds: up to five, as its pick list offers them.
  const seeded = new Set(tables);
  const outside = described.filter((f) => isRelationship(f) && !isNamed(f) && !seeded.has(f.reference_table));
  const [, usersRead, rolesRead, modulesRead, candidates, starts] = await Promise.all([
    Promise.all(targets.map((t) => metaOf(t))),
    named("users") ? Promise.all([currentUserId(), pgRequest("GET", `/users?select=${["id", "display_name", "external_id", ...userFilters].join(",")}&is_active=eq.true&order=id&limit=20`)]) : Promise.resolve(undefined),
    named("roles") ? pgRequest("GET", "/roles?select=slug,role_name&order=slug&limit=50") : Promise.resolve(undefined),
    named("modules") ? pgRequest("GET", "/modules?select=module_name&order=module_name&limit=50") : Promise.resolve(undefined),
    Promise.all(outside.map((f) => {
      const owner = metas.find((m) => writtenFields(m).get(f.field_name) === f);
      return owner ? pickList(`${owner.table}.${f.field_name}`, { limit: 6 }).catch(() => null) : Promise.resolve(null);
    })),
    Promise.all(metas.map((m) => (holdsEveryModule(m) ? idStartOf(m, Number(fileModule) || 0) : Promise.resolve(undefined)))),
  ]);
  const candidatesOf = new Map(outside.map((f, i) => [f, candidates[i]]));
  const out: string[] = [
    "The file, .tmp_deploy/seed_<module_slug>.json (tables in any order; the import writes parents first):",
    '{ "version": 1, "entities": [',
    ...tables.map((t, i) => `  { "entity": { "table_name": "${t}" }, "records": [ … ] }${i < tables.length - 1 ? "," : ""}`),
    "] }",
    "Every record of a table carries every column listed for it, the id among them, each with a value for that record; a column the record's state leaves empty takes the empty value named. A column the platform fills is never written.",
    ...(added.length ? [`Added: ${added.join(", ")}, which the tables switch on; their records belong to records of the file (seed-data.md → "Tasks, comments and files").`] : []),
    "",
  ];
  let fileFields = false;
  for (const [index, m] of metas.entries()) {
    const never: string[] = [];
    const columns: string[] = [];
    const enums: string[] = [];
    const absent: string[] = [];
    for (const f of writtenFields(m).values()) {
      if (f.field_name === "id") continue;
      if (notInRecord(f)) { absent.push(`${f.field_name} (${f.format === "multi-reference" ? `multi-reference: its values are records of ${f.reference_table}` : f.format})`); continue; }
      if (platformFills(m, f.field_name) || ["id", "audit", "core"].includes(f.ctype)) { never.push(f.field_name); continue; }
      const notes: string[] = [f.format];
      if (isAttachedTo(f)) {
        // The family's root is the attachable entity; a table admits it when it switches it on, its base's included.
        const owners = metas.filter((t) => attachablesOf(t).includes(String(f.table_name)));
        notes.push(owners.length
          ? `the record of the file it belongs to, "<table>:<id>", such as "${owners[0].table}:${idExample(owners[0]).replace(/^"|"$/g, "")}", of ${owners.map((t) => t.table).join(", ")}; never empty. A record on one in a final state is finished itself`
          : `no table of the file switches ${f.table_name} on: seed no records of ${m.table}`);
        columns.push(`${f.field_name} (${notes.join(", ")})`);
        continue;
      }
      if (f.format === "file") {
        fileFields = true;
        notes.push('a sample file from the list below: {"sample": "<name>", "file_name": "<a name for this record>.<the sample\'s extension>"}, or {} for none');
      }
      if (f.ctype === "assignee" && f.reference_table === "roles") {
        notes.push("null: a role here puts the sample record in the queue of each of its members");
        columns.push(`${f.field_name} (${notes.join(", ")})`);
        continue;
      }
      if (isRelationship(f)) {
        if (f.ctype === "assignee" && f.reference_table === "users") notes.push('the user who seeds, {"external_id": "…"} marked below, or null: a sample record never lands in another user\'s list');
        else if (f.reference_table === "users") notes.push(`a user: {"external_id": "…"} from the list below${f.reference_filter && f.reference_filter !== "is_active" ? `, one marked ${f.reference_filter}` : ""}`);
        else if (f.reference_table === "roles") notes.push('a role: {"slug": "…"} from the list below');
        else if (f.reference_table === "modules") notes.push('a module: {"module_name": "…"} from the list below');
        else if (seeded.has(f.reference_table)) {
          const target = await metaOf(f.reference_table);
          notes.push(`the id of a record of ${f.reference_table}, such as ${idExample(target)}`);
        } else {
          const list = candidatesOf.get(f);
          const shown = list?.records.length ? list.records.map((r) => `${JSON.stringify(r.key)} (${r.label})`).join(", ") + (list.more ? ", …" : "") : "";
          notes.push(shown
            ? `the id of a record of ${f.reference_table} on the host${f.reference_filter ? ` whose ${f.reference_filter} is true` : ""}: ${shown}; pick-list.ts ${m.table}.${f.field_name} --search "<words>" finds others`
            : `the id of a record of ${f.reference_table} on the host${f.reference_filter ? ` whose ${f.reference_filter} is true` : ""}, which holds none this user may see: ${f.format === "parent" || (plainRequired(f) && String(f.default_value ?? "") === "") ? `seed no records of ${m.table}` : "write null"}`);
        }
      }
      const required = f.input_type === "required" && emptyRule(f.input_type_rule) && String(f.default_value ?? "") === "";
      if (required) notes.push("required");
      else if (f.input_type === "required" && emptyRule(f.input_type_rule)) notes.push(`default ${JSON.stringify(f.default_value)}`);
      if (!emptyRule(f.input_type_rule)) notes.push("required in some states (input_type_rule)");
      if (f.format === "parent") notes.push("never null");
      else if (!plainRequired(f) && f.format !== "file") {
        // A file field's note already names its empty value, {}.
        const empty = emptyValueOf(f.format);
        if (empty !== undefined) notes.push(`empty: ${empty}`);
      }
      columns.push(`${f.field_name} (${notes.join(", ")})`);
      if (f.format === "enum") enums.push(`${f.field_name}: ${enumValues(f).join(", ")}`);
    }
    out.push(m.table);
    if (idTypeOf(m) === "is_a" && m.base) out.push(`  a kind of ${m.base.table}: its record carries the ${m.base.table} columns too, and is written here only, never under ${m.base.table}`);
    out.push(`  id: ${idLine(m, starts[index])}`);
    out.push(`  columns: ${columns.join("; ") || "none besides the id"}`);
    if (attachablesOf(m).length) out.push(`  attachments: ${attachablesOf(m).join(", ")}; seed some on these records`);
    if (enums.length) out.push(`  enum values (write the value, never the label): ${enums.join(" | ")}`);
    out.push(`  never write (the platform fills them): ${never.join(", ") || "nothing"}`);
    if (absent.length) out.push(`  not in a record: ${absent.join("; ")}`);
    const rollups = [...fieldsOf(m).values()].filter((f) => f.ctype === "rollup" && typeof f.rollup?.link_field === "string");
    if (rollups.length) {
      const over = [...new Set(rollups.map((f) => String(f.rollup!.link_field).split(".")[0]))];
      out.push(`  rollups: ${rollups.map((f) => f.field_name).join(", ")} over ${over.join(", ")}: give the records different numbers of those, so the totals differ`);
    }
    for (const rule of rulesOf(m)) {
      const states = keptStates(rule);
      if (!states) continue;
      const col = String(rule.name);
      // The user who seeds creates every record, and an approver is someone else, as a four-eyes rule requires.
      const approver = fieldsOf(m).get(col)?.reference_table === "users" ? ", never the user who seeds" : "";
      out.push(`  stamp: write ${col} on records in ${states.join(", ")}${approver}, and null on the others; the user who seeds needs the module's admin role for such records`);
    }
    out.push("");
  }
  const pairs = statePairs(metas);
  if (pairs.length) {
    out.push("Tables whose states must agree (a parent's state and the states of its child records tell one story):");
    for (const p of pairs) out.push(`  ${p.parent.table} and ${p.child.table} (through ${p.child.table}.${p.field})`);
    out.push("");
  }
  if (usersRead) {
    const [me, rows] = usersRead;
    const users: Row[] = rows ?? [];
    out.push("Users a record may name (active users only):");
    for (const u of users) {
      if (!u.external_id) continue;
      const marks = userFilters.filter((k) => u[k] === true);
      out.push(`  {"external_id": ${JSON.stringify(u.external_id)}}  ${u.display_name ?? ""}${marks.length ? `  [${marks.join(", ")}]` : ""}${String(u.id) === me ? "  (the user who seeds: the creator of every record, so never its approver, and the one user an assignee field names)" : ""}`);
    }
    out.push("");
  }
  if (rolesRead) {
    out.push("Roles a record may name:");
    for (const r of (rolesRead as Row[]) ?? []) {
      if (r.slug) out.push(`  {"slug": ${JSON.stringify(r.slug)}}  ${r.role_name ?? ""}`);
    }
    out.push("");
  }
  if (modulesRead) {
    out.push("Modules a record may name:");
    for (const m of (modulesRead as Row[]) ?? []) {
      if (m.module_name) out.push(`  {"module_name": ${JSON.stringify(m.module_name)}}`);
    }
    out.push("");
  }
  if (fileFields) {
    out.push("Sample files a file field takes (the one that is what the record's file is):");
    for (const s of SAMPLE_FILES) out.push(`  ${s.name}  ${s.what}`);
    out.push("");
  }
  return out.join("\n");
}

async function currentUserId(): Promise<string> {
  const { code, out, err } = await transport(["semantius", "call", "crud", "getCurrentUser"], "{}");
  if (code !== 0) throw new Error(`getCurrentUser failed (exit ${code}): ${err}`);
  return String(JSON.parse(out).user_id ?? "");
}

// ─────────────────────────────── the file ───────────────────────────────

type FileTable = { table: string; records: Row[]; meta: TableMeta; ids: unknown[] };

/** The tables of a records file that carry records, each with its description and its ids as the host stores them. */
async function readSeedFile(path: string): Promise<FileTable[]> {
  const doc = readJsonFile(path);
  if (!Array.isArray(doc?.entities)) throw new Error(`${path} is not a records file: it has no "entities" list (seed-data.md → "The file")`);
  const out: FileTable[] = [];
  for (const entry of doc.entities) {
    const table = entry?.entity?.table_name;
    const records = Array.isArray(entry?.records) ? entry.records : [];
    if (typeof table !== "string" || !records.length) continue;
    const meta = await metaOf(table);
    const padded = TYPEID_KEYS.has(idTypeOf(meta));
    out.push({ table, records, meta, ids: records.map((r: Row) => (padded ? padSampleId(r.id) : r.id)) });
  }
  return out;
}

/** The stored rows of `ids`, by id. */
async function storedRows(table: string, ids: ReadonlyArray<unknown>, select: ReadonlyArray<string>): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  const columns = [...new Set(["id", ...select])].join(",");
  for (const part of chunk(ids.filter((id) => id !== null && id !== undefined) as Array<string | number>)) {
    for (const row of (await pgRequest("GET", `/${table}?select=${columns}&${inFilter("id", part)}`)) ?? []) out.set(String(row.id), row);
  }
  return out;
}

/**
 * The tables of the file with children before their parents (and an extension before its base). A record's parent in
 * `attached_to` is a parent too: deleting it deletes the records attached to it.
 */
function childrenFirst(tables: ReadonlyArray<FileTable>): FileTable[] {
  const names = new Set(tables.map((t) => t.table));
  const parentsOf = (t: FileTable): string[] => [
    ...[...writtenFields(t.meta).values()].filter((f) => isRelationship(f) && f.reference_table !== t.table && names.has(f.reference_table)).map((f) => f.reference_table),
    ...(t.meta.base && names.has(t.meta.base.table) ? [t.meta.base.table] : []),
    ...t.records.map((r) => String(r?.attached_to ?? "").split(":")[0]).filter((p) => p && p !== t.table && names.has(p)),
  ];
  const done: FileTable[] = [];
  const left = [...tables];
  while (left.length) {
    // a table no table still left points at has no children left
    const i = left.findIndex((t) => !left.some((o) => o !== t && parentsOf(o).includes(t.table)));
    done.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return done;
}

// ─────────────────────────────── --prepare ───────────────────────────────

/** The import copy of a records file, beside it: `seed_crm.json` → `seed_crm.import.json`. */
export const importPathOf = (path: string): string => (path.endsWith(".json") ? `${path.slice(0, -5)}.import.json` : `${path}.import.json`);

/**
 * Before the import: every email address is at a subdomain of example.com (`checkEmails`), and each sample file a record
 * names is one of sample-files/ with a `file_name` in its extension. Writes the import copy, the file with those
 * values replaced by the files' bytes, which the import reads; the file itself stays as it is written. Throws with every
 * problem and writes nothing then. It reads the file and sample-files/ only, so it needs no host.
 */
export function prepareSeed(path: string): string {
  const emails = checkEmails(path);
  const doc = readJsonFile(path);
  const wrong: string[] = [];
  let filled = 0;
  for (const entry of doc.entities) {
    const table = String(entry?.entity?.table_name ?? "?");
    for (const record of Array.isArray(entry?.records) ? entry.records : []) {
      for (const [column, value] of Object.entries(record ?? {})) {
        if (!isSampleRef(value)) continue;
        const problem = sampleProblem(value);
        if (problem) { wrong.push(`${table}.${column} of ${JSON.stringify(record.id)}: ${problem}`); continue; }
        record[column] = sampleFile(value);
        filled++;
      }
    }
  }
  if (wrong.length) {
    throw new Error(
      `${wrong.length} sample file(s) cannot be filled in; nothing was written:\n${wrong.map((w) => `  - ${w}`).join("\n")}\n` +
      `Name one of the sample files --describe lists, with a file_name in its extension: {"sample": "contract.pdf", "file_name": "msa-adobe-2026.pdf"}. The files: ${SAMPLE_FILES.map((s) => s.name).join(", ")}.`,
    );
  }
  writeFileSync(importPathOf(path), JSON.stringify(doc));
  return [emails, `Sample files: ${filled} filled in.`, `Import copy: ${importPathOf(path)}`].join("\n");
}

// ─────────────────────────────── attached records ───────────────────────────────

/**
 * Before the import: each record of tasks, comments or files, or of a kind of one (an `is_a` subtype such as project
 * tasks), names the record of the file it belongs to in `attached_to`, `<table>:<id>`, of a table of the file that
 * switches that entity on. The platform lets a record have no parent, so a person may make one without, but a sample
 * record always has one (seed-data.md → "Tasks, comments and files"). The file names only tables, so this reads their
 * entities from the host. Throws with every record that has no such parent.
 */
export async function checkAttached(path: string): Promise<string> {
  const doc = readJsonFile(path);
  if (!Array.isArray(doc?.entities)) throw new Error(`${path} is not a records file: it has no "entities" list (seed-data.md → "The file")`);
  const tables: Array<{ table: string; records: Row[] }> = doc.entities
    .map((e: Row) => ({ table: String(e?.entity?.table_name ?? ""), records: Array.isArray(e?.records) ? e.records : [] }))
    .filter((t: { table: string }) => t.table);
  const metas = new Map<string, TableMeta>();
  await Promise.all(tables.map(async (t) => metas.set(t.table, await metaOf(t.table))));
  const ids = new Map(tables.map((t) => [t.table, new Set(t.records.map((r) => String(r?.id ?? "")))]));
  const wrong: string[] = [];
  let checked = 0;
  for (const t of tables) {
    const root = rootOf(metas.get(t.table)!);
    if (root.entity.attachable !== true || !t.records.length) continue;
    const owners = tables.filter((o) => attachablesOf(metas.get(o.table)!).includes(root.table)).map((o) => o.table);
    if (!owners.length) {
      wrong.push(`${t.table}: no table of the file switches ${root.table} on, so none of its ${t.records.length} record(s) can belong to one: seed none of them`);
      continue;
    }
    for (const r of t.records) {
      checked++;
      const where = `${t.table} ${JSON.stringify(r?.id)}`;
      const ref = typeof r?.attached_to === "string" ? r.attached_to : "";
      const at = ref.indexOf(":");
      if (at <= 0) {
        wrong.push(`${where}: attached_to ${r?.attached_to === undefined ? "is missing" : `is ${JSON.stringify(r.attached_to)}`}; it names the record of ${owners.join(" or ")} it belongs to`);
        continue;
      }
      const [table, id] = [ref.slice(0, at), ref.slice(at + 1)];
      if (!owners.includes(table)) {
        wrong.push(`${where}: attached_to "${ref}" names ${table}, which ${ids.has(table) ? `does not switch ${root.table} on` : "the file does not seed"}; it names a record of ${owners.join(" or ")}`);
      } else if (!ids.get(table)!.has(id)) {
        wrong.push(`${where}: attached_to "${ref}" names no record of ${table} in the file`);
      }
    }
  }
  if (wrong.length) {
    throw new Error(
      `${wrong.length} problem(s) with the records tasks, comments and files are attached to; nothing was written:\n${wrong.map((w) => `  - ${w}`).join("\n")}\n` +
      'A record of tasks, comments or files, or of a kind of one, belongs to a record of the file: "attached_to": "<table>:<id>", with the id as that record writes it, of a table that switches it on. Never "", and never a record the file does not seed (seed-data.md → "Tasks, comments and files").',
    );
  }
  return `Attached records: ${checked} checked, each attached to a record of the file.`;
}

// ─────────────────────────────── version and columns ───────────────────────────────

/** Before the import: the file is a records file of version 1, the one the import reads (seed-data.md → "The file"). */
export function checkVersion(path: string): void {
  const doc = readJsonFile(path);
  if (doc?.version === 1) return;
  const has = doc && typeof doc === "object" && "version" in doc ? ` (it has ${JSON.stringify(doc.version)})` : "";
  throw new Error(`${path} has no "version": 1${has}; add it as the first key: { "version": 1, "entities": [ … ] }. Nothing was written.`);
}

/**
 * Before the import: each record of a table carries every column `--describe` lists for it, so a value is never lost by
 * taking a column out of a table's records to get past the import's check (seed-data.md → "Columns"). The file names
 * only tables, so this reads their entities from the host. Throws with every column a record leaves out.
 * `attached_to` is `checkAttached`'s.
 */
export async function checkColumns(path: string): Promise<string> {
  const doc = readJsonFile(path);
  if (!Array.isArray(doc?.entities)) throw new Error(`${path} is not a records file: it has no "entities" list (seed-data.md → "The file")`);
  const wrong: string[] = [];
  let checked = 0;
  for (const entry of doc.entities) {
    const table = entry?.entity?.table_name;
    const records: Row[] = Array.isArray(entry?.records) ? entry.records : [];
    if (typeof table !== "string" || !records.length) continue;
    const m = await metaOf(table);
    for (const f of recordColumns(m)) {
      if (isAttachedTo(f)) continue;
      checked++;
      const without = records.filter((r) => !(r && typeof r === "object" && f.field_name in r));
      if (!without.length) continue;
      const empty = plainRequired(f) ? undefined : emptyValueOf(f.format);
      const what = `write its value in each record${empty === undefined ? "" : `; where the record's state leaves it empty, ${empty}`}`;
      const ids = without.slice(0, 5).map((r) => JSON.stringify(r?.id)).join(", ") + (without.length > 5 ? ", …" : "");
      wrong.push(without.length === records.length
        ? `${table}.${f.field_name} is in no record: ${what}; never take a column out to get past the check`
        : `${table}.${f.field_name} is missing from ${without.length} of ${records.length} record(s) (${ids}): ${what}; never take the column out of the other records`);
    }
  }
  if (wrong.length) {
    throw new Error(
      `${wrong.length} column(s) left out of records; nothing was written:\n${wrong.map((w) => `  - ${w}`).join("\n")}\n` +
      'Every record of a table carries every column --describe lists for it, with a value for that record (seed-data.md → "Columns").',
    );
  }
  return `Columns: ${checked} checked, each carried by every record.`;
}


// ─────────────────────────────── email addresses ───────────────────────────────

const ADDRESS = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

/**
 * Sample data never reaches a real inbox: every email address in the file, in any column, is at a subdomain of
 * example.com (`support@adobe.example.com`), which receives no mail. Throws with every other address. It reads
 * the file only, so it runs before the import and needs no host.
 */
export function checkEmails(path: string): string {
  const doc = readJsonFile(path);
  if (!Array.isArray(doc?.entities)) throw new Error(`${path} is not a records file: it has no "entities" list (seed-data.md → "The file")`);
  const wrong: string[] = [];
  let seen = 0;
  const walk = (value: unknown, where: string): void => {
    if (typeof value === "string") {
      for (const m of value.matchAll(ADDRESS)) {
        seen++;
        if (!m[1].toLowerCase().endsWith(".example.com")) wrong.push(`${where}: ${m[0]}`);
      }
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, Array.isArray(value) ? where : `${where}.${k}`);
    }
  };
  for (const entry of doc.entities) {
    const table = String(entry?.entity?.table_name ?? "?");
    for (const record of Array.isArray(entry?.records) ? entry.records : []) {
      for (const [column, value] of Object.entries(record ?? {})) {
        if (column !== "id") walk(value, `${table}.${column} of ${JSON.stringify(record.id)}`);
      }
    }
  }
  if (wrong.length) {
    throw new Error(
      `${wrong.length} email address(es) could reach a real inbox; nothing was written:\n${wrong.map((w) => `  - ${w}`).join("\n")}\n` +
      "Write each at a subdomain of example.com, named after the company: support@adobe.example.com, ana.silva@globex.example.com. Never at example.com itself.",
    );
  }
  return `Email addresses: ${seen} checked, all at a subdomain of example.com.`;
}

// ─────────────────────────────── --report ───────────────────────────────

/**
 * After the import: what the host holds of the file, what the platform filled in, and how parent and child
 * states stand. It reports and never blocks: a line under "Look at" is for the final response, not a failure.
 */
export async function reportSeed(path: string): Promise<string> {
  const tables = await readSeedFile(path);
  const out: string[] = [];
  const look: string[] = [];
  const rows = new Map<string, Map<string, Row>>();
  let total = 0;
  let notOnHost = 0;

  for (const t of tables) {
    const filled = [...fieldsOf(t.meta).values()].filter((f) => f.field_name !== "id" && !["audit", "core"].includes(f.ctype) && platformFills(t.meta, f.field_name));
    const state = fieldsOf(t.meta).has("workflow_state") ? ["workflow_state"] : [];
    const relationships = [...writtenFields(t.meta).values()].filter((f) => isRelationship(f) && !isNamed(f)).map((f) => f.field_name);
    const stored = await storedRows(t.table, t.ids, [...filled.map((f) => f.field_name), ...state, ...relationships]);
    rows.set(t.table, stored);
    total += stored.size;
    const missing = t.ids.filter((id) => !stored.has(String(id)));
    notOnHost += missing.length;
    if (missing.length) {
      out.push(`✗ ${t.table}: ${stored.size} of ${t.ids.length} records are on the host`);
      look.push(`${t.table}: ${missing.length} record(s) of the file are not on the host (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}); run the import again`);
    } else out.push(`✓ ${t.table}: ${stored.size} record${stored.size === 1 ? "" : "s"}`);
    for (const f of filled) {
      const values = [...stored.values()].map((r) => JSON.stringify(r[f.field_name]));
      const distinct = new Set(values);
      if (stored.size < 2) { out.push(`    ${f.field_name}: ${values[0] ?? "no record"} (one record, nothing to compare)`); continue; }
      // the user, the day or the time of the import is one value on every record of one import
      const stamp = JSON.stringify(rulesOf(t.meta).find((r) => r?.name === f.field_name)?.jsonlogic ?? null);
      if (distinct.size === 1 && /"var":"\$(user_id|now|today)"/.test(stamp)) {
        out.push(`    ${f.field_name}: ${values[0]} on every record, as one import writes it`);
        continue;
      }
      out.push(`    ${f.field_name}: ${distinct.size} distinct value(s)`);
      if (distinct.size === 1) look.push(`${t.table}.${f.field_name} holds ${values[0]} on every record: ${f.ctype === "rollup" ? "give the records different numbers of child records" : "check the rule that fills it, or the values it reads"}`);
    }
  }

  for (const p of statePairs(tables.map((t) => t.meta))) {
    const parents = rows.get(p.parent.table);
    const children = rows.get(p.child.table);
    if (!parents || !children) continue;
    const byState = new Map<string, Map<string, number>>();
    const withChildren = new Map<string, number>();
    for (const child of children.values()) {
      const parent = parents.get(String(child[p.field]));
      if (!parent) continue;
      const s = String(parent.workflow_state);
      const counts = byState.get(s) ?? new Map<string, number>();
      counts.set(String(child.workflow_state), (counts.get(String(child.workflow_state)) ?? 0) + 1);
      byState.set(s, counts);
      withChildren.set(String(parent.id), 1);
    }
    out.push(`${p.parent.table} and their ${p.child.table}, by state:`);
    const states = [...new Set([...parents.values()].map((r) => String(r.workflow_state)))];
    for (const s of states) {
      const all = [...parents.values()].filter((r) => String(r.workflow_state) === s);
      const without = all.filter((r) => !withChildren.has(String(r.id))).length;
      const counts = [...(byState.get(s) ?? new Map()).entries()].map(([c, n]) => `${c} ×${n}`).join(", ");
      out.push(`    ${s} (${all.length}): ${counts || `no ${p.child.table}`}${counts && without ? `; ${without} without ${p.child.table}` : ""}`);
    }
  }

  out.push("", `Report finished: ${total} record(s) in ${tables.length} table(s) on the host.`);
  if (look.length) out.push("Look at:", ...look.map((l) => `  - ${l}`));
  if (!notOnHost) forgetSeedRuns(path);
  // What comes next is said here, in the output the agent has just read: the one step with no tool call after it.
  out.push(
    "",
    notOnHost
      ? `Not finished: ${notOnHost} record(s) of the file are not on the host. Run the seed command again; send it as your next tool call.`
      : "This was the last step. Your next response is the response after the seed itself (build-module.md → \"After the seed\"): write it now. " +
        `Its sample-data line is: "Generated ${total} sample record${total === 1 ? "" : "s"}." with no count per table` +
        `${look.length ? ", followed by each line under Look at" : ""}. ` +
        "Any other message sent first (that the records are in, that the handover comes next) ends the turn before the user has the result.",
  );
  return out.join("\n");
}

// ─────────────────────────────── --clear ───────────────────────────────

/**
 * Deletes the file's records, children first. A record with a sample id is the file's own. A record with any
 * other key (a junction's number) is deleted only while it still holds the relationships the file gave it by id: a
 * difference means the record is not the one the file wrote, and that table is left alone. A relationship that names
 * a user, a role or a module by key (`NAMED_BY`) is not compared. A record the file attaches to a record (tasks,
 * comments and files, whose tables hold every module's records) is deleted only while it is attached where the file
 * says, whatever its key. The records deleted are counted from each delete's answer, and a delete that removes fewer
 * records than it names stops the clear.
 */
export async function clearSeed(path: string): Promise<string> {
  const tables = childrenFirst(await readSeedFile(path));
  const out: string[] = [];
  let deleted = 0;
  for (const t of tables) {
    const relationships = [...writtenFields(t.meta).values()].filter((f) => isRelationship(f) && !isNamed(f));
    const attached = t.records.some((r) => typeof r?.attached_to === "string" && r.attached_to !== "");
    const stored = await storedRows(t.table, t.ids, [...relationships.map((f) => f.field_name), ...(attached ? ["attached_to"] : [])]);
    if (!stored.size) { out.push(`  ${t.table}: nothing to delete`); continue; }
    if (attached) {
      const elsewhere = t.records.filter((r, i) => {
        const row = stored.get(String(t.ids[i]));
        return row && String(row.attached_to ?? "") !== padRef(r.attached_to);
      });
      if (elsewhere.length) {
        throw new Error(`${t.table}: ${elsewhere.length} record(s) with the file's ids (${elsewhere.slice(0, 5).map((r) => r.id).join(", ")}) are attached to other records than the file gave them, so they are not the records it wrote. Nothing was deleted from ${t.table} or the tables after it; ${deleted} record(s) were deleted before. Stop and tell the user.`);
      }
    }
    if (!TYPEID_KEYS.has(idTypeOf(t.meta))) {
      const padFor = new Map<string, boolean>();
      for (const f of relationships) padFor.set(f.field_name, TYPEID_KEYS.has(idTypeOf(await metaOf(f.reference_table))));
      const other = t.records.filter((r, i) => {
        const row = stored.get(String(t.ids[i]));
        return row && relationships.some((f) => f.field_name in r && String(row[f.field_name]) !== String(padFor.get(f.field_name) ? padSampleId(r[f.field_name]) : r[f.field_name]));
      });
      if (other.length) {
        throw new Error(`${t.table}: ${other.length} record(s) with the file's ids (${other.slice(0, 5).map((r) => r.id).join(", ")}) hold other relationships than the file gave them, so they are not the records it wrote. Nothing was deleted from ${t.table} or the tables after it; ${deleted} record(s) were deleted before. Stop and tell the user.`);
      }
    }
    // The count is what each DELETE answers with, the rows it removed. The user has just read these rows, so a
    // delete that removes fewer has no error to show: the edit permission is missing, a row was deleted meanwhile,
    // or an is_a or has_a record was skipped as a whole.
    let removed = 0;
    for (const part of chunk([...stored.keys()])) {
      let answer: unknown;
      try { answer = await pgRequest("DELETE", `/${t.table}?${inFilter("id", part)}`); }
      catch (e) {
        throw new Error(`${t.table}: the platform refused the delete (${e instanceof Error ? e.message : e}). ${deleted} record(s) were deleted before it; the tables after ${t.table} still hold theirs. Stop and tell the user.`);
      }
      const gone = Array.isArray(answer) ? answer.length : 0;
      removed += gone;
      deleted += gone;
      if (gone < part.length) {
        throw new Error(`${t.table}: the delete of ${part.length} record(s) removed ${gone}, with no error: this user read these records just before, so the edit permission is missing, a record was deleted meanwhile, or an is_a or has_a record was skipped as a whole. ` +
          `${deleted} record(s) were deleted, ${removed} of them from ${t.table}; ${t.table} and the tables after it still hold theirs. Stop and tell the user.`);
      }
    }
    out.push(`  ${t.table}: ${removed} record(s) deleted`);
  }
  out.push("", `Clear finished: ${deleted} record(s) deleted. Nothing was seeded: import the file again to write them.`);
  return out.join("\n");
}

// ─────────────────────────────── runs ───────────────────────────────

/** The seed command runs this many times for one file without a finished report; the next run is refused. */
export const SEED_RUN_LIMIT = 10;
/** Beside the records file, so a run of another file or another build never counts against this one. */
const runsFileOf = (path: string): string => join(dirname(path), "seed-runs.json");

function readRuns(path: string): Record<string, number> {
  try {
    const doc = JSON.parse(readFileSync(runsFileOf(path), "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/**
 * Counts one run of the seed command for `path` (its first step, `--prepare`, starts every run). Returns the text that
 * refuses the run once `SEED_RUN_LIMIT` runs have gone by without a finished report, and null otherwise. A seed that loops
 * (fix the file, run again, the same platform refusal) ends here, in code, whatever the agent makes of the last answer.
 */
export function countSeedRun(path: string): string | null {
  const runs = readRuns(path);
  const key = basename(path);
  const done = Number(runs[key]) || 0;
  if (done >= SEED_RUN_LIMIT) {
    return `SEED STOPPED: the seed command has run ${done} times for ${key} without a finished report, so it runs no more. ` +
      `Do not run it again, and write nothing to the tables by hand. Say in the response after the seed which tables hold records and what stopped the rest ` +
      `(build-module.md → "After the seed"). Only the user can allow more runs: they delete ${runsFileOf(path)}.`;
  }
  runs[key] = done + 1;
  try { writeFileSync(runsFileOf(path), JSON.stringify(runs, null, 2)); } catch { /* a count that cannot be kept never blocks a seed */ }
  return null;
}

/** A finished report ends the count of `path`: the seed is complete. */
export function forgetSeedRuns(path: string): void {
  const runs = readRuns(path);
  const key = basename(path);
  if (!(key in runs)) return;
  delete runs[key];
  try {
    if (Object.keys(runs).length) writeFileSync(runsFileOf(path), JSON.stringify(runs, null, 2));
    else rmSync(runsFileOf(path), { force: true });
  } catch { /* nothing to keep */ }
}

// ─────────────────────────────── CLI ───────────────────────────────

/** The command line; returns its exit code. */
export async function main(argv: string[], print: (text: string) => void = console.log, printError: (text: string) => void = console.error): Promise<number> {
  const arg = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const describe = arg("--describe");
  const prepare = arg("--prepare");
  const report = arg("--report");
  const clear = arg("--clear");
  try {
    if (describe) print(await describeTables(describe.split(",")));
    else if (prepare) {
      const stopped = countSeedRun(prepare);
      if (stopped) {
        print(stopped);
        return 5;
      }
      checkVersion(prepare);
      // The attached records and the columns are checked together, so one run names every problem of both.
      const answers = await Promise.allSettled([checkAttached(prepare), checkColumns(prepare)]);
      const failed = answers.filter((a): a is PromiseRejectedResult => a.status === "rejected").map((a) => (a.reason instanceof Error ? a.reason.message : String(a.reason)));
      if (failed.length) throw new Error(failed.join("\n\n"));
      const [attached, columns] = answers.map((a) => (a as PromiseFulfilledResult<string>).value);
      print(`${attached}\n${columns}\n${prepareSeed(prepare)}`);
    }
    else if (report) print(await reportSeed(report));
    else if (clear) print(await clearSeed(clear));
    else {
      printError("Usage: bun seed-lib.ts --describe <table>[,<table>…] | --prepare <file> | --report <file> | --clear <file>");
      return 1;
    }
    return 0;
  } catch (err) {
    printError(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
