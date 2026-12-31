/**
 * semantius Configuration Types and Loader
 */

import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  ErrorCode,
  configInvalidJsonError,
  configMissingFieldError,
  configNotFoundError,
  configSearchError,
  formatCliError,
  serverNotFoundError,
} from './errors.js';
import {
  CLOUD_SUFFIX,
  type HostSource,
  chooseHost,
  getHostMode,
  isCloudHost,
  normalizeHost,
  orgFromHost,
} from './host.js';
import { currentHostOf } from './hosts-index.js';

/**
 * Base server configuration with tool filtering
 *
 * Tool Filtering Rules:
 * - If allowedTools is specified, only tools matching those patterns are available
 * - If disabledTools is specified, tools matching those patterns are excluded
 * - disabledTools takes precedence over allowedTools (a tool in both lists is disabled)
 * - Patterns support glob syntax (e.g., "read_*", "*file*")
 */
export interface BaseServerConfig {
  /** Glob patterns for tools to allow (if empty/undefined, all tools are allowed) */
  allowedTools?: string[];
  /** Glob patterns for tools to exclude (takes precedence over allowedTools) */
  disabledTools?: string[];
}

/**
 * stdio server configuration (local process)
 */
export interface StdioServerConfig extends BaseServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * HTTP server configuration (remote)
 */
export interface HttpServerConfig extends BaseServerConfig {
  url: string;
  headers?: Record<string, string>;
  timeout?: number;
}

/**
 * Built-in server configuration (in-process, ships inside the binary).
 * Injected by loadServers — never written by users, though a bare config
 * entry under a built-in server's name may carry filter overrides.
 */
export interface BuiltinServerConfig extends BaseServerConfig {
  builtin: true;
}

/**
 * Local PostgREST crud layer (in-process MCP server over the vendored
 * postgrest-mcp tools). `true` resolves the PostgREST URL from the host;
 * a string is an explicit PostgREST base URL. Once resolved (getConnection)
 * the entry carries the URL, so `info` can print it.
 */
export interface PostgrestServerConfig extends BaseServerConfig {
  postgrest: true | string;
}

export type ServerConfig =
  | StdioServerConfig
  | HttpServerConfig
  | BuiltinServerConfig
  | PostgrestServerConfig;

/** Names reserved for built-in in-process servers */
export const BUILTIN_SERVER_NAMES = ['utils'] as const;

export interface McpServersConfig {
  mcpServers: Record<string, ServerConfig>;
}

// ============================================================================
// Tool Filtering
// ============================================================================

/**
 * Simple glob pattern matcher for tool names
 * Supports * (any characters) and ? (single character)
 */
function matchesPattern(name: string, pattern: string): boolean {
  // Convert glob pattern to regex
  const regexPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // Escape special regex chars
    .replace(/\*/g, '.*') // * matches any characters
    .replace(/\?/g, '.'); // ? matches single character

  return new RegExp(`^${regexPattern}$`, 'i').test(name);
}

/**
 * Check if a tool name matches any of the given patterns
 */
function matchesAnyPattern(name: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesPattern(name, pattern));
}

/**
 * Filter tools based on allowedTools and disabledTools configuration
 *
 * Rules:
 * - If allowedTools is specified, only tools matching those patterns are available
 * - If disabledTools is specified, tools matching those patterns are excluded
 * - disabledTools takes precedence over allowedTools
 *
 * @param tools - Array of tools with name property
 * @param config - Server config with optional allowedTools/disabledTools
 * @returns Filtered array of tools
 */
export function filterTools<T extends { name: string }>(
  tools: T[],
  config: ServerConfig,
): T[] {
  const { allowedTools, disabledTools } = config;

  return tools.filter((tool) => {
    // First check if tool is in disabledTools (takes precedence)
    if (disabledTools && disabledTools.length > 0) {
      if (matchesAnyPattern(tool.name, disabledTools)) {
        return false;
      }
    }

    // Then check if allowedTools is specified
    if (allowedTools && allowedTools.length > 0) {
      return matchesAnyPattern(tool.name, allowedTools);
    }

    // No filtering specified, allow all
    return true;
  });
}

/**
 * Check if a specific tool is allowed by the config
 *
 * @param toolName - Name of the tool to check
 * @param config - Server config with optional allowedTools/disabledTools
 * @returns true if tool is allowed, false otherwise
 */
export function isToolAllowed(toolName: string, config: ServerConfig): boolean {
  const { allowedTools, disabledTools } = config;

  // First check if tool is in disabledTools (takes precedence)
  if (disabledTools && disabledTools.length > 0) {
    if (matchesAnyPattern(toolName, disabledTools)) {
      return false;
    }
  }

  // Then check if allowedTools is specified
  if (allowedTools && allowedTools.length > 0) {
    return matchesAnyPattern(toolName, allowedTools);
  }

  // No filtering specified, allow all
  return true;
}

/**
 * Check if a server config is HTTP-based
 */
export function isHttpServer(config: ServerConfig): config is HttpServerConfig {
  return 'url' in config;
}

/**
 * Check if a server config is stdio-based
 */
export function isStdioServer(
  config: ServerConfig,
): config is StdioServerConfig {
  return 'command' in config;
}

/**
 * Check if a server config is a built-in in-process server
 */
export function isBuiltinServer(
  config: ServerConfig,
): config is BuiltinServerConfig {
  return 'builtin' in config && config.builtin === true;
}

/**
 * Check if a server config is the local PostgREST crud layer
 */
export function isPostgrestServer(
  config: ServerConfig,
): config is PostgrestServerConfig {
  return 'postgrest' in config;
}

/**
 * A server that runs inside the CLI (crud, utils): listing its tools sends no
 * request to a remote host. Everything else is a remote server.
 */
export function isLocalServer(config: ServerConfig): boolean {
  return isBuiltinServer(config) || isPostgrestServer(config);
}

// ============================================================================
// Configuration: read once per invocation, then used everywhere
// ============================================================================

