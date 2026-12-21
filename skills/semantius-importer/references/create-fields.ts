/**
 * Bulk field creation for the semantius-importer skill.
 *
 * Reads `./mapping.json` (schema-mapping.md section 8) and creates every
 * column with disposition "create" through ONE `semantius call crud
 * create_field` per batch of up to BATCH_SIZE (100) fields: `data` is an
 * ARRAY of field objects. The typed tool takes heterogeneous items (one row
 * carries `enum_values`, another `precision`, another `reference_table`;
 * the server sends `?columns=<union>` with `Prefer: missing=default`, so a
 * key omitted from an item takes the column default) and inserts the whole
 * batch in one request and one transaction — all-or-nothing per call.
 * No `field_order` by default: the platform appends each new field after the
 * entity's existing ones in array order, and the array follows the mapping's
 * column order, so the CSV order becomes the display order. A column carries
 * `field_order` only when the user asked for a specific position; it is then
 * sent verbatim. This replaces the old one-call-per-field runner (pool of 5).
 *
 * - Idempotent: live fields are read first; columns whose field_name already
 *   exists are skipped (safe re-run; read-before-create).
 * - Transient-tolerant: exit 3 (transport failure, CLI retries exhausted) is
 *   retried per batch up to 3 times with 1s/3s/9s backoff - the same policy
 *   as import.template.ts. Before each retry the live fields are RE-READ and
 *   names that already landed are dropped from the batch (a lost response is
 *   the common exit-3 case; a blind resend would 409 on the rows that landed
 *   and fail the whole batch).
 * - Fail-fast on real errors: exit 4 (validation - a bad mapping) and exit 5
 *   (auth) never retry; a failed batch landed NOTHING (one transaction), every
 *   field of it is reported "failed" with the platform's first stderr line,
 *   later batches are "not-run", and the run exits 1 (5 on auth). There is
 *   deliberately no per-field fallback loop: fix the cause and re-run — the
 *   read-before-create skips whatever landed.
 * - Refuses, before anything else and in a dry run too, a mapping with an
 *   open question: an entry of `questions` without an `answer` (SKILL.md
 *   writing convention 7). Each one is named; the run exits 1.
 * - Refuses next, in a dry run too, a column left as an
 *   enum whose values are all dates, all numbers with at least one decimal,
 *   or numbers in a column whose name says it holds an amount: a date, a real
 *   number or an amount never becomes an enum (schema-mapping.md section 3).
 *   Each such column is named with the format to set; the run exits 1.
 * - Refuses next, in a dry run too, an enum column whose entries break
 *   use-semantius fields.md → "Enum values and labels" and "Enum colors": a
 *   plain value, an entry without a label, an icon or a color, a color that is
 *   not a lowercase hex or "none", two entries with one color, and the color
 *   "none" on a workflow_state, on an enum of six or fewer entries, or beside a
 *   color. Each problem is named; the run exits 1. "none" says that no icon or
 *   no color fits, and the payload leaves it out.
 * - Verified: after the batches succeed the live fields are read AGAIN and
 *   every requested name must be present (never trust the create response).
 * - Loud: every field gets a row in the final table - field, status
 *   (ok / failed / skipped-exists / not-run), exit code, first stderr line.
 *   No error is ever swallowed.
 *
 * Run FROM THE SESSION CWD (repo root), by path — never `cd` into the run folder:
 *   bun run .tmp_import/run-<ts>/create-fields.ts            # create the fields
 *   bun run .tmp_import/run-<ts>/create-fields.ts --dry-run  # print the exact bulk payload(s), no writes
 * Every call spawns `semantius call`, and the CLI reads its `.env` from the
 * spawning shell's cwd (preflight check 1). mapping.json resolves via
 * import.meta.url, so this file never needs the run folder as cwd.
 */
import { readFileSync } from "node:fs";

// The child inherits process.cwd(); the CLI reads `.env` from there. Printed on
// exit 5 so a run started from inside the run folder names its likely cause.
const AUTH_HINT = `hint: semantius reads .env from the current working directory (${process.cwd()}); run this script from the session cwd by path (bun run .tmp_import/run-<ts>/create-fields.ts), never from inside the run folder.`;

