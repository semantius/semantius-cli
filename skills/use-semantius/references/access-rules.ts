/**
 * access-rules.ts — turns a module's access record into the module's access (`rbac.md` → "Restricted steps (gates)",
 * "Roles that take gates", "Roles that do part of the work", "Controls on a gate"). Not a CLI:
 *   - `module-rbac-setup.ts --access <file>` applies what `planAccess` returns to a live module;
 *   - `jsonlogic-kit.ts` (`writeModel`, `writeAccess`) checks a record before it is written;
 *   - `call-file.ts` checks a `workflow_state` field against the record next to its payload.
 *
 * The record says who does the everyday work (`everyday`), the other people who use the module (`roles`), and, for
 * each entity with a `workflow_state`, who moves a record into each state: the everyday person, or another person,
 * which makes the move a gate for that person's role (rbac.md's test, applied here). A role-change state given to the
 * everyday person needs a `because`, and every user field that names a person is accounted for (`userFields`). A step
 * is an approval only when the record marks it (`"approval": true`), and it bars a person from the step only when the
 * record names them (`"notBy"`, a four-eyes rule); a state's name decides neither. Each entity also names the lists
 * people work (`open`, `mine`, `dates`), which become its filter fields (`listFilters`).
 * Everything else is derived: names, rules and messages follow `rbac.md`, whose complete rules are this file's output
 * for their examples (`scripts/access-rules.test.ts` compares the two).
 */

import { tableOf } from "./relationship-rules";

export type NamedPerson = true | { via: string | string[]; field?: string; on?: string } | { field: string };
export type GateSpec = {
  takenBy: string[]; verb: string; after: string[]; waiting?: string; namedPerson?: NamedPerson;
  filledLater?: string[]; covers?: string[];
  /** The step is an approval: one person authorizes what someone else prepared, and the record waits for it (controls 2 to 5). */
  approval?: boolean;
  /** A four-eyes rule: the fields that name the people who may not take the step (`created_by`, or a user field of the entity). */
  notBy?: string[];
  /**
   * States later in the order that a record can also reach without the gate, each with the state it is reached from
   * (`{ "canceled": "draft" }`); with `after`, every later state is decided.
   */
  notAfter?: Record<string, string>;
};
/** A state as the record writes it: the person who moves a record into it, or that person with the gate's details. */
export type StateSpec = string | (Partial<GateSpec> & { by?: string | string[]; because?: string });
export type RoleSpec = {
  title: string; seesOnlyNamed?: boolean;
  writes?: string[]; limitedTo?: Record<string, string>; hidden?: string[]; leaves?: Record<string, string[]>;
  /** A role that does part of the work: the entities it sees besides what it writes (all others are hidden from it). */
  sees?: string[];
  /** A role that does part of the work: the fields it fills in on each entity it writes (all others stay with the everyday workers). */
  fills?: Record<string, string[]>;
};
/** The everyday list of an entity's lifecycle: the states its records are in while people work them or while they are in effect. */
export type OpenList = { word: string; states: string[] };
/** A list a date decides: the date before today (`past`), or within the next `days` days (`next`). */
export type DateList = { word: string; field: string; when: "past" | "next"; days?: number };
/**
 * An entity of the record: who moves a record into each state, the roles that may create one, and the lists people
 * work (`open`, `mine`, `dates`, with `titles` for a generated title that reads wrong), which become filter fields.
 */
export type EntityAccess = { states?: Record<string, StateSpec>; create?: string[]; open?: OpenList; mine?: string; dates?: DateList[]; titles?: Record<string, string> };
export type AccessRecord = {
  everyday?: string; roles?: Record<string, RoleSpec>; entities: Record<string, EntityAccess>;
  userFields?: Record<string, string | { by: string; because?: string }>;
  /** Why nobody but the everyday person uses the module, when `roles` is empty. */
  onlyEveryday?: string;
  /** Why nobody uses the module without doing its everyday work, when no role `writes`. */
  nobodyDoesPart?: string;
  /** The leading products the module follows (`build-module.md` → "Model it like the leading products"). */
  products?: string[];
  /** Every kind of person who uses those products, and who each is here: the everyday person, a role, or "outside". */
  people?: Record<string, string | { by: string; because?: string }>;
};

export type EntityRow = {
  table_name: string; singular_label?: string; plural_label?: string; entity_type?: string;
  view_permission?: string; edit_permission?: string; label_column?: string;
  validation_rules?: any[] | null; computed_fields?: any[] | null; select_rule?: unknown;
};
export type FieldRow = {
  table_name: string; field_name: string; title?: string; format?: string; enum_values?: any[] | null;
  reference_table?: string | null; reference_delete_mode?: string | null; input_type?: string | null; relationship_label?: string | null;
  ctype?: string | null; rollup?: any; field_order?: number | null; default_value?: unknown;
  description?: string | null; filter?: any;
};

