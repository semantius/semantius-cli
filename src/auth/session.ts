/**
 * The OAuth session for a host: authorization code + PKCE via cli-auth, one
 * stored session per (env prefix, host).
 *
 * Nothing here opens a browser on its own. `semantius login` runs the flow;
 * every other command only reads an existing session, and its absence is a
 * NoCredentialsError (exit 5), never an implicit login.
 */

import { type TokenSet, createCliAuth } from 'cli-auth';
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  debug,
  getConfig,
  isSessionOnlyHost,
  prefixedEnvName,
} from '../config.js';
import { ErrorCode, formatCliError, isTransientStatus } from '../errors.js';
import {
  type CachedPlatform,
  type HostFacts,
  HostResolutionError,
  type OAuthMetadata,
  getHostSource,
  isCloudHost,
  readCachedOAuthMetadata,
  readCachedPlatformConfig,
  resolveHostFacts,
} from '../host.js';
import { hasHost, recordHost } from '../hosts-index.js';
import { logTokenEvent } from '../logger.js';
import {
  hasLocalBrowser,
  isCi,
  outputIsCaptured,
  promptStream,
} from './environment.js';
import {
  type PlatformConfig,
  configOrNull,
  getPlatformConfig,
  platformDocUrl,
} from './platform.js';
import { buildScope, getOAuthMetadata } from './provider.js';
import {
  LoginReach,
  LoginReachError,
  approvalMsForTests,
  blockedHint,
  bufferResponse,
  describeDuration,
  hostOf,
  refusedHint,
} from './reach.js';
import { createSecretStorage, sessionName } from './storage.js';
import { SessionRefreshFailedError } from './token.js';

/** Where the browser sends the authorization code back to. */
interface Callback {
  port: number;
  path: string;
}

/**
 * The loopback callbacks a host that publishes none is assumed to have
 * registered, in order. 53682-53684 are what every instance registered before
 * the platform document existed; they sit in the Windows/macOS dynamic range,
 * where WinNAT/Hyper-V can reserve them all at once. 18682 and 28682 are below
 * every OS's ephemeral range. They come last, so an instance that registered
 * only the first three still gets one of those whenever one is free.
 */
const DEFAULT_CALLBACKS: ReadonlyArray<Callback> = [
  53682, 53683, 53684, 18682, 28682,
].map((port) => ({ port, path: '/callback' }));

/** How long the browser flow may take before the CLI gives up. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The same ceiling for the device flow, but longer: the user has to reach
 * another device, open a URL and type a code. Still finite — the server's own
 * expiry is typically 30 minutes and cli-auth polls to it without an abort, so
 * without this a forced device login in CI would hang for half an hour.
 */
const DEVICE_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Seconds of remaining lifetime below which a cached access token counts as
 * expired. This is cli-auth's own default, named here because two code paths
 * must agree on it: the cache-only read in getSessionToken and the full Auth
 * it falls back to. If they disagreed, the cache-only read could serve a
 * token the refreshing path considers stale, or skip a refresh that is due.
 */
const TOKEN_REFRESH_THRESHOLD_S = 300;

type Auth = ReturnType<typeof createCliAuth<'authorization-code'>>;
/**
 * The device-code strategy. A separate alias rather than a union with Auth:
 * the two agree on getToken / logout / status, so the token, refresh and
 * revoke paths keep the narrow type, and only `login` differs — device-code's
 * onAuthorization takes a user code and a verification URI where the loopback
 * flow takes a URL.
 */
type DeviceAuth = ReturnType<typeof createCliAuth<'device-code'>>;

/**
 * A login is not possible for this host at all (no CLI client registered for
 * it). Exit 1 — it is a configuration fact, not a credential that could be
 * supplied.
 */
export class LoginUnavailableError extends Error {
  readonly exitCode = ErrorCode.CLIENT_ERROR;
  /**
   * `type` names which fact makes the login impossible. It defaults to the
   * host-configuration one; UNSUPPORTED_VERSION is a fact about this CLI
   * being too old, which is a different thing for the reader to act on.
   */
  constructor(message: string, suggestion?: string, type = 'NOT_AVAILABLE') {
    super(
      formatCliError({
        code: ErrorCode.CLIENT_ERROR,
        type,
        message,
        suggestion,
      }),
    );
    this.name = 'LoginUnavailableError';
  }
}

/** The browser flow itself failed (ports, timeout, provider error). Exit 1. */
export class LoginFailedError extends Error {
  readonly exitCode = ErrorCode.CLIENT_ERROR;
  constructor(detail: string) {
    super(`Error [LOGIN_FAILED]: ${detail}`);
    this.name = 'LoginFailedError';
  }
}

/**
 * A request cli-auth made got no answer at all: DNS, a refused or reset
 * connection, TLS. cli-auth lets fetch's own error through unwrapped, and in
 * Bun that is a plain Error that names no URL; tokenLoggingFetch replaces it
 * with this, so the message says which server was out of reach, and the
 * failure can be told from one the server reported (see isTransientFailure).
 */
class AuthServerUnreachableError extends Error {
  /** `message`, when given, replaces the default text (see tokenLoggingFetch). */
  constructor(url: string, cause: unknown, message?: string) {
    super(
      message ??
        `could not reach ${url}: ${(cause as Error)?.message ?? cause}`,
    );
    this.name = 'AuthServerUnreachableError';
  }
}

// ============================================================================
// Stored session
// ============================================================================

function storageFor(host: string, opts: { quiet?: boolean } = {}) {
  return createSecretStorage(sessionName(host), undefined, opts);
}

/**
 * Whether a stored token set can still produce a token: an access token, or a
 * refresh token alone. The second is a session too — the storage drops access
 * tokens that have expired whenever it saves (see prune), and cli-auth refreshes
 * from such a set without complaint.
 */
function isUsableSession(stored: TokenSet | undefined): stored is TokenSet {
  return (
    stored !== undefined &&
    (Object.keys(stored.tokens ?? {}).length > 0 || !!stored.refresh_token)
  );
}

/** The stored token set for this host name, or undefined when never logged in. */
async function loadSessionFor(
  host: string,
  opts: { quiet?: boolean } = {},
): Promise<TokenSet | undefined> {
  const stored = await storageFor(host, opts).load();
  return isUsableSession(stored) ? stored : undefined;
}

/**
 * Whether a session is stored for this host name (no network, no resolution
 * — unlike hasStoredSession, it needs no HostFacts). Used by "semantius
 * hosts", which probes every indexed host and must not print the keyring
 * fallback announcement once per host (see createSecretStorage's `quiet`).
 */
export async function hasStoredSessionFor(host: string): Promise<boolean> {
  return (await loadSessionFor(host, { quiet: true })) !== undefined;
}

/** getSessionExpiry, in terms of a host name rather than resolved HostFacts. */
export async function getSessionExpiryFor(
  host: string,
): Promise<string | undefined> {
  const stored = await loadSessionFor(host, { quiet: true });
  const expiries = Object.values(stored?.tokens ?? {})
    .map((t) => t.expires_at)
    .filter((e): e is number => typeof e === 'number' && e > 0);
  return expiries.length
    ? new Date(Math.min(...expiries)).toISOString()
    : undefined;
}

/** Whether a session is stored for this host (no network, no validation). */
export async function hasStoredSession(host: HostFacts): Promise<boolean> {
  return (await loadSessionFor(host.host)) !== undefined;
}