/** --auth <source>: use exactly this credential source for the invocation. */
export type AuthFlag = 'jwt' | 'apikey' | 'oauth';

/**
 * Which grant an interactive login uses. `auto` detects (see auth/environment
 * .ts); `browser` and `device` force one, and both bypass the CI guard — tests
 * and CI jobs that drive a login need `browser` on a runner where CI is set.
 */
export type LoginFlow = 'auto' | 'browser' | 'device';

/** What one invocation is configured from: its flags, its environment, where it runs. */
export interface ConfigInput {
  /** --env: the prefix of every configuration variable (default SEMANTIUS). */
  prefix?: string;
  /** --host, as typed. */
  host?: string;
  /** --token / --token-file / stdin: the org:jwt text, already read. */
  token?: string;
  auth?: AuthFlag;
  login?: boolean;
  loginFlow?: LoginFlow;
  crudMcp?: boolean;
  disableJwtCache?: boolean;
  /** -c / --config. */
  configPath?: string;
  /** The environment the process started with. */
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  /** The program: an install may keep its .env beside it. */
  execPath: string;
  /**
   * false: the environment alone, no .env file and no default config file.
   * A daemon: the CLI that started it read them, into the environment it
   * handed down, and reading them again could resolve other settings.
   */
  readFiles?: boolean;
  /** Where the global .env is (default getUserConfigDir()). */
  userConfigDir?: string;
  /** Where ~/.mcp_servers.json is looked for (default the home directory). */
  home?: string;
}

/** What the CLI authenticates with, and where it came from (for messages). */
export interface Credential {
  kind: 'jwt' | 'apikey';
  value: string;
  /** "--token", or the variable with the .env it was read from. */
  origin: string;
}

/**
 * The host this invocation talks to, or why there is none. An error
 * (HOST_CONFLICT, INVALID_HOST, INVALID_TOKEN) is kept, not thrown: help,
 * version, `hosts` and `use` must still run when the configured host is
 * broken, and a command that needs a host raises it (see host.ts's getHost).
 */
export type HostChoice =
  | { host: string; source: HostSource }
  | { error: Error }
  | null;

/**
 * Everything an invocation is configured with. resolveConfig() is the only
 * code that reads the environment, the .env files and the flags to build it,
 * once, before the command runs; everything else reads this (getConfig()).
 */
export interface Config {
  /** --env: the prefix of every configuration variable. */
  prefix: string;
  /** --host, as typed. */
  hostFlag?: string;
  /** The directory of the .env this invocation was configured from: bare LOG_FILE names, whoami. */
  envDir?: string;
  /** The MCP servers file: -c, ${PREFIX}_CONFIG_PATH, or a default path that exists. */
  configPath?: string;
  host: HostChoice;
  /**
   * The credential, with --auth, --login, --token and a session-only host
   * (--host, the current host) already applied. null: the stored session.
   */
  credential: Credential | null;
  authFlag?: AuthFlag;
  loginFlow?: LoginFlow;
  /**
   * The environment as a child process and a ${VAR} in a config file see it:
   * the shell's, every .env's, the credential variables with their "org:"
   * prefix stripped (or '' where they do not apply), and ${PREFIX}_ORG set to
   * a cloud host's org. main() writes it into process.env once.
   */
  vars: Readonly<Record<string, string>>;
  debug: boolean;
  crudMcp: boolean;
  stream: boolean;
  strictEnv: boolean;
  daemon: boolean;
  jwtCache: boolean;
  timeoutMs: number;
  /**
   * ${PREFIX}_CONNECT_TIMEOUT when it is set (0: no ceiling). Unset is not
   * the 60 s default: a login's requests wait longer by default (see
   * src/auth/reach.ts), and only an explicit setting overrides that.
   */
  connectTimeoutMs?: number;
  stdinGraceMs: number;
  daemonIdleMs: number;
  sideEffectTimeoutMs: number;
  concurrency: number;
  maxRetries: number;
  retryDelayMs: number;
  /** ${PREFIX}_LOG_FILE / ${PREFIX}_LOG_LEVELS, as set (see logger.ts). */
  log: { file?: string; levels?: string };
  /** ${PREFIX}_FEATURES: every name listed, known or not (see featureIsEnabled). */
  features: ReadonlySet<string>;
}

let _config: Config | undefined;
let _pendingDebug: string[] = [];

/**
 * Make `config` this process's configuration. Debug lines written before
 * there was one (argument parsing, the config dir migration, resolution
 * itself) are printed now, if ${PREFIX}_DEBUG says so.
 */
export function setConfig(config: Config): void {
  _config = config;
  const pending = _pendingDebug;
  _pendingDebug = [];
  for (const message of pending) debug(message);
}

/** This invocation's configuration. Reading it before main() set it is a bug. */
export function getConfig(): Config {
  if (!_config) {
    throw new Error('Configuration read before resolveConfig() set it');
  }
  return _config;
}

/** The features ${PREFIX}_FEATURES can switch on. */
export type Feature = 'analytics_server';

/** Whether ${PREFIX}_FEATURES names this feature: every one is off by default. */
export function featureIsEnabled(feature: Feature): boolean {
  return getConfig().features.has(feature);
}

/** "<PREFIX>_<name>": the variable the active --env prefix reads, for messages. */
export function prefixedEnvName(name: string): string {
  return `${getConfig().prefix}_${name}`;
}

/** An org id: one DNS label (acme, cli1-bb82). */
const ORG_ID = /^[a-z0-9-]+$/i;