/** Formats that stay out of a rule's emptiness test (fields.md → "Fields that apply only to some enum or boolean values"). */
const UNTESTED_FORMATS = new Set([
  "duration", "binary", "json", "object", "array", "jsonlogic", "file", "multi-reference", "filter", "reference-polymorph",
  "jsonlogic-select", "jsonlogic-filter", "jsonlogic-validation", "jsonlogic-computed", "jsonlogic-input-type", "jsonlogic-rollup",
]);
/** A field's `default_value` as text, without the quotes a reader may have kept around it. */
const defaultOf = (f: FieldRow): string => (f.default_value === undefined || f.default_value === null ? "" : String(f.default_value).replace(/^['"]|['"]$/g, "").trim());
/** A relative day or moment on a date, date-time or time field (fields.md → "Computed defaults"). */
const DAY_OR_MOMENT = /^(today|tomorrow|yesterday|now|\$today|\$now|current_timestamp|current_date|current_time|localtimestamp|localtime|now\(\)|clock_timestamp\(\)|statement_timestamp\(\)|transaction_timestamp\(\))$/i;
/** The signed-in user on a reference or parent field to users (fields.md → "Computed defaults"). */
const SIGNED_IN_USER = /^(current_user|\$user_id)$/i;
/** Whether the database works the default out when the record is written, so the stored value is not the text. */
const computedDefault = (f: FieldRow): boolean => {
  const d = defaultOf(f);
  if (["date", "date-time", "time"].includes(f.format ?? "")) return DAY_OR_MOMENT.test(d);
  if (f.format === "uuid") return /^gen_random_uuid\(\)$/i.test(d);
  if (f.format === "reference" || f.format === "parent") return tableOf(f.reference_table) === "users" && SIGNED_IN_USER.test(d);
  // On a text field the database stores its role name for these, the same for every user.
  return /^(current_user|session_user)$/i.test(d);
};
/** A reference or parent to users whose default is the signed-in user: it names whoever writes the record, unless the writer names another. */
const opensRecord =(f: FieldRow): boolean => (f.format === "reference" || f.format === "parent") && tableOf(f.reference_table) === "users" && SIGNED_IN_USER.test(defaultOf(f));
/** A filter field has no column and is never written, so no rule locks it or leaves it to others. */
const NEVER_WRITTEN = new Set(["filter"]);
const NUMBER_FORMATS = new Set(["number", "float", "double", "integer", "int32", "int64", "rating"]);

export type AccessPlan = {
  problems: string[];
  warnings: string[];
  notes: string[];
  permissions: Array<{ permission_name: string; description: string }>;
  hierarchy: Array<[string, string]>;
  roles: Array<{ key: string; slug: string; role_name: string; description: string; bundle: string }>;
  gated: boolean;
  fields: FieldRow[];
  /** The filter fields of the record's lists that the module lacks, created after `fields`, which they may read. */
  filters: FieldRow[];
  /** A filter field of the record's lists whose rule, title or description differs, by `<table>.<field>`. */
  filterUpdates: Array<{ id: string; data: Partial<FieldRow> }>;
  rollups: Array<{ id: string; rollup: any }>;
  entities: Map<string, { entity_type?: string; edit_permission?: string; validation_rules?: any[]; computed_fields?: any[]; select_rule?: unknown }>;
  accessSummary: string;
  takers: string[];
};

// ---------- JsonLogic, written the way rbac.md shows it ----------
type L = unknown;
const V = (name: string): L => ({ var: name });
const EQ = (a: L, b: L): L => ({ "==": [a, b] });
const NE = (a: L, b: L): L => ({ "!=": [a, b] });
const AND = (...parts: L[]): L => ({ and: parts });
const OR = (...parts: L[]): L => ({ or: parts });
const NOT = (part: L): L => ({ "!": [part] });
const IF = (...parts: L[]): L => ({ if: parts });
const IN = (value: L, list: string[]): L => ({ in: [value, list] });
const HAS = (permission: string): L => ({ has_permission: permission });
const CHANGED = (field: string): L => ({ value_changed: field });
const MODE = (mode: string): L => EQ(V("$mode"), mode);
const SETREC = (name: string, table: string, id: L, body: L): L => ({ set_record: [name, table, id, body] });
const USER = V("$user_id");
const WS = "workflow_state";
const OLD_WS = V("$old.workflow_state");
const changedTo = (state: string): L => AND(CHANGED(WS), EQ(V(WS), state));
const isOneOf = (value: L, list: string[]): L => (list.length === 1 ? EQ(value, list[0]) : IN(value, list));
/** The audit field that holds the user who created a record; the database fills it on every entity. */
const CREATOR = "created_by";

// ---------- words ----------
const article = (phrase: string) => (/^[aeiou]/i.test(phrase) ? "an" : "a");
const a = (phrase: string) => `${article(phrase)} ${phrase}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const listOf = (items: string[], conj = "or") => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} ${conj} ${items[items.length - 1]}`);
const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** A snake_case verb as words: `send_back` → "send back". */
const words = (verb: string) => verb.replace(/_/g, " ");
/** The third person of a verb phrase's first word: approve → approves, verify → verifies, send back → sends back. */
const third = (verb: string) => {
  const [first, ...rest] = words(verb).split(" ");
  const s = /[^aeiou]y$/.test(first) ? `${first.slice(0, -1)}ies` : /(s|sh|ch|x|z)$/.test(first) ? `${first}es` : `${first}s`;
  return [s, ...rest].join(" ");
};
const bindingOf = (fk: string) => (fk.endsWith("_id") ? fk.slice(0, -3) : `${fk}_record`);

/** The kind of gate a step is: an approval only when the record marks it (`rbac.md` → "Controls on a gate"). */
export function gateKind(spec: { approval?: unknown } | null | undefined): "approval" | "transition" {
  return spec?.approval === true ? "approval" : "transition";
}

const ROLE_KEY = /^[a-z][a-z0-9_]*$/;
const RESERVED = new Set(["viewer", "manager", "admin", "read", "manage"]);
const GATE_KEYS = new Set(["by", "takenBy", "because", "verb", "after", "notAfter", "waiting", "namedPerson", "filledLater", "covers", "approval", "notBy"]);
/** The edit permission of the platform's tasks, files and comments, and of a kind of tasks; every user holds it. */
const PUBLIC_WRITE = "public:write";
const ROLE_KEYS = new Set(["title", "seesOnlyNamed", "writes", "limitedTo", "hidden", "leaves", "sees", "fills"]);
const RECORD_KEYS = new Set(["products", "people", "everyday", "roles", "entities", "userFields", "onlyEveryday", "nobodyDoesPart"]);
const ENTITY_KEYS = ["states", "create", "open", "mine", "dates", "titles"];
/** A list's word as its title shows it: letters, spaces and hyphens ("Open", "Active", "End-of-life"). */
const LIST_WORD = /^[A-Za-z][A-Za-z -]*$/;
const LISTS = 'rbac.md, "The access record", question 4';
/** User-field names that say what a person did or holds, not which kind of person they are. */
const GENERIC_PERSON = /(_by|^owner|^assigned|^assignee|^responsible|^user|^member|^contact|^primary_contact|^point_of_contact|^account_owner)$/;
const enumValues = (f: FieldRow | undefined): string[] =>
  (Array.isArray(f?.enum_values) ? f!.enum_values : []).map((x: any) => (typeof x === "string" ? x : x?.value)).filter((x: unknown): x is string => typeof x === "string");
const isGate = (s: unknown): s is GateSpec => !!s && typeof s === "object";

/**
 * The states where the role usually changes (`rbac.md` → "Restricted steps (gates)"). They are examples, not the test:
 * giving one to the everyday person is allowed, with a `because` that says who takes it in the leading products.
 */
export const ROLE_CHANGE_STATES = new Set(["approved", "signed", "issued", "released", "posted", "committed", "hired", "void", "voided", "terminated", "paid", "reimbursed", "disbursed", "verified"]);

/** The verb of a move into `state`, for the gate's name (`hired` → `hire`); undefined when the state does not say. */
const VERBS: Record<string, string> = {
  approved: "approve", signed: "sign", issued: "issue", released: "release", posted: "post", committed: "commit", hired: "hire",
  void: "void", voided: "void", terminated: "terminate", paid: "pay", reimbursed: "reimburse", disbursed: "disburse", verified: "verify",
  ordered: "order", accepted: "accept", rejected: "reject", closed: "close", completed: "complete", published: "publish", submitted: "submit",
  sent: "send", scheduled: "schedule", received: "receive", shipped: "ship", delivered: "deliver", invoiced: "invoice", archived: "archive",
  activated: "activate", suspended: "suspend", resolved: "resolve", escalated: "escalate", assigned: "assign", booked: "book", confirmed: "confirm",
  filled: "fill", offered: "offer", withdrawn: "withdraw", declined: "decline", expired: "expire", canceled: "cancel",
  opened: "open", reopened: "reopen", screened: "screen", interviewed: "interview", extended: "extend", onboarded: "onboard", certified: "certify",
  audited: "audit", reviewed: "review", returned: "return", refunded: "refund", settled: "settle", renewed: "renew", retired: "retire",
};
export const verbOf = (state: string): string | undefined => VERBS[state];

/** Problems in the record's own shape, before it is compared with a model. */
export function shapeProblems(record: unknown): string[] {
  return shapeParts(record).all;
}

/**
 * The record's own problems, in order (`all`), and those that keep it from being compared with a model (`blocking`).
 * The rest are open answers about who uses the module (`products`, `people`, `onlyEveryday`, `nobodyDoesPart`): a
 * record with only those is still compared with the model, so one run names every problem.
 */
function shapeParts(record: unknown): { all: string[]; blocking: string[] } {
  const out: string[] = [];
  const open = new Set<string>();
  const ask = (message: string) => { out.push(message); open.add(message); };
  const isList = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === "string");
  const isMap = (x: unknown) => !!x && typeof x === "object" && !Array.isArray(x);
  const example = '{ "everyday": "<person>", "roles": { … }, "entities": { "<table>": { "states": { "<state>": "<person>" } } } }';
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    const only = [`the access record is an object: ${example}`];
    return { all: only, blocking: only };
  }
  const r = record as AccessRecord;
  for (const k of Object.keys(r)) if (!RECORD_KEYS.has(k)) out.push(`the access record has an unknown key "${k}" (the keys are ${[...RECORD_KEYS].join(", ")})`);
  if (!isMap(r.entities)) out.push(`the access record has no "entities": list each entity with a workflow_state and who moves a record into each of its states: ${example}`);
  if (r.everyday !== undefined && (typeof r.everyday !== "string" || !ROLE_KEY.test(r.everyday))) out.push('"everyday" names, in snake_case, the person who does the module\'s everyday work ("recruiter", "agent", "employee")');
  if (r.userFields !== undefined && !isMap(r.userFields)) out.push('"userFields" is an object: { "<table>.<field>": "<person>" }');
  const roles = r.roles ?? {};
  // Who uses the module comes from the products it follows, a fact to recall, never a default.
  if (!Array.isArray(r.products) || !r.products.some((p) => typeof p === "string" && p.trim())) {
    ask('"products" names the leading products the module follows (build-module.md, "Model it like the leading products"), such as ["Greenhouse", "Lever"]');
  }
  const people = r.people && typeof r.people === "object" && !Array.isArray(r.people) ? r.people : null;
  const listed = people ? Object.keys(people).length : 0;
  if (listed < 2) {
    const everydayName = typeof r.everyday === "string" && r.everyday ? r.everyday : "<everyday>";
    const noRoles = roles && typeof roles === "object" && !Array.isArray(roles) && !Object.keys(roles).length;
    ask(
      `"people" lists every kind of person who uses those products, at least two kinds, each with who they are here: { "<person>": "<the everyday person, a key of roles, or outside>" }${listed === 1 ? "; it lists one" : ""}. ` +
      "List them as the products do (their user types and seats), including the people who only take a step and the people who only write their own records; \"outside\" is someone who never signs in, such as a candidate or an outside customer" +
      (noRoles
        ? `. With "roles" empty, the second kind is a person who never signs in ({ "<person>": "outside" }), or a kind of person the products count as the everyday person ({ "<person>": { "by": "${everydayName}", "because": "<why the products count it as the everyday person>" } })`
        : ""),
    );
  }
  if (people) {
    const everydayKey = r.everyday ?? "manager";
    // An "everyday" that is no person's key is named above; the people are not compared with it.
    const everydayOk = r.everyday === undefined || (typeof r.everyday === "string" && ROLE_KEY.test(r.everyday));
    for (const [person, value] of Object.entries(people)) {
      const by = typeof value === "string" ? value : (value as any)?.by;
      const because = typeof value === "object" && typeof (value as any)?.because === "string" ? (value as any).because.trim() : "";
      if (!ROLE_KEY.test(person)) ask(`people: "${person}" is snake_case`);
      if (!everydayOk) continue;
      if (by !== everydayKey && by !== "manager" && by !== "outside" && !(roles as any)[by]) ask(`people: ${person} is "${by}", which is neither the everyday person ("${everydayKey}"), a key of "roles", nor "outside"`);
      else if ((by === everydayKey || by === "manager") && person !== everydayKey && because.length < 12) {
        ask(`people: ${person} is a kind of person of its own in the products. Give it its role in "roles" (the steps it takes, or the records it writes), or write { "by": "${everydayKey}", "because": "<why the products count it as the everyday person>" }`);
      }
    }
    for (const key of Object.keys(roles)) if (!Object.entries(people).some(([p, v]) => p === key || (typeof v === "string" ? v : (v as any)?.by) === key)) ask(`role "${key}" is not among "people": list the kind of person it is`);
  }
  if (roles && typeof roles === "object" && !Object.keys(roles).length && !(typeof r.onlyEveryday === "string" && r.onlyEveryday.trim().length >= 12)) {
    ask('who else uses the module in the leading products? Add each kind of person to "roles": a person who takes some steps, or one who does only part of the work (rbac.md, "Roles that do part of the work" lists common ones). When nobody but the everyday person does, write "onlyEveryday": "<why, in the leading products>"');
  } else if (roles && typeof roles === "object" && Object.keys(roles).length && !Object.values(roles).some((x: any) => Array.isArray(x?.writes) && x.writes.length) && !(typeof r.nobodyDoesPart === "string" && r.nobodyDoesPart.trim().length >= 12)) {
    ask('does anyone use the module in the leading products without doing its everyday work, writing only their own records (a requester\'s tickets, a technician\'s service reports, an employee\'s expense reports, an interviewer\'s feedback)? Add each as a role that does part of the work ("writes", "limitedTo", "sees", "fills"). When nobody does, write "nobodyDoesPart": "<why, in the leading products>"');
  }
  if (typeof roles !== "object" || Array.isArray(roles)) out.push('"roles" is an object keyed by role key');
  for (const [key, role] of Object.entries(roles)) {
    if (!ROLE_KEY.test(key)) out.push(`role "${key}": a role key is snake_case`);
    if (RESERVED.has(key)) out.push(`role "${key}": ${key} is a tier, not a role beyond viewer, manager and admin; take it out of "roles"`);
    if (key === r.everyday) out.push(`role "${key}" is the everyday person, who holds the module's Manager role; take it out of "roles"`);
    if (!role || typeof role !== "object") { out.push(`role "${key}" is { "title": "…" }`); continue; }
    for (const k of Object.keys(role)) if (!ROLE_KEYS.has(k)) out.push(`role "${key}": unknown key "${k}" (the keys are ${[...ROLE_KEYS].join(", ")})`);
    if (typeof role.title !== "string" || !role.title.trim()) out.push(`role "${key}" needs a "title", such as "Hiring Manager"`);
    for (const k of ["writes", "sees", "hidden"] as const) if (role[k] !== undefined && !isList(role[k])) out.push(`role "${key}": "${k}" lists tables: ["<table>", …]`);
    for (const k of ["limitedTo", "fills", "leaves"] as const) if (role[k] !== undefined && !isMap(role[k])) out.push(`role "${key}": "${k}" is an object keyed by table`);
  }
  for (const [table, entity] of Object.entries(isMap(r.entities) ? r.entities : {})) {
    if (!entity || typeof entity !== "object") { out.push(`${table}: { "states": { … } }`); continue; }
    for (const k of Object.keys(entity)) if (!ENTITY_KEYS.includes(k)) out.push(`${table}: unknown key "${k}" (the keys are ${listOf(ENTITY_KEYS, "and")})`);
    if (entity.create !== undefined && (!isList(entity.create) || !entity.create.length)) out.push(`${table}: "create" lists the roles that may create a record`);
    const word = (w: unknown) => typeof w === "string" && LIST_WORD.test(w.trim()) && !/^(my|mine)\b/i.test(w.trim());
    const wordRule = 'one adjective, with a compound hyphenated ("Open", "Overdue", "End-of-life"), which the title puts before the plural, or a phrase that reads after it ("Ending soon", "On hold"), in letters, spaces and hyphens; the setup adds "My" itself';
    const open: any = entity.open;
    if (open !== undefined && (!isMap(open) || !word(open.word) || !isList(open.states) || !open.states.length || Object.keys(open).some((k) => !["word", "states"].includes(k)))) {
      out.push(`${table}: "open" is { "word": "<${wordRule}>", "states": ["<state>", …] }, the states its records are in while people work them or while they are in effect`);
    }
    if (entity.mine !== undefined && (typeof entity.mine !== "string" || !ROLE_KEY.test(entity.mine))) out.push(`${table}: "mine" names the user field that makes a record someone's ("owner_user_id", "assigned_user_id"), or "created_by"`);
    if (entity.dates !== undefined && !Array.isArray(entity.dates)) out.push(`${table}: "dates" is a list: [{ "word": "Overdue", "field": "<date field>", "when": "past" }, …]`);
    for (const [i, d] of (Array.isArray(entity.dates) ? entity.dates : []).entries()) {
      const at = `${table}: "dates" item ${i + 1}`;
      if (!isMap(d)) { out.push(`${at} is { "word": "<word>", "field": "<date field>", "when": "past" } or { …, "when": "next", "days": <n> }`); continue; }
      const x: any = d;
      for (const k of Object.keys(x)) if (!["word", "field", "when", "days"].includes(k)) out.push(`${at}: unknown key "${k}" (the keys are word, field, when and days)`);
      if (!word(x.word)) out.push(`${at}: "word" is ${wordRule}`);
      if (typeof x.field !== "string" || !ROLE_KEY.test(x.field)) out.push(`${at}: "field" names a date or date-time field of ${table}`);
      if (x.when !== "past" && x.when !== "next") out.push(`${at}: "when" is "past" (the date is before today: overdue, expired, end of life) or "next" (the date is within the next "days" days: due soon, expiring, upcoming)`);
      else if (x.when === "next" && !(Number.isInteger(x.days) && x.days >= 1 && x.days <= 3650)) out.push(`${at}: a "next" list says how many days ahead it looks, "days": 1 to 3650, as the leading products set it (60 for contracts, 7 for interviews)`);
      else if (x.when === "past" && x.days !== undefined) out.push(`${at}: a "past" list takes no "days": it holds every record whose date is before today`);
    }
    if (entity.titles !== undefined && (!isMap(entity.titles) || Object.values(entity.titles).some((t) => typeof t !== "string" || !t.trim()))) out.push(`${table}: "titles" gives a generated filter field a title of its own: { "<field>": "<title>" }`);
    if (entity.states !== undefined && !isMap(entity.states)) { out.push(`${table}: "states" is an object: { "<state>": "<person>" }`); continue; }
    for (const [state, value] of Object.entries(entity.states ?? {})) {
      const where = `${table}.${state}`;
      if (typeof value === "string") {
        if (!ROLE_KEY.test(value)) out.push(`${where} names the person who moves a record into it, in snake_case: "${r.everyday ?? "<the everyday person>"}" or a key of "roles"`);
        continue;
      }
      if (!value || typeof value !== "object") { out.push(`${where} is the person who moves a record into it ("${r.everyday ?? "<person>"}"), or { "by": "<person>", … } with the gate's details`); continue; }
      for (const k of Object.keys(value)) if (!GATE_KEYS.has(k)) out.push(`${where}: unknown key "${k}" (the keys are ${[...GATE_KEYS].join(", ")})`);
      const by = value.by ?? value.takenBy;
      if (!(typeof by === "string" && by) && !(Array.isArray(by) && by.length)) out.push(`${where}: "by" names the person who moves a record into it`);
      if (value.verb !== undefined && (typeof value.verb !== "string" || !ROLE_KEY.test(value.verb))) out.push(`${where}: "verb" names the step in snake_case ("approve", "hire"); the gate is <slug>:<verb>_<singular>`);
      if (value.after !== undefined && !isList(value.after)) out.push(`${where}: "after" lists the states a record reaches only after this one`);
      const notAfter: unknown = value.notAfter;
      if (notAfter !== undefined && (!notAfter || typeof notAfter !== "object" || Array.isArray(notAfter) || Object.values(notAfter).some((v) => typeof v !== "string"))) {
        out.push(`${where}: "notAfter" gives each state after this one that a record can also reach without it the state it is reached from: { "canceled": "draft" }`);
      }
      if (value.filledLater !== undefined && !isList(value.filledLater)) out.push(`${where}: "filledLater" lists the fields a later step fills: ["<field>", …]`);
      if (value.covers !== undefined && !isList(value.covers)) out.push(`${where}: "covers" lists the child tables whose rows the approval covers: ["<table>", …]`);
      if (value.approval !== undefined && typeof value.approval !== "boolean") out.push(`${where}: "approval" is true when the step is an approval: one person authorizes what someone else prepared, and the record waits for it`);
      if (value.notBy !== undefined && (!isList(value.notBy) || !(value.notBy as unknown[]).length)) out.push(`${where}: "notBy" lists the fields that name the people who may not take the step: ["created_by"], or with a user field of the entity, ["created_by", "<field>"]`);
    }
  }
  return { all: out, blocking: out.filter((m) => !open.has(m)) };
}

/**
 * The record with every state as `"manager"` or a full gate: the everyday person's states are no gate, another
 * person's state is a gate for that person's role, with its verb and, for an approval, its waiting state derived
 * when the record leaves them out. Problems name what the record must still say.
 */