type ColumnSpec = {
  header: string;
  field_name: string;
  format: string;
  empty_value?: string | number | boolean | null;
  bool_pair?: { true: string; false: string };
  disposition?: "create" | "exists" | "label" | "skip";
  reason?: string;
  title?: string;
  precision?: number;
  // An entry is an object with a value, a label, a color and an icon, and an optional description; records store the
  // value. "none" as the icon or the color says that none fits, and is not sent. A plain value is refused.
  enum_values?: Array<string | { value: string; label: string; description?: string; color?: string; icon?: string }>;
  input_type?: string;
  field_order?: number;
  reference_table?: string;
  reference_delete_mode?: string;
  unique_value?: boolean;
  searchable?: boolean;
  default_value?: string;
};

type Question = { question: string; answer?: string | string[] | null };
type Mapping = { table: string; columns: ColumnSpec[]; questions?: Question[] };

const DRY_RUN = process.argv.includes("--dry-run");
/** Fields per create_field call. 100 keeps one DDL-heavy transaction bounded; lower it if a call is slow. */
const BATCH_SIZE = 100;

const M: Mapping = JSON.parse(
  readFileSync(new URL("./mapping.json", import.meta.url), "utf8"),
);

// The question ledger: no dry run and no write while a question is unanswered.
const openQuestions = (M.questions ?? []).filter((q) => q.answer === undefined || q.answer === null);
if (openQuestions.length) {
  console.error(`refused  mapping.json has ${openQuestions.length} open question(s); ask them and record each answer first (render-plan.ts lists them):`);
  for (const q of openQuestions) console.error(`  - ${q.question}`);
  process.exit(1);
}

const toCreate = M.columns.filter((c) => c.disposition === "create");

if (toCreate.length === 0) {
  console.log(`no columns with disposition "create" in mapping.json - nothing to do`);
  process.exit(0);
}

const AMOUNT = /(^|_)(amount|price|cost|total|subtotal|fee|balance|salary|wage|revenue|spend|budget|tax|discount|payment|charge|usd|eur|gbp|chf)s?(_|$)/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;

/** Why a column must not be an enum (its values are dates, real numbers or an amount), or null when it may be one. */
function notAnEnum(c: ColumnSpec): string | null {
  if (c.format !== "enum" || !c.enum_values?.length) return null;
  const values = c.enum_values.map((e) => (typeof e === "object" ? e.value : e).trim()).filter(Boolean);
  if (!values.length) return null;
  if (values.every((v) => ISO_DATE.test(v))) return `every value is a date: set "format": "${values.some((v) => v.length > 10) ? "date-time" : "date"}"`;
  if (!values.every((v) => PLAIN_NUMBER.test(v))) return null;
  if (values.some((v) => v.includes("."))) return 'every value is a real number: set "format": "number" with "precision"';
  const names = `${c.field_name} ${c.header}`.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return AMOUNT.test(names) ? 'it holds an amount: set "format": "number" with "precision"' : null;
}

const notEnums = toCreate.flatMap((c) => { const why = notAnEnum(c); return why ? [`refused  ${c.field_name}: a date, a real number or an amount never becomes an enum; ${why} in mapping.json and remove "enum_values"`] : []; });
if (notEnums.length) {
  for (const line of notEnums) console.error(line);
  process.exit(1);
}

/** What an entry writes for its icon or its color when none fits; `rowFor` leaves it out of the payload. */
const NONE = "none";
const HEX = /^#[0-9a-f]{6}$/;
/** The most entries an enum that is not about states or levels takes colors for. */
const COLORED_ENTRIES = 6;
const RULES = 'use-semantius fields.md, "Enum values and labels" and "Enum colors"';