/**
 * Split a credential from the host it is bound to:
 *
 * - `<credential>@<target>`: split at the "@", which neither a credential
 *   (API keys are dash-delimited, JWTs are base64url + dots) nor a host can
 *   contain. The target is an org id (acme) when it is one DNS label, else a
 *   host as --host takes it: the app URL (https://tests.semantius.app, or
 *   without the scheme), which maps to its org, or any other host, with a
 *   port if it has one (https://semantius.example.com:8443).
 * - `<org>:<credential>`: split at the FIRST colon. An org is one DNS label:
 *   anything else before the colon (semantius.example.com:…, a host without
 *   the "@" form) gives `value` '' and that text as `host`, rather than the
 *   cloud host of whatever org its first label happens to name;
 *   resolveConfig reports it (credentialPrefixError).
 *
 * `host` is not yet normalized (normalizeHost does that, and refuses a bad
 * one). It is absent when there is no binding, or a side of it is empty
 * (malformed: the value is left as it is).
 */
export function splitCredentialPrefix(raw: string): {
  host?: string;
  value: string;
} {
  const at = raw.indexOf('@');
  if (at !== -1) {
    if (at === 0 || at === raw.length - 1) return { value: raw };
    const target = raw.slice(at + 1);
    return {
      host: ORG_ID.test(target) ? `${target}${CLOUD_SUFFIX}` : target,
      value: raw.slice(0, at),
    };
  }
  const colon = raw.indexOf(':');
  if (colon <= 0 || colon === raw.length - 1) return { value: raw };
  const org = raw.slice(0, colon);
  if (!ORG_ID.test(org)) return { host: org, value: '' };
  return { host: `${org}${CLOUD_SUFFIX}`, value: raw.slice(colon + 1) };
}

/**
 * A host from --host or the current host (`semantius use`): only a stored
 * browser session authenticates there. The environment's API key, JWT and
 * org are not used (resolveConfig): they belong to whatever host they were
 * set for, not necessarily this one.
 */
function isSessionOnly(host: HostChoice): boolean {
  return (
    !!host &&
    'source' in host &&
    (host.source === 'flag' || host.source === 'current')
  );
}

/** Whether only a stored browser session can authenticate this invocation (isSessionOnly). */
export function isSessionOnlyHost(): boolean {
  return isSessionOnly(getConfig().host);
}

/**
 * [${PREFIX}_ORG] when nothing names a host, else []. A host that could not
 * be decided is not "missing": that error is reported on its own.
 */
export function getMissingRequiredEnvVars(): string[] {
  return getConfig().host === null ? [prefixedEnvName('ORG')] : [];
}

/** The static JWT this invocation sends as-is (--token or ${PREFIX}_JWT), if that is its credential. */
export function getStaticJwt(): string | undefined {
  const { credential } = getConfig();
  return credential?.kind === 'jwt' ? credential.value : undefined;
}

/** A .env file: where it is, and what it sets. */
interface EnvFile {
  path: string;
  dir: string;
  vars: Record<string, string>;
}

function readEnvFile(dir: string): EnvFile | undefined {
  const path = join(dir, '.env');
  if (!existsSync(path)) return undefined;
  return { path, dir, vars: parseDotEnv(readFileSync(path, 'utf8')) };
}

/** A positive or non-negative integer setting, or undefined when unset or invalid. */
function intSetting(raw: string | undefined, min: 0 | 1): number | undefined {
  if (!raw) return undefined;
  const value = Number.parseInt(raw, 10);
  return Number.isNaN(value) || value < min ? undefined : value;
}

function isOn(raw: string | undefined): boolean {
  const value = raw?.toLowerCase();
  return value === '1' || value === 'true';
}

function invalidTokenError(): Error {
  return new Error(
    formatCliError({
      code: ErrorCode.CLIENT_ERROR,
      type: 'INVALID_TOKEN',
      message: '--token requires the form org:jwt or jwt@host',
      suggestion:
        'Bind the token to its organization or its host, e.g. acme:eyJ…, eyJ…@acme or eyJ…@semantius.example.com; SEMANTIUS_JWT also accepts a bare token',
    }),
  );
}

/**
 * An "org:" prefix that is no org id (splitCredentialPrefix). Names where it
 * came from and the prefix, never the credential.
 */
function credentialPrefixError(
  origin: string,
  prefix: string,
  what: string,
): Error {
  return new Error(
    formatCliError({
      code: ErrorCode.CLIENT_ERROR,
      type: origin === '--token' ? 'INVALID_TOKEN' : 'INVALID_CREDENTIAL',
      message: `${origin} starts with "${prefix}:", which is no organization id`,
      suggestion: `Bind it to a host with an "@": <${what}>@${prefix}`,
    }),
  );
}

/**
 * Build the configuration of one invocation. The only code that reads the
 * environment, the .env files, the current host and the flags; everything
 * it decides — the host, the credential, every setting — is decided here,
 * once.
 *
 * Variables come from, first one set wins (a file never overrides one set
 * before it, not even to ''):
 *   1. the shell environment
 *   2. the local .env: ./.env, or when there is none the one beside the program
 *   3. the global .env: <user config dir>/.env
 *   4. the .env beside the MCP servers file, only when ./.env does not
 *      exist; it never sets the host or the credential (HOST, ORG, API_KEY,
 *      JWT), which belong to the place the invocation runs from
 *
 * Bun loads ./.env into the environment before the CLI runs, so a shell value
 * equal to a file's is taken to come from that file (local before global):
 * host.ts's per-layer rules then see it where it was written.
 */
