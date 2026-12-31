#!/usr/bin/env bun
/**
 * entity-match-checker.ts — compares the entities about to be created with the
 * entities on the instance, so one real-world thing is never modeled twice. Of the
 * platform's own `_core` module, `users` is compared like any entity: the people in a
 * new entity may be the platform's users or separate. `tasks`, `files` and `comments`
 * are compared by their names and built-in other words (`PLATFORM_WORDS`): a module
 * uses them, attached to its records, or a kind of them, or a separate entity. The other
 * `_core` entities are never reused, so only their `table_name`s count, as reserved
 * names, and so does every name ending in `_links` or `_blobs`. They come from
 * `CORE_TABLES` as well as from the catalog, because the catalog shows a user only the
 * entities it may view or edit.
 *
 * PLATFORM ENTITY: the new `table_name`, or one of the other words given for it, is the
 * whole name of `tasks`, `files` or `comments` or one of their built-in other words
 * (`notes` is, `credit_notes` is not), or the `table_name` ends in one of the words for tasks (`site_tasks`,
 * `safety_action_items`). A name only points at the question; what the records are for decides it (SKILL.md, "What
 * someone must act on is a task"). `--separate` sets it aside like a similar name.
 * RESERVED NAME: the new `table_name` equals a `_core` table that is not compared, or
 * ends in `_links` or `_blobs`.
 * SAME NAME: the new `table_name` equals an existing one. SIMILAR NAME: the new
 * `table_name`, or one of the other words given for it, matches an existing
 * `table_name`, `singular_label` or `plural_label`. Two names match when they are
 * equal once singular and plural are set aside (`person` = `people`), or when one
 * holds the other and both end in the same word (`employees` = `hr_employees`, but
 * not `orders` = `order_lines`). Trailing copy markers are ignored (`vendors_copy`,
 * `vendors_2`).
 *
 * Reads the instance through the `semantius` CLI and changes nothing.
 *
 * Usage:   bun entity-match-checker.ts --batch <file.json | -> [--separate <table_name,…>]
 *          (`-` reads the JSON from stdin.) The JSON maps each new `table_name` to
 *          the other words people use for that thing, or `[]` when no word means the
 *          same thing: `{"vendors": ["suppliers", "providers"]}`. `--separate` names the new
 *          entities that are different from their similar-name matches, as the user said or
 *          because they got a name in full in place of one a different thing has;
 *          a same-name match cannot be set aside.
 * Output:  one line per match, `platform entity: <new> ~ <Plural Label> (the platform's <table_name>), matched "<word>"`,
 *          `reserved name: <new> is a platform table, give the new entity another name`,
 *          `same name: <new> = <Plural Label> in <Module> (<table_name>)`
 *          or `similar name: <new> ~ <Plural Label> in <Module> (<table_name>), matched "<word>"`,
 *          then a count line, then `Existing entities: <Plural Label>, …`
 * Exit:    0 nothing to settle; 1 a match to settle; 2 bad arguments or the instance cannot be read
 */

import { readFileSync } from "node:fs";

export type Existing = { table_name: string; singular_label?: string | null; plural_label?: string | null; module_id?: number | null };
export type Match = { table: string; kind: "same" | "reserved"; entity: Existing } | { table: string; kind: "similar" | "platform"; entity: Existing; word: string };

const CORE_MODULE = "_core";
const COPY_MARKER = /^(copy|local|new|old|temp|tmp|backup|v?\d+)$/;
const IRREGULAR: Record<string, string> = { people: "person", men: "man", women: "woman", children: "child" };

function singular(word: string): string {
  if (Object.hasOwn(IRREGULAR, word)) return IRREGULAR[word];
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ch|sh|x|z|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** The singular words of a name, without trailing copy markers. */
export function nameWords(name: string): string[] {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular);
  while (words.length > 1 && COPY_MARKER.test(words[words.length - 1])) words.pop();
  return words;
}

function namesMatch(a: string[], b: string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length > 0 && short[short.length - 1] === long[long.length - 1] && short.every((w) => long.includes(w));
}

/**
 * The entities of the platform's `_core` module, as the platform installs them. A user sees an entity's row in
 * `entities` only with its view or edit permission or `admin`, and most of these are viewed with `admin`, so the
 * catalog read alone would let a user without it take one of their names.
 */
export const CORE_TABLES: ReadonlySet<string> = new Set([
  "entities", "fields", "users", "modules", "roles", "permissions", "user_roles", "role_permissions", "user_permissions", "permission_hierarchy",
  "audit_record_logs", "audit_ddl_logs", "queues", "queue_table_events", "processes", "raci_assignments", "process_gates", "raci_events",
  "webhook_receivers", "webhook_receiver_logs", "dashboards", "user_bookmarks", "entity_attachables", "tasks", "files", "comments",
]);

/**
 * The platform's attachable entities a module uses instead of its own, each with its plural label and the other words
 * people use for it (attachments-and-files.md, "The platform's tasks, files and comments").
 */
export const PLATFORM_WORDS: Readonly<Record<string, { label: string; words: string[] }>> = {
  tasks: { label: "Tasks", words: ["task", "to-do", "todo", "action item"] },
  files: { label: "Files", words: ["file", "document", "attachment"] },
  comments: { label: "Comments", words: ["comment", "note", "remark"] },
};

/** The `_core` entities compared with a new entity rather than reserved. */
const COMPARED_CORE = new Set(["users", ...Object.keys(PLATFORM_WORDS)]);
/** The names the platform gives the tables of its attachments and stored files. */
const PLATFORM_SUFFIX = /_(links|blobs)$/;