/** Each way the entries of an enum column break the rules of `RULES`, one line each; empty when they follow them. */
function entryProblems(c: ColumnSpec): string[] {
  if (c.format !== "enum" || !c.enum_values?.length) return [];
  const all = c.enum_values;
  const quoted = (values: unknown[]) => values.map((v) => `"${v}"`).join(", ");
  const out: string[] = [];
  const plain = all.filter((e) => !e || typeof e !== "object");
  if (plain.length) out.push(`${quoted(plain)} ${plain.length === 1 ? "is a plain value" : "are plain values"}, which the web app shows raw; write each entry as {"value", "label", "color", "icon"}`);
  const objs = all.filter((e): e is Record<string, any> & { value: string } => !!e && typeof e === "object");
  const lacking = (key: string) => objs.filter((e) => typeof e[key] !== "string" || e[key].trim() === "").map((e) => e.value);
  const noLabel = lacking("label"), noIcon = lacking("icon"), noColor = lacking("color");
  if (noLabel.length) out.push(`${quoted(noLabel)} ${noLabel.length === 1 ? "has" : "have"} no label`);
  if (noIcon.length) out.push(`${quoted(noIcon)} ${noIcon.length === 1 ? "has" : "have"} no icon; write "${NONE}" when no Lucide icon fits`);
  if (noColor.length) out.push(`${quoted(noColor)} ${noColor.length === 1 ? "has" : "have"} no color`);
  const bad = objs.filter((e) => typeof e.color === "string" && e.color.trim() !== "" && e.color !== NONE && !HEX.test(e.color));
  if (bad.length) out.push(`${quoted(bad.map((e) => e.color))} ${bad.length === 1 ? "is not a color" : "are not colors"} as the rules write them: a lowercase hex of six digits, such as "#3b82f6"`);
  const byColor = new Map<string, string[]>();
  for (const e of objs) if (typeof e.color === "string" && HEX.test(e.color)) byColor.set(e.color, [...(byColor.get(e.color) ?? []), e.value]);
  for (const [color, values] of byColor) if (values.length > 1) out.push(`${quoted(values)} share the color ${color}; no two entries of an enum share a color`);
  const none = objs.filter((e) => e.color === NONE).length;
  if (none && (c.field_name === "workflow_state" || all.length <= COLORED_ENTRIES || none < all.length)) {
    out.push(`the color "${NONE}" goes on every entry of an enum of more than ${COLORED_ENTRIES} entries that are not states or levels, and never on a workflow_state`);
  }
  return out.map((line) => `refused  ${c.field_name}: ${line} (${RULES})`);
}

const badEntries = toCreate.flatMap(entryProblems);
if (badEntries.length) {
  for (const line of badEntries) console.error(line);
  process.exit(1);
}

/** An enum entry as the platform stores it: an icon or a color of "none" is left out. */
const withoutNone = (e: NonNullable<ColumnSpec["enum_values"]>[number]) =>
  (e && typeof e === "object" ? Object.fromEntries(Object.entries(e).filter(([k, v]) => !((k === "icon" || k === "color") && v === NONE))) : e);