export function resolveConfig(input: ConfigInput): Config {
  const prefix = (input.prefix ?? 'SEMANTIUS').toUpperCase();
  const name = (suffix: string) => `${prefix}_${suffix}`;

  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.env)) {
    if (value !== undefined) values[key] = value;
  }
  // The file each variable was read from (absent: the shell environment).
  const sources = new Map<string, string>();

  const merge = (file: EnvFile, skip?: ReadonlySet<string>): void => {
    let loaded = 0;
    for (const [key, value] of Object.entries(file.vars)) {
      if (skip?.has(key)) {
        if (!values[key] && value) {
          debug(
            `Ignored ${key} in ${file.path}: the .env beside a config file cannot choose the host or its credential`,
          );
        }
        continue;
      }
      if (values[key] === undefined) {
        values[key] = value;
        sources.set(key, file.path);
        loaded++;
      } else if (!sources.has(key) && values[key] === value) {
        // Most likely Bun's own load of this file, not the shell.
        sources.set(key, file.path);
      }
    }
    debug(`Loaded ${loaded} variable(s) from ${file.path}`);
  };

  const readFiles = input.readFiles !== false;
  const read = (dir: string) => (readFiles ? readEnvFile(dir) : undefined);
  const cwdEnv = read(input.cwd);
  const execDir = dirname(input.execPath);
  const local = cwdEnv ?? (execDir !== input.cwd ? read(execDir) : undefined);
  const userConfigDir = input.userConfigDir ?? getUserConfigDir();
  const globalPath = join(userConfigDir, '.env');
  const global = local?.path === globalPath ? undefined : read(userConfigDir);
  if (local) merge(local);
  if (global) merge(global);

  const configFromEnv = values[name('CONFIG_PATH')];
  const explicitConfig = input.configPath || configFromEnv;
  const configPath = explicitConfig
    ? resolve(input.cwd, explicitConfig)
    : readFiles
      ? getDefaultConfigPaths(input.cwd, input.home ?? homedir()).find((path) =>
          existsSync(path),
        )
      : undefined;

  let beside: EnvFile | undefined;
  if (readFiles && !cwdEnv && configPath && existsSync(configPath)) {
    beside = readEnvFile(dirname(configPath));
    if (beside?.path === local?.path || beside?.path === global?.path) {
      beside = undefined;
    }
  }
  if (beside) {
    merge(
      beside,
      new Set(['HOST', 'ORG', 'API_KEY', 'JWT'].map((suffix) => name(suffix))),
    );
  }

  const describe = (varName: string): string => {
    const file = sources.get(varName);
    return file ? `${varName} (from ${file})` : varName;
  };

  // The credentials: their "org:" prefix binds them to a host.
  const keyName = name('API_KEY');
  const jwtName = name('JWT');
  const hoist = (varName: string) => {
    const raw = values[varName];
    if (!raw) return { value: raw };
    const { host, value } = splitCredentialPrefix(raw);
    return host ? { value, binding: { host, varName } } : { value: raw };
  };
  const apiKey = hoist(keyName);
  const jwt = hoist(jwtName);

  let token: { host: string; jwt: string } | undefined;
  let host: HostChoice = null;
  let unreached: Array<'jwt' | 'apikey'> = [];
  if (input.token !== undefined) {
    const parsed = splitCredentialPrefix(input.token);
    if (!parsed.host) host = { error: invalidTokenError() };
    else if (!parsed.value) {
      host = { error: credentialPrefixError('--token', parsed.host, 'JWT') };
    } else token = { host: parsed.host, jwt: parsed.value };
  }
  if (!host) {
    try {
      const chosen = chooseHost({
        prefix,
        hostFlag: input.host || undefined,
        tokenHost: token?.host,
        currentHost: currentHostOf(prefix) ?? undefined,
        bindings: { jwt: jwt.binding, apikey: apiKey.binding },
        layers: {
          value: (varName) => values[varName],
          position: (varName) => {
            if (!values[varName]) return undefined;
            const file = sources.get(varName);
            if (!file) return 'shell';
            return file === local?.path ? 'local' : 'global';
          },
          describe,
          source: (layer) =>
            layer === 'shell'
              ? 'env'
              : layer === 'local'
                ? local
                  ? `dotenv:${local.path}`
                  : 'env'
                : `dotenv:${globalPath}`,
        },
      });
      host = chosen.host;
      unreached = chosen.unreached;
    } catch (error) {
      host = { error: error as Error };
    }
  }

  const sessionOnly = isSessionOnly(host);
  // The environment's credentials apply (not with --host, the current host
  // or --token) and the walk reached them.
  const envCredentials = [
    { which: 'jwt', hoisted: jwt, what: 'JWT' },
    { which: 'apikey', hoisted: apiKey, what: 'API key' },
  ].filter(
    ({ which }) =>
      host &&
      'source' in host &&
      !sessionOnly &&
      host.source !== 'token' &&
      !unreached.includes(which as 'jwt' | 'apikey'),
  );
  // An "org:" prefix that is no org id: an error once reached (like a bad
  // host; one the walk never reached is not consulted).
  for (const { hoisted, what } of envCredentials) {
    if (hoisted.binding && !hoisted.value) {
      host = {
        error: credentialPrefixError(
          describe(hoisted.binding.varName),
          hoisted.binding.host,
          what,
        ),
      };
      break;
    }
  }

  const resolved = host && 'source' in host ? host : undefined;
  const usable = (
    which: 'jwt' | 'apikey',
    value: string | undefined,
  ): string | undefined =>
    value && !sessionOnly && !unreached.includes(which) ? value : undefined;

  let credential: Credential | null = null;
  if (!host || resolved) {
    const envJwt = usable('jwt', jwt.value);
    const envKey = usable('apikey', apiKey.value);
    const jwtCredential: Credential | undefined = token
      ? { kind: 'jwt', value: token.jwt, origin: '--token' }
      : envJwt
        ? { kind: 'jwt', value: envJwt, origin: describe(jwtName) }
        : undefined;
    const keyCredential: Credential | undefined = envKey
      ? { kind: 'apikey', value: envKey, origin: describe(keyName) }
      : undefined;
    const forced: AuthFlag | undefined = input.login ? 'oauth' : input.auth;
    credential =
      (forced === 'oauth'
        ? undefined
        : forced === 'jwt'
          ? jwtCredential
          : forced === 'apikey'
            ? keyCredential
            : (jwtCredential ?? keyCredential)) ?? null;

    // A bound credential goes to its own host only. The walk compares every
    // binding against a HOST at its layer, but at the org rung the JWT names
    // the host: an API key bound elsewhere beside it (--auth apikey) would
    // otherwise be sent to a host it was not issued for.
    const binding =
      credential?.kind === 'apikey'
        ? apiKey.binding
        : credential?.kind === 'jwt' && !token
          ? jwt.binding
          : undefined;
    if (resolved && binding && normalizeHost(binding.host) !== resolved.host) {
      host = {
        error: new Error(
          formatCliError({
            code: ErrorCode.CLIENT_ERROR,
            type: 'HOST_CONFLICT',
            message: `${credential?.origin} is bound to ${normalizeHost(binding.host)}, but the host of this invocation is ${resolved.host}`,
            suggestion: `Use a credential issued for ${resolved.host}, or make ${normalizeHost(binding.host)} the host`,
          }),
        ),
      };
      credential = null;
    }
  }

  const vars: Record<string, string> = { ...values };
  if (jwt.value !== undefined) vars[jwtName] = jwt.value;
  vars[keyName] = apiKey.value ?? '';
  const decided = host && 'source' in host ? host : undefined;
  if (decided) {
    for (const which of unreached) {
      vars[which === 'jwt' ? jwtName : keyName] = '';
    }
    if (sessionOnly) {
      vars[keyName] = '';
      vars[jwtName] = '';
      vars[name('ORG')] = '';
    }
    if (isCloudHost(decided.host)) {
      vars[name('ORG')] = orgFromHost(decided.host);
    } else if (decided.source === 'org') {
      // A credential bound to a self-hosted host named it: a child process
      // that sees the stripped credential needs the host beside it.
      vars[name('HOST')] = decided.host;
    }
  }

  const setting = (suffix: string) => values[name(suffix)];
  const seconds = (suffix: string, min: 0 | 1) => {
    const value = intSetting(setting(suffix), min);
    return value === undefined ? undefined : value * 1000;
  };
  const loginFlow = setting('LOGIN_FLOW')?.toLowerCase();
  const strictEnv = setting('STRICT_ENV')?.toLowerCase();

  return {
    prefix,
    hostFlag: input.host || undefined,
    envDir: local?.dir ?? global?.dir ?? beside?.dir,
    configPath,
    host,
    credential,
    authFlag: input.login ? 'oauth' : input.auth,
    loginFlow:
      input.loginFlow ??
      (loginFlow === 'auto' || loginFlow === 'browser' || loginFlow === 'device'
        ? loginFlow
        : undefined),
    vars,
    debug: !!setting('DEBUG'),
    crudMcp: !!input.crudMcp || isOn(setting('CRUD_MCP')),
    stream: isOn(setting('STREAM')),
    strictEnv: strictEnv !== 'false' && strictEnv !== '0',
    // Windows is never daemon-eligible: the daemon relies on POSIX Unix
    // domain sockets at /tmp/semantius-<uid>/<server>.sock and
    // process.getuid(), neither of which exists there. Spawning one would
    // just fail after a ~5 s timeout and fall back to a direct connection.
    daemon: process.platform !== 'win32' && setting('NO_DAEMON') !== '1',
    jwtCache: !input.disableJwtCache && !isOn(setting('DISABLE_JWT_CACHE')),
    timeoutMs: seconds('TIMEOUT', 1) ?? DEFAULT_TIMEOUT_MS,
    connectTimeoutMs: seconds('CONNECT_TIMEOUT', 0),
    stdinGraceMs:
      intSetting(setting('STDIN_GRACE_MS'), 0) ?? DEFAULT_STDIN_GRACE_MS,
    daemonIdleMs:
      seconds('DAEMON_TIMEOUT', 1) ?? DEFAULT_DAEMON_TIMEOUT_SECONDS * 1000,
    sideEffectTimeoutMs:
      seconds('SIDE_EFFECT_TIMEOUT', 0) ?? DEFAULT_SIDE_EFFECT_TIMEOUT_MS,
    concurrency: intSetting(setting('CONCURRENCY'), 1) ?? DEFAULT_CONCURRENCY,
    maxRetries: intSetting(setting('MAX_RETRIES'), 0) ?? DEFAULT_MAX_RETRIES,
    retryDelayMs:
      intSetting(setting('RETRY_DELAY'), 1) ?? DEFAULT_RETRY_DELAY_MS,
    log: { file: setting('LOG_FILE'), levels: setting('LOG_LEVELS') },
    features: new Set(
      (setting('FEATURES') ?? '')
        .split(',')
        .map((feature) => feature.trim().toLowerCase())
        .filter(Boolean),
    ),
  };
}