/** The `table_name`s of the `_core` entities that are never reused: every one not compared, from `CORE_TABLES` and from the `_core` entities the catalog shows. */
export function reservedTables(existing: Existing[], moduleNames: Map<number, string>): Set<string> {
  const shown = existing.filter((e) => moduleNames.get(e.module_id ?? -1) === CORE_MODULE).map((e) => e.table_name);
  return new Set([...CORE_TABLES, ...shown].filter((t) => !COMPARED_CORE.has(t)));
}

/** Every match between the new entities and the existing ones; `separate` sets aside similar-name matches only, and a `reserved` table matches only by its exact name. */
export function findMatches(batch: Record<string, string[]>, existing: Existing[], separate: Set<string> = new Set(), reserved: Set<string> = new Set()): Match[] {
  const matches: Match[] = [];
  for (const [table, others] of Object.entries(batch)) {
    // A reserved name is refused whether or not the caller sees its entity in the catalog.
    if ((reserved.has(table) || PLATFORM_SUFFIX.test(table)) && !existing.some((e) => e.table_name === table)) matches.push({ table, kind: "reserved", entity: { table_name: table } });
    // The platform's tasks, files and comments are compared by name and by their other words, seen in the catalog or not.
    // A whole name only: a domain entity whose name ends in one of these words (credit_notes) is not one of them. Tasks are
    // the exception: whatever they are for, a name that ends in one of their words asks about the platform's.
    const platform = new Set<string>();
    for (const [name, { label, words }] of Object.entries(PLATFORM_WORDS)) {
      if (separate.has(table)) break;
      const targets = [name, label, ...words].map((x) => nameWords(x).join(" "));
      const word = [table, ...others].find((w) => targets.includes(nameWords(w).join(" ")))
        ?? (name === "tasks" && targets.some((t) => nameWords(table).join(" ").endsWith(` ${t}`)) ? table : undefined);
      if (word) {
        matches.push({ table, kind: "platform", entity: { table_name: name, plural_label: label, module_id: null }, word });
        platform.add(name);
      }
    }
    for (const entity of existing) {
      if (platform.has(entity.table_name)) continue;
      if (entity.table_name === table) {
        matches.push({ table, kind: reserved.has(table) ? "reserved" : "same", entity });
        continue;
      }
      if (separate.has(table) || reserved.has(entity.table_name)) continue;
      const targets = [entity.table_name, entity.singular_label, entity.plural_label].filter((n): n is string => !!n).map(nameWords);
      const word = [table, ...others].find((w) => targets.some((t) => namesMatch(nameWords(w), t)));
      if (word) matches.push({ table, kind: "similar", entity, word });
    }
  }
  return matches;
}

/** Checks the batch JSON; throws with the reason when it is not usable. */
export function parseBatch(json: unknown): Record<string, string[]> {
  if (!json || typeof json !== "object" || Array.isArray(json) || Object.keys(json).length === 0) {
    throw new Error("expected a JSON object mapping each new table_name to other words for it");
  }
  const batch: Record<string, string[]> = {};
  for (const [table, words] of Object.entries(json)) {
    // No other word is a valid answer: the entity is then compared by its name alone.
    batch[table] = (Array.isArray(words) ? words : [words]).filter((w): w is string => typeof w === "string" && w.trim() !== "");
  }
  return batch;
}

async function read(tool: string, args: object): Promise<any[]> {
  const proc = Bun.spawn(["semantius", "call", "crud", tool, JSON.stringify(args)], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) throw new Error(`${tool}: ${err.trim() || out.trim()}`);
  return JSON.parse(out);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const fail = (why: unknown): never => {
    console.error(`Usage: bun entity-match-checker.ts --batch <file.json | -> [--separate <table_name,…>]   (${why instanceof Error ? why.message : why})`);
    process.exit(2);
  };

  if (args[0] !== "--batch" || !args[1]) fail("--batch is required");
  let batch: Record<string, string[]> = {};
  try {
    batch = parseBatch(JSON.parse(args[1] === "-" ? await Bun.stdin.text() : readFileSync(args[1], "utf8")));
  } catch (e) {
    fail(e);
  }
  const at = args.indexOf("--separate");
  const separate = new Set(at < 0 ? [] : (args[at + 1] ?? "").split(",").filter(Boolean));

  let existing: Existing[] = [];
  let moduleNames = new Map<number, string>();
  try {
    const [entities, modules] = await Promise.all([
      read("read_entity", { select: "table_name,singular_label,plural_label,module_id", order: "table_name.asc" }),
      read("read_module", { select: "id,module_name" }),
    ]);
    existing = entities;
    moduleNames = new Map(modules.map((m) => [m.id, m.module_name]));
  } catch (e) {
    fail(e);
  }

  const label = (e: Existing) => e.plural_label || e.table_name;
  const reserved = reservedTables(existing, moduleNames);
  const compared = existing.filter((e) => !reserved.has(e.table_name));
  const matches = findMatches(batch, existing, separate, reserved);
  for (const m of matches) {
    const where = `${label(m.entity)} in ${moduleNames.get(m.entity.module_id ?? -1) ?? "another module"} (${m.entity.table_name})`;
    if (m.kind === "reserved") console.log(`reserved name: ${m.table} is a platform table, give the new entity another name`);
    else if (m.kind === "platform") console.log(`platform entity: ${m.table} ~ ${label(m.entity)} (the platform's ${m.entity.table_name}), matched "${m.word}"`);
    else console.log(m.kind === "same" ? `same name: ${m.table} = ${where}` : `similar name: ${m.table} ~ ${where}, matched "${m.word}"`);
  }
  console.log(matches.length ? `${matches.length} match(es) to settle before the first create_entity.` : `Nothing to settle: ${Object.keys(batch).length} new compared with ${compared.length} existing.`);
  console.log(`Existing entities: ${compared.map(label).join(", ")}`);
  process.exit(matches.length ? 1 : 0);
}
