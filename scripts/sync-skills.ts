#!/usr/bin/env bun
/**
 * Replace skills/ with the agent skills from semantius-agent.
 *
 * semantius-agent owns the skills (semantius-plugin/skills/); this repo carries
 * an UNCHANGED copy. Never edit files under skills/ by hand — change them
 * upstream and re-sync.
 *
 * Usage:
 *   bun run sync-skills         replace skills/ with upstream's, print the commit message
 *   bun run sync-skills:check   exit 1 (listing the paths) if skills/ differs from
 *                               upstream; writes nothing
 *
 * Upstream checkout: $SEMANTIUS_AGENT_DIR, default <repo root>/../semantius-agent.
 * Files are read from its working tree, so uncommitted and new files are synced
 * too: upstream does not have to be committed first. Files it ignores are not.
 * Text files are written with LF, which this repo enforces: a Windows checkout
 * with core.autocrlf has CRLF on disk.
 *
 * A sync deletes skills/ before writing, so a file upstream deleted or renamed
 * does not survive here. skills/ holds nothing but upstream's files (no notes,
 * no sync record): `npx skills` reads it. The upstream commit goes in the commit
 * message instead, which also says when uncommitted changes came along.
 *
 * EXCLUDED_SKILLS stay upstream only. A sync leaves them out, which removes them
 * from skills/. `:check` reports one found here as extra rather than ignoring it:
 * that folder would still ship through `npx skills`, and the next sync would
 * delete it.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const REPO_ROOT = dirname(import.meta.dir);
const UPSTREAM_DIR = process.env.SEMANTIUS_AGENT_DIR
  ? resolve(process.env.SEMANTIUS_AGENT_DIR)
  : join(REPO_ROOT, '..', 'semantius-agent');
const UPSTREAM_ROOT = 'semantius-plugin/skills';
const SKILLS_DIR = join(REPO_ROOT, 'skills');
const EXCLUDED_SKILLS = [
  'semantius-admin',
  'semantius-analyst',
  'semantius-architect',
  'semantius-modeler',
  'semantius-optimizer',
];

/** Whether a skills/-relative path belongs to a skill this repo does not carry. */
const isExcluded = (path: string) =>
  EXCLUDED_SKILLS.some((skill) => path.startsWith(`${skill}/`));

// ---------------------------------------------------------------------------
// git access
// ---------------------------------------------------------------------------

function git(args: string[]): string {
  const proc = Bun.spawnSync(['git', '-C', UPSTREAM_DIR, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    fail(`git ${args.join(' ')} failed: ${proc.stderr.toString().trim()}`);
  }
  return proc.stdout.toString();
}

/**
 * Upstream's skill files as they are on disk, by skills/-relative path: tracked
 * and new ones, without the ignored and the deleted. `--eol` has git say which
 * are binary (`w/-text`); those are copied byte for byte.
 */
function readUpstream(): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const listing = git([
    'ls-files',
    '--eol',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    UPSTREAM_ROOT,
  ]);
  for (const entry of listing.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const upstreamPath = entry.slice(tab + 1);
    const path = upstreamPath.slice(UPSTREAM_ROOT.length + 1);
    const full = join(UPSTREAM_DIR, upstreamPath);
    if (isExcluded(path) || !existsSync(full)) continue;
    const content = readFileSync(full);
    const isBinary = /\sw\/-text\s/.test(entry.slice(0, tab));
    files.set(path, isBinary ? content : toLf(content));
  }
  return files;
}

function fail(message: string): never {
  console.error(`sync-skills: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// skills/
// ---------------------------------------------------------------------------

/** skills/-relative paths of every file currently under SKILLS_DIR. */
function listLocal(dir = SKILLS_DIR): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...listLocal(full));
    else files.push(relative(SKILLS_DIR, full).replaceAll('\\', '/'));
  }
  return files;
}

/** CRLF to LF. latin1 maps every byte to one character, so no other byte changes. */
const toLf = (buf: Buffer) =>
  Buffer.from(buf.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');

function writeFile(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const check = process.argv.includes('--check');

  if (!existsSync(join(UPSTREAM_DIR, '.git'))) {
    fail(`upstream checkout not found at ${UPSTREAM_DIR} (set SEMANTIUS_AGENT_DIR)`);
  }
  const dirty = git([
    'status',
    '--porcelain',
    '--',
    UPSTREAM_ROOT,
    ...EXCLUDED_SKILLS.map((skill) => `:(exclude)${UPSTREAM_ROOT}/${skill}`),
  ]).trimEnd();
  const head = git(['rev-parse', 'HEAD']).trim().slice(0, 12);
  const version = dirty ? `${head} + uncommitted changes` : head;

  const files = readUpstream();
  if (files.size === 0) fail(`upstream has no files in ${UPSTREAM_ROOT}`);
  const local = listLocal();

  if (check) {
    const problems: string[] = [];
    for (const [path, content] of files) {
      const full = join(SKILLS_DIR, path);
      if (!existsSync(full)) {
        problems.push(`  missing: ${path}`);
      } else if (!toLf(readFileSync(full)).equals(toLf(content))) {
        problems.push(`  changed: ${path}`);
      }
    }
    for (const path of local) {
      if (files.has(path)) continue;
      const why = isExcluded(path) ? 'excluded from the sync' : 'no longer upstream';
      problems.push(`  extra:   ${path} (${why})`);
    }

    const source = `${join(UPSTREAM_DIR, UPSTREAM_ROOT)} @ ${version}`;
    if (problems.length > 0) {
      console.error(
        `sync-skills:check: skills/ differs from ${source}:\n${problems.join('\n')}\nRun \`bun run sync-skills\` and commit the result.`,
      );
      process.exit(1);
    }
    console.log(`sync-skills:check: skills/ matches ${source}`);
    return;
  }

  // Replace, not copy over: a file upstream deleted must not survive here.
  rmSync(SKILLS_DIR, { recursive: true, force: true });
  for (const [path, content] of files) {
    writeFile(join(SKILLS_DIR, path), content);
  }

  for (const path of local) {
    if (!files.has(path)) console.log(`  removed ${path}`);
  }
  for (const path of files.keys()) {
    if (!local.includes(path)) console.log(`  added   ${path}`);
  }
  if (dirty) {
    console.log(`Included from upstream's uncommitted work:\n${dirty}`);
  }
  console.log(
    `Replaced skills/ with ${files.size} files from ${join(UPSTREAM_DIR, UPSTREAM_ROOT)}.\nCommit with: git add -A skills && git commit -m "chore(skills): sync from semantius-agent ${version}"`,
  );
}

main();