function normalizeRecord(record: AccessRecord, fieldsOf: Map<string, FieldRow[]>, problems: string[]): AccessRecord {
  const everyday = record.everyday ?? "manager";
  const roles = record.roles ?? {};
  const persons = (value: StateSpec | undefined): string[] => (typeof value === "string" ? [value] : value ? [value.by ?? value.takenBy ?? []].flat() as string[] : []);
  const out: AccessRecord = { ...record, entities: {} };
  for (const [table, entity] of Object.entries(record.entities ?? {})) {
    const values = enumValues((fieldsOf.get(table) ?? []).find((f) => f.field_name === WS));
    const order = values.length ? values : Object.keys(entity.states ?? {});
    const states: Record<string, StateSpec> = {};
    // An approval gate's own takers also decide its rejection, so the rejection is no gate of its own.
    const specOf = (s: string) => { const v = entity.states?.[s]; return typeof v === "object" && v ? v : undefined; };
    const approvers = new Set(order.filter((s) => gateKind(specOf(s)) === "approval").flatMap((s) => persons(entity.states?.[s])));
    for (const state of Object.keys(entity.states ?? {})) {
      const value = entity.states![state];
      const where = `${table}.${state}`;
      const who = persons(value);
      for (const p of who) {
        if (p !== everyday && p !== "manager" && p !== "admin" && !roles[p]) {
          problems.push(`${where}: "${p}" is neither the everyday person ("${everyday}") nor a key of "roles"; add the person to "roles" with a "title", or give the state to "${everyday}"`);
        }
      }
      const spec = typeof value === "object" && value ? value : {};
      if (who.some((p) => p === everyday || p === "manager")) {
        const because = typeof spec.because === "string" ? spec.because.trim() : "";
        if (ROLE_CHANGE_STATES.has(state) && because.length < 12) {
          problems.push(`${where}: in the leading products the move into "${state}" usually belongs to a role other than the one doing the everyday work. Give it to that role (a key of "roles"), or write { "by": "${everyday}", "because": "<who takes this step in the leading products, and why it is the everyday work here>" }`);
        }
        if (spec.approval !== undefined || spec.notBy !== undefined) problems.push(`${where}: "approval" and "notBy" belong to a step another role takes (a gate); the everyday person's step has no controls`);
        states[state] = "manager";
        continue;
      }
      if (state === "rejected" && who.length && who.every((p) => approvers.has(p))) { states[state] = "manager"; continue; }
      const kind = gateKind(spec);
      const verb = spec.verb ?? verbOf(state);
      if (!verb) problems.push(`${where}: give the step a "verb" in snake_case ({ "by": "${who[0] ?? "<role>"}", "verb": "<verb>" }); the gate is <slug>:<verb>_<singular>`);
      const at = order.indexOf(state);
      const waiting = spec.waiting ?? (kind === "approval" && at >= 2 ? order[at - 1] : undefined);
      const gate: GateSpec = { takenBy: who, verb: verb ?? state, after: spec.after ?? [] };
      if (waiting) gate.waiting = waiting;
      for (const k of ["namedPerson", "filledLater", "covers", "notAfter", "approval", "notBy"] as const) if (spec[k] !== undefined) (gate as any)[k] = spec[k];
      states[state] = gate;
    }
    out.entities[table] = { ...entity, states };
  }
  return out;
}

/**
 * A role that does part of the work, as the generator takes it: `sees` (what it sees besides what it writes) makes
 * every other entity of the module `hidden`, and `fills` (the fields it fills in) leaves every other field it could
 * enter to the everyday workers. A record that says `hidden` or `leaves` itself keeps them.
 */
function normalizeRoles(record: AccessRecord, byTable: Map<string, EntityRow>, fieldsOf: Map<string, FieldRow[]>): AccessRecord {
  const roles: Record<string, RoleSpec> = {};
  for (const [key, role] of Object.entries(record.roles ?? {})) {
    const r: RoleSpec = { ...role };
    const writes = r.writes ?? [];
    // An empty "hidden" or "leaves" is no answer: the role then says what it sees and fills in, and the rest follows.
    if (Array.isArray(r.hidden) && !r.hidden.length) delete r.hidden;
    if (r.leaves && typeof r.leaves === "object" && !Object.values(r.leaves).some((fs) => Array.isArray(fs) && fs.length)) delete r.leaves;
    if (writes.length && Array.isArray(r.sees) && r.hidden === undefined) {
      r.hidden = [...byTable.keys()].filter((t) => !writes.includes(t) && !r.sees!.includes(t) && !Object.keys(r.limitedTo ?? {}).includes(t));
    }
    const fills = r.fills;
    if (writes.length && fills && typeof fills === "object" && r.leaves === undefined) {
      const leaves: Record<string, string[]> = {};
      for (const t of writes) {
        const e = byTable.get(t);
        const computedNames = new Set((e?.computed_fields ?? []).map((x: any) => String(x?.name ?? "").split(".")[0]));
        // The stamps the record's approvals write on this entity (control 5): a rule fills them, never a person.
        const stamped = new Set(Object.entries(record.entities?.[t]?.states ?? {}).filter(([, s]) => isGate(s) && gateKind(s) === "approval").flatMap(([state]) => [`${state}_by_user_id`, `${state}_at`]));
        const own = r.limitedTo?.[t];
        const up = new Set((fieldsOf.get(t) ?? []).filter((f) => isRelationship(f) && tableOf(f.reference_table) && (writes.includes(tableOf(f.reference_table)) || Object.keys(r.limitedTo ?? {}).includes(tableOf(f.reference_table)))).map((f) => f.field_name));
        const kept = (fieldsOf.get(t) ?? []).filter((f) => !NEVER_WRITTEN.has(f.format ?? "") && !["id", "created_at", "updated_at", WS].includes(f.field_name) && !["id", "audit", "rollup", "computed", "filter"].includes(String(f.ctype ?? ""))
          && !f.rollup?.link_field && !computedNames.has(f.field_name) && f.field_name !== own && !up.has(f.field_name) && !(fills[t] ?? []).includes(f.field_name)
          && !stamped.has(f.field_name) && !(f.field_name === e?.label_column && computedNames.has(f.field_name)));
        if (kept.length) leaves[t] = kept.map((f) => f.field_name);
      }
      r.leaves = leaves;
    }
    roles[key] = r;
  }
  return { ...record, roles };
}

/**
 * A lifecycle under another name: an enum named `status`, `state` or `stage`, or `<its entity's singular>_status`,
 * `_state` or `_stage`. An entity's lifecycle is its `workflow_state` (`fields.md` → "`default_value`"), which
 * the access record covers; an enum about something else keeps its domain name (`marital_status` on employees).
 */
export function lifecycleNameProblems(fields: ReadonlyArray<{ table_name?: string; field_name?: string; format?: string; enum_values?: unknown }>): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const isEnum = f?.format === "enum" || (f?.format === undefined && Array.isArray(f?.enum_values) && f.enum_values.length > 0);
    if (!isEnum || typeof f.field_name !== "string" || typeof f.table_name !== "string") continue;
    const m = f.field_name.match(/^(?:(.+)_)?(status|state|stage)$/);
    if (!m || f.field_name === WS) continue;
    const stem = m[1];
    const t = f.table_name;
    // Its own lifecycle: a bare name, or a stem that is the entity's name or starts it (job_status on job_openings).
    const own = !stem || ["lifecycle", "workflow", "current", "pipeline"].includes(stem)
      || [stem, `${stem}s`, `${stem}es`, stem.endsWith("y") ? `${stem.slice(0, -1)}ies` : ""].some((p) => p && (t === p || t.endsWith(`_${p}`)))
      || t.includes(`_${stem}_`) || t.startsWith(`${stem}_`);
    if (own) out.push(`${t}.${f.field_name}: an entity's lifecycle is its enum workflow_state (data-modeling.md, "default_value"). Name this field workflow_state, and say in the access record who moves a record into each of its states (rbac.md, "The access record"). Any other name for this field does not answer this`);
  }
  return out;
}

/** Values a lifecycle's states take, and those of them that end it. */
const LIFECYCLE_WORDS = new Set([
  "plan", "planned", "draft", "proposed", "emerging", "active", "supported", "mature", "aging", "contained", "deprecated",
  "phase_in", "phase_out", "sunset", "retired", "end_of_life", "obsolete", "decommissioned", "closed", "archived",
]);
const LIFECYCLE_END_WORDS = new Set(["retired", "end_of_life", "decommissioned", "obsolete", "sunset", "archived", "closed"]);

/**
 * A lifecycle that the name check does not see, in a new model (`writeModel`): on an entity with no `workflow_state`,
 * on its base either for a subtype, an enum named `phase`, `lifecycle` or `<…>_phase`, `<…>_lifecycle`, or one with
 * 3 or more lifecycle words among its values, one of them a word that ends a lifecycle (`fields.md` → "`default_value`").
 */
export function lifecycleValueProblems(
  entities: ReadonlyArray<{ table_name?: string; id_refentity?: unknown }>,
  fields: ReadonlyArray<{ table_name?: string; field_name?: string; format?: string; enum_values?: unknown }>,
): string[] {
  const baseOf = new Map<string, string>();
  for (const e of entities) if (typeof e?.table_name === "string" && typeof e.id_refentity === "string") baseOf.set(e.table_name, e.id_refentity);
  const inModel = new Set(entities.map((e) => e?.table_name).filter((t): t is string => typeof t === "string"));
  const withState = new Set(fields.filter((f) => f?.field_name === WS).map((f) => f.table_name));
  /** True when the entity or one of its bases has a workflow_state; undefined when a base is not in the model. */
  const hasLifecycle = (table: string): boolean | undefined => {
    const seen = new Set<string>();
    let t: string | undefined = table;
    while (t !== undefined && !seen.has(t)) {
      if (!inModel.has(t)) return undefined;
      if (withState.has(t)) return true;
      seen.add(t);
      t = baseOf.get(t);
    }
    return false;
  };
  const out: string[] = [];
  for (const f of fields) {
    const isEnum = f?.format === "enum" || (f?.format === undefined && Array.isArray(f?.enum_values) && f.enum_values.length > 0);
    if (!isEnum || typeof f.field_name !== "string" || typeof f.table_name !== "string" || f.field_name === WS) continue;
    if (!inModel.has(f.table_name) || hasLifecycle(f.table_name) !== false || lifecycleNameProblems([f]).length) continue;
    const values = (Array.isArray(f.enum_values) ? f.enum_values : [])
      .map((v) => String(typeof v === "object" && v !== null ? (v as { value?: unknown }).value ?? "" : v ?? "").toLowerCase());
    const words = values.filter((v) => LIFECYCLE_WORDS.has(v));
    const byName = /(^|_)(phase|lifecycle)$/.test(f.field_name);
    const byValues = words.length >= 3 && words.some((v) => LIFECYCLE_END_WORDS.has(v));
    if (!byName && !byValues) continue;
    const why = byName ? "its name makes it a lifecycle" : `its values (${values.join(", ")}) are the states of a lifecycle`;
    out.push(`${f.table_name}.${f.field_name}: ${why}, and an entity's lifecycle is its enum workflow_state (fields.md, "default_value"). Name this field workflow_state, and say in the access record who moves a record into each of its states (rbac.md, "The access record"). Any other name for this field does not answer this`);
  }
  return out;
}

/** A label column that is a lifecycle: the label holds a name, title or number people call the record by (`data-modeling.md` → "Choosing the label"). */
export function labelColumnProblems(entities: ReadonlyArray<{ table_name?: string; label_column?: unknown }>): string[] {
  return entities
    .filter((e) => typeof e?.label_column === "string" && /(^|_)(workflow_state|status|state|stage)$/.test(e.label_column as string))
    .map((e) => `${e.table_name}: label_column is ${e.label_column}, but the label holds a name, title or number people call the record by (data-modeling.md, "Choosing the label"); create_entity makes the label column a locked text field, so a lifecycle there can never get its states. Name the label column for the name it holds, and create workflow_state with create_field`);
}

/** Each lifecycle field must be covered by the record, with exactly its enum's values. */
export function coverageProblems(record: AccessRecord | null | undefined, lifecycles: ReadonlyArray<{ table: string; values: string[] }>): string[] {
  const out: string[] = [];
  for (const { table, values } of lifecycles) {
    const states = record?.entities?.[table]?.states;
    if (!states) {
      out.push(`${table}.workflow_state: the access record does not say who moves a ${table} record into each state. Write it before the field: for each state "manager" or a gate (rbac.md, "Restricted steps (gates)")`);
      continue;
    }
    const listed = Object.keys(states);
    const missing = values.filter((s) => !listed.includes(s));
    const extra = listed.filter((s) => !values.includes(s));
    if (missing.length) out.push(`${table}.workflow_state: the access record does not say who moves a record into ${missing.join(", ")}`);
    if (extra.length) out.push(`${table}.workflow_state has no state ${extra.join(", ")}, which the access record lists`);
  }
  return out;
}

/** The lifecycle fields of a model: each `workflow_state` with its values. */
export const lifecyclesOf = (fields: ReadonlyArray<FieldRow>) =>
  fields.filter((f) => f.field_name === WS).map((f) => ({ table: f.table_name, values: enumValues(f) }));

type Ctx = {
  slug: string; moduleName: string; record: AccessRecord;
  byTable: Map<string, EntityRow>; fieldsOf: Map<string, FieldRow[]>; problems: string[];
};

const fieldOf = (c: Ctx, table: string, name: string) => c.fieldsOf.get(table)?.find((f) => f.field_name === name);
const isRelationship = (f: FieldRow) => f.format === "reference" || f.format === "parent";
const singularOf = (c: Ctx, table: string) => (c.byTable.get(table)?.singular_label ?? table).toLowerCase();
const pluralOf = (c: Ctx, table: string) => (c.byTable.get(table)?.plural_label ?? table).toLowerCase();
const stateLabel = (c: Ctx, table: string, state: string) => {
  const e = (fieldOf(c, table, WS)?.enum_values ?? []).find((x: any) => (typeof x === "string" ? x : x?.value) === state);
  return String((e && typeof e === "object" && e.label) || state.replace(/_/g, " ")).toLowerCase();
};
/** The message of a gate's sequence rule, which the access summary repeats: the states a record reaches only after the gate. */
const sequenceSentence = (c: Ctx, table: string, state: string, after: string[]) =>
  `${cap(a(singularOf(c, table)))} must be ${stateLabel(c, table, state)} before it is ${listOf(after.map((s) => stateLabel(c, table, s)))}.`;
const roleTitle = (c: Ctx, key: string) => (key === "admin" ? "admin" : c.record.roles?.[key]?.title ?? key);
const takerPhrase = (c: Ctx, keys: string[]) => listOf(keys.map((k) => a(roleTitle(c, k))));
/**
 * The person a field a four-eyes rule names, in a message: `created_by` → "the person who created it",
 * `submitted_by_user_id` → "the person who submitted it", any other field → "the <its title>".
 */
const personIn = (c: Ctx, table: string, field: string): string => {
  const done = field.match(/^([a-z]+)_by(?:_user)?(?:_id)?$/);
  if (done) return `the person who ${done[1]} it`;
  const title = fieldOf(c, table, field)?.title ?? field.replace(/(_user)?_id$/, "").replace(/_/g, " ");
  return `the ${title.toLowerCase()}`;
};

type Gate = {
  table: string; state: string; spec: GateSpec; kind: ReturnType<typeof gateKind>; perm: string;
  named?: { field: string; table: string; chain: Array<{ fk: string; table: string }> };
};