// ============================================================================
// User Directories
// ============================================================================

/**
 * `semantius` is the vendor; this is the product inside it. Every file the CLI
 * owns lives under <vendor root>/semantius/cli, so a second semantius program
 * on the same machine gets its own directory beside this one rather than
 * interleaving its state with the CLI's. Set once, here: a name that appears
 * in one constant can be reasoned about, one spread across four join() calls
 * cannot.
 */
const PRODUCT_DIR = 'cli';

/** The vendor directory for configuration: %APPDATA%, or ~/.config. */
function vendorConfigRoot(): string {
  if (process.platform === 'win32') {
    const appData =
      process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'semantius');
  }
  // HOME is read at call time, like Node's os.homedir(): Bun's homedir() is
  // fixed at startup, so an in-process change to HOME would be ignored.
  return join(process.env.HOME || homedir(), '.config', 'semantius');
}

/**
 * The vendor directory for credentials.
 *
 * Windows: %LOCALAPPDATA%, deliberately not the %APPDATA% configuration uses.
 * Roaming is the half of the profile built to travel: a roaming profile copies
 * it to a server, and profile migration and backup tooling take it by default.
 * A credential belongs on the side that stays on the machine, next to the
 * keyring that holds its key.
 *
 * Linux/macOS: the same root as configuration. XDG has no separate secrets
 * directory and ~/.config is already user-private (0700).
 */
function vendorSecretsRoot(): string {
  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'semantius');
  }
  return vendorConfigRoot();
}

