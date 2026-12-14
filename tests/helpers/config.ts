/**
 * The one way in-process tests configure the CLI and read its configuration.
 *
 * A test describes an invocation (the shell environment, the flags, the
 * working directory) with configForTests(), and reads what the CLI made of it
 * with configView() / serversForTests(). Calls merge into the current test's
 * invocation, so a test that changes one variable midway passes only that
 * variable. tests/setup.ts resets the invocation before every test.
 *
 * Tests never write a configuration variable into process.env or call a
 * setter themselves: going through here is what lets the implementation
 * underneath change while the tests, and what they expect, stay the same.
 * Variables the CLI reads from the platform rather than from its own
 * configuration (APPDATA, LOCALAPPDATA, HOME, CI, BROWSER, DISPLAY, NO_COLOR)
 * are still set on process.env directly.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AuthFlag,
  type LoginFlow,
  type McpServersConfig,
  getConfig,
  getUserConfigDir,
  loadServers,
  resolveConfig,
  setConfig,
} from '../../src/config';
import { type HostSource, getHostMode } from '../../src/host';
import { setHostsIndexDirForTests } from '../../src/hosts-index';

/** One CLI invocation, as a test describes it. */
export interface TestInvocation {
  /**
   * The shell environment's configuration variables (prefixed ones, and any
   * a config file's ${VAR} refers to). `undefined` removes one.
   */
  env?: Record<string, string | undefined>;
  /** --env <prefix> */
  prefix?: string;
  /** --host */
  host?: string;
  /** --token, as typed (org:jwt) */
  token?: string;
  /** --auth */
  auth?: AuthFlag;
  /** --login */
  login?: boolean;
  /** --login-flow */
  loginFlow?: LoginFlow;
  /** --crud-mcp */
  crudMcp?: boolean;
  /** --disable-jwt-cache */
  disableJwtCache?: boolean;
  /** -c / --config */
  configPath?: string;
  /**
   * The working directory: where the project .env and ./mcp_servers.json are
   * looked for. Unset: an empty directory, so the repository's own .env never
   * leaks into a test.
   */
  cwd?: string;
}

/** What the CLI made of an invocation. */
export interface ConfigView {
  prefix: string;
  /** The host, or null when none is configured or it could not be decided. */
  host: string | null;
  hostSource: HostSource | null;
  hostMode: 'cloud' | 'selfhosted' | null;
  /** Why the host could not be decided (HOST_CONFLICT, INVALID_HOST, …). */
  hostError?: string;
  /** The credential the CLI would authenticate with; null: the stored session. */
  credential: { kind: 'jwt' | 'apikey'; value: string } | null;
  authFlag?: AuthFlag;
  loginFlow?: LoginFlow;
  /** The environment the CLI hands to child processes and ${VAR} templates. */
  vars: Record<string, string | undefined>;
  debug: boolean;
  crudMcp: boolean;
  stream: boolean;
  daemon: boolean;
  jwtCache: boolean;
  timeoutMs: number;
  connectTimeoutMs?: number;
  stdinGraceMs: number;
  daemonIdleMs: number;
  concurrency: number;
  maxRetries: number;
  retryDelayMs: number;
}

const DEFAULTS: TestInvocation = {
  // tests/setup.ts: no daemons unless a test asks for one.
  env: { SEMANTIUS_NO_DAEMON: '1' },
};

let invocation: TestInvocation = structuredClone(DEFAULTS);

/** A directory with no .env and no mcp_servers.json: the default cwd. */
let emptyDir: string | undefined;
function defaultCwd(): string {
  emptyDir ??= mkdtempSync(join(tmpdir(), 'semantius-test-cwd-'));
  return emptyDir;
}

// ---------------------------------------------------------------------------
// The implementation: resolveConfig(), as main() calls it.
// ---------------------------------------------------------------------------

/**
 * The developer's own user config dir, as the test process started. A test
 * that has not pointed APPDATA / HOME elsewhere reads an empty one instead:
 * nobody's global .env decides a test.
 */
const ownUserConfigDir = getUserConfigDir();