/** The tables that hang below `table` in the module: a `parent` field, or a required `reference`, pointing at it. */
function childrenOf(c: Ctx, table: string): Array<{ table: string; fk: string }> {
  const out: Array<{ table: string; fk: string }> = [];
  for (const [t, fs] of c.fieldsOf) {
    if (t === table || !c.byTable.has(t)) continue;
    const f = fs.find((x) => tableOf(x.reference_table) === table && (x.format === "parent" || (x.format === "reference" && x.input_type === "required")));
    if (f) out.push({ table: t, fk: f.field_name });
  }
  return out;
}
/** `table` and every table below it, each with the table and field it hangs from. */
function treeOf(c: Ctx, table: string): Array<{ table: string; parent?: string; fk?: string }> {
  const out: Array<{ table: string; parent?: string; fk?: string }> = [{ table }];
  const seen = new Set([table]);
  for (let i = 0; i < out.length; i++) {
    for (const ch of childrenOf(c, out[i].table)) {
      if (seen.has(ch.table)) continue;
      seen.add(ch.table);
      out.push({ table: ch.table, parent: out[i].table, fk: ch.fk });
    }
  }
  return out;
}

function resolveGates(c: Ctx): Gate[] {
  const gates: Gate[] = [];
  for (const [table, entity] of Object.entries(c.record.entities ?? {})) {
    if (!c.byTable.has(table)) { c.problems.push(`${table}: not an entity of this module`); continue; }
    const values = enumValues(fieldOf(c, table, WS));
    // An entity with no lifecycle may still have an entry, for its lists ("mine", "dates").
    if (entity.states && Object.keys(entity.states).length && !fieldOf(c, table, WS)) c.problems.push(`${table}: lists states, but the entity has no workflow_state`);
    for (const key of entity.create ?? []) if (key !== "admin" && !c.record.roles?.[key]) c.problems.push(`${table}: "create" names ${key}, which is not in "roles"`);
    let approvals = 0;
    for (const state of values) {
      const spec = entity.states?.[state];
      if (!isGate(spec)) continue;
      const where = `${table}.${state}`;
      const kind = gateKind(spec);
      for (const s of spec.after ?? []) if (!values.includes(s) || s === state) c.problems.push(`${where}: "after" names ${s}, which is not another state of ${table}`);
      for (const f of spec.notBy ?? []) {
        if (f === CREATOR) continue;
        const live = fieldOf(c, table, f);
        if (!live) c.problems.push(`${where}: "notBy" names ${f}, which is not a field of ${table}; name "${CREATOR}" (the user who created the record) or a user field the entity has`);
        else if (!(isRelationship(live) && tableOf(live.reference_table) === "users")) c.problems.push(`${where}: "notBy" names ${table}.${f}, which is not a reference to users`);
      }
      // Every state after the gate in the order is decided: reached only through it ("after"), or also without it ("notAfter").
      // An approval's own rejection is reached from the waiting state, and its controls already decide it.
      const later = values.slice(values.indexOf(state) + 1);
      const after = spec.after ?? [], reachedFrom = spec.notAfter ?? {}, notAfter = Object.keys(reachedFrom);
      const exempt = (s: string) => kind === "approval" && s === "rejected";
      const undecided = later.filter((s) => !after.includes(s) && !notAfter.includes(s) && !exempt(s));
      // A state a record reaches without the gate is reached from a state before it, from an approval's own rejection,
      // or from another state of "notAfter" that is; a state reached only from the gate or from "after" is in "after".
      const reachedWithout = (s: string, seen: string[] = []): boolean =>
        (values.includes(s) && values.indexOf(s) < values.indexOf(state)) || exempt(s) ||
        (Object.hasOwn(reachedFrom, s) && !seen.includes(s) && reachedWithout(reachedFrom[s], [...seen, s]));
      const sing = a(singularOf(c, table));
      for (const s of notAfter) {
        if (!values.includes(s) || s === state) c.problems.push(`${where}: "notAfter" names ${s}, which is not another state of ${table}`);
        else if (!later.includes(s)) c.problems.push(`${where}: "notAfter" names ${s}, which comes before ${state} in the workflow_state order; only a later state is decided there`);
        if (after.includes(s)) c.problems.push(`${where}: ${s} is in both "after" and "notAfter"; it belongs in one of them`);
        if (!later.includes(s) || after.includes(s)) continue;
        const from = reachedFrom[s];
        if (!values.includes(from)) c.problems.push(`${where}: "notAfter" gives ${s} the state ${sing} reaches it from without being ${state}; ${JSON.stringify(from)} is not a state of ${table}`);
        else if (!undecided.includes(from) && !reachedWithout(s)) {
          c.problems.push(
            `${where}: "notAfter" says ${sing} reaches ${s} from ${from}, ` +
            `${from === state ? "the gated state itself" : `but the record has no way to ${from} without being ${state}`}, so ${s} is reached only after ${state}. ` +
            `Move ${s} to "after", or name a state before ${state} that ${s} is reached from (rbac.md, "Restricted steps (gates)", step 5)`,
          );
        }
      }
      if (undecided.length) {
        const by = spec.takenBy.length === 1 ? JSON.stringify(spec.takenBy[0]) : JSON.stringify(spec.takenBy);
        c.problems.push(
          `${where}: ${listOf(undecided.map((s) => `"${s}"`), "and")} ${undecided.length === 1 ? "comes" : "come"} after "${state}" in the workflow_state order, and the record does not say whether ${sing} reaches ${undecided.length === 1 ? "it" : "them"} only once it was ${state}. ` +
          `Put each state reached only after "${state}" in "after", and each a record can also reach without it in "notAfter", with the state before "${state}" it is reached from, keeping the state's other keys: ` +
          `{ "by": ${by}, "after": ${JSON.stringify(after)}, "notAfter": ${JSON.stringify(reachedFrom)} } with ${listOf(undecided.map((s) => `"${s}"`), "and")} added to one of them (rbac.md, "Restricted steps (gates)", step 5)`,
        );
      }
      if (kind === "approval") {
        approvals++;
        if (!spec.waiting || !values.includes(spec.waiting) || spec.waiting === state) c.problems.push(`${where}: an approval gate names "waiting", the state a record waits in for the approval (it defaults to the state before this one, when a state comes before that)`);
        else if (values.indexOf(spec.waiting) < 1) c.problems.push(`${where}: "waiting" (${spec.waiting}) needs a state before it, where the record is prepared`);
      } else if (spec.waiting) c.problems.push(`${where}: "waiting" applies only to an approval (a step marked "approval": true)`);
      for (const f of spec.filledLater ?? []) if (!fieldOf(c, table, f)) c.problems.push(`${where}: "filledLater" names ${f}, which is not a field of ${table}`);
      for (const child of spec.covers ?? []) {
        if (kind !== "approval") c.problems.push(`${where}: "covers" applies only to an approval gate`);
        else if (!(c.fieldsOf.get(child) ?? []).some((f) => isRelationship(f) && tableOf(f.reference_table) === table)) c.problems.push(`${where}: "covers" names ${child}, which has no relationship field to ${table}`);
      }
      const gate: Gate = { table, state, spec, kind, perm: `${c.slug}:${spec.verb}_${snake(c.byTable.get(table)?.singular_label ?? table)}` };
      const np = spec.namedPerson;
      if (np !== undefined) {
        const first = spec.takenBy?.[0];
        if (!first || first === "admin") c.problems.push(`${where}: a named person takes the step as one of its roles; the first of "takenBy" is that role`);
        const field = (typeof np === "object" && np.field) || `${first}_user_id`;
        if (np === true || (typeof np === "object" && !("via" in np))) gate.named = { field, table, chain: [] };
        else if (typeof np === "object" && "via" in np) {
          const chain: Array<{ fk: string; table: string }> = [];
          let at = table;
          for (const fk of [np.via].flat()) {
            const f = fieldOf(c, at, fk);
            if (!f || !isRelationship(f) || !tableOf(f.reference_table)) { c.problems.push(`${where}: "namedPerson.via" names ${fk}, which is not a relationship field of ${at}`); break; }
            chain.push({ fk, table: tableOf(f.reference_table) });
            at = tableOf(f.reference_table);
          }
          if (np.on && np.on !== at) c.problems.push(`${where}: "namedPerson.via" ends at ${at}, not ${np.on}`);
          if (!c.byTable.has(at)) c.problems.push(`${where}: the named person sits on ${at}, which is not an entity of this module`);
          gate.named = { field, table: at, chain };
        } else c.problems.push(`${where}: "namedPerson" is true, { "via": "<relationship field>" } or { "field": "<user field>" }`);
        if (gate.named) {
          const f = fieldOf(c, gate.named.table, gate.named.field);
          if (f && !(f.format === "reference" && tableOf(f.reference_table) === "users")) c.problems.push(`${where}: ${gate.named.table}.${gate.named.field} is not a reference to users`);
        }
      }
      gates.push(gate);
    }
    if (approvals > 1) c.problems.push(`${table}: one approval gate per entity; its controls lock the record from the waiting state on`);
  }
  for (const [key, role] of Object.entries(c.record.roles ?? {})) {
    const takes = gates.some((g) => g.spec.takenBy.includes(key)) || Object.values(c.record.entities ?? {}).some((e) => e.create?.includes(key));
    const part = !!role.writes?.length;
    if (!takes && !part) c.problems.push(`role ${key} takes no step and writes nothing: give it a gate ("takenBy") or "writes" (a role that does part of the work), or take it out`);
    if (role.seesOnlyNamed && !gates.some((g) => g.named && g.spec.takenBy[0] === key)) c.problems.push(`role ${key}: "seesOnlyNamed" needs a gate it takes with a named person`);
    if (role.seesOnlyNamed && part) c.problems.push(`role ${key}: a role that does part of the work is limited with "limitedTo", not "seesOnlyNamed"`);
    for (const t of role.writes ?? []) if (!c.byTable.has(t)) c.problems.push(`role ${key}: "writes" names ${t}, which is not an entity of this module`);
    for (const [t, f] of Object.entries(role.limitedTo ?? {})) {
      if (!c.byTable.has(t)) c.problems.push(`role ${key}: "limitedTo" names ${t}, which is not an entity of this module`);
      if (!/_user_id$/.test(f)) c.problems.push(`role ${key}: "limitedTo" names ${t}.${f}; the field that names the person is <part>_user_id, such as requested_by_user_id or interviewer_user_id`);
      const live = fieldOf(c, t, f);
      if (live && !(live.format === "reference" && tableOf(live.reference_table) === "users")) c.problems.push(`role ${key}: ${t}.${f} is not a reference to users`);
      // The entity a role is limited to is that role's own list across the records above it, which a parent child cannot have.
      for (const p of (c.fieldsOf.get(t) ?? []).filter((x) => x.format === "parent")) {
        c.problems.push(`role ${key}: "limitedTo" gives the ${role.title.toLowerCase()} a list of their own ${pluralOf(c, t)} across ${pluralOf(c, String(tableOf(p.reference_table)))}, and a parent child has no list or menu entry of its own. Make ${t}.${p.field_name} a reference (data-modeling.md, "Choosing the Right Format", question 3)`);
      }
    }
    if ((role.limitedTo || role.hidden || role.leaves) && !part) c.problems.push(`role ${key}: "limitedTo", "hidden" and "leaves" belong to a role that does part of the work, which "writes" entities`);
    if (part && !Array.isArray(role.hidden)) c.problems.push(`role ${key}: say which entities the ${role.title.toLowerCase()} sees in the leading products besides what it writes ("sees": ["<table>", …]); every other entity of the module is hidden from them`);
    if (part && (!role.leaves || typeof role.leaves !== "object" || Array.isArray(role.leaves))) c.problems.push(`role ${key}: say which fields the ${role.title.toLowerCase()} fills in on each entity it writes ("fills": { "<table>": ["<field>", …] }); every other field stays with the people doing the everyday work`);
    for (const t of role.sees ?? []) if (!c.byTable.has(t)) c.problems.push(`role ${key}: "sees" names ${t}, which is not an entity of this module`);
    for (const [t, fs] of Object.entries(role.fills ?? {})) {
      if (!(role.writes ?? []).includes(t)) c.problems.push(`role ${key}: "fills" names ${t}, which the role does not write`);
      for (const f of fs) if (!fieldOf(c, t, f)) c.problems.push(`role ${key}: "fills" names ${t}.${f}, which is not a field`);
    }    for (const t of role.hidden ?? []) if (!c.byTable.has(t)) c.problems.push(`role ${key}: "hidden" names ${t}, which is not an entity of this module`);
    for (const [t, fs] of Object.entries(role.leaves ?? {})) {
      if (!(role.writes ?? []).includes(t)) c.problems.push(`role ${key}: "leaves" names ${t}, which the role does not write`);
      for (const f of fs) if (!fieldOf(c, t, f)) c.problems.push(`role ${key}: "leaves" names ${t}.${f}, which is not a field`);
    }
  }
  return gates;
}

/**
 * Every user field of the module that names a person is accounted for: a gate's named person, a role's `limitedTo`
 * field, a field a four-eyes rule names (`notBy`), the stamps the approvals write, or a `userFields` entry saying whom
 * it names. The audit fields `created_by` and `updated_by` (`ctype` `audit`), a field a rule writes (`ctype`
 * `computed`) and a field that defaults to the signed-in user need none. A field that names a role's person is used by
 * that role; one given to the everyday person under another person's name says `because`.
 */