/**
 * When the stored access token expires, as an ISO string — what `whoami`
 * shows. The refresh token typically outlives it.
 */
export async function getSessionExpiry(
  host: HostFacts,
): Promise<string | undefined> {
  const stored = await loadSessionFor(host.host);
  const expiries = Object.values(stored?.tokens ?? {})
    .map((t) => t.expires_at)
    .filter((e): e is number => typeof e === 'number' && e > 0);
  return expiries.length
    ? new Date(Math.min(...expiries)).toISOString()
    : undefined;
}

/**
 * A bearer token from the stored session, or null when no session is stored.
 *
 * A cached access token that is still fresh is served without the
 * authorization server's metadata: only a refresh needs the token endpoint,
 * so only a refresh should pay for discovering it. Before this, every
 * invocation built an Auth — and therefore ran discovery — one line before
 * asking whether a refresh was needed at all. On a cloud host that was a read
 * of the on-disk host cache; on a self-hosted host, which has no such cache
 * entry, it was two HTTP round trips per command whose result was discarded.
 *
 * cli-auth refreshes on its own TOKEN_REFRESH_THRESHOLD_S before expiry;
 * `forceRefresh` spends the refresh token immediately, whatever the cached
 * access token's expiry says. Nothing is written for it before the refresh
 * succeeds: a forced refresh that fails leaves the stored session exactly as
 * it was (see tokenUnderLock).
 */
export async function getSessionToken(
  host: HostFacts,
  opts: { forceRefresh?: boolean } = {},
): Promise<string | null> {
  const storage = storageFor(host.host);
  const stored = await storage.load();
  if (!isUsableSession(stored)) return null;

  // Self-heal the host index: a session found here was stored by a login
  // this machine's index may predate (an older CLI version, or a keyring
  // entry from before hosts.json existed). hasHost() is a cheap, synchronous,
  // cached read, so this costs nothing once the index already knows the host.
  if (!hasHost(host.host)) {
    recordHost(host.host, { mode: host.mode, org: host.org });
  }

  const docUrl = platformDocUrl(host);
  if (!opts.forceRefresh) {
    // Cache only, so a fresh token still costs no network.
    const cached = docUrl ? readCachedPlatformConfig(host.host) : null;
    if (resourceIsKnown(host, docUrl, cached, stored)) {
      const token = freshAccessToken(
        resourceIndicator(host, cached ? configOrNull(cached) : null),
        stored,
      );
      if (token) {
        debug(`Using the cached access token stored for ${host.host}`);
        return token;
      }
    }
  }

  // Re-derived from the config this call resolved, never from the sync read
  // above: on a miss the two differ, and cli-auth would then refresh with no
  // resource at all and store the result under the empty key.
  const platform = await getPlatformConfig(host);
  requireHonestResource(host, platform, stored, docUrl);
  const resource = resourceIndicator(host, platform);
  const metadata = await getOAuthMetadata(host, { platform });
  debug(`Using the OAuth session stored for ${host.host}`);
  const forced = !!opts.forceRefresh;
  try {
    return await tokenUnderLock(
      host,
      storage,
      resource,
      { metadata, platform },
      forced,
    );
  } catch (error) {
    if (!clientWasRefused(error)) throw error;
    const retry = await currentClient(host, platform, resource, error);
    return tokenUnderLock(
      retry.host,
      storage,
      resource,
      retry.resolved,
      forced,
    );
  }
}

/**
 * Whether the token endpoint did not know the client id the refresh was made
 * with (`invalid_client`). That says nothing about the refresh token, and
 * everything about where the client id came from: the host's cached record
 * (up to 24 h old) or platform document, which the host may have changed since.
 * A status that is the server's own trouble (5xx, 408, 429) refuses nothing,
 * whatever the body says, as in refreshWasRefused.
 */
function clientWasRefused(error: unknown): boolean {
  if (!isCliAuthError(error)) return false;
  const { code, data } = error as Error & {
    code?: string;
    data?: { error?: string; status?: number };
  };
  return (
    code === 'provider.rejected' &&
    data?.error === 'invalid_client' &&
    !isTransientStatus(data.status)
  );
}

/**
 * What a refresh refused for its client id should be retried with: the host's
 * facts as they are published now. Throws `refusal` itself when there is
 * nothing better to try, so the error the caller sees is the original one and
 * its message still names what the token endpoint said.
 *
 * The cache is read first, because another invocation (or an earlier call of
 * this one) may already have replaced the id; only when that still holds the
 * id that was refused is the host asked again. An id that comes out the same
 * is a client that really is gone, and a changed audience is a session issued
 * for something else: both are a new login's business, not a retry's.
 *
 * Healing is best effort. Trouble reaching the control plane or the instance
 * while looking for a better id does not hide what the token endpoint said —
 * the refusal is what gets raised, and `login` will read the host afresh.
 */
async function currentClient(
  host: HostFacts,
  platform: PlatformConfig | null,
  resource: string | undefined,
  refusal: unknown,
): Promise<{ host: HostFacts; resolved: ResolvedHost }> {
  const refused = effectiveClientId(host, platform);
  try {
    const look = async (fresh: boolean) => {
      const facts = await resolveHostFacts(host.host, { fresh });
      const config = await getPlatformConfig(facts, { refetch: fresh });
      return { facts, config, id: effectiveClientId(facts, config) };
    };
    let next = await look(false);
    if (next.id === refused) next = await look(true);
    if (
      next.id === refused ||
      resourceIndicator(next.facts, next.config) !== resource
    ) {
      throw refusal;
    }
    debug(
      `The client id of ${host.host} changed (${refused} → ${next.id}); retrying the refresh with it`,
    );
    const metadata = await getOAuthMetadata(next.facts, {
      platform: next.config,
    });
    return {
      host: next.facts,
      resolved: { metadata, platform: next.config },
    };
  } catch (error) {
    if (error !== refusal) {
      debug(
        `Could not look for a newer client id for ${host.host}: ${(error as Error).message}`,
      );
    }
    throw refusal;
  }
}

/**
 * The access token for `resource`, refreshed under the session's file lock.
 *
 * The lock is taken here, not left to cli-auth. Its getToken refreshes a stale
 * token inside a try/finally that releases the lock, returning the refresh
 * promise without awaiting it (`return this.refreshForKey(…)`, dist/index.js).
 * A failed refresh then rejects while nothing is attached to it, and Bun
 * reports that as unhandled — a stack trace on stderr and exit code 1 — even
 * though the same error goes on to reach our caller (as SessionExpiredError in
 * getAccessToken, or 'spent' in verifyStoredSession). So cli-auth is shown the
 * session without the stale token: it then refreshes straight away, with no
 * lock and no finally, and this function holds the lock and awaits the result.
 *
 * `forced` refreshes even when the cached token is still in date — the server
 * has just rejected it. It is hidden from cli-auth in memory only, never by
 * writing the session: a write made before the refresh would outlive a refresh
 * that fails, and one made outside the lock could put back a refresh token
 * another process has since rotated. The refresh token spent is the one
 * reloaded under the lock, so a rotation that happened meanwhile is honoured.
 *
 * A refresh that fails is sorted here, once, for both callers: a refused
 * refresh token is rethrown as cli-auth raised it (refreshWasRefused says so),
 * and every other failure of the refresh itself — the endpoint unreachable, or
 * answering with trouble of its own — becomes SessionRefreshFailedError.
 */