/**
 * This CLI's configuration directory — `hosts.json`, the host cache, the
 * global `.env`.
 *
 * Windows: %APPDATA%\semantius\cli. Linux/macOS: ~/.config/semantius/cli.
 */
export function getUserConfigDir(): string {
  return join(vendorConfigRoot(), PRODUCT_DIR);
}

/**
 * This CLI's credentials directory — the stored sessions and their lock files.
 *
 * Windows: %LOCALAPPDATA%\semantius\cli. Linux/macOS: the config dir.
 *
 * Tests redirect this the same way they redirect the config dir: LOCALAPPDATA
 * on Windows, HOME elsewhere. A spawned CLI given only APPDATA and HOME would
 * write its session into the developer's real profile.
 */
export function getUserSecretsDir(): string {
  return join(vendorSecretsRoot(), PRODUCT_DIR);
}

/**
 * Directories a session may be sitting in from an older version, newest
 * layout first. Read on a session load, which moves what it finds (see
 * createSecretStorage) and deletes the copy left behind.
 *
 * Two entries on Windows because credentials have moved twice: out of the
 * roaming profile, and then into the product directory.
 */
export function getLegacyUserSecretsDirs(): string[] {
  const dirs =
    process.platform === 'win32'
      ? [vendorSecretsRoot(), vendorConfigRoot()]
      : [vendorConfigRoot()];
  return dirs.filter((dir) => dir !== getUserSecretsDir());
}

/** The CLI's own files, as they sit directly in the vendor directory. */
const MIGRATED_ENTRIES = ['hosts.json', 'hosts', '.env'];

/**
 * Move configuration written before the CLI had a directory of its own out of
 * the vendor directory and into it.
 *
 * Called once at startup rather than lazily from `getUserConfigDir()`: that is
 * read in help text and error messages, and a getter that moves files as a
 * side effect of being asked a question is a trap for the next reader.
 *
 * Sessions are not moved here. They carry a key and may need re-sealing, so
 * storage.ts migrates them on load, where that logic already lives.
 */
export function migrateUserConfigDir(): void {
  const target = getUserConfigDir();
  const source = vendorConfigRoot();
  if (source === target) return;

  for (const entry of MIGRATED_ENTRIES) {
    const from = join(source, entry);
    const to = join(target, entry);
    if (!existsSync(from) || existsSync(to)) continue;
    try {
      mkdirSync(target, { recursive: true });
      renameSync(from, to);
      debug(`Moved ${from} to ${to}`);
    } catch (error) {
      // Not fatal: the CLI carries on with an empty config dir, which costs a
      // "semantius use" at worst. Failing startup over a tidy-up would not.
      debug(`Could not move ${from} to ${to}: ${(error as Error).message}`);
    }
  }
}

// ============================================================================
// .env File Loading
// ============================================================================

/**
 * Parse a .env file and return key/value pairs.
 * Supports:
 *   - KEY=value
 *   - KEY="quoted value"
 *   - KEY='single quoted'
 *   - # comments and blank lines
 */
function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();

    // Skip comments and blank lines
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!key) continue;

    let value = line.slice(eqIndex + 1).trim();

    // Strip inline comments (only outside quotes)
    // Remove surrounding quotes
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      // Strip trailing inline comment for unquoted values
      const commentIdx = value.indexOf(' #');
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    result[key] = value;
  }

  return result;
}

/** `<user config dir>/.env` — always the global candidate, whether or not it exists. */
export function getGlobalEnvPath(): string {
  return join(getUserConfigDir(), '.env');
}

// ============================================================================
// Environment Variables & Runtime Configuration
// ============================================================================

/**
 * Default configuration values - centralized to avoid inline magic numbers
 */
export const DEFAULT_TIMEOUT_SECONDS = 1800; // 30 minutes
export const DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_SECONDS * 1000;
// Ceiling on a single HTTP connect attempt. Deliberately generous — an HTTP
// MCP server answers `initialize` in well under a second, so this only ever
// fires on a server that is reachable but stalled. Applies to HTTP transports
// only: stdio servers legitimately take much longer to become ready (npx cold
// start, interactive auth prompts) and are left unbounded.
export const DEFAULT_CONNECT_TIMEOUT_SECONDS = 60;
export const DEFAULT_CONNECT_TIMEOUT_MS =
  DEFAULT_CONNECT_TIMEOUT_SECONDS * 1000;
export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_RETRY_DELAY_MS = 1000; // 1 second base delay
export const DEFAULT_DAEMON_TIMEOUT_SECONDS = 300; // 5 minutes idle timeout
// How long to wait for the FIRST byte of piped stdin before concluding that no
// input is coming. Guards against a hang when the CLI inherits an open-but-idle
// stdin pipe from a long-lived parent (e.g. a persistent PowerShell host), where
// stdin is not a TTY yet never reaches EOF. Once the first byte arrives, the full
// request timeout applies to reading the rest.
export const DEFAULT_STDIN_GRACE_MS = 500;

// How long a command waits, before it exits, for the schema-cache refreshes
// its entity and field changes set off (see resetSchemaCache.ts).
export const DEFAULT_SIDE_EFFECT_TIMEOUT_MS = 10_000;

/**
 * A debug line on stderr, when <PREFIX>_DEBUG is set. Lines written before
 * the configuration exists wait for it (see setConfig).
 */
export function debug(message: string): void {
  if (!_config) {
    _pendingDebug.push(message);
    return;
  }
  if (_config.debug) {
    console.error(`[semantius] ${message}`);
  }
}

/**
 * Get the socket directory for daemon connections
 * Uses platform-appropriate temp directory
 */
export function getSocketDir(): string {
  const uid = process.getuid?.() ?? 'unknown';
  // macOS uses /var/folders which is auto-cleaned, Linux uses /tmp
  const base = process.platform === 'darwin' ? '/tmp' : '/tmp';
  return join(base, `semantius-${uid}`);
}

/**
 * Socket path of one daemon process for a server. The PID is part of it
 * because Bun unlinks a Unix socket's path when its server stops: with one
 * path per server, a replaced daemon shutting down would delete the socket
 * its successor had just created there.
 */