function userFieldProblems(c: Ctx, raw: AccessRecord, gates: Gate[]): string[] {
  const out: string[] = [];
  const everyday = raw.everyday ?? "manager";
  const roles = raw.roles ?? {};
  const used = new Set([
    ...gates.filter((g) => g.named).map((g) => `${g.named!.table}.${g.named!.field}`),
    ...gates.flatMap((g) => (g.spec.notBy ?? []).map((f) => `${g.table}.${f}`)),
    ...Object.values(roles).flatMap((r) => Object.entries(r.limitedTo ?? {}).map(([t, f]) => `${t}.${f}`)),
  ]);
  const stamps = new Set(gates.filter((g) => g.kind === "approval").map((g) => `${g.table}.${g.state}_by_user_id`));
  for (const [table, fs] of c.fieldsOf) {
    if (!c.byTable.has(table)) continue;
    for (const f of fs) {
      // The audit fields created_by and updated_by name whoever wrote the record; the database fills them.
      if (tableOf(f.reference_table) !== "users" || !isRelationship(f) || f.ctype === "audit") continue;
      const id = `${table}.${f.field_name}`;
      // A field a rule writes names whoever the rule says; one that defaults to the signed-in user names whoever writes the record.
      if (used.has(id) || stamps.has(id) || f.ctype === "computed" || opensRecord(f)) continue;
      const entry = raw.userFields?.[id];
      if (entry === undefined) {
        out.push(`${id} names a person. Say whom in "userFields": { "${id}": "<person>" }, the everyday person ("${everyday}") or a key of "roles"; a role's person is used in that role's "limitedTo" or as a gate's "namedPerson"`);
        continue;
      }
      const by = typeof entry === "string" ? entry : entry?.by;
      const because = typeof entry === "object" && typeof entry?.because === "string" ? entry.because.trim() : "";
      const stem = f.field_name.replace(/_user_id$|_id$/, "");
      const personNamed = stem !== everyday && !GENERIC_PERSON.test(stem);
      if (roles[by] && personNamed && by !== stem) {
        out.push(`${id} is named for a kind of person, "${stem.replace(/_/g, " ")}", so it names that person, not the ${roles[by].title.toLowerCase()}. Give it to the role "${stem}" (add it to "roles" when it is missing: a person who takes some steps, or one who does only part of the work). A new name for the field does not change whom it names`);
      } else if (roles[by]) {
        // A role that does part of the work is limited by the field that names its holders; a role that takes steps may simply be named.
        if (roles[by].writes?.length) out.push(`${id} names the ${roles[by].title.toLowerCase()}, who does part of the work: use it in role ${by}'s "limitedTo", so they see and write the records that name them`);
      } else if (by !== everyday && by !== "manager") out.push(`"userFields" gives ${id} to "${by}", which is neither the everyday person ("${everyday}") nor a key of "roles"`);
      else if (personNamed) {
        out.push(`${id} is named for a kind of person, "${stem.replace(/_/g, " ")}", so it names that person, not whoever fills it in. Add the role "${stem}" (a person who takes some steps, or one who does only part of the work, rbac.md "Roles that do part of the work") and give the field to it; it is the everyday person ("${everyday}") only when that is the person's name in the record. A new name for the field does not change whom it names`);
      } else if (stem !== everyday && because.length < 12) {
        out.push(`${id} names "${stem.replace(/_/g, " ")}": say whom, { "by": "${everyday}", "because": "<why it is the person doing the everyday work>" }, or give it to a role`);
      }
    }
  }
  return out;
}

/**
 * A field a role that does part of the work leaves to others (`leaves`) never defaults to the signed-in user: every
 * record a holder of the role creates would then name them there, and the role's rule cannot test a default the
 * database works out when the record is written (`fields.md` → "Computed defaults").
 */
function leftDefaultProblems(c: Ctx): string[] {
  const out: string[] = [];
  for (const [key, role] of Object.entries(c.record.roles ?? {})) {
    for (const [t, names] of Object.entries(role.leaves ?? {})) {
      for (const name of names) {
        const f = fieldOf(c, t, name);
        if (!f || !opensRecord(f)) continue;
        const title = (role.title ?? key).toLowerCase();
        out.push(`role ${key}: ${t}.${name} defaults to the signed-in user, but the ${title} leaves it to others, so every ${singularOf(c, t)} ${a(title)} creates would name them there. Clear its default (fields.md, "Computed defaults"), or let the ${title} fill it in ("fills")`);
      }
    }
  }
  return out;
}

/** The words people and agents search a list by, besides its own word. */
const LIST_SYNONYMS: Record<"open" | "mine" | "queue" | "past" | "next", string[]> = {
  open: ["open", "active", "current", "in progress", "not closed"],
  mine: ["mine", "my records", "assigned to me", "owned by me"],
  queue: ["pending", "awaiting", "waiting", "queue"],
  past: ["overdue", "past due", "late", "expired"],
  next: ["upcoming", "due soon", "coming up", "expiring"],
};
/** Words inside a sentence-case title: each lowercased, except one with a capital after its first letter (IT, SaaS). */
const inSentence = (text: string) => text.trim().split(/\s+/).map((w) => (/^.[^A-Z]*$/.test(w) ? w.toLowerCase() : w)).join(" ");
/**
 * A list's title in sentence case, from the entity's plural and the list's word: one word (a hyphenated compound counts
 * as one) goes before the plural, a phrase after it, and "My" starts the title of a "mine" version: "Open purchase
 * requests", "End-of-life technology platforms", "Technology platforms ending soon", "My requisitions on hold".
 */
const listTitle = (plural: string, word: string, my = false): string => {
  const body = /\s/.test(word.trim()) ? `${plural} ${inSentence(word)}` : `${inSentence(word)} ${plural}`;
  return cap(my ? `my ${body}` : body);
};

type ListFilter = { field_name: string; title: string; description: string; rule: L };

/**
 * The filter fields of an entity's lists, in order (`rbac.md` → "The access record", question 4):
 * - `is_<open word>`: the everyday list, a record in one of `open.states`;
 * - `is_mine` and `is_my_<open word>`: the record's `mine` field is the reader, and that while it is in the everyday list;
 * - for each approval gate, `is_to_<verb>`: the record waits in the approval's waiting state; with a named person on the
 *   record itself, `is_mine_to_<verb>`: and it names the reader;
 * - for each date list, `is_<word>`: the date is before today (`past`) or within the next `days` days (`next`), while the
 *   record is in the everyday list when the entity has one; with `mine`, `is_my_<word>`: and the record is the reader's.
 * A date-time field is compared with the moment (`$now`), a date with the day (`$today`). Each title is in sentence case
 * (`listTitle`), `titles` replaces one, and each description starts with the title and a colon, then the condition and
 * its synonyms, as the web app's filter menu shows it under the title.
 */
function listFilters(c: Ctx, table: string, entity: EntityAccess, gates: Gate[]): ListFilter[] {
  const out: ListFilter[] = [];
  const plural = inSentence(c.byTable.get(table)?.plural_label ?? table.replace(/_/g, " "));
  const titleOf = (field: string) => (fieldOf(c, table, field)?.title ?? field.replace(/(_user)?_id$/, "").replace(/_/g, " ")).toLowerCase();
  const synonyms = (kind: keyof typeof LIST_SYNONYMS, word = "") => LIST_SYNONYMS[kind].filter((s) => s !== word.trim().toLowerCase()).join(", ");
  const one = (parts: L[]): L => (parts.length === 1 ? parts[0] : AND(...parts));
  const add = (field_name: string, generated: string, condition: string, synonymList: string, parts: L[]) => {
    const title = entity.titles?.[field_name] ?? generated;
    out.push({ field_name, title, description: `${title}: ${condition}. Synonyms: ${synonymList}.`, rule: one(parts) });
  };

  const open = entity.open && Array.isArray(entity.open.states) && entity.open.states.length ? entity.open : undefined;
  const openRule = open ? [isOneOf(V(WS), open.states)] : [];
  const openWords = open ? `state is ${listOf(open.states.map((s) => stateLabel(c, table, s)), "or")}` : "";
  const mine = typeof entity.mine === "string" && entity.mine ? entity.mine : undefined;
  const mineRule = mine ? [EQ(V(mine), USER)] : [];
  const mineWords = mine ? (mine === CREATOR ? "created by the signed-in user" : `the ${titleOf(mine)} is the signed-in user`) : "";

  if (open) {
    add(`is_${snake(open.word)}`, listTitle(plural, open.word), openWords, synonyms("open", open.word), openRule);
  }
  if (mine) {
    add("is_mine", cap(`my ${plural}`), mineWords, synonyms("mine"), mineRule);
    if (open) add(`is_my_${snake(open.word)}`, listTitle(plural, open.word, true), `${openWords}, and ${mineWords}`, synonyms("mine"), [...openRule, ...mineRule]);
  }
  for (const g of gates.filter((x) => x.table === table && x.kind === "approval" && x.spec.waiting)) {
    const verb = words(g.spec.verb);
    const waiting = stateLabel(c, table, g.spec.waiting!);
    const waits = EQ(V(WS), g.spec.waiting!);
    add(`is_to_${g.spec.verb}`, cap(`${plural} to ${verb}`), `state is ${waiting}, waiting for someone to ${verb} it`, `${synonyms("queue")}, to ${verb}`, [waits]);
    if (g.named && !g.named.chain.length) {
      const who = roleTitle(c, g.spec.takenBy[0]).toLowerCase();
      add(`is_mine_to_${g.spec.verb}`, cap(`${plural} for me to ${verb}`), `state is ${waiting}, and the ${who} is the signed-in user`, `waiting for me, my queue, mine to ${verb}`, [waits, EQ(V(g.named.field), USER)]);
    }
  }
  for (const d of Array.isArray(entity.dates) ? entity.dates : []) {
    if (!d || typeof d.word !== "string" || typeof d.field !== "string") continue;
    const name = snake(d.word);
    const at = fieldOf(c, table, d.field)?.format === "date-time" ? "$now" : "$today";
    const date = d.when === "next"
      ? [{ ">=": [V(d.field), V(at)] }, { "<=": [V(d.field), { date_add: [V(at), d.days, "day"] }] }]
      : [{ "<": [V(d.field), V(at)] }];
    const dateWords = d.when === "next" ? `the ${titleOf(d.field)} is within the next ${d.days} day${d.days === 1 ? "" : "s"}` : `the ${titleOf(d.field)} is before ${at === "$now" ? "now" : "today"}`;
    const kind = d.when === "next" ? "next" : "past";
    const whileOpen = open ? `, while ${openWords}` : "";
    add(`is_${name}`, listTitle(plural, d.word), `${dateWords}${whileOpen}`, synonyms(kind, d.word), [...date, ...openRule]);
    if (mine) add(`is_my_${name}`, listTitle(plural, d.word, true), `${dateWords}${whileOpen}, and ${mineWords}`, `${synonyms("mine")}, ${synonyms(kind, d.word)}`, [...date, ...openRule, ...mineRule]);
  }
  return out;
}

/**
 * The record's lists against the model (`rbac.md` → "The access record", question 4): every lifecycle names its
 * everyday list (`open`) from its own states, and not all of them; an entity a user field makes someone's (a `userFields`
 * entry, a role's `limitedTo`) names that field in `mine`; `mine` is a user field, `created_by`, or a field the setup
 * makes (a named person, a `limitedTo` field); a date list reads a date or date-time field; each generated name is unique,
 * fits the platform, and is no field of another format; `titles` names generated fields only. A field the model does not
 * hold is only named when the model holds fields of that entity, so a payload of some entities is not refused for others.
 */
function listProblems(c: Ctx, raw: AccessRecord, gates: Gate[]): string[] {
  const out: string[] = [];
  const entities = c.record.entities ?? {};
  const owners = new Map<string, string[]>();
  const own = (t: string, f: string) => {
    if (!c.byTable.has(t)) return;
    if (!owners.has(t)) owners.set(t, []);
    if (!owners.get(t)!.includes(f)) owners.get(t)!.push(f);
  };
  for (const id of Object.keys(raw.userFields ?? {})) {
    const [t, f] = id.split(".");
    if (t && f) own(t, f);
  }
  for (const r of Object.values(raw.roles ?? {})) for (const [t, f] of Object.entries(r?.limitedTo ?? {})) if (typeof f === "string") own(t, f);
  for (const [t, fs] of owners) {
    if (entities[t]?.mine !== undefined) continue;
    out.push(`${t}: ${listOf(fs, "and")} ${fs.length === 1 ? "says" : "say"} whose ${pluralOf(c, t)} they are, so people work a list of their own: name the field that makes a record someone's (the owner or the assignee, as the leading products' "My ${c.byTable.get(t)?.plural_label ?? t}" list reads it) in "entities": { "${t}": { "mine": "<field>" } }, or "created_by" for the records a person files; the setup writes "My" lists from it (${LISTS})`);
  }
  for (const [table, entity] of Object.entries(entities)) {
    if (!c.byTable.has(table)) continue;
    const values = enumValues(fieldOf(c, table, WS));
    const known = c.fieldsOf.has(table);
    const hasStates = !!entity.states && Object.keys(entity.states).length > 0;
    const open = entity.open;
    if (hasStates && !open) {
      out.push(`${table}: name its everyday list, the states its records are in while people work them or while they are in effect: "open": { "word": "<Open, Active, Scheduled, …>", "states": ["<state>", …] }. The setup writes it as the filter field is_<word>, with its "My" and date versions (${LISTS})`);
    }
    if (open && Array.isArray(open.states)) {
      if (!hasStates && !fieldOf(c, table, WS)) out.push(`${table}: "open" lists states, but ${table} has no workflow_state; a list without a lifecycle is "mine" or a date list`);
      else if (values.length) {
        const unknown = open.states.filter((s) => !values.includes(s));
        if (unknown.length) out.push(`${table}: "open" names ${listOf(unknown, "and")}, which ${unknown.length === 1 ? "is not a state" : "are not states"} of ${table} (${values.join(", ")})`);
        else if (values.every((s) => open.states.includes(s))) out.push(`${table}: "open" lists every state, so its list holds every record; list only the states its records are in while people work them or while they are in effect, and leave out the states that end its lifecycle`);
      }
    }
    if (typeof entity.mine === "string" && entity.mine !== CREATOR) {
      const made = new Set([
        ...gates.filter((g) => g.table === table && g.named && !g.named.chain.length).map((g) => g.named!.field),
        ...Object.values(raw.roles ?? {}).map((r) => r?.limitedTo?.[table]).filter((f): f is string => typeof f === "string"),
      ]);
      const f = fieldOf(c, table, entity.mine);
      if (f && !(isRelationship(f) && tableOf(f.reference_table) === "users")) out.push(`${table}: "mine" names ${entity.mine}, which is not a reference to users; name the user field that makes a record someone's, or "created_by"`);
      else if (!f && known && !made.has(entity.mine)) out.push(`${table}: "mine" names ${entity.mine}, which is not a field of ${table}; name the user field that makes a record someone's, or "created_by"`);
    }
    for (const d of Array.isArray(entity.dates) ? entity.dates : []) {
      if (!d || typeof d.field !== "string") continue;
      const f = fieldOf(c, table, d.field);
      if (f && !["date", "date-time"].includes(f.format ?? "")) out.push(`${table}: the date list "${d.word}" reads ${d.field}, a ${f.format} field; it reads a date or date-time field`);
      else if (!f && known) out.push(`${table}: the date list "${d.word}" reads ${d.field}, which is not a field of ${table}`);
    }
    const names = listFilters(c, table, entity, gates).map((x) => x.field_name);
    const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
    if (twice.length) out.push(`${table}: its lists give the filter field${twice.length === 1 ? "" : "s"} ${listOf(twice, "and")} twice; give each list a word of its own`);
    for (const n of new Set(names)) {
      if (n.length > 63) out.push(`${table}: the filter field ${n} is longer than 63 characters (90276); use a shorter word`);
      const live = fieldOf(c, table, n);
      if (live && live.format !== "filter") out.push(`${table}: a list gives the filter field ${n}, but ${table}.${n} is a ${live.format} field, and a field's format never changes; give the list another word`);
    }
    for (const k of Object.keys(entity.titles ?? {})) if (!names.includes(k)) out.push(`${table}: "titles" names ${k}, which its lists do not give (${names.join(", ") || "none"})`);
  }
  return out;
}