async function tokenUnderLock(
  host: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resource: string | undefined,
  resolved: ResolvedHost,
  forced: boolean,
): Promise<string> {
  const release = await storage.lock?.().catch((error: Error) => {
    throw new SessionRefreshFailedError(
      host.host,
      error.message,
      'Let that command finish, or end it, then try again.',
    );
  });
  // The status of the token endpoint's answer, for withTokenStatus below.
  let tokenStatus: number | undefined;
  try {
    // Another process may have refreshed while this one waited for the lock.
    if (!forced) {
      const current = await storage.load();
      const fresh = current ? freshAccessToken(resource, current) : null;
      if (fresh) return fresh;
    }
    const view = withoutAccessToken(storage, cacheKey(resource));
    const auth = createAuth(host, view, resolved, {
      onTokenStatus: (status) => {
        tokenStatus = status;
      },
    });
    return await auth.getToken(tokenOptions(resource));
  } catch (error) {
    const failure = withTokenStatus(error, tokenStatus);
    if (refreshWasRefused(failure) || !isRefreshFailure(failure)) {
      throw failure;
    }
    throw new SessionRefreshFailedError(host.host, (failure as Error).message);
  } finally {
    await release?.();
  }
}

/**
 * Put the token endpoint's HTTP status on a `provider.rejected` error.
 * cli-auth keeps the OAuth `error` of the body but drops the status it came
 * with, and the status is what says whose trouble it is: a 503 whose body
 * names invalid_grant (a gateway, or an identity provider having a bad
 * moment) has refused nothing. The status is observed on its way through
 * tokenLoggingFetch; cli-auth offers it nowhere else, neither on the error's
 * data nor in its message. `request.failed` carries its own already.
 */
function withTokenStatus(error: unknown, status: number | undefined): unknown {
  if (status === undefined || !isCliAuthError(error)) return error;
  const { code, data } = error as Error & {
    code?: string;
    data?: { status?: number };
  };
  if (code === 'provider.rejected' && data && data.status === undefined) {
    data.status = status;
  }
  return error;
}

/**
 * Whether an error came from the refresh itself — cli-auth's own, or the
 * token endpoint out of reach — rather than from reading the session or
 * resolving the host, which are reported as they are.
 */
function isRefreshFailure(error: unknown): boolean {
  return isCliAuthError(error) || error instanceof AuthServerUnreachableError;
}

/** cli-auth's error class, recognized by its name. */
function isCliAuthError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'CliAuthError';
}

/**
 * `storage` as cli-auth sees it for a refresh: the access token under `key`
 * left out, so the refresh token is spent, and no lock of its own — the
 * caller holds it. What cli-auth saves goes through to the real storage.
 */
function withoutAccessToken(
  storage: ReturnType<typeof storageFor>,
  key: string,
): ReturnType<typeof storageFor> {
  return {
    load: async () => {
      const set = await storage.load();
      if (!set?.tokens?.[key]) return set;
      const { [key]: _stale, ...tokens } = set.tokens;
      return { ...set, tokens };
    },
    save: (value) => storage.save(value),
    clear: () => storage.clear(),
  };
}

/**
 * Whether the session stored for this host can still produce a token — what
 * `semantius use` must know before it reports success. Asked the way the next
 * command will ask it (getSessionToken): a still-fresh access token costs no
 * network, a stale one is refreshed once.
 *
 * 'spent' means only a new login can help: nothing is stored, or the token
 * endpoint turned the refresh token down — an OAuth error such as
 * invalid_grant (expired or revoked), or a bare 400/401/403. Everything else
 * is thrown, because it says nothing against the session and must not send
 * anyone to a browser: a refresh the endpoint could not serve — unreachable,
 * a 5xx, 408 or 429, or the OAuth errors that mean the same, server_error /
 * temporarily_unavailable — as SessionRefreshFailedError (exit 3, see
 * tokenUnderLock), and a host that cannot be resolved as it is.
 */
export async function verifyStoredSession(
  host: HostFacts,
): Promise<'usable' | 'spent'> {
  try {
    return (await getSessionToken(host)) ? 'usable' : 'spent';
  } catch (error) {
    if (refreshWasRefused(error)) return 'spent';
    throw error;
  }
}

/** OAuth errors that report the server's trouble, not the token's. */
const TRANSIENT_OAUTH_ERRORS = new Set([
  'server_error',
  'temporarily_unavailable',
]);

/** Statuses a token endpoint answers a refresh token it will never accept with. */
const REFUSED_STATUSES = new Set([400, 401, 403]);

/**
 * Whether a cli-auth error means the refresh token itself was refused — the
 * one classifier for it, shared by getAccessToken (SessionExpiredError),
 * verifyStoredSession ('spent') and tokenUnderLock. cli-auth reads any non-2xx
 * body carrying an `error` as `provider.rejected`, whatever its status, which
 * is why the transient OAuth errors are excluded by name, and an answer that
 * came with a 5xx, 408 or 429 is excluded whatever its body says: the status
 * is put on the error by withTokenStatus, as cli-auth does not keep it.
 */
export function refreshWasRefused(error: unknown): boolean {
  if (!isCliAuthError(error)) return false;
  const { code, data } = error as Error & {
    code?: string;
    data?: { error?: string; status?: number };
  };
  if (code === 'token.refresh_failed') return true;
  if (code === 'provider.rejected') {
    return (
      !isTransientStatus(data?.status) &&
      !TRANSIENT_OAUTH_ERRORS.has(data?.error ?? '')
    );
  }
  return code === 'request.failed' && REFUSED_STATUSES.has(data?.status ?? 0);
}

/**
 * Whether a failure of host resolution, discovery, a refresh or a login is the
 * network's or a server's trouble, so that trying again later can succeed: a
 * server that could not be reached (DNS, refused, reset, TLS, a timeout), one
 * that answered 5xx / 408 / 429, an OAuth error that says the same
 * (server_error, temporarily_unavailable), or a refresh that failed for any
 * such reason. `semantius use` exits 3 on these; it has no other way to tell
 * them from a host name that is simply wrong (1).
 */
export function isTransientFailure(error: unknown): boolean {
  if (error instanceof SessionRefreshFailedError) return true;
  if (error instanceof AuthServerUnreachableError) return true;
  if (error instanceof HostResolutionError) return error.transient;
  if (!isCliAuthError(error)) return false;
  const { code, data } = error as Error & {
    code?: string;
    data?: { error?: string; status?: number };
  };
  if (code !== 'provider.rejected' && code !== 'request.failed') return false;
  return (
    isTransientStatus(data?.status) ||
    TRANSIENT_OAUTH_ERRORS.has(data?.error ?? '')
  );
}

/**
 * Whether the cache-only read above knows which resource this host's tokens
 * are keyed by, and may therefore trust what it finds.
 *
 * The danger is one specific gap: the platform state is unknown — never
 * fetched, or the 24 h TTL rolled over — so the indicator comes out undefined
 * and the lookup lands on the empty cache key, where cli-auth puts the first
 * token of every session whatever resource it asked for. On a host with an
 * audience that entry is a token minted for it, and serving it while the
 * document says otherwise is exactly the mix-up this design exists to avoid.
 *
 * The stored keys settle it without a network call: a session that has ever
 * been keyed by a resource belongs to a host that has an audience. When that
 * is so and the platform state is unknown, this returns false and the slow
 * path resolves the document properly — one fetch, once per TTL.
 */