export function getSocketPath(serverName: string, pid: number): string {
  return join(getSocketDir(), `${serverName}-${pid}.sock`);
}

/**
 * Where a daemon's stderr goes: it runs detached, so this file is the only
 * record of why one failed to start (see spawnDaemon in daemon-client.ts).
 */
export function getDaemonStderrPath(serverName: string): string {
  return join(getSocketDir(), `${serverName}.stderr`);
}

/**
 * Get PID file path for a specific server daemon
 */
export function getPidPath(serverName: string): string {
  return join(getSocketDir(), `${serverName}.pid`);
}

/**
 * Generate a hash of a daemon's config for stale detection: identical configs
 * hash the same whatever their key order, and any difference at any depth —
 * an HTTP server's bearer in `headers` above all — changes it, so a daemon
 * started with a token the CLI has since replaced is never reused.
 *
 * Keys are sorted by a replacer at every level. Passing the top-level key
 * list as JSON.stringify's replacer array instead (as this once did) also
 * filters every nested object down to those names, so `headers` hashed as {}.
 */
export function getConfigHash(config: object): string {
  const str = JSON.stringify(config, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
  // Simple hash using Bun's native hashing
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(str);
  return hasher.digest('hex').slice(0, 16); // First 16 chars is enough
}

/**
 * Substitute ${VAR} references in a string from the invocation's environment
 * (Config.vars). Strict by default: a variable that is not set is an error;
 * <PREFIX>_STRICT_ENV=false warns and substitutes ''.
 */
function substituteEnvVars(value: string, config: Config): string {
  const missingVars: string[] = [];

  const result = value.replace(/\$\{([^}]+)\}/g, (match, varName) => {
    const envValue = config.vars[varName];
    if (envValue === undefined) {
      missingVars.push(varName);
      return '';
    }
    return envValue;
  });

  if (missingVars.length > 0) {
    const varList = missingVars.map((v) => `\${${v}}`).join(', ');
    const message = `Missing environment variable${missingVars.length > 1 ? 's' : ''}: ${varList}`;

    if (config.strictEnv) {
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'MISSING_ENV_VAR',
          message: message,
          details: 'Referenced in config but not set in environment',
          suggestion: `Set the variable(s) before running: export ${missingVars[0]}="value" or set SEMANTIUS_STRICT_ENV=false to use empty values`,
        }),
      );
    }
    // Non-strict mode: warn but continue
    console.error(`[semantius] Warning: ${message}`);
  }

  return result;
}

/**
 * Recursively substitute environment variables in an object
 */
function substituteEnvVarsInObject<T>(obj: T, config: Config): T {
  if (typeof obj === 'string') {
    return substituteEnvVars(obj, config) as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => substituteEnvVarsInObject(item, config)) as T;
  }
  if (obj && typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = substituteEnvVarsInObject(value, config);
    }
    return result as T;
  }
  return obj;
}

/**
 * Built-in default configuration used when no mcp_servers.json is found.
 * `crud` is the local PostgREST layer; `cube` (analytics) exists on the
 * managed cloud only — self-hosted instances have no analytics server.
 * References env vars based on the current env prefix (default: SEMANTIUS).
 */
export function getDefaultConfig(): McpServersConfig {
  const { prefix } = getConfig();
  const mcpServers: Record<string, ServerConfig> = {
    crud: { postgrest: true },
  };
  if (getHostMode() !== 'selfhosted') {
    mcpServers.cube = {
      url: `https://\${${prefix}_ORG}.semantius.io/mcp`,
      headers: {
        'x-api-key': `\${${prefix}_API_KEY}`,
      },
    } as HttpServerConfig;
  }
  return { mcpServers };
}

/**
 * The remote crud MCP server (Deno), built internally — never a user-visible
 * server entry — for --crud-mcp and the cloud schema-cache reset. A function
 * because its ${PREFIX}_ORG / ${PREFIX}_API_KEY references follow the active
 * --env prefix; returned with env vars substituted.
 */
export const REMOTE_CRUD_MCP = (): HttpServerConfig => {
  const config = getConfig();
  return substituteEnvVarsInObject<HttpServerConfig>(
    {
      url: `https://\${${config.prefix}_ORG}.semantius.ai/mcp`,
      headers: {
        'x-api-key': `\${${config.prefix}_API_KEY}`,
      },
    },
    config,
  );
};

/**
 * --crud-mcp: a local-layer `crud` entry becomes the remote crud MCP server
 * for this invocation, keeping its tool filters. Entries with url/command
 * are already MCP and stay as configured.
 */
function applyCrudMcp(config: McpServersConfig): McpServersConfig {
  const crud = config.mcpServers.crud;
  if (!getConfig().crudMcp || !crud || !isPostgrestServer(crud)) return config;
  const { postgrest: _postgrest, ...filters } = crud;
  config.mcpServers.crud = { ...REMOTE_CRUD_MCP(), ...filters };
  return config;
}

/**
 * Where an MCP servers file is looked for when none is named
 */
function getDefaultConfigPaths(cwd: string, home: string): string[] {
  return [
    // Current directory
    resolve(cwd, 'mcp_servers.json'),
    // Home directory variants
    join(home, '.mcp_servers.json'),
    join(home, '.config', 'mcp', 'mcp_servers.json'),
  ];
}

/**
 * Merge built-in in-process servers into a loaded config.
 *
 * Collision policy: a user entry with "command" or "url" under a built-in
 * name is a real server and wins (with a warning). A bare user entry
 * (neither key) carries only filter overrides and is merged onto the
 * built-in marker.
 */
function injectBuiltinServers(config: McpServersConfig): McpServersConfig {
  for (const name of BUILTIN_SERVER_NAMES) {
    const existing = config.mcpServers[name];
    if (existing && ('command' in existing || 'url' in existing)) {
      console.error(
        `[semantius] Warning: config entry "${name}" shadows the built-in ${name} server`,
      );
      continue;
    }
    config.mcpServers[name] = { ...existing, builtin: true };
  }
  return config;
}