/**
 * Configure the CLI from the current invocation. The shell this test
 * describes has no configuration but what it names: not the repository's
 * .env (Bun loads it into every test process), nor a developer's own
 * exports, global .env or ~/.mcp_servers.json. process.env itself is left
 * alone, for the tests that read it (the live parity suite).
 */
function apply(): void {
  const prefix = `${(invocation.prefix ?? 'SEMANTIUS').toUpperCase()}_`;
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith(prefix)) env[key] = value;
  }
  Object.assign(env, invocation.env);
  setConfig(
    resolveConfig({
      prefix: invocation.prefix,
      host: invocation.host,
      token: invocation.token,
      auth: invocation.auth,
      login: invocation.login,
      loginFlow: invocation.loginFlow,
      crudMcp: invocation.crudMcp,
      disableJwtCache: invocation.disableJwtCache,
      configPath: invocation.configPath,
      env,
      cwd: invocation.cwd ?? defaultCwd(),
      // A program in a directory with no .env.
      execPath: join(defaultCwd(), 'semantius'),
      userConfigDir:
        getUserConfigDir() === ownUserConfigDir ? defaultCwd() : undefined,
      home: defaultCwd(),
    }),
  );
}

function view(): ConfigView {
  const config = getConfig();
  const chosen = config.host;
  const resolved = chosen && 'source' in chosen ? chosen : undefined;
  return {
    prefix: config.prefix,
    host: resolved?.host ?? null,
    hostSource: resolved?.source ?? null,
    hostMode: resolved ? getHostMode() : null,
    hostError: chosen && 'error' in chosen ? chosen.error.message : undefined,
    credential: config.credential
      ? { kind: config.credential.kind, value: config.credential.value }
      : null,
    authFlag: config.authFlag,
    loginFlow: config.loginFlow,
    vars: { ...config.vars },
    debug: config.debug,
    crudMcp: config.crudMcp,
    stream: config.stream,
    daemon: config.daemon,
    jwtCache: config.jwtCache,
    timeoutMs: config.timeoutMs,
    connectTimeoutMs: config.connectTimeoutMs,
    stdinGraceMs: config.stdinGraceMs,
    daemonIdleMs: config.daemonIdleMs,
    concurrency: config.concurrency,
    maxRetries: config.maxRetries,
    retryDelayMs: config.retryDelayMs,
  };
}

function servers(): Promise<McpServersConfig> {
  return loadServers();
}

// ---------------------------------------------------------------------------
// The API tests use.
// ---------------------------------------------------------------------------

/**
 * Merge `patch` into this test's invocation and configure the CLI from the
 * result, as main() would for a run with that environment and those flags.
 * `env` entries merge one by one; every other field replaces its value.
 */
export async function configForTests(
  patch: TestInvocation = {},
): Promise<void> {
  const { env, ...flags } = patch;
  invocation = {
    ...invocation,
    ...flags,
    env: { ...invocation.env, ...env },
  };
  apply();
}

/** An empty hosts index: no current host but the one a test records itself. */
let hostsIndexDir: string | undefined;
function emptyHostsIndex(): void {
  hostsIndexDir ??= mkdtempSync(join(tmpdir(), 'semantius-test-hosts-'));
  rmSync(hostsIndexDir, { recursive: true, force: true });
  mkdirSync(hostsIndexDir, { recursive: true });
  setHostsIndexDirForTests(hostsIndexDir);
}

/**
 * Back to a plain invocation: no flags, process.env as the test process
 * started with it, and an empty hosts index (a developer's own current host
 * would otherwise decide every test's host). Run before every test by
 * tests/setup.ts; a test may still point the hosts index elsewhere.
 */
export function resetConfigForTests(): void {
  invocation = structuredClone(DEFAULTS);
  emptyHostsIndex();
  apply();
}

/** What the CLI made of the current invocation. */
export function configView(): ConfigView {
  return view();
}

/** The MCP servers configuration the current invocation loads (mcp_servers.json, or the built-in default). */
export function serversForTests(): Promise<McpServersConfig> {
  return servers();
}