function resourceIsKnown(
  host: HostFacts,
  docUrl: string | null,
  cached: CachedPlatform | null,
  stored: TokenSet,
): boolean {
  // Cloud takes its indicator from HostFacts, and a host with no document has
  // nothing to be unsure about.
  if (docUrl === null || host.tenantId !== null) return true;
  if (cached !== null) return true;
  return !hasResourceKey(stored);
}

/** Whether any stored token is keyed by a resource indicator. */
function hasResourceKey(stored: TokenSet): boolean {
  return Object.keys(stored.tokens ?? {}).some((key) =>
    key.startsWith('resource='),
  );
}

/**
 * Refuse to serve — or mint — a token under the empty cache key on a host that
 * is known to have an audience.
 *
 * cli-auth stores the first token of a session under the empty key whatever
 * resource was requested, so that entry holds a token minted for whatever the
 * platform document said at login. If the instance later stops serving the
 * document *cleanly* — a 404, or a front door restarted into serving its web
 * app — the resource indicator becomes undefined, and both the cache read and
 * the refresh would quietly go back to that key: serving a token minted for
 * one audience to a server that wants another, and then minting more of them
 * with no resource at all.
 *
 * Reached only when the document resolved to a clean absence, which is why the
 * message blames the document not being served rather than its contents.
 *
 * It recognises such a session by its keys, so a session holding a refresh
 * token alone (every access token expired and dropped on a save) slips past
 * it, and is refreshed with no resource. That is a session already in an odd
 * state on a host that has also withdrawn its document; nothing else knows
 * the audience it was minted for.
 * Cloud hosts are excluded: theirs comes from the control plane, which fails
 * loudly on its own.
 */
function requireHonestResource(
  host: HostFacts,
  platform: PlatformConfig | null,
  stored: TokenSet,
  docUrl: string | null,
): void {
  if (platform !== null || host.tenantId !== null || docUrl === null) return;
  if (!hasResourceKey(stored)) return;
  throw new HostResolutionError(
    `${host.host} no longer serves ${docUrl}, but the stored session was issued for the audience it named. Refusing to reuse it: the instance would be sent a token minted for a different audience. Run "semantius login --host ${host.host}" to sign in against the configuration it serves now.`,
  );
}

/**
 * The stored access token while it is still fresh, or null when a refresh is
 * due (or nothing usable is cached). Pure and synchronous: the token set is
 * already in hand, so this costs no storage read, no lock and no network.
 *
 * This reads the cache itself rather than asking cli-auth for the token with
 * its refresh hook withheld. That alternative makes cli-auth throw
 * `token.refresh_failed` to mean "a refresh is due" — and although the throw
 * is awaited and caught, Bun reports the momentarily-unhandled rejection and
 * aborts the CLI before the catch resumes. A control-flow signal must not
 * depend on an exception the runtime may treat as fatal.
 *
 * Both halves of the rule belong to cli-auth and must track it: the cache key
 * (see cacheKey) and the freshness test — expired once within
 * TOKEN_REFRESH_THRESHOLD_S of expiry, the same constant the Auth is built
 * with, so the two paths cannot disagree.
 *
 * cacheKey must stay derived from tokenOptions(): that is what makes it the
 * key the fallback would ask cli-auth for. Do not assume a mismatch is merely
 * a slow cache miss — a lookup under a key missing a component can *find* an
 * entry written for different parameters and serve a token minted for another
 * audience. Change tokenOptions and cacheKey together.
 *
 * Both take the already-resolved resource indicator rather than HostFacts, so
 * this stays pure and synchronous even though the indicator may come from a
 * document that had to be fetched. Resolve it once per invocation and thread
 * it through: a second derivation is a second chance to disagree.
 */
function freshAccessToken(
  resource: string | undefined,
  stored: TokenSet,
): string | null {
  const cached = stored.tokens?.[cacheKey(resource)];
  if (!cached?.access_token || typeof cached.expires_at !== 'number') {
    return null;
  }
  const refreshDueAt = cached.expires_at - TOKEN_REFRESH_THRESHOLD_S * 1000;
  return Date.now() >= refreshDueAt ? null : cached.access_token;
}

/**
 * How cli-auth keys a cached access token within the token set: the request
 * options rendered as "resource=<uri>", empty when there is no resource
 * indicator. The CLI never passes extraParams, the key's other ingredient.
 *
 * The empty key is not "self-hosted": a cloud host is keyed by its tenant, a
 * self-hosted instance by the audience in its platform document, and only an
 * instance that publishes no document (or publishes one with no audience) ends
 * up here. It is also where cli-auth's own `login()` puts the first token of
 * every session, which is why an unexplained hit on it is a warning sign —
 * see requireHonestResource.
 */
function cacheKey(resource: string | undefined): string {
  return resource ? `resource=${resource}` : '';
}

// ============================================================================
// Login / logout
// ============================================================================

/**
 * Which grant to run, decided once discovery has answered. Ordered cascade,
 * first match wins:
 *
 *   1. --login-flow browser   loopback, unconditionally (the override/test path)
 *   2. --login-flow device    device code; refused if the server advertises none
 *   3. isCi()                 nothing interactive completes in a pipeline; a
 *                             fast refusal beats a device code nobody approves
 *   4. device +               device code. An agent or script drives us and
 *      outputIsCaptured()     may relay the code, but need not be at this
 *                             machine — and on Windows and macOS step 5 always
 *                             says yes. Whoever captures the output is the
 *                             one who reads the code
 *   5. hasLocalBrowser()      loopback. Only stdout was consulted: the browser
 *                             drives the user, so `login 2>log` on a desktop
 *                             must still work. Also where step 4 lands on a
 *                             host without the device grant
 *   6. device                 device code. stdout is a terminal by now (step
 *                             4), so somebody can read the code in time
 *   7. otherwise              refuse: no browser, and no device grant
 *
 * Selection is on the advertised endpoint, never on idp_type, which AGENTS.md
 * defines as advisory.
 */
type GrantChoice =
  | { grant: 'browser' }
  | { grant: 'device' }
  | {
      grant: 'refuse';
      because: 'ci' | 'no-endpoint';
      /** Whether the host advertises the device grant (see noInteractiveLogin). */
      deviceOffered?: boolean;
    };

function chooseGrant(metadata: OAuthMetadata): GrantChoice {
  const advertised = Boolean(metadata.deviceAuthorizationEndpoint);
  const forced = getConfig().loginFlow;
  if (forced === 'browser') return { grant: 'browser' };
  if (forced === 'device') {
    return advertised
      ? { grant: 'device' }
      : { grant: 'refuse', because: 'no-endpoint' };
  }
  if (isCi()) {
    return { grant: 'refuse', because: 'ci', deviceOffered: advertised };
  }
  if (advertised && outputIsCaptured()) return { grant: 'device' };
  if (hasLocalBrowser()) return { grant: 'browser' };
  if (advertised) return { grant: 'device' };
  return { grant: 'refuse', because: 'no-endpoint' };
}

/**
 * Print for the person signing in, on the stream a prompt goes to: stderr,
 * unless only stdout is a terminal (promptStream).
 */