/**
 * The module's access as the record says it should be, against the module's entities and fields (live, or a new
 * model). `problems` lists what is wrong with the record; when there is any, nothing else is filled in.
 */
export function planAccess(input: { slug: string; moduleName: string; record: unknown; entities: ReadonlyArray<EntityRow>; fields: ReadonlyArray<FieldRow>; otherRollups?: ReadonlyArray<{ id: string; table_name: string; rollup: any }> }): AccessPlan {
  const plan: AccessPlan = { problems: [], warnings: [], notes: [], permissions: [], hierarchy: [], roles: [], gated: false, fields: [], filters: [], filterUpdates: [], rollups: [], entities: new Map(), accessSummary: "", takers: [] };
  const shape = shapeParts(input.record);
  plan.problems.push(...shape.all);
  // A record whose only problems of shape are open answers (who uses the module) is still checked against the model,
  // so one run names every problem; one with any other problem of shape is not, since its checks would mislead.
  if (shape.blocking.length) return plan;
  const raw = input.record as AccessRecord;
  const byTable = new Map(input.entities.map((e) => [e.table_name, e]));
  const fieldsOf = new Map<string, FieldRow[]>();
  for (const f of input.fields) {
    if (!fieldsOf.has(f.table_name)) fieldsOf.set(f.table_name, []);
    fieldsOf.get(f.table_name)!.push(f);
  }
  for (const fs of fieldsOf.values()) fs.sort((x, y) => (x.field_order ?? 0) - (y.field_order ?? 0));
  const ownFields = input.fields.filter((f) => byTable.has(f.table_name));
  plan.problems.push(...lifecycleNameProblems(ownFields), ...labelColumnProblems(input.entities));
  const record = normalizeRoles(normalizeRecord(raw, fieldsOf, plan.problems), byTable, fieldsOf);
  const c: Ctx = { slug: input.slug, moduleName: input.moduleName, record, byTable, fieldsOf, problems: plan.problems };
  plan.problems.push(...coverageProblems(record, lifecyclesOf(input.fields).filter((l) => byTable.has(l.table))));
  const gates = resolveGates(c);
  plan.problems.push(...userFieldProblems(c, raw, gates), ...leftDefaultProblems(c), ...listProblems(c, raw, gates));
  if (plan.problems.length) return plan;

  const { slug } = c;
  const P = (level: string) => `${slug}:${level}`;
  const admin = P("admin"), manage = P("manage"), read = P("read");
  const roles = record.roles ?? {};
  const bundle = (key: string) => P(key);
  const partRoles = Object.entries(roles).filter(([, r]) => r.writes?.length);
  const createGate = (table: string) => `${slug}:create_${snake(byTable.get(table)?.singular_label ?? table)}`;

  // ---------- fields the gates and roles need ----------
  const addField = (f: FieldRow) => {
    if (fieldOf(c, f.table_name, f.field_name) || plan.fields.some((x) => x.table_name === f.table_name && x.field_name === f.field_name)) return;
    const own = fieldsOf.get(f.table_name) ?? [];
    const orders = [...own, ...plan.fields.filter((x) => x.table_name === f.table_name)].map((x) => x.field_order ?? 0).filter((n) => n < 900000);
    plan.fields.push({ ...f, field_order: Math.max(0, ...orders) + 10 });
  };
  const userField = (table: string, field: string, title: string, label: string, input_type?: string, extra: Partial<FieldRow> = {}) =>
    // A person a user picks takes the active users as its pick list; a stamp a rule writes (readonly) names whoever wrote it (data-modeling.md, "Relationships to users").
    addField({ table_name: table, field_name: field, title, format: "reference", reference_table: input_type === "readonly" ? "users" : "users:is_active", reference_delete_mode: "clear", ...(input_type ? { input_type } : {}), relationship_label: label, ...extra });
  const stampsOf = new Map<string, any[]>();
  const stamp = (table: string, entry: any) => {
    if (!stampsOf.has(table)) stampsOf.set(table, []);
    if (!stampsOf.get(table)!.some((x) => x.name === entry.name)) stampsOf.get(table)!.push(entry);
  };
  for (const g of gates) {
    if (g.named) userField(g.named.table, g.named.field, roleTitle(c, g.spec.takenBy[0]), `is the ${roleTitle(c, g.spec.takenBy[0]).toLowerCase()} of`);
    if (g.kind === "approval") {
      const label = stateLabel(c, g.table, g.state);
      const second = [g.state, ...g.spec.after];
      const keep = (f: string) => AND(MODE("insert"), IN(V(WS), second), NE(V(f), null));
      const entered = AND(CHANGED(WS), EQ(V(WS), g.state), NOT(IN(OLD_WS, second)));
      const by = `${g.state}_by_user_id`, at = `${g.state}_at`;
      userField(g.table, by, `${cap(label)} By`, third(g.spec.verb), "readonly");
      addField({ table_name: g.table, field_name: at, title: `${cap(label)} At`, format: "date-time", input_type: "readonly" });
      stamp(g.table, { name: by, jsonlogic: IF(keep(by), V(by), IF(entered, USER, V(`$old.${by}`))) });
      stamp(g.table, { name: at, jsonlogic: IF(keep(at), V(at), IF(entered, V("$now"), V(`$old.${at}`))) });
    }
  }
  for (const [, role] of partRoles) {
    for (const [t, f] of Object.entries(role.limitedTo ?? {})) {
      // A record the role creates must name its writer (its own write rule), so the field starts with the signed-in user.
      const creates = (role.writes ?? []).includes(t);
      userField(t, f, role.title, `is the ${role.title.toLowerCase()} of`, undefined, creates ? { default_value: "CURRENT_USER" } : {});
    }
  }
  const allFields = (table: string) => [...(fieldsOf.get(table) ?? []), ...plan.fields.filter((f) => f.table_name === table)];

  // ---------- the lists people work, as filter fields (rbac.md, "The access record", question 4) ----------
  // A missing one is created after the fields above, which it may read; one whose rule, title or description differs is updated.
  for (const [table, entity] of Object.entries(record.entities ?? {})) {
    for (const f of listFilters(c, table, entity, gates)) {
      const want = { title: f.title, description: f.description, filter: { filter: f.rule } };
      const live = fieldOf(c, table, f.field_name);
      if (!live) {
        const orders = [...allFields(table), ...plan.filters.filter((x) => x.table_name === table)].map((x) => x.field_order ?? 0).filter((n) => n < 900000);
        plan.filters.push({ table_name: table, field_name: f.field_name, format: "filter", ...want, field_order: Math.max(0, ...orders) + 10 });
        continue;
      }
      const data: Partial<FieldRow> = {};
      for (const k of ["title", "description", "filter"] as const) if (!sameJson(live[k] ?? undefined, want[k])) (data as any)[k] = want[k];
      if (Object.keys(data).length) plan.filterUpdates.push({ id: `${table}.${f.field_name}`, data });
    }
  }

  // ---------- the gate's check (rbac.md, "Controls on a gate") ----------
  /** Reads the named person's parent chain from `from` (a binding) or from the record, then `body`; a parent that reads as null admits only an admin. */
  const viaNamed = (g: Gate, from: string, body: L): L => {
    if (!g.named?.chain.length) return body;
    let inner = body;
    const binds = g.named.chain.map((s) => bindingOf(s.fk));
    for (let i = g.named.chain.length - 1; i >= 0; i--) {
      const id = i === 0 ? V(from ? `${from}.${g.named.chain[0].fk}` : g.named.chain[0].fk) : V(`${binds[i - 1]}.${g.named.chain[i].fk}`);
      inner = SETREC(binds[i], g.named.chain[i].table, id, IF(EQ(V(binds[i]), null), HAS(admin), inner));
    }
    return inner;
  };
  const namedPath = (g: Gate, from: string) => (g.named!.chain.length ? `${bindingOf(g.named!.chain[g.named!.chain.length - 1].fk)}.${g.named!.field}` : from ? `${from}.${g.named!.field}` : `$old.${g.named!.field}`);
  const namedOr = (g: Gate, from: string) => OR(EQ(V(namedPath(g, from)), null), EQ(USER, V(namedPath(g, from))));
  const who = (g: Gate, from = ""): L => (g.named ? viaNamed(g, from, OR(HAS(admin), AND(HAS(g.perm), namedOr(g, from)))) : HAS(g.perm));
  /** The four-eyes rule (control 1): each field it names, read from `from` (a binding) or from the stored record, does not name the user. */
  const barred = (g: Gate, from = ""): L[] => (g.spec.notBy ?? []).map((f) => NE(V(`${from || "$old"}.${f}`), USER));
  /** An approval or a gate with a four-eyes rule: only an admin creates a record past it (an import or a seed), and no other write is by a person the rule names. */
  const guarded = (g: Gate) => g.kind === "approval" || !!g.spec.notBy?.length;
  const guard = (g: Gate): L => {
    const b = barred(g);
    return IF(MODE("insert"), HAS(admin), !b.length ? true : b.length === 1 ? b[0] : AND(...b));
  };
  const checkParts = (g: Gate): L[] => (guarded(g) ? [who(g), guard(g)] : [who(g)]);
  const check = (g: Gate): L => (guarded(g) ? AND(...checkParts(g)) : who(g));
  const lockCheck = (g: Gate, from = ""): L => {
    const parts = [HAS(g.perm), ...(g.named ? [namedOr(g, from)] : []), ...barred(g, from)];
    const inner = parts.length === 1 ? parts[0] : AND(...parts);
    return OR(HAS(admin), g.named?.chain.length ? viaNamed(g, from, inner) : inner);
  };
  /** The people a gate's four-eyes rule names, in words, and the clause a rule's message ends with. */
  const barredPeople = (g: Gate): string[] => (g.spec.notBy ?? []).map((f) => personIn(c, g.table, f));
  const never = (g: Gate) => (g.spec.notBy?.length ? `, and never ${listOf(barredPeople(g))}` : "");
  const whoPhrase = (g: Gate) => {
    const takers = takerPhrase(c, g.spec.takenBy);
    if (!g.named) return takers;
    const title = roleTitle(c, g.spec.takenBy[0]).toLowerCase();
    const holder = g.named.chain.length ? `the ${singularOf(c, g.named.table)}'s ${title}` : `the named ${title}`;
    return `${holder}, or ${takers} when none is named,`;
  };

  // ---------- validation rules, per entity, in rbac.md's order ----------
  const generated = new Map<string, Array<{ name: string; message: string; jsonlogic: L }>>();
  const add = (table: string, name: string, message: string, jsonlogic: L) => {
    if (!generated.has(table)) generated.set(table, []);
    generated.get(table)!.push({ name, message, jsonlogic });
  };
  const gatesOn = (table: string) => gates.filter((g) => g.table === table);
  const tables = input.entities.map((e) => e.table_name);
  for (const table of tables) {
    const sing = singularOf(c, table);
    const singSnake = snake(byTable.get(table)?.singular_label ?? table);
    const values = enumValues(fieldOf(c, table, WS));
    for (const g of gatesOn(table)) {
      const who_ = whoPhrase(g);
      const verb = words(g.spec.verb);
      if (g.kind === "approval") {
        const w = g.spec.waiting!;
        add(table, `${g.spec.verb}_${singSnake}`,
          `Only ${who_} can ${verb} ${a(`${stateLabel(c, table, w)} ${sing}`)}${never(g)}.`,
          IF(changedTo(g.state), AND(OR(MODE("insert"), IN(OLD_WS, [w, ...g.spec.after])), ...checkParts(g)), true));
        if (values.includes("rejected")) {
          add(table, `reject_${singSnake}`,
            `Only ${who_} can reject ${a(`${stateLabel(c, table, w)} ${sing}`)}${never(g)}.`,
            IF(AND(CHANGED(WS), EQ(V(WS), "rejected"), EQ(OLD_WS, w)), check(g), true));
        }
        // With a four-eyes rule, only the people it names, or an admin, move a waiting record back; without one, anyone who may edit it does.
        if (g.spec.notBy?.length) {
          const prepared = values[values.indexOf(w) - 1];
          const from = values.includes("rejected") ? [w, "rejected"] : [w];
          const theirs = g.spec.notBy.map((f) => AND(NE(V(`$old.${f}`), null), EQ(V(`$old.${f}`), USER)));
          add(table, `recall_${singSnake}`,
            `Only ${listOf(barredPeople(g))}, or an admin, can move ${a(`${listOf(from.map((s) => stateLabel(c, table, s)))} ${sing}`)} back to ${stateLabel(c, table, prepared)}.`,
            IF(AND(CHANGED(WS), IN(OLD_WS, from), EQ(V(WS), prepared)), OR(HAS(admin), ...theirs), true));
        }
      } else {
        add(table, `${g.spec.verb}_${singSnake}`,
          `Only ${who_} can ${verb} ${a(sing)}${never(g)}.`,
          IF(changedTo(g.state), check(g), true));
      }
    }
    const creators = record.entities?.[table]?.create;
    if (creators?.length) add(table, `create_${singSnake}`, `Only ${takerPhrase(c, creators)} can create ${a(sing)}.`, IF(MODE("insert"), HAS(createGate(table)), true));
    for (const g of gatesOn(table)) {
      if (!g.spec.after.length) continue;
      add(table, `${g.spec.verb}_${singSnake}_first`,
        sequenceSentence(c, table, g.state, g.spec.after),
        IF(AND(CHANGED(WS), isOneOf(V(WS), g.spec.after)), OR(IN(OLD_WS, [g.state, ...g.spec.after]), check(g)), true));
    }
    for (const g of gatesOn(table).filter((x) => x.kind === "approval")) {
      const second = [g.state, ...g.spec.after];
      add(table, `${g.state}_stays_${g.state}`,
        `Only ${whoPhrase(g)} can move ${a(`${listOf(second.map((s) => stateLabel(c, table, s)))} ${sing}`)} back${never(g)}.`,
        IF(AND(CHANGED(WS), IN(OLD_WS, second), NOT(IN(V(WS), second))), check(g), true));
    }
    for (const g of gatesOn(table).filter((x) => x.kind === "approval")) {
      const lock = [g.spec.waiting!, g.state, ...g.spec.after];
      const computedNames = new Set([...(byTable.get(table)?.computed_fields ?? []).map((x: any) => String(x?.name ?? "").split(".")[0]), ...(stampsOf.get(table) ?? []).map((x) => x.name)]);
      const locked = allFields(table).filter((f) => !NEVER_WRITTEN.has(f.format ?? "") && !["id", "created_at", "updated_at", WS].includes(f.field_name) && f.ctype !== "rollup" && !f.rollup?.link_field
        && !computedNames.has(f.field_name) && !(g.spec.filledLater ?? []).includes(f.field_name) && f.ctype !== "audit" && f.ctype !== "id");
      const recaller = g.spec.notBy?.length ? listOf(barredPeople(g)) : `anyone who may edit ${pluralOf(c, table)}`;
      add(table, `lock_${g.spec.waiting}_${singSnake}`,
        `Only an admin, or someone who may ${words(g.spec.verb)} it, can change or delete ${a(`${listOf(lock.map((s) => stateLabel(c, table, s)))} ${sing}`)}; ${recaller} can move ${a(stateLabel(c, table, g.spec.waiting!))} one back to ${stateLabel(c, table, values[values.indexOf(g.spec.waiting!) - 1])} to change it.`,
        IF(AND(IN(OLD_WS, lock), OR(MODE("delete"), ...locked.map((f) => CHANGED(f.field_name)))), lockCheck(g), true));
    }
    // Line locks: this table is a child an approval gate covers.
    for (const g of gates.filter((x) => (x.spec.covers ?? []).includes(table))) {
      const fk = allFields(table).find((f) => isRelationship(f) && tableOf(f.reference_table) === g.table)!.field_name;
      const b = bindingOf(fk), ob = `old_${b}`;
      const lock = [g.spec.waiting!, g.state, ...g.spec.after];
      const computedNames = new Set((byTable.get(table)?.computed_fields ?? []).map((x: any) => String(x?.name ?? "").split(".")[0]));
      const others = allFields(table).filter((f) => f.field_name !== fk && !NEVER_WRITTEN.has(f.format ?? "") && !["id", "created_at", "updated_at"].includes(f.field_name) && f.ctype !== "rollup" && !f.rollup?.link_field && !computedNames.has(f.field_name) && f.ctype !== "audit" && f.ctype !== "id");
      const parentSing = singularOf(c, g.table);
      add(table, `lock_${table}_of_${g.spec.waiting}_${snake(byTable.get(g.table)?.singular_label ?? g.table)}`,
        `Only an admin, or someone who may ${words(g.spec.verb)} the ${parentSing}, can change the ${pluralOf(c, table)} of ${a(`${listOf(lock.map((s) => stateLabel(c, g.table, s)))} ${parentSing}`)}.`,
        AND(
          IF(OR(MODE("insert"), MODE("delete"), CHANGED(fk), ...others.map((f) => CHANGED(f.field_name))),
            SETREC(b, g.table, V(fk), IF(EQ(V(b), null), OR(MODE("delete"), HAS(admin)), IF(IN(V(`${b}.${WS}`), lock), lockCheck(g, b), true))),
            true),
          IF(AND(MODE("update"), CHANGED(fk)),
            SETREC(ob, g.table, V(`$old.${fk}`), IF(EQ(V(ob), null), HAS(admin), IF(IN(V(`${ob}.${WS}`), lock), lockCheck(g, ob), true))),
            true)));
    }
    // A role that does part of the work: its writes stay within the records that name its holders, and it leaves some fields alone.
    for (const [key, role] of partRoles) {
      if (!(role.writes ?? []).includes(table)) continue;
      const path = namingPath(c, role, table);
      if (!path) { plan.warnings.push(`role ${key} writes ${table}, but neither ${table} nor a table above it names the role's holders in "limitedTo": its holders could write every ${table} record`); continue; }
      const title = role.title.toLowerCase();
      // A child write that moves a rollup of this table updates its record as the person who wrote the child, who need not
      // be the one the record names. Only a child write changes a rollup: the platform puts a value a client writes back
      // before the rules run.
      const moved = allFields(table).filter((x) => x.ctype === "rollup" || x.rollup?.link_field).map((x) => CHANGED(x.field_name));
      const ownRule = (body: L): L => IF(HAS(manage), true, moved.length ? IF(AND(MODE("update"), moved.length === 1 ? moved[0] : OR(...moved)), true, body) : body);
      if (!path.length) {
        const f = role.limitedTo![table];
        add(table, `${key}_own_${table}`, `${cap(a(title))} can only write their own ${pluralOf(c, table)}.`, ownRule(AND(NE(V(f), null), EQ(V(f), USER))));
      } else {
        const top = path[path.length - 1];
        const f = role.limitedTo![top.table];
        const last = bindingOf(top.fk);
        let body: L = AND(NE(V(last), null), NE(V(`${last}.${f}`), null), EQ(V(`${last}.${f}`), USER));
        for (let i = path.length - 1; i >= 0; i--) {
          const bind = bindingOf(path[i].fk);
          const id = i === 0 ? V(path[0].fk) : V(`${bindingOf(path[i - 1].fk)}.${path[i].fk}`);
          body = SETREC(bind, path[i].table, id, i === path.length - 1 ? body : AND(NE(V(bind), null), body));
        }
        add(table, `${key}_own_${table}`, `${cap(a(title))} can only write the ${pluralOf(c, table)} of their own ${pluralOf(c, top.table)}.`, ownRule(body));
      }
    }
    for (const [key, role] of partRoles) {
      const leaves = role.leaves?.[table];
      if (!leaves?.length) continue;
      const fs = leaves.map((n) => fieldOf(c, table, n)!);
      // The value a field holds when an insert leaves it out, as the rule reads it: its default in the field's own type, or the empty value of its format.
      const empty = (f: FieldRow): L => {
        const d = defaultOf(f);
        if (d !== "") {
          if (f.format === "boolean") return d.toLowerCase() === "true";
          if (NUMBER_FORMATS.has(f.format ?? "") && Number.isFinite(Number(d))) return Number(d);
          return d;
        }
        if (["date", "time", "date-time", "uuid", "reference", "parent"].includes(f.format ?? "")) return null;
        if (NUMBER_FORMATS.has(f.format ?? "")) return 0;
        if (f.format === "boolean") return false;
        return "";
      };
      // An insert is not tested for a field of a format that stays out of the emptiness test, nor for one whose default
      // the database computes when the record is written: the rule cannot know that value. A change of it is still refused.
      const untestable = fs.filter((f) => UNTESTED_FORMATS.has(f.format ?? "") || computedDefault(f));
      for (const f of untestable) {
        const why = UNTESTED_FORMATS.has(f.format ?? "") ? `${/^[aeiou]/.test(f.format ?? "") ? "an" : "a"} ${f.format} field is not tested for empty` : `its default ${defaultOf(f)} is computed when the record is written`;
        plan.warnings.push(`${table}.${f.field_name}: the ${role.title.toLowerCase()} leaves it to others, but ${why}, so the ${role.title.toLowerCase()} can still set it when creating ${a(sing)}; only a change of it afterward is refused`);
      }
      const tested = fs.filter((f) => !untestable.includes(f));
      const one = (parts: L[], op: (...p: L[]) => L) => (parts.length === 1 ? parts[0] : op(...parts));
      add(table, `${key}_leaves_${snake(byTable.get(table)?.singular_label ?? table)}_fields`,
        `Only a Manager can set ${a(sing)}'s ${listOf(fs.map((f) => (f.title ?? f.field_name).toLowerCase()))}.`,
        IF(HAS(manage), true, IF(MODE("insert"), tested.length ? one(tested.map((f) => EQ(V(f.field_name), empty(f))), AND) : true, NOT(one(fs.map((f) => CHANGED(f.field_name)), OR)))));
    }
  }

  // ---------- a live module keeps its controls until the record says otherwise (rbac.md, "Controls on a gate") ----------
  // A generated rule is replaced by its name and a rule the record does not write is kept, so a control the record
  // leaves out would be replaced without its check, or stay in force beside rules that do not match it. Both are refused.
  const barsIn = (jsonlogic: unknown): string[] =>
    [...JSON.stringify(jsonlogic ?? null).matchAll(/\{"!=":\[\{"var":"[a-z_$]+\.([a-z_]+)"\},\{"var":"\$user_id"\}\]\}/g)].map((m) => m[1]);
  const recallsIn = (jsonlogic: unknown): string[] =>
    [...JSON.stringify(jsonlogic ?? null).matchAll(/\{"==":\[\{"var":"\$old\.([a-z_]+)"\},\{"var":"\$user_id"\}\]\}/g)].map((m) => m[1]);
  const notByOf = (fields: string[]) => `"notBy": [${fields.map((f) => `"${f}"`).join(", ")}]`;
  for (const table of tables) {
    const mine = generated.get(table) ?? [];
    const singSnake = snake(byTable.get(table)?.singular_label ?? table);
    const values = enumValues(fieldOf(c, table, WS));
    const controls = new Set([`recall_${singSnake}`, ...values.map((s) => `lock_${s}_${singSnake}`), ...values.map((s) => `${s}_stays_${s}`)]);
    for (const r of byTable.get(table)?.validation_rules ?? []) {
      const name = String(r?.name ?? "");
      const written = mine.find((x) => x.name === name);
      const isRecall = name === `recall_${singSnake}`;
      const people = [...new Set([...barsIn(r?.jsonlogic), ...(isRecall ? recallsIn(r?.jsonlogic) : [])])];
      if (!written && (controls.has(name) || name.startsWith(`lock_${table}_of_`))) {
        plan.problems.push(`${table}: the live rule ${name} is a control of an approval that this record does not write. To keep it, mark the step "approval": true${people.length ? `, with ${notByOf(people)}` : ""}; to drop it, delete the rule first (rbac.md, "Controls on a gate")`);
        continue;
      }
      if (!written) continue;
      const kept = [...barsIn(written.jsonlogic), ...(isRecall ? recallsIn(written.jsonlogic) : [])];
      const lost = people.filter((f) => !kept.includes(f));
      if (lost.length) {
        plan.problems.push(`${table}: the live rule ${name} keeps the user named in ${listOf(lost, "and")} from the step, and this record's step does not. To keep that check, add ${notByOf(lost)} to the step; to drop it, delete the rule first, and this run writes it again without the check (rbac.md, "Controls on a gate")`);
      }
    }
  }

  // ---------- codes: an existing rule keeps its code, a new one continues after the module's highest ----------
  const codeOf = (r: any) => (/^99\d{3}$/.test(String(r?.code)) ? Number(r.code) : 0);
  let next = Math.max(99000, ...input.entities.flatMap((e) => (e.validation_rules ?? []).map(codeOf)));
  for (const table of tables) {
    const e = byTable.get(table)!;
    const mine = generated.get(table) ?? [];
    const existing = Array.isArray(e.validation_rules) ? e.validation_rules : [];
    const rules = existing.map((r: any) => {
      const g = mine.find((x) => x.name === r?.name);
      return g ? { code: String(r.code), name: g.name, message: g.message, jsonlogic: g.jsonlogic } : r;
    });
    for (const g of mine) {
      if (!existing.some((r: any) => r?.name === g.name)) rules.push({ code: String(++next), name: g.name, message: g.message, jsonlogic: g.jsonlogic });
    }
    const stamps = stampsOf.get(table) ?? [];
    const computedNow = Array.isArray(e.computed_fields) ? e.computed_fields : [];
    const computed = computedNow.map((x: any) => stamps.find((s) => s.name === x?.name) ?? x);
    for (const s of stamps) if (!computedNow.some((x: any) => x?.name === s.name)) computed.push(s);
    const update: { entity_type?: string; edit_permission?: string; validation_rules?: any[]; computed_fields?: any[] } = {};
    if (mine.length) update.validation_rules = rules;
    if (stamps.length) update.computed_fields = computed;
    const hasGate = gatesOn(table).length > 0 || !!record.entities?.[table]?.create?.length;
    if (hasGate) update.entity_type = "operational_workflow";
    else if (fieldOf(c, table, WS) && e.entity_type === "operational_workflow") update.entity_type = "operational_record";
    const writers = partRoles.filter(([, r]) => (r.writes ?? []).includes(table));
    // A kind of the platform's tasks is written with public:write, which every user holds: it needs no permission of its own.
    if (writers.length && e.edit_permission !== PUBLIC_WRITE) {
      const write = P(`write_${table}`);
      // An UPDATE or DELETE needs the entity's view permission besides its edit permission, so the write permission has to
      // include it: it includes the module's read permission, and every user holds public:read and user:read through the
      // User role. Any other view permission would leave the role updating and deleting nothing, with no error.
      const view = e.view_permission ?? read;
      if ([manage, write].includes(e.edit_permission ?? manage) && ![read, write, "public:read", "user:read"].includes(view)) {
        plan.problems.push(`${table}: the ${listOf(writers.map(([, r]) => r.title.toLowerCase()), "and")} ${writers.length > 1 ? "write" : "writes"} it, so its edit_permission would be ${write}, which includes ${read} but not its view_permission ${view}. ` +
          `An update or delete needs both permissions: a holder of ${write} would update and delete no record, with no error, and an insert that reads the record back is refused (42501). ` +
          `Either point its view_permission at ${read}, which lets every holder of ${read} read its records (do that only if they may), or do not give this role write access to it; then run this again (rbac.md, "Roles that do part of the work")`);
      } else if ([manage, write].includes(e.edit_permission ?? manage)) update.edit_permission = write;
      else plan.warnings.push(`${table}: a role that does part of the work writes it, but its edit_permission is ${e.edit_permission}, not ${manage}; its write tier is not the manage tier, so it was left as it is`);
    }
    if (Object.keys(update).length) plan.entities.set(table, update);
  }

  // ---------- select rules and the rollups they affect ----------
  const ors = new Map<string, L[]>();
  const narrowed = new Map<string, string>(); // the table, and the role whose rule it already holds
  const pushOr = (table: string, clause: L) => {
    if (!ors.has(table)) ors.set(table, []);
    ors.get(table)!.push(clause);
  };
  const otherBundles = (except: string) => Object.entries(roles).filter(([k, r]) => k !== except && !r.seesOnlyNamed && !r.writes?.length).map(([k]) => HAS(bundle(k)));
  for (const [key, role] of Object.entries(roles)) {
    const holders: Array<{ table: string; field: string; open: string; extra: L[] }> = [];
    if (role.seesOnlyNamed) {
      for (const g of gates.filter((x) => x.named && x.spec.takenBy[0] === key)) {
        if (holders.some((h) => h.table === g.named!.table)) continue;
        // A holder still sees the records they created.
        holders.push({ table: g.named!.table, field: g.named!.field, open: admin, extra: [EQ(V(CREATOR), USER)] });
      }
    }
    for (const [t, f] of Object.entries(role.limitedTo ?? {})) holders.push({ table: t, field: f, open: manage, extra: [] });
    const others = role.seesOnlyNamed ? otherBundles(key) : [];
    for (const h of holders) {
      for (const node of treeOf(c, h.table)) {
        if ((role.hidden ?? []).includes(node.table)) continue;
        if (narrowed.get(node.table) === key) continue;
        narrowed.set(node.table, key);
        const named: L = node.parent
          ? SETREC(bindingOf(node.fk!), node.parent, V(node.fk!), NE(V(bindingOf(node.fk!)), null))
          : AND(NE(V(h.field), null), EQ(V(h.field), USER));
        pushOr(node.table, OR(NOT(HAS(bundle(key))), HAS(h.open), ...others, named, ...(node.parent ? [] : h.extra)));
      }
    }
    for (const t of role.hidden ?? []) pushOr(t, OR(NOT(HAS(bundle(key))), HAS(manage)));
  }
  const rollupsHere = input.fields.filter((f) => typeof f.rollup?.link_field === "string").map((f) => ({ id: `${f.table_name}.${f.field_name}`, table_name: f.table_name, rollup: f.rollup }));
  const allRollups = [...rollupsHere, ...(input.otherRollups ?? []).filter((r) => !rollupsHere.some((x) => x.id === r.id))];
  for (const [table, list] of ors) {
    const e = byTable.get(table)!;
    const desired = AND(HAS(e.view_permission ?? read), ...list);
    // The platform refuses this select_rule while a rollup over the table lacks the flag (90269), so each gets it.
    for (const r of allRollups.filter((x) => String(x.rollup.link_field).split(".")[0] === table && x.rollup.include_hidden_rows !== true)) {
      plan.rollups.push({ id: r.id, rollup: { ...r.rollup, include_hidden_rows: true } });
    }
    const live = e.select_rule;
    const empty = !live || (typeof live === "object" && !Object.keys(live as object).length);
    if (!empty && !isGeneratedSelect(live, slug)) {
      if (!sameJson(live, desired)) plan.warnings.push(`${table}: it already has a select_rule that this record did not write; combine the two by hand (select-rule.md) and run this again. Its select_rule was not changed`);
      continue;
    }
    const update = plan.entities.get(table) ?? {};
    update.select_rule = desired;
    plan.entities.set(table, update);
  }

  // ---------- permissions, hierarchy, roles ----------
  const perm = (permission_name: string, description: string) => { if (!plan.permissions.some((p) => p.permission_name === permission_name)) plan.permissions.push({ permission_name, description }); };
  const rel = (x: string, y: string) => { if (!plan.hierarchy.some(([p, q]) => p === x && q === y)) plan.hierarchy.push([x, y]); };
  const stepsOf = (key: string) => [
    ...gates.filter((g) => g.spec.takenBy.includes(key)).map((g) => `${words(g.spec.verb)} ${pluralOf(c, g.table)}`),
    ...Object.entries(record.entities ?? {}).filter(([, e]) => e.create?.includes(key)).map(([t]) => `create ${pluralOf(c, t)}`),
  ];
  for (const g of gates) { perm(g.perm, `${cap(words(g.spec.verb))} ${pluralOf(c, g.table)}`); rel(admin, g.perm); }
  for (const [t, e] of Object.entries(record.entities ?? {})) if (e.create?.length) { perm(createGate(t), `Create ${pluralOf(c, t)}`); rel(admin, createGate(t)); }
  for (const [key, role] of Object.entries(roles)) {
    const steps = stepsOf(key);
    const gatesTaken = [...gates.filter((g) => g.spec.takenBy.includes(key)).map((g) => g.perm), ...Object.entries(record.entities ?? {}).filter(([, e]) => e.create?.includes(key)).map(([t]) => createGate(t))];
    let description: string;
    if (role.writes?.length) {
      description = `Write your own ${listOf((role.writes ?? []).map((t) => pluralOf(c, t)), "and")}${steps.length ? `, and ${listOf(steps, "and")}` : ""}`;
      perm(bundle(key), description);
      rel(bundle(key), read);
      for (const t of (role.writes ?? []).filter((x) => byTable.get(x)?.edit_permission !== PUBLIC_WRITE)) { perm(P(`write_${t}`), `Write ${pluralOf(c, t)}`); rel(manage, P(`write_${t}`)); rel(P(`write_${t}`), read); rel(bundle(key), P(`write_${t}`)); }
    } else {
      description = `Manage ${c.moduleName} data and ${listOf(steps, "and")}`;
      perm(bundle(key), description);
      rel(bundle(key), manage);
    }
    for (const gp of gatesTaken) rel(bundle(key), gp);
    plan.roles.push({ key, slug: `${slug.replace(/-/g, "_")}_${key}`, role_name: `${c.moduleName} ${role.title}`, description: `Can ${description.charAt(0).toLowerCase()}${description.slice(1)}`, bundle: bundle(key) });
  }
  plan.gated = gates.length > 0 || Object.values(record.entities ?? {}).some((e) => e.create?.length);
  if (plan.rollups.length) plan.notes.push(`include_hidden_rows on ${plan.rollups.map((r) => r.id).join(", ")}: every reader of each one's entity sees its total, also over rows they cannot open`);

  // ---------- who takes each step, and the access summary ----------
  for (const [t, e] of Object.entries(record.entities ?? {})) {
    for (const s of enumValues(fieldOf(c, t, WS))) {
      const spec = e.states?.[s];
      plan.takers.push(`${t}.${s}: ${isGate(spec) ? spec.takenBy.join("+") : "manager"}`);
    }
  }
  plan.accessSummary = accessSummary(c, gates, plan);
  return plan;
}