function titleCase(name: string): string {
  return name.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** One create_field record (the item that goes into the `data` array). */
function rowFor(c: ColumnSpec): Record<string, unknown> {
  const data: Record<string, unknown> = {
    table_name: M.table,
    field_name: c.field_name,
    title: c.title ?? titleCase(c.field_name),
    format: c.format,
    width: "default",
    input_type: c.input_type ?? "default",
  };
  if (typeof c.field_order === "number") data.field_order = c.field_order;
  if (typeof c.precision === "number" && c.format === "number") data.precision = c.precision;
  if (c.enum_values) data.enum_values = c.enum_values.map(withoutNone);   // the entries as the mapping has them, without "none"
  if (c.reference_table) {
    // As the mapping has it: a live field's value may carry a pick-list filter after a colon (users:is_active).
    data.reference_table = c.reference_table;
    data.reference_delete_mode = c.reference_delete_mode ?? "restrict";
  }
  if (c.unique_value) data.unique_value = true;
  // Sent every time: when it is left out the platform makes text and multiline searchable, which on a table with
  // records rewrites the table to build its search index.
  data.searchable = c.searchable === true;
  if (c.default_value !== undefined) data.default_value = c.default_value;
  return data;
}

function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

async function call(tool: string, payload: unknown): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["semantius", "call", "crud", tool], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  proc.stdin.write(JSON.stringify(payload));
  proc.stdin.end();
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

if (DRY_RUN) {
  const batches = chunk(toCreate.map(rowFor), BATCH_SIZE);
  for (const rows of batches) console.log(JSON.stringify({ data: rows }, null, 2));
  console.error(
    `dry run: ${toCreate.length} create_field payload(s) for table "${M.table}" in ${batches.length} bulk call(s) of up to ${BATCH_SIZE}, nothing written`,
  );
  process.exit(0);
}

/** Names of the fields currently live on the entity (exit 5 → exit 5; any other failure → exit 1, refuse to create blind). */
async function liveFieldNames(): Promise<Set<string>> {
  const live = await call("read_field", { filters: `table_name=eq.${M.table}` });
  if (live.code !== 0) {
    console.error(`read_field failed (exit ${live.code}) - refusing to create blind:\n${live.stderr || live.stdout}`);
    if (live.code === 5) console.error(AUTH_HINT);
    process.exit(live.code === 5 ? 5 : 1);
  }
  return new Set((JSON.parse(live.stdout) as { field_name: string }[]).map((f) => f.field_name));
}

// Idempotency: skip field names that already exist on the live entity.
const existing = await liveFieldNames();

type Result = { status: "ok" | "failed" | "skipped-exists" | "not-run"; code?: number; error?: string };
const results = new Map<string, Result>();
const queue: ColumnSpec[] = [];

for (const c of toCreate) {
  if (existing.has(c.field_name)) results.set(c.field_name, { status: "skipped-exists" });
  else queue.push(c);
}

const firstLine = (s: string): string => s.split("\n").find((l) => l.trim()) ?? "";

/**
 * One bulk create_field call for a batch, with the exit-3 retry policy. Returns
 * the final CLI result; `batch` may shrink between attempts when a re-read shows
 * that some (or all) of its fields landed despite the transport failure.
 */
async function createBatch(batch: ColumnSpec[]): Promise<{ code: number; stdout: string; stderr: string; sent: ColumnSpec[] }> {
  let pending = batch;
  let res = await call("create_field", { data: pending.map(rowFor) });
  for (let attempt = 1; res.code === 3 && attempt <= 3; attempt++) {
    const delay = 1000 * 3 ** (attempt - 1);
    console.error(`  transient  batch of ${pending.length} (exit 3), retry ${attempt}/3 in ${delay / 1000}s`);
    await new Promise((r) => setTimeout(r, delay));
    const landed = await liveFieldNames();                 // re-read: never resend rows that already landed
    pending = pending.filter((c) => !landed.has(c.field_name));
    if (pending.length === 0) return { code: 0, stdout: "[]", stderr: "", sent: [] };
    res = await call("create_field", { data: pending.map(rowFor) });
  }
  return { ...res, sent: pending };
}

const batches = chunk(queue, BATCH_SIZE);
let authFailure = false;
let stopped = false;

for (const [i, batch] of batches.entries()) {
  if (stopped) { for (const c of batch) results.set(c.field_name, { status: "not-run" }); continue; }
  const res = await createBatch(batch);
  if (res.code === 0) {
    for (const c of batch) results.set(c.field_name, { status: "ok" });
    console.error(`  ok       batch ${i + 1}/${batches.length}: ${batch.length} field(s) in one create_field call`);
  } else {
    const error = firstLine(res.stderr || res.stdout);
    for (const c of batch) results.set(c.field_name, { status: "failed", code: res.code, error });
    console.error(`  FAILED   batch ${i + 1}/${batches.length} (${batch.length} field(s), exit ${res.code}) - nothing from this call landed: ${error}`);
    stopped = true;                                          // fail fast: later batches are not run
    if (res.code === 5) authFailure = true;
  }
}

// Never trust the create response: re-read and assert every "ok" field is live.
if (queue.some((c) => results.get(c.field_name)?.status === "ok")) {
  const after = await liveFieldNames();
  for (const c of queue) {
    if (results.get(c.field_name)?.status === "ok" && !after.has(c.field_name)) {
      results.set(c.field_name, { status: "failed", code: 0, error: "create_field reported success but the field is not live after re-read" });
    }
  }
}

// Compact result table, one row per requested field, in mapping order.
const w = Math.max(...toCreate.map((c) => c.field_name.length), 5);
console.log(`\n${"field".padEnd(w)}  status          exit  error`);
for (const c of toCreate) {
  const r = results.get(c.field_name)!;
  console.log(
    `${c.field_name.padEnd(w)}  ${r.status.padEnd(14)}  ${String(r.code ?? "").padEnd(4)}  ${(r.error ?? "").slice(0, 120)}`,
  );
}

const counts = { ok: 0, "failed": 0, "skipped-exists": 0, "not-run": 0 } as Record<string, number>;
for (const r of results.values()) counts[r.status] += 1;
console.log(`\n${counts.ok} created, ${counts["skipped-exists"]} already existed, ${counts.failed} failed, ${counts["not-run"]} not run (${batches.length} create_field call(s))`);

if (authFailure) { console.error(AUTH_HINT); process.exit(5); }
if (counts.failed > 0 || counts["not-run"] > 0) process.exit(1);
