/**
 * rollup-rules.ts — checks the rollups of a new model (`build-module.md` → "Decide per entity", Rollups). For each
 * `reference` and `parent` field between two new entities, the entity that holds the field is the child and the entity
 * it points at gets the rollup. Two facts of the field's entry in the relationship record decide which:
 *
 *   - `movesParent`: the child's records move the parent's work forward. Asked for a child with a `workflow_state`;
 *     true takes a count of all and a count of those in the states of the child's everyday list (`open` in the access
 *     record).
 *   - `addsUp`: the number fields of the child whose total is a figure of the parent, each with the states in which it
 *     counts, or "all". Asked for a child with a number field; each field takes a `sum`.
 *
 * No fact is asked, and no rollup expected, for a junction, an entity's relationship to itself, an `is_a` or `has_a`
 * entity on either side (the platform refuses it over a relationship field, 90249; a count of attached tasks is a rollup
 * over `attached_to`, which `attachedRollupProblems` in `call-file.ts` checks), or a relationship field with `unique_value`, whose parent has
 * at most one child. A catalog takes no count. A rollup the facts do not ask for is not refused: the request may call
 * for it.
 *
 * `jsonlogic-kit.ts` (`writeModel`, `modelProblems`) runs it: only a whole model shows which rollups are missing.
 */
import type { AccessRecord, FieldRow } from "./access-rules";
import { tableOf, type RelationshipEntry } from "./relationship-rules";

const WS = "workflow_state";
const AMOUNTS = new Set(["number", "integer", "int32", "int64", "float", "double"]);
const SECTION = 'build-module.md, "Decide per entity", Rollups';

const isEmptyRule = (x: unknown): boolean => !x || (typeof x === "object" && Object.keys(x as object).length === 0);
const list = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** The filter that keeps the records in `states`, as the messages print it. */
const stateFilter = (states: string[]) => (states.length === 1 ? { "==": [{ var: WS }, states[0]] } : { in: [{ var: WS }, states] });

/** The states a rollup's filter keeps, read from `==` or `in` on `workflow_state`, also inside an `and`; null when it tests no state that way. */
export function statesOfFilter(filter: any): string[] | null {
  if (!filter || typeof filter !== "object") return null;
  if (Array.isArray(filter.and)) return filter.and.map(statesOfFilter).find((s: string[] | null) => s !== null) ?? null;
  const isState = (x: any) => x?.var === WS || (Array.isArray(x?.var) && x.var[0] === WS);
  const equal = filter["=="] ?? filter["==="];
  if (Array.isArray(equal)) {
    const [left, right] = equal;
    if (isState(left) && typeof right === "string") return [right];
    if (isState(right) && typeof left === "string") return [left];
  }
  if (Array.isArray(filter.in) && isState(filter.in[0]) && Array.isArray(filter.in[1])) return filter.in[1].map(String);
  return null;
}

/**
 * The problems of a new model's rollups against the facts of its relationship record:
 * - a field between two new entities whose entry lacks a fact the child calls for;
 * - two fields of one child to one parent that both say `movesParent`;
 * - an `addsUp` that names no number field of the child, or a state the child does not have;
 * - a count or a `sum` the facts call for that the model lacks, with its definition.
 * `where` names the record in the messages. A `parent` field with no entry is left to `relationshipProblems`.
 */