/** The tables from `table` up to the one that names the role's holders (`limitedTo`), each with the field that points up; [] when `table` names them itself. */
function namingPath(c: Ctx, role: RoleSpec, table: string): Array<{ table: string; fk: string }> | null {
  if (role.limitedTo?.[table]) return [];
  const seen = new Set([table]);
  const walk = (t: string): Array<{ table: string; fk: string }> | null => {
    for (const f of c.fieldsOf.get(t) ?? []) {
      if (!(f.format === "parent" || (f.format === "reference" && f.input_type === "required")) || !tableOf(f.reference_table) || seen.has(tableOf(f.reference_table)) || !c.byTable.has(tableOf(f.reference_table))) continue;
      seen.add(tableOf(f.reference_table));
      if (role.limitedTo?.[tableOf(f.reference_table)]) return [{ table: tableOf(f.reference_table), fk: f.field_name }];
      const up = walk(tableOf(f.reference_table));
      if (up) return [{ table: tableOf(f.reference_table), fk: f.field_name }, ...up];
    }
    return null;
  };
  return walk(table);
}

/** A select_rule of the shape this file writes: `and` of the view permission and `or`s that start by testing a bundle. */
function isGeneratedSelect(rule: unknown, slug: string): boolean {
  const and = (rule as any)?.and;
  if (!Array.isArray(and) || and.length < 2 || !(and[0] as any)?.has_permission) return false;
  return and.slice(1).every((part: any) => {
    const first = Array.isArray(part?.or) ? part.or[0] : null;
    const name = first?.["!"]?.[0]?.has_permission;
    return typeof name === "string" && name.startsWith(`${slug}:`);
  });
}