function showUser(text: string): void {
  if (promptStream() === 'stdout') console.log(text);
  else console.error(text);
}

/**
 * The LoginReach for one login command, printing where the device code will.
 * The login commands create it before resolving the host, so that the
 * control-plane request is made through it too.
 */
export function newLoginReach(): LoginReach {
  return new LoginReach(showUser);
}

/**
 * Run an interactive login for this host and store the resulting session.
 * `openUrl` exists so tests can drive the browser flow without a real browser;
 * the device flow needs no such stub, since it opens nothing. `reach` is the
 * login command's (newLoginReach); without one, the login makes its own.
 */
export async function login(
  host: HostFacts,
  opts: { openUrl?: (url: string) => void; reach?: LoginReach } = {},
): Promise<void> {
  const reach = opts.reach ?? newLoginReach();
  const facts = await requireLoginableHost(host, reach);
  const storage = storageFor(facts.host);
  // Refetch both: a login is rare, and starting it from a cached client id or
  // issuer would fail the callback check below against configuration the host
  // may have changed. The platform document is resolved first — it decides
  // which discovery chain runs, and which client id the browser is sent with.
  const platform = await getPlatformConfig(facts, { refetch: true, reach });
  const metadata = await getOAuthMetadata(facts, {
    rediscover: true,
    platform,
    reach,
  });

  // The grant is chosen here, after discovery, and not at the three entry
  // points (login / use / --login): only here is fresh metadata already in
  // hand. Deciding earlier would mean either a second discovery round trip or
  // reading the 24 h cache, where an entry written by an older CLI has no
  // deviceAuthorizationEndpoint and would silently demote a capable host.
  const choice = chooseGrant(metadata);
  if (choice.grant === 'refuse') {
    throw noInteractiveLogin(facts.host, choice.because, {
      deviceOffered: choice.deviceOffered,
    });
  }
  if (choice.grant === 'device') {
    return loginWithDeviceCode(facts, storage, { metadata, platform }, reach);
  }
  return loginWithBrowser(facts, storage, { metadata, platform }, opts);
}

/** The loopback browser flow (authorization code + PKCE). */
async function loginWithBrowser(
  facts: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resolved: { metadata: OAuthMetadata; platform: PlatformConfig | null },
  opts: { openUrl?: (url: string) => void },
): Promise<void> {
  const { metadata, platform } = resolved;
  const open = opts.openUrl ?? openBrowser;

  // The callback is checked as it arrives (so the browser sees the outcome),
  // but cli-auth decides success on its own and has exchanged the code by the
  // time login() resolves — hence the second look, and the clear, below.
  let issuerError: string | undefined;
  // An empty list is "the document named none", not "no callbacks": a
  // document may omit redirect_uris entirely, and then the registered default
  // ports are what the instance expects.
  const callback = pickCallback(
    platform?.redirects.length ? platform.redirects : DEFAULT_CALLBACKS,
  );
  const auth = createAuth(
    facts,
    storage,
    { metadata, platform },
    {
      flow: {
        ...callback,
        check: (callbackUrl) => {
          issuerError = issuerMismatch(metadata, callbackUrl);
          return issuerError;
        },
      },
    },
  );

  // The URL is printed before the attempt and the outcome after it, so the CLI
  // never claims to have opened a browser it did not open. The URL is useful
  // either way: on this machine it is what the user can paste.
  let opened: BrowserLaunch = 'unknown';
  const flow = auth.login({
    onAuthorization: (url) => {
      console.error(`Sign in to ${facts.host} in your browser:\n${url}`);
      if (open === openBrowser) {
        opened = openBrowser(url);
      } else {
        // A stubbed opener (tests) is assumed to have done its job.
        open(url);
        opened = 'ok';
      }
      if (opened === 'failed') {
        console.error(
          `Could not launch a browser. Open the URL above yourself, or see "semantius login --help" for the headless options.`,
        );
      }
    },
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new LoginFailedError(
            `no response from the browser within ${LOGIN_TIMEOUT_MS / 60_000} minutes`,
          ),
        ),
      LOGIN_TIMEOUT_MS,
    );
  });

  try {
    await Promise.race([flow, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (issuerError) {
    // The response may come from an authorization server other than the one
    // this login was started against: keep nothing it produced.
    await storage.clear();
    throw new LoginFailedError(issuerError);
  }

  await labelStoredTokens(storage, resourceIndicator(facts, platform));
}

/**
 * The device code grant: print a short code and a URL, poll while the user
 * approves on whatever device they like. Nothing is opened and no port is
 * bound, which is the whole point on a host with no browser.
 */
async function loginWithDeviceCode(
  facts: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resolved: { metadata: OAuthMetadata; platform: PlatformConfig | null },
  reach: LoginReach,
): Promise<void> {
  const { metadata, platform } = resolved;
  const auth = createDeviceAuth(facts, storage, resolved, reach);

  // The server sets its own expiry (typically 30 minutes) and cli-auth polls
  // until then with no abort signal, so a ceiling here is what stops a wedged
  // run — notably one forced with --login-flow device in CI, where nobody will
  // ever approve. Generous enough for a walk to another device, still finite.
  // It is restarted when the code is shown: the window is the person's, and a
  // code request a sandbox held for minutes must not eat into it. Before that
  // it bounds the code request, which has no limit of its own when
  // <PREFIX>_CONNECT_TIMEOUT is 0.
  const approvalMs = approvalMsForTests() ?? DEVICE_LOGIN_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expire: (error: Error) => void = () => {};
  const timeout = new Promise<never>((_, reject) => {
    expire = reject;
  });
  const startTimer = (detail: string) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => expire(new LoginFailedError(detail)), approvalMs);
  };
  startTimer(
    `no sign-in code was issued within ${describeDuration(approvalMs)}`,
  );

  const flow = auth.login({
    onAuthorization: ({
      userCode,
      verificationUri,
      verificationUriComplete,
    }) => {
      startTimer(
        `the code was not approved within ${describeDuration(approvalMs)}`,
      );
      // Named by its web address: a cloud org's API host (<org>.semantius.cloud)
      // is not the name its people know it by. One link, never two: the one
      // that carries the code when the server sends it, with the code still
      // shown so the person can check it against the page (RFC 8628 §3.3.1).
      const where = hostOf(facts.uiBaseUrl);
      showUser(
        verificationUriComplete
          ? `\nTo sign in to ${where}, open this link on any device:\n\n` +
              `  ${verificationUriComplete}\n\n` +
              `and check that it shows the code:  ${userCode}\n`
          : `\nTo sign in to ${where}, open this URL on any device:\n\n` +
              `  ${verificationUri}\n\n` +
              `and enter the code:  ${userCode}\n`,
      );
      showUser('Waiting for approval...');
    },
  });

  try {
    await Promise.race([flow, timeout]);
  } catch (error) {
    throw withRefusalHint(error, metadata.deviceAuthorizationEndpoint);
  } finally {
    if (timer) clearTimeout(timer);
  }

  await labelStoredTokens(storage, resourceIndicator(facts, platform));
}

/**
 * A device code request refused with a 403 / 407 and no OAuth error in the
 * body (cli-auth's request.failed) — what a refusing proxy answers — gets the
 * hint that a sandbox may be behind it. Anything else is returned unchanged.
 */