export function rollupProblems(entities: ReadonlyArray<any>, fields: ReadonlyArray<any>, record: unknown, access?: AccessRecord | null, where = "relationships.json"): string[] {
  const byTable = new Map<string, any>(entities.filter((e) => typeof e?.table_name === "string").map((e) => [e.table_name, e]));
  const usable = fields.filter((f) => f && typeof f.table_name === "string" && typeof f.field_name === "string");
  const fieldsOf = new Map<string, FieldRow[]>();
  for (const f of usable) fieldsOf.set(f.table_name, [...(fieldsOf.get(f.table_name) ?? []), f]);
  const rec = record && typeof record === "object" && !Array.isArray(record) ? (record as Record<string, any>) : {};
  const rollups = usable.filter((f) => typeof f.rollup?.link_field === "string");
  const based = (e: any) => e.id_type === "is_a" || e.id_type === "has_a";
  const out: string[] = [];
  const moving = new Map<string, string[]>();

  for (const f of usable) {
    if (f.format !== "reference" && f.format !== "parent") continue;
    const id = `${f.table_name}.${f.field_name}`;
    const child = byTable.get(f.table_name);
    const parent = byTable.get(tableOf(f.reference_table));
    if (!child || !parent || child === parent || based(child) || based(parent) || f.unique_value === true) continue;
    if (child.entity_type === "junction" || parent.entity_type === "junction") continue;

    const own = fieldsOf.get(child.table_name) ?? [];
    const states = own.find((x) => x.field_name === WS);
    const amounts = own.filter((x) => AMOUNTS.has(x.format ?? "") && (isEmptyRule(x.rollup) || x.rollup.function === "sum")).map((x) => x.field_name);
    const asksCount = !!states && parent.entity_type !== "catalog";
    const entry: RelationshipEntry | undefined = rec[id] && typeof rec[id] === "object" && !Array.isArray(rec[id]) ? rec[id] : undefined;
    if (!entry && f.format === "parent") continue;

    const missing: string[] = [];
    if (asksCount && entry?.movesParent === undefined) missing.push(`"movesParent": true when the ${child.table_name} records move the work of their ${parent.table_name} record forward, false when they are about a record that goes on whatever happens to them, or only say where a record came from`);
    if (amounts.length && entry?.addsUp === undefined) missing.push(`"addsUp": { "<field>": "all" or ["<state>", …] } for each of ${list(amounts)} whose total a person would otherwise type on ${parent.table_name}, {} when there is none`);
    if (missing.length) out.push(`${id}: ${entry ? "its entry in" : "a relationship between two new entities needs its entry in"} ${where}${entry ? " needs" : ", with"} ${missing.join("; and ")} (${SECTION})`);
    if (!entry) continue;

    const here = rollups.filter((r) => r.table_name === parent.table_name && r.rollup.link_field === id);
    const wanted: string[] = [];
    const want = (what: string, rollup: object) => wanted.push(`${what}: "rollup": ${JSON.stringify(rollup)}`);
    if (asksCount && entry.movesParent === true) {
      const pair = `${child.table_name} → ${parent.table_name}`;
      moving.set(pair, [...(moving.get(pair) ?? []), id]);
      const open = (access?.entities as any)?.[child.table_name]?.open?.states;
      const openStates: string[] | null = Array.isArray(open) && open.length ? open.map(String) : null;
      const counts = here.filter((r) => r.rollup.function === "count");
      if (!counts.some((r) => isEmptyRule(r.rollup.filter))) want("a count of all", { link_field: id, function: "count" });
      if (openStates && !counts.some((r) => sameSet(statesOfFilter(r.rollup.filter) ?? [], openStates))) want("a count of those in the states of the everyday list", { link_field: id, function: "count", filter: stateFilter(openStates) });
    }
    if (entry.addsUp && typeof entry.addsUp === "object" && !Array.isArray(entry.addsUp)) {
      const values = (Array.isArray((states as any)?.enum_values) ? (states as any).enum_values : []).map((x: any) => String(x?.value ?? x));
      for (const [name, when] of Object.entries(entry.addsUp)) {
        if (!amounts.includes(name)) { out.push(`${id}: "addsUp" names ${name}, which is no number field of ${child.table_name}${amounts.length ? ` (${list(amounts)})` : ""}`); continue; }
        const only = Array.isArray(when) ? when.map(String) : null;
        const unknown = only?.filter((s) => !values.includes(s)) ?? [];
        if (unknown.length) { out.push(`${id}: "addsUp" counts ${name} in ${list(unknown)}, which ${unknown.length === 1 ? "is no state" : "are no states"} of ${child.table_name}${values.length ? ` (${values.join(", ")})` : ", which has no workflow_state"}`); continue; }
        const sums = here.filter((r) => r.rollup.function === "sum" && r.rollup.value_field === name);
        const found = only ? sums.some((r) => sameSet(statesOfFilter(r.rollup.filter) ?? [], only)) : sums.some((r) => statesOfFilter(r.rollup.filter) === null);
        if (!found) want(`the sum of ${name}`, { link_field: id, function: "sum", value_field: name, ...(only ? { filter: stateFilter(only) } : {}) });
      }
    }
    if (wanted.length) out.push(`${parent.table_name}: the entry of ${id} in ${where} calls for ${wanted.length === 1 ? "a rollup" : "rollups"} the model lacks; add a field to ${parent.table_name} for ${wanted.join("; and ")} (${SECTION})`);
  }
  for (const [pair, ids] of moving) {
    if (ids.length > 1) out.push(`${list(ids)}: ${ids.length} relationships of ${pair} say "movesParent": true; keep it on the one that says which record the child is for, and write false on the other${ids.length > 2 ? "s" : ""} (${SECTION})`);
  }
  return out;
}