/** Deep equality that ignores the order of object keys (the platform stores JSON with its own key order). */
export function sameJson(x: unknown, y: unknown): boolean {
  if (x === y) return true;
  if (Array.isArray(x) || Array.isArray(y)) return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => sameJson(v, y[i]));
  if (!x || !y || typeof x !== "object" || typeof y !== "object") return false;
  const kx = Object.keys(x as object).filter((k) => (x as any)[k] !== undefined), ky = Object.keys(y as object).filter((k) => (y as any)[k] !== undefined);
  return kx.length === ky.length && kx.every((k) => sameJson((x as any)[k], (y as any)[k]));
}

/**
 * The module's access in plain words, as markdown (`rbac.md` → "The access summary"): the access level, a table of
 * what each role does and sees, the entities only an admin changes, the restricted steps, and each lifecycle with none.
 */
function accessSummary(c: Ctx, gates: Gate[], plan: AccessPlan): string {
  const plural = (t: string) => c.byTable.get(t)?.plural_label ?? t;
  const low = (t: string) => plural(t).toLowerCase();
  const title = (k: string) => cap(roleTitle(c, k));
  const out: string[] = [];
  out.push(`**Access: ${plan.gated ? "gated" : "advanced"}.** ${plan.gated ? "Some steps are restricted to a role." : "No step is restricted to a role."} Role names start with "${c.moduleName}".`);
  out.push("", "| Role | Does | Sees |", "|---|---|---|");
  out.push("| Viewer | reads only | everything |", "| Manager | the everyday work | everything |");
  out.push(`| Admin | the everyday work${plan.gated ? " and every restricted step" : ""} | everything |`);
  for (const [key, role] of Object.entries(c.record.roles ?? {})) {
    const steps = [
      ...gates.filter((g) => g.spec.takenBy.includes(key)).map((g) => `marks ${low(g.table)} ${cap(stateLabel(c, g.table, g.state))}`),
      ...Object.entries(c.record.entities).filter(([, e]) => e.create?.includes(key)).map(([t]) => `creates ${low(t)}`),
    ];
    const does = [role.writes?.length ? `writes ${listOf(role.writes.map(low), "and")} only` : "the everyday work", ...steps].join("; ");
    // The entities that name the role's holders, and those below them, are narrowed to their own; the rest stay visible.
    const hidden = role.hidden ?? [];
    const roots = role.writes?.length
      ? Object.keys(role.limitedTo ?? {})
      : role.seesOnlyNamed ? [...new Set(gates.filter((g) => g.named && g.spec.takenBy[0] === key).map((g) => g.named!.table))] : [];
    const below = [...new Set(roots.flatMap((r) => treeOf(c, r).slice(1).map((n) => n.table)))].filter((t) => !roots.includes(t) && !hidden.includes(t));
    const rest = [...c.byTable.keys()].filter((t) => !roots.includes(t) && !below.includes(t) && !hidden.includes(t));
    const sees: string[] = [];
    if (roots.length) sees.push(`only the ${listOf(roots.map(low), "and")} that name them${below.length ? `, with their ${listOf(below.map(low), "and")}` : ""}`);
    if (hidden.length) sees.push(`not ${listOf(hidden.map(low), "or")}`);
    if (rest.length) sees.push(roots.length || hidden.length ? "all other records" : "everything");
    out.push(`| ${cap(role.title)} | ${does} | ${sees.join("; ")} |`);
  }
  const adminOnly = [...c.byTable.values()].filter((e) => e.edit_permission === `${c.slug}:admin`).map((e) => e.plural_label ?? e.table_name);
  if (adminOnly.length) out.push("", `Only an admin can change ${listOf(adminOnly, "and")}.`);
  const restricted: string[] = [];
  for (const g of gates) {
    const named = g.named
      ? ` When the ${(c.byTable.get(g.named.table)?.singular_label ?? g.named.table).toLowerCase()} names ${a(roleTitle(c, g.spec.takenBy[0]).toLowerCase())}, only that person or an admin.`
      : "";
    const waiting = g.spec.waiting ? stateLabel(c, g.table, g.spec.waiting) : "";
    const verb = words(g.spec.verb);
    const people = (g.spec.notBy ?? []).map((f) => personIn(c, g.table, f));
    const fourEyes = people.length ? `${cap(listOf(people))} may not ${verb} it` : `It has no four-eyes rule: whoever may ${verb} it may ${verb} their own`;
    const controls = g.kind === "approval"
      ? ` ${fourEyes}; only ${a(waiting)} one is approved; what it covers is locked from ${waiting} on; ${people.length ? `only ${listOf(people)} recalls it; ` : ""}only the approver rejects it or moves it back; who approved it and when is recorded.`
      : people.length ? ` ${fourEyes}.` : "";
    const sequence = g.spec.after.length ? ` ${sequenceSentence(c, g.table, g.state, g.spec.after)}` : "";
    restricted.push(`- ${plural(g.table)} → ${cap(stateLabel(c, g.table, g.state))}: ${listOf(g.spec.takenBy.map(title), "or")}.${sequence}${named}${controls}`);
  }
  for (const [t, e] of Object.entries(c.record.entities)) if (e.create?.length) restricted.push(`- ${plural(t)}: created only by ${listOf(e.create.map(title), "or")}.`);
  if (restricted.length) out.push("", "**Restricted steps**", ...restricted);
  const open = Object.keys(c.record.entities).filter((t) => fieldOf(c, t, WS) && !gates.some((g) => g.table === t));
  if (open.length) out.push("", `**No restricted step** on ${listOf(open.map(plural), "or")}: anyone who can edit one can move it through every state.`);
  return out.join("\n");
}