function withRefusalHint(
  error: unknown,
  endpoint: string | undefined,
): unknown {
  if (!isCliAuthError(error) || !endpoint) return error;
  const { code, data } = error as Error & {
    code?: string;
    data?: { endpoint?: string; status?: number };
  };
  if (
    code !== 'request.failed' ||
    data?.endpoint !== 'device_authorization' ||
    (data.status !== 403 && data.status !== 407)
  ) {
    return error;
  }
  return new Error(`${error.message}\n  ${refusedHint(hostOf(endpoint))}`, {
    cause: error,
  });
}

/**
 * No interactive login can complete here. Says which of the two reasons
 * applies, and — the part that is easy to get wrong — advice that actually
 * works on *this* host: with --host or a current host, an API key in the
 * environment is ignored outright (isSessionOnlyHost; see resolveConfig),
 * so "set <PREFIX>_API_KEY" alone would send the user in a circle. The host
 * has to stop being session-only first.
 *
 * "Authentication required" is load-bearing: isAuthErrorMessage() maps it to
 * exit 5.
 *
 * `deviceOffered` says whether the host advertises the device grant. It is
 * ruled out for 'no-endpoint'; only a 'ci' refusal can go either way, so only
 * there must the caller say.
 */
export function noInteractiveLogin(
  host: string,
  because: 'ci' | 'no-endpoint',
  opts: { deviceOffered?: boolean } = {},
): Error {
  // The no-endpoint case is reached two ways — auto, having already found no
  // browser, and --login-flow device, where a browser may well exist. Only the
  // first may say anything about the browser.
  const forcedDevice = getConfig().loginFlow === 'device';
  const reason =
    because === 'ci'
      ? 'this looks like a CI environment, where nobody can complete a sign-in'
      : forcedDevice
        ? `${host} does not offer the device code grant`
        : `no browser is available and ${host} does not offer the device code grant`;

  const key = prefixedEnvName('API_KEY');
  const hostVar = prefixedEnvName('HOST');
  const fix =
    getHostSource() === 'current'
      ? `Run "semantius use --clear", then set ${hostVar}=${host} and ${key}.`
      : isSessionOnlyHost()
        ? `Drop --host and set ${hostVar}=${host} with ${key} instead.`
        : `Set ${key} (or ${prefixedEnvName('JWT')}).`;
  // The host offers the device grant, and only the automatic choice stands in
  // the way: a CI environment. Forcing the grant skips that check, which is
  // the way in for a pipeline whose output reaches a person some other way.
  const deviceOffered = because === 'ci' && opts.deviceOffered === true;
  const device = deviceOffered
    ? [
        `  Or force the device code grant with "--login-flow device": it prints a URL and a code (on stderr) to enter on any other device, and waits up to ${DEVICE_LOGIN_TIMEOUT_MS / 60_000} minutes.`,
      ]
    : [];

  const error = new Error(
    [
      `Authentication required: cannot sign in to ${host} interactively — ${reason}.`,
      `  ${fix}`,
      ...device,
      `  A browser on this machine can still be used with "--login-flow browser" if one is reachable at ${DEFAULT_CALLBACKS.map((c) => c.port).join(' / ')} (e.g. over "ssh -L <port>:localhost:<port>").`,
    ].join('\n'),
  );
  // Reaches the shell as 5 (AUTH_ERROR) rather than the generic client error:
  // this is a missing credential, not a malformed command line.
  (error as Error & { exitCode?: number }).exitCode = ErrorCode.AUTH_ERROR;
  return error;
}

/**
 * Make the stored token set say what it actually holds: one host, one
 * audience, one access token.
 *
 * cli-auth's `login()` saves the token it has just obtained *without* the
 * options it obtained it with (`save(O)`, one argument — dist/index.js:349),
 * so a token minted for this host's audience is filed under the cache key that
 * means "no audience was requested". Left alone, one host ends up with two
 * entries for its single audience: the mislabelled login token, and the
 * correctly labelled one the first refresh produces. Every later lookup goes
 * by the label, so the mislabelled entry is a token waiting to be served to a
 * server that never asked for it.
 *
 * So put the login's token under the key for the audience it was really minted
 * for. Two things follow: the next command finds it instead of spending the
 * refresh token to mint a duplicate, and nothing is left behind for an
 * unlabelled lookup to find.
 *
 * Entries keyed for some *other* audience are dropped in the same pass: the
 * host's audience may have changed (or been withdrawn) since the last login,
 * and cli-auth merges into whatever is already stored rather than replacing
 * it, so they would otherwise outlive the session they belong to.
 */
async function labelStoredTokens(
  storage: ReturnType<typeof storageFor>,
  resource: string | undefined,
): Promise<void> {
  const stored = await storage.load();
  if (!stored?.tokens) return;
  const key = cacheKey(resource);

  // The token cli-auth just wrote under the empty key is this login's own, and
  // it supersedes everything already in the set: the refresh token it belongs
  // to has been replaced, so any older access token is an orphan whichever
  // audience it was for.
  const login = stored.tokens[''];
  const tokens = login
    ? { [key]: login }
    : Object.fromEntries(
        Object.entries(stored.tokens).filter(
          ([name]) => name === key || !name.startsWith('resource='),
        ),
      );

  if (
    Object.keys(tokens).length === Object.keys(stored.tokens).length &&
    Object.keys(tokens).every((name) => name in stored.tokens)
  ) {
    return;
  }
  debug(
    `Stored session holds one access token, keyed ${key || '(no audience)'}`,
  );
  await storage.save({ ...stored, tokens });
}

/**
 * RFC 9207: the `iss` on an authorization response must be the issuer of the
 * authorization server the request was sent to, compared as a plain string.
 * Returns what is wrong with it, or undefined when it is sound.
 *
 * The check is what stops a mix-up: a host whose metadata sends the browser to
 * one authorization server and the code to another token endpoint. PKCE does
 * not cover that, because the verifier goes to the same wrong endpoint.
 */
export function issuerMismatch(
  metadata: OAuthMetadata,
  callbackUrl: URL,
): string | undefined {
  const iss = callbackUrl.searchParams.get('iss');
  if (iss === null) {
    return metadata.issParameterSupported
      ? `the login callback carried no "iss", but ${metadata.issuer} promises one (authorization_response_iss_parameter_supported)`
      : undefined;
  }
  return iss === metadata.issuer
    ? undefined
    : `the login callback names issuer "${iss}", expected "${metadata.issuer}"`;
}

/** Revoke (best effort) and delete the stored session for this host. */
export async function logout(host: HostFacts): Promise<boolean> {
  const storage = storageFor(host.host);
  const stored = await storage.load();
  if (!stored) return false;

  // Discovery is worth a round trip only if there is something to revoke.
  // Where the login already cached the endpoints and they name no
  // revocation_endpoint — the common case on an IdP that publishes none —
  // there is nothing to ask for, and cli-auth would only clear the storage
  // this does.
  const cached = readCachedOAuthMetadata(host.host);
  if (cached && !cached.revocationEndpoint) {
    debug(`${host.host} publishes no revocation endpoint; clearing locally`);
    await storage.clear();
    return true;
  }

  // logout() revokes through the provider; without reachable endpoints the
  // local session must still go away. The client id may come from the platform
  // document, so read it — but only from the cache: a logout must not depend
  // on the instance still serving anything.
  try {
    const slot = readCachedPlatformConfig(host.host);
    const platform = slot ? configOrNull(slot) : null;
    const metadata = cached ?? (await getOAuthMetadata(host, { platform }));
    const auth = createAuth(host, storage, { metadata, platform });
    await auth.logout();
  } catch (error) {
    debug(`Revocation skipped: ${(error as Error).message}`);
    await storage.clear();
  }
  return true;
}