// The servers each configuration loads, read once: the commands, and the
// JWT-cache layer in client.ts looking for a server that issues tokens
// (get_cli_token), ask for them separately. A loaded entry is not frozen:
// connecting writes back what it resolved (see connectLocalCrud).
const _servers = new WeakMap<Config, Promise<McpServersConfig>>();

/**
 * The MCP servers of this invocation: its file (Config.configPath) with
 * ${VAR} references substituted, or the built-in default when there is none.
 * Read when a command first needs them, so a broken file fails only the
 * commands that use servers.
 *
 * `cube` is left out while its feature is off, so nothing lists or contacts
 * it; a command that names it is refused in main().
 */
export function loadServers(): Promise<McpServersConfig> {
  const config = getConfig();
  let servers = _servers.get(config);
  if (!servers) {
    const analytics = featureIsEnabled('analytics_server');
    servers = readServers(config).then((loaded) => {
      if (!analytics) Reflect.deleteProperty(loaded.mcpServers, 'cube');
      return loaded;
    });
    _servers.set(config, servers);
  }
  return servers;
}

async function readServers(settings: Config): Promise<McpServersConfig> {
  const configPath = settings.configPath;
  if (!configPath) {
    debug('No config file found; using built-in default config');
    return applyCrudMcp(
      injectBuiltinServers(
        substituteEnvVarsInObject(getDefaultConfig(), settings),
      ),
    );
  }
  // A file named by -c or <PREFIX>_CONFIG_PATH must exist.
  if (!existsSync(configPath)) {
    throw new Error(formatCliError(configNotFoundError(configPath)));
  }

  // Read and parse config
  const content = await Bun.file(configPath).text();

  let config: McpServersConfig;
  try {
    config = JSON.parse(content);
  } catch (e) {
    throw new Error(
      formatCliError(configInvalidJsonError(configPath, (e as Error).message)),
    );
  }

  // Validate structure
  if (!config.mcpServers || typeof config.mcpServers !== 'object') {
    throw new Error(formatCliError(configMissingFieldError(configPath)));
  }

  // Warn if no servers are configured
  if (Object.keys(config.mcpServers).length === 0) {
    console.error(
      '[semantius] Warning: No servers configured in mcpServers. Add server configurations to use MCP tools.',
    );
  }

  // Validate individual server configs
  for (const [serverName, serverConfig] of Object.entries(config.mcpServers)) {
    if (!serverConfig || typeof serverConfig !== 'object') {
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'CONFIG_INVALID_SERVER',
          message: `Invalid server configuration for "${serverName}"`,
          details: 'Server config must be an object',
          suggestion: `Use { "command": "..." } for stdio or { "url": "..." } for HTTP`,
        }),
      );
    }

    const hasCommand = 'command' in serverConfig;
    const hasUrl = 'url' in serverConfig;

    if ('postgrest' in serverConfig) {
      const value = (serverConfig as { postgrest: unknown }).postgrest;
      if (hasCommand || hasUrl) {
        throw new Error(
          formatCliError({
            code: ErrorCode.CLIENT_ERROR,
            type: 'CONFIG_INVALID_SERVER',
            message: `Server "${serverName}" combines "postgrest" with "${hasUrl ? 'url' : 'command'}"`,
            details:
              'A server is either the local PostgREST layer (postgrest), HTTP (url) or stdio (command)',
            suggestion: `Remove "${hasUrl ? 'url' : 'command'}", or remove "postgrest"`,
          }),
        );
      }
      if (
        value !== true &&
        !(typeof value === 'string' && /^https?:\/\/\S+$/.test(value))
      ) {
        throw new Error(
          formatCliError({
            code: ErrorCode.CLIENT_ERROR,
            type: 'CONFIG_INVALID_SERVER',
            message: `Invalid "postgrest" value for server "${serverName}"`,
            details: `Got ${JSON.stringify(value)}`,
            suggestion:
              'Use true (resolve the PostgREST URL from the host) or an explicit "https://…/rest" URL',
          }),
        );
      }
      continue;
    }

    if (!hasCommand && !hasUrl) {
      // A bare entry under a built-in server's name carries only filter
      // overrides (allowedTools/disabledTools) for that built-in server.
      if ((BUILTIN_SERVER_NAMES as readonly string[]).includes(serverName)) {
        continue;
      }
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'CONFIG_INVALID_SERVER',
          message: `Server "${serverName}" missing required field`,
          details: `Must have "command" (for stdio), "url" (for HTTP) or "postgrest" (local PostgREST layer)`,
          suggestion: `Add "command": "npx ..." for local servers or "url": "https://..." for remote servers`,
        }),
      );
    }

    if (hasCommand && hasUrl) {
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'CONFIG_INVALID_SERVER',
          message: `Server "${serverName}" has both "command" and "url"`,
          details:
            'A server must be either stdio (command) or HTTP (url), not both',
          suggestion: `Remove one of "command" or "url"`,
        }),
      );
    }
  }

  return applyCrudMcp(
    injectBuiltinServers(substituteEnvVarsInObject(config, settings)),
  );
}

/**
 * Get a specific server config by name
 */
export function getServerConfig(
  config: McpServersConfig,
  serverName: string,
): ServerConfig {
  const server = config.mcpServers[serverName];
  if (!server) {
    if (serverName === 'cube' && getHostMode() === 'selfhosted') {
      throw new Error(
        'Error [NOT_AVAILABLE]: the cube (analytics) server is not available on self-hosted instances',
      );
    }
    const available = Object.keys(config.mcpServers);
    throw new Error(formatCliError(serverNotFoundError(serverName, available)));
  }
  return server;
}

/**
 * List all server names
 */
export function listServerNames(config: McpServersConfig): string[] {
  return Object.keys(config.mcpServers);
}