/**
 * The host a login can actually run against: any host with a CLI client id.
 * Self-hosted instances carry the fixed SELF_HOSTED_CLIENT_ID; cloud orgs get
 * theirs from the control plane.
 *
 * A cloud org's id is read from the control plane on every login, never from
 * the 24 h cache. A login is rare, and the cached id may be one the org no
 * longer has (its client recreated): the browser would then be sent to the
 * identity provider with a client it does not know, and the sign-in would end
 * in an error page the terminal cannot explain. The control plane being
 * briefly out of reach does not block a login, though: the cached record
 * stands in for it, as it always did.
 *
 * This is the pre-discovery gate, so it knows nothing about the platform
 * document: on a self-hosted host it is vacuous, and the id it approved is
 * replaced by the document's own a moment later (see effectiveClientId).
 */
async function requireLoginableHost(
  host: HostFacts,
  reach: LoginReach,
): Promise<HostFacts> {
  // Self-hosted client ids are fixed, so there is nothing to ask: only a build
  // without one lands in the throw.
  if (!isCloudHost(host.host)) {
    if (host.clientId) return host;
    throw new LoginUnavailableError(
      `OAuth login is not configured for ${host.host} (no CLI client id)`,
      `Use ${prefixedEnvName('API_KEY')} or ${prefixedEnvName('JWT')} for ${host.host}.`,
    );
  }

  let current = host;
  try {
    current = await resolveHostFacts(host.host, { reach, fresh: true });
  } catch (error) {
    if (!(error instanceof HostResolutionError && error.transient)) throw error;
    debug(
      `Control plane unavailable (${error.message}); logging in with the cached record for ${host.host}`,
    );
  }
  if (current.clientId) return current;

  throw new LoginUnavailableError(
    `OAuth login is not enabled for ${host.org ?? host.host} (no CLI client on the control plane)`,
    `Use ${prefixedEnvName('API_KEY')} for this organization, or ask Semantius support to enable CLI login.`,
  );
}

/** The loopback leg of a login: where it listens, and how it is verified. */
interface LoginFlow extends Callback {
  /** Returns what is wrong with the callback, or undefined when it is sound. */
  check: (callbackUrl: URL) => string | undefined;
}

/**
 * Everything about the host that had to be resolved before an Auth can exist.
 *
 * Passed in rather than resolved here so that one invocation cannot build an
 * Auth from a different snapshot than the one it checked: `login` used to
 * discover once for its callback check and again inside this function, and the
 * two agreed only because discovery happens to write a disk cache. On a
 * read-only filesystem they would not have.
 */
interface ResolvedHost {
  metadata: OAuthMetadata;
  platform: PlatformConfig | null;
}

/**
 * `flow` is the loopback leg of a login; `onTokenStatus` sees the HTTP status
 * of every answer from the token endpoint (see withTokenStatus).
 */
function createAuth(
  host: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resolved: ResolvedHost,
  opts: { flow?: LoginFlow; onTokenStatus?: (status: number) => void } = {},
): Auth {
  const { metadata, platform } = resolved;
  const { flow, onTokenStatus } = opts;
  const resource = resourceIndicator(host, platform);
  return createCliAuth({
    ...(flow
      ? {
          callbackPort: flow.port,
          callbackPath: flow.path,
          callbackSource: (res, result) => {
            const issuerError = flow.check(result.callbackUrl);
            const ok = result.success && !issuerError;
            debug(
              `Login callback: success=${result.success}${result.verifyError ? `, ${result.verifyError}` : ''}, iss=${result.callbackUrl.searchParams.get('iss') ?? '(none)'}${issuerError ? ` — rejected: ${issuerError}` : ''}`,
            );
            res.writeHead(ok ? 200 : 400, {
              'Content-Type': 'text/html; charset=utf-8',
            });
            res.end(
              ok
                ? `<h1>Signed in to ${host.host}</h1><p>You can close this tab and return to your terminal.</p>`
                : '<h1>Login failed</h1><p>You can close this tab; your terminal has the details.</p>',
            );
          },
        }
      : {}),
    strategy: 'authorization-code',
    ...sharedAuthConfig(host, storage, resolved, resource, onTokenStatus),
  });
}

/**
 * The parts of the cli-auth config that do not depend on the grant. Kept in
 * one place because the device-code path must agree with the loopback path on
 * every one of them — client id, scope, storage and resource especially: a
 * session stored by one grant is read back by the other (getSessionToken and
 * revoke both build an authorization-code Auth), and "one host, one audience"
 * only holds if `resource` is identical.
 *
 * `deviceAuthorizationEndpoint` is included for both. cli-auth ignores it
 * under authorization-code and *requires* it under device-code, and building
 * the metadata in one place is what stops the device grant from being wired up
 * correctly everywhere except here — this object is rebuilt field by field, so
 * anything not named is silently dropped.
 */
function sharedAuthConfig(
  host: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resolved: ResolvedHost,
  resource: string | undefined,
  onTokenStatus?: (status: number) => void,
  reach?: LoginReach,
) {
  const { metadata, platform } = resolved;
  const device =
    reach && metadata.deviceAuthorizationEndpoint
      ? { endpoint: metadata.deviceAuthorizationEndpoint, reach }
      : undefined;
  return {
    provider: {
      metadata: {
        authorizationEndpoint: metadata.authorizationEndpoint,
        tokenEndpoint: metadata.tokenEndpoint,
        revocationEndpoint: metadata.revocationEndpoint,
        ...(metadata.deviceAuthorizationEndpoint
          ? {
              deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
            }
          : {}),
      },
    },
    clientId: effectiveClientId(host, platform),
    scope: buildScope(metadata, platform),
    storage,
    tokenRefreshThreshold: TOKEN_REFRESH_THRESHOLD_S,
    fetch: tokenLoggingFetch(metadata.tokenEndpoint, onTokenStatus, device),
    ...(resource ? { resource } : {}),
  };
}

/**
 * The device code grant (RFC 8628), for a host with no usable browser. No
 * loopback server and no callback, so none of the flow/callback options apply
 * — and neither does the RFC 9207 issuer check that rides on the callback,
 * which is why provider.ts binds the device endpoint to the issuer's origin
 * during discovery instead. The code request goes through the login's
 * `reach`; the polls that follow do not.
 */
function createDeviceAuth(
  host: HostFacts,
  storage: ReturnType<typeof storageFor>,
  resolved: ResolvedHost,
  reach: LoginReach,
): DeviceAuth {
  const resource = resourceIndicator(host, resolved.platform);
  return createCliAuth({
    strategy: 'device-code',
    ...sharedAuthConfig(host, storage, resolved, resource, undefined, reach),
  });
}

/**
 * The client id to sign in with: the platform document's, or the one host
 * resolution supplied (the control plane's on cloud, the fixed legacy id on a
 * self-hosted instance that publishes no document).
 *
 * Throwing here is what keeps a missing id from being posted as the literal
 * string "null" and coming back as an opaque `unauthorized_client`.
 */
function effectiveClientId(
  host: HostFacts,
  platform: PlatformConfig | null,
): string {
  const clientId = platform?.clientId ?? host.clientId;
  if (!clientId) {
    throw new LoginUnavailableError(
      `OAuth login is not configured for ${host.host} (no CLI client id)`,
      `Use ${prefixedEnvName('API_KEY')} or ${prefixedEnvName('JWT')} for ${host.host}.`,
    );
  }
  return clientId;
}

/**
 * A `fetch` that records each request to the token endpoint. cli-auth performs
 * the refresh and the code exchange inside `getToken()`, so wrapping its fetch
 * is the only place the CLI can observe that a credential was actually spent —
 * and telling "served from cache" apart from "minted a new token" is exactly
 * what the log was missing.
 *
 * Only the token endpoint is logged, and only its grant type: the request body
 * carries the refresh token or the authorization code, and is never recorded.
 *
 * It is also where the CLI learns what cli-auth does not pass on: the status of
 * the token endpoint's answer (to `onTokenStatus`, see withTokenStatus), and
 * which server a request that got no answer at all was for — every request
 * cli-auth makes, not only the token endpoint's, fails as
 * AuthServerUnreachableError then.
 *
 * `device`, during a device login, routes the device code request through the
 * login's LoginReach: announced, nudged and limited, and when it fails, its
 * error says that no sign-in code was issued.
 *
 * A refresh has a time limit, its body included: it holds the session's lock,
 * so one that never ends would hold up every other command as well. A login's
 * token requests are limited by the login itself.
 */
function tokenLoggingFetch(
  tokenEndpoint: string,
  onTokenStatus?: (status: number) => void,
  device?: { endpoint: string; reach: LoginReach },
): typeof fetch {
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (device && url === device.endpoint) {
      try {
        return await device.reach.fetch(url, init, {
          announce: `Requesting a sign-in code from ${hostOf(url)}...`,
        });
      } catch (error) {
        if (!(error instanceof LoginReachError)) throw error;
        const first = error.timedOut
          ? `${error.describe(url)}, so no sign-in code was issued.`
          : `could not reach ${url}, so no sign-in code was issued: ${(error.cause as Error)?.message ?? error.cause}`;
        throw new AuthServerUnreachableError(
          url,
          error,
          `${first}\n  ${blockedHint(hostOf(url), error.timedOut)}`,
        );
      }
    }
    if (url !== tokenEndpoint) {
      try {
        return await globalThis.fetch(input, init);
      } catch (error) {
        throw new AuthServerUnreachableError(url, error);
      }
    }

    const grant = grantType(init?.body);
    const limitMs =
      grant === 'refresh_token'
        ? (getConfig().connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
        : 0;
    const signal = limitMs > 0 ? AbortSignal.timeout(limitMs) : init?.signal;
    const started = Date.now();
    debug(`Token request: POST ${url} (grant_type=${grant})`);
    try {
      const response = await bufferResponse(
        await globalThis.fetch(input, { ...init, signal }),
      );
      const durationMs = Date.now() - started;
      logTokenEvent({
        grant,
        url,
        outcome: response.ok ? 'success' : 'failure',
        status: response.status,
        durationMs,
      });
      debug(`Token request: ${response.status} in ${durationMs} ms`);
      onTokenStatus?.(response.status);
      return response;
    } catch (error) {
      logTokenEvent({
        grant,
        url,
        outcome: 'failure',
        durationMs: Date.now() - started,
        error: (error as Error).message,
      });
      throw new AuthServerUnreachableError(url, error);
    }
  }) as typeof fetch;
}

/** The grant_type of a token request, read without retaining the body. */
function grantType(
  body: unknown,
): 'refresh_token' | 'authorization_code' | 'other' {
  const text =
    typeof body === 'string'
      ? body
      : body instanceof URLSearchParams
        ? body.toString()
        : '';
  const grant = new URLSearchParams(text).get('grant_type');
  return grant === 'refresh_token' || grant === 'authorization_code'
    ? grant
    : 'other';
}

/**
 * RFC 8707 resource indicator, sent on the token requests (cli-auth never puts
 * it on the authorize URL).
 *
 * Without it the tenant's auth server issues a token for the MCP server
 * (`aud: [<host>/mcp, …/userinfo]`) and PostgREST rejects it with "required
 * audience not found". `tenant://<tenant id>` is the audience the API-key
 * tokens carry as well, and the only resource a cloud tenant accepts. A
 * self-hosted instance names its own in its platform document; an instance
 * that publishes none has no audience to ask for.
 */
function resourceIndicator(
  host: HostFacts,
  platform: PlatformConfig | null,
): string | undefined {
  return host.tenantId ? `tenant://${host.tenantId}` : platform?.audience;
}

/**
 * Every getToken() passes the indicator explicitly: cli-auth keys its token
 * cache by the per-call options, not by the config's default, so without it a
 * token cached for another audience (or from an older version) would be
 * served unchanged until it expires.
 */
function tokenOptions(resource: string | undefined): { resource?: string } {
  return resource ? { resource } : {};
}

// ============================================================================
// Loopback callback
// ============================================================================

/**
 * The first candidate whose port is free. The candidates are the redirect URIs
 * the instance registered, so this cannot invent one: an unregistered
 * redirect_uri is rejected by the authorization server.
 */
function pickCallback(candidates: ReadonlyArray<Callback>): Callback {
  for (const candidate of candidates) {
    try {
      const probe = Bun.listen({
        hostname: '127.0.0.1',
        port: candidate.port,
        socket: { data() {} },
      });
      probe.stop(true);
      return candidate;
    } catch {
      debug(`Callback port ${candidate.port} is in use`);
    }
  }
  throw new LoginFailedError(
    `every registered callback port is in use (${candidates.map((c) => c.port).join(', ')})`,
  );
}

/**
 * Best effort: the URL is printed too, so a failure here is not fatal.
 *
 * Windows goes through rundll32, not `cmd /c start`: cmd splits its command
 * line at the unquoted "&" of the query string, so `start` would open the
 * authorize URL truncated after the first parameter.
 */
/**
 * 'failed' only when the launcher itself could not be started. A zero exit is
 * not proof a browser appeared — rundll32 exits 0 with nothing registered, and
 * macOS `open` returns 0 for a session nobody can see — so the child is never
 * awaited: under some Linux handlers xdg-open stays alive for the browser's
 * lifetime, and waiting on it would trade a 5-minute stall for a longer one.
 */
type BrowserLaunch = 'ok' | 'failed' | 'unknown';

function openBrowser(url: string): BrowserLaunch {
  const cmd =
    process.platform === 'win32'
      ? ['rundll32', 'url.dll,FileProtocolHandler', url]
      : process.platform === 'darwin'
        ? ['open', url]
        : ['xdg-open', url];
  try {
    const child = Bun.spawn(cmd, {
      stdout: 'ignore',
      stderr: 'ignore',
      stdin: 'ignore',
    });
    // A launcher that is missing or immediately rejects the URL is the case
    // worth reporting; anything still running is treated as success.
    child.exited.then((code) => {
      if (code !== 0) debug(`${cmd[0]} exited ${code}`);
    });
    return 'unknown';
  } catch (error) {
    debug(`Could not open a browser: ${(error as Error).message}`);
    return 'failed';
  }
}
