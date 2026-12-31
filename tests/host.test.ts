/**
 * Tests for host / server resolution (src/host.ts) and the host-related CLI
 * surface: --host precedence, cloud control-plane lookup and its on-disk
 * cache, self-hosted facts, org propagation, the relaxed startup gate, and the
 * --crud-mcp / cube errors on self-hosted hosts.
 *
 * fetch is stubbed and the host cache is redirected to a temp dir, so nothing
 * here touches the network or the real user config dir.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCredentialSource } from '../src/auth/token';
import {
  getDefaultConfig,
  getMissingRequiredEnvVars,
  isSessionOnlyHost,
} from '../src/config';
import {
  HOST_CACHE_TTL_MS,
  deleteHostCache,
  getHost,
  getHostCachePath,
  getHostMode,
  getHostSource,
  hostAliasNote,
  hostBaseUrl,
  normalizeHost,
  resolveHost,
  setHostCacheDirForTests,
} from '../src/host';
import { setCurrentHost, setHostsIndexDirForTests } from '../src/hosts-index';
import { formatServerDetails } from '../src/output';
import {
  configForTests,
  configView,
  serversForTests,
} from './helpers/config';

const RECORD = {
  id: '0123456789abcdef0123456789abcdef',
  name: 'Acme',
  logo: null,
  postgrest_url: 'https://ep-test.apirest.example.neon.tech/neondb/rest/v1/',
  client_id: 'web-client-id',
  client_id_cli: 'cli-client-id',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('host resolution', () => {
  let originalFetch: typeof fetch;
  let cacheDir: string;
  let hostsIndexDir: string;

  /** Replace fetch; returns the list of requested URLs. */
  function stubFetch(
    handler: (url: string) => Response | Promise<Response>,
  ): string[] {
    const calls: string[] = [];
    globalThis.fetch = (async (input: URL | Request | string) => {
      calls.push(String(input));
      return handler(String(input));
    }) as typeof fetch;
    return calls;
  }

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'semantius-host-test-'));
    setHostCacheDirForTests(cacheDir);
    // Redirected for every test in this describe block, not just the "current
    // host" one below: getHost() now checks the current host (hosts.json)
    // right after --host/--token, so a real stored current host on the
    // machine running these tests would otherwise leak into every scenario
    // here that expects it to fall through to the environment / .env layers.
    hostsIndexDir = await mkdtemp(join(tmpdir(), 'semantius-host-index-test-'));
    setHostsIndexDirForTests(hostsIndexDir);
    await configForTests();
    originalFetch = globalThis.fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    setHostCacheDirForTests(undefined);
    setHostsIndexDirForTests(undefined);
    await rm(cacheDir, { recursive: true, force: true });
    await rm(hostsIndexDir, { recursive: true, force: true });
  });

  describe('normalizeHost', () => {
    test('a host is a bare hostname: https:// / http:// and trailing slashes are stripped', () => {
      expect(normalizeHost('acme.semantius.cloud')).toBe(
        'acme.semantius.cloud',
      );
      expect(normalizeHost('https://acme.semantius.cloud/')).toBe(
        'acme.semantius.cloud',
      );
      expect(normalizeHost('http://acme.semantius.cloud')).toBe(
        'acme.semantius.cloud',
      );
    });

    test('keeps a non-default port, drops the default one, lowercases', () => {
      expect(normalizeHost('https://Semantius.Example.com:8443/')).toBe(
        'semantius.example.com:8443',
      );
      expect(normalizeHost('https://x.example.com:443//')).toBe(
        'x.example.com',
      );
      expect(normalizeHost('localhost:3000')).toBe('localhost:3000');
    });

    test('maps the web-app / MCP / analytics names of a cloud org to <org>.semantius.cloud', () => {
      expect(normalizeHost('cli1-bb82.semantius.app')).toBe(
        'cli1-bb82.semantius.cloud',
      );
      expect(normalizeHost('https://acme.semantius.app/')).toBe(
        'acme.semantius.cloud',
      );
      expect(normalizeHost('acme.semantius.ai')).toBe('acme.semantius.cloud');
      expect(normalizeHost('acme.semantius.io')).toBe('acme.semantius.cloud');
    });

    test('a login names the cloud API host an org alias maps to, and only then', () => {
      expect(hostAliasNote('https://Tests.semantius.app/')).toBe(
        'tests.semantius.app is the Semantius web app; the CLI uses its API host, tests.semantius.cloud.',
      );
      expect(hostAliasNote('acme.semantius.ai')).toBe(
        'acme.semantius.ai is the Semantius cloud MCP server; the CLI uses its API host, acme.semantius.cloud.',
      );
      expect(hostAliasNote('acme.semantius.cloud')).toBeNull();
      expect(hostAliasNote('semantius.example.com')).toBeNull();
      expect(hostAliasNote('localhost:3000')).toBeNull();
      expect(hostAliasNote('https://acme.semantius.app/api')).toBeNull();
    });

    test('rejects other schemes, paths, queries and credentials', () => {
      expect(() => normalizeHost('ftp://x.example.com')).toThrow(
        'INVALID_HOST',
      );
      expect(() => normalizeHost('https://x.example.com/api')).toThrow(
        'INVALID_HOST',
      );
      expect(() => normalizeHost('https://x.example.com/?a=1')).toThrow(
        'INVALID_HOST',
      );
      expect(() => normalizeHost('https://u:p@x.example.com')).toThrow(
        'INVALID_HOST',
      );
    });

    test('HTTPS everywhere, plain HTTP only for loopback hosts', () => {
      expect(hostBaseUrl('x.example.com')).toBe('https://x.example.com');
      expect(hostBaseUrl('x.example.com:8443')).toBe(
        'https://x.example.com:8443',
      );
      expect(hostBaseUrl('localhost:3000')).toBe('http://localhost:3000');
      expect(hostBaseUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
      expect(hostBaseUrl('[::1]:8080')).toBe('http://[::1]:8080');
    });
  });

  describe('precedence', () => {
    test('--host beats SEMANTIUS_HOST beats the org default', async () => {
      await configForTests({
        env: {
          SEMANTIUS_ORG: 'org-default',
          SEMANTIUS_HOST: 'env.example.com',
        },
        host: 'flag.example.com',
      });
      expect(getHost()).toBe('flag.example.com');

      await configForTests({ host: undefined });
      expect(getHost()).toBe('env.example.com');

      await configForTests({ env: { SEMANTIUS_HOST: undefined } });
      expect(getHost()).toBe('org-default.semantius.cloud');
    });

    test('no host at all → null', () => {
      expect(getHost()).toBeNull();
      expect(getHostMode()).toBeNull();
    });

    describe('.env layer', () => {
      let projectDir: string;

      beforeEach(async () => {
        projectDir = await mkdtemp(join(tmpdir(), 'semantius-host-env-'));
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=dotenv.example.com\nSEMANTIUS_ORG=dotenv-org\n',
        );
      });

      afterEach(async () => {
        await rm(projectDir, { recursive: true, force: true });
      });

      test('a project .env HOST beats the org default', async () => {
        await configForTests({ cwd: projectDir });
        expect(getHost()).toBe('dotenv.example.com');
      });

      test('shell SEMANTIUS_HOST beats the project .env', async () => {
        await configForTests({
          env: { SEMANTIUS_HOST: 'shell.example.com' },
          cwd: projectDir,
        });
        expect(getHost()).toBe('shell.example.com');
      });

      test('--host beats the project .env', async () => {
        await configForTests({
          host: 'https://flag.example.com',
          cwd: projectDir,
        });
        expect(getHost()).toBe('flag.example.com');
      });
    });
  });

  describe('credential binding and conflicts', () => {
    // A credential's org resolves the host exactly like a bare ${PREFIX}_ORG
    // would, so its source is the same fixed 'org' string regardless of which
    // layer (shell / local .env / global .env) the credential itself sits in
    // — unlike a resolved *host* value, which distinguishes 'env' (shell)
    // from `dotenv:<path>` (a .env file). See host.ts's HostSource docstring.

    test('an org-prefixed API key alone binds the host, source "org"', async () => {
      await configForTests({ env: { SEMANTIUS_API_KEY: 'acme:sk-secret' } });
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('org');
      // The value is stripped for actual use, same as before this feature.
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-secret');
    });

    test('an org-prefixed JWT alone binds the host, source "org"', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' } });
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('org');
    });

    test('a --token argument binds the host, source "token"', async () => {
      await configForTests({ token: 'acme:eyJ.e30.sig' });
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('token');
    });

    test('a --token argument wins over an org-prefixed env credential', async () => {
      await configForTests({
        env: { SEMANTIUS_JWT: 'env-org:eyJ.e30.sig' },
        token: 'token-org:eyJ.e30.sig',
      });
      expect(getHost()).toBe('token-org.semantius.cloud');
      expect(getHostSource()).toBe('token');
    });

    test('a JWT-prefixed org wins over an API-key-prefixed org for the binding', async () => {
      await configForTests({
        env: {
          SEMANTIUS_API_KEY: 'from-key:sk-secret',
          SEMANTIUS_JWT: 'from-jwt:eyJ.e30.sig',
        },
      });
      expect(getHost()).toBe('from-jwt.semantius.cloud');
    });

    test('an org-prefixed credential in a project .env still resolves the host, source "org"', async () => {
      const projectDir = await mkdtemp(join(tmpdir(), 'semantius-host-bind-'));
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_API_KEY=acme:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });
        expect(getHost()).toBe('acme.semantius.cloud');
        expect(getHostSource()).toBe('org');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test("a bare ${PREFIX}_HOST from a project .env has source dotenv:<path> (unlike a credential's org)", async () => {
      const projectDir = await mkdtemp(join(tmpdir(), 'semantius-host-bind-'));
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=dotenv.example.com\n',
        );
        await configForTests({ cwd: projectDir });
        expect(getHost()).toBe('dotenv.example.com');
        expect(getHostSource()).toMatch(/^dotenv:.*\.env$/);
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('a bare shell SEMANTIUS_ORG is not clobbered by an org-prefixed credential at a later .env layer, and that credential is suppressed', async () => {
      // Regression test: a credential's "org:" prefix used to overwrite
      // ${PREFIX}_ORG unconditionally, wherever that credential's own var
      // lived — so a legitimate shell-set ORG could be silently clobbered by
      // an unrelated, lower-precedence .env file's stale credential. A
      // binding never writes ${PREFIX}_ORG: resolveConfig sets it only from
      // the host that won.
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-suppress-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_API_KEY=later-org:sk-secret\n',
        );
        await configForTests({
          env: { SEMANTIUS_ORG: 'shell-org' }, // resolves first, at the shell layer
          cwd: projectDir,
        });

        expect(getHost()).toBe('shell-org.semantius.cloud');
        expect(getHostSource()).toBe('org');
        // The .env's API key was never reached, and is actively suppressed —
        // not just skipped for the conflict check — so it can't be silently
        // sent to a host it was never configured for.
        expect(configView().credential).toBeNull();
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('an org-bound shell credential resolves first; a credential at a later .env layer is suppressed', async () => {
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-suppress-2-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_API_KEY=later-org:sk-secret\n',
        );
        await configForTests({
          env: { SEMANTIUS_JWT: 'shell-org:eyJ.e30.sig' },
          cwd: projectDir,
        });

        expect(getHost()).toBe('shell-org.semantius.cloud');
        expect(getHostSource()).toBe('org');
        expect(configView().credential).toEqual({
          kind: 'jwt',
          value: 'eyJ.e30.sig',
        });
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('both a JWT and an API key at an unreached later layer are suppressed, not just whichever credentialAt would prefer', async () => {
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-suppress-both-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_JWT=later-jwt-org:eyJ.e30.sig\nSEMANTIUS_API_KEY=later-key-org:sk-secret\n',
        );
        await configForTests({
          env: { SEMANTIUS_ORG: 'shell-org' }, // resolves first, at the shell layer
          cwd: projectDir,
        });

        expect(getHost()).toBe('shell-org.semantius.cloud');
        expect(configView().credential).toBeNull();
        expect(configView().vars.SEMANTIUS_JWT).toBe('');
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('a bare ORG agreeing with a same-layer credential (even in a different case) is not a conflict', async () => {
      await configForTests({
        env: { SEMANTIUS_ORG: 'ACME', SEMANTIUS_JWT: 'acme:eyJ.e30.sig' },
      });
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('org');
    });

    test('a bare ORG disagreeing with a same-layer credential is a HOST_CONFLICT, not a silent pick either way', async () => {
      // Regression test: Bun auto-loads the cwd's .env before the CLI's own
      // code runs, so loadEnvFile can only *guess* (by matching values) that
      // an already-set variable came from the file it's reading rather than
      // the shell — a guess good enough for the "(from <file>)" of an error,
      // and trusted the same way for layer attribution too (the common case:
      // the cwd's .env, which is exactly what Bun's auto-load already read).
      // The residual risk that guess carries — the shell coincidentally
      // exporting the same value a project's own .env also happens to carry,
      // next to a differently-bound credential — is what this test pins down:
      // chooseHost must not silently prefer either side, the same way it
      // refuses to for ${PREFIX}_HOST.
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-shell-match-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_ORG=acme\nSEMANTIUS_JWT=other-org:eyJ.e30.sig\n',
        );
        await configForTests({
          // Simulates Bun's own auto-load already having set this exact value
          // before the CLI reads any .env — indistinguishable, by
          // value alone, from a genuine shell export of the same org.
          env: { SEMANTIUS_ORG: 'acme' },
          cwd: projectDir,
        });

        expect(() => getHost()).toThrow(/^Error \[HOST_CONFLICT\]:/);
        expect(() => getHost()).toThrow(
          /SEMANTIUS_JWT \(from .*\.env\) is bound to other-org\.semantius\.cloud, but SEMANTIUS_ORG \(from .*\.env\) names acme\.semantius\.cloud/,
        );
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('a bound credential is the host when nothing else names one', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' } });
      expect(getHost()).toBe('acme.semantius.cloud');
    });

    test('--host wins over a credential bound at a lower-precedence layer, even naming a different org (never reached, so never a conflict)', async () => {
      await configForTests({
        env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' },
        host: 'other.semantius.cloud',
      });
      expect(getHost()).toBe('other.semantius.cloud');
      expect(getHostSource()).toBe('flag');
    });

    test('a --token argument alone normalizes a mixed-case org to lowercase', async () => {
      await configForTests({ token: 'Acme:eyJ.e30.sig' });
      expect(getHost()).toBe('acme.semantius.cloud');
    });

    test('SEMANTIUS_HOST naming a DIFFERENT host than the binding is HOST_CONFLICT, naming both and the origin', async () => {
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-conflict-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=other.example.com\nSEMANTIUS_API_KEY=acme:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });
        expect(() => getHost()).toThrow(/^Error \[HOST_CONFLICT\]:/);
        expect(() => getHost()).toThrow(
          /SEMANTIUS_API_KEY \(from .*\.env\) is bound to acme\.semantius\.cloud, but SEMANTIUS_HOST \(from .*\.env\) names other\.example\.com/,
        );
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('SEMANTIUS_HOST naming the SAME host via an alias / different case is not a same-layer conflict', async () => {
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-conflict-alias-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          // .app is the web-app alias for the managed cloud, and the org's
          // case differs from the credential's — both sides normalize before
          // comparison (normalizeHost / orgToHost), so this must not conflict.
          'SEMANTIUS_HOST=ACME.semantius.app\nSEMANTIUS_API_KEY=acme:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });
        expect(getHost()).toBe('acme.semantius.cloud');
        expect(getHostSource()).toMatch(/^dotenv:.*\.env$/);
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('a same-layer API key conflict is still caught even when a matching JWT is also set (checkSameLayerConflict checks every credential, not just the JWT-preferred one)', async () => {
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-conflict-apikey-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=acme.semantius.cloud\nSEMANTIUS_JWT=acme:eyJ.e30.sig\nSEMANTIUS_API_KEY=other-org:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });
        // credentialAt() alone (JWT-preferred) would see only the matching
        // JWT and miss the API key's conflicting org entirely.
        expect(() => getHost()).toThrow(/^Error \[HOST_CONFLICT\]:/);
        expect(() => getHost()).toThrow(
          /SEMANTIUS_API_KEY \(from .*\.env\) is bound to other-org\.semantius\.cloud, but SEMANTIUS_HOST \(from .*\.env\) names acme\.semantius\.cloud/,
        );
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('getMissingRequiredEnvVars is empty for a binding alone (no ORG, no HOST)', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' } });
      expect(getMissingRequiredEnvVars()).toEqual([]);
    });

    test('getMissingRequiredEnvVars is empty (not throwing) when getHost() would throw a same-layer conflict', async () => {
      // Both in one project .env: the same layer.
      const projectDir = await mkdtemp(
        join(tmpdir(), 'semantius-host-conflict-missing-'),
      );
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=other.example.com\nSEMANTIUS_JWT=acme:eyJ.e30.sig\n',
        );
        await configForTests({ cwd: projectDir });
        expect(getMissingRequiredEnvVars()).toEqual([]);
        expect(() => getHost()).toThrow('HOST_CONFLICT');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('propagateOrg writes the bound org', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' } });
      expect(configView().vars.SEMANTIUS_ORG).toBe('acme');
    });
  });

  describe('current host', () => {
    test('the current host alone resolves it, source "current"', async () => {
      setCurrentHost('acme.semantius.cloud');
      await configForTests();
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('current');
    });

    // The core behavior change this describe block exists to pin down: under
    // the old design the stored host was the LAST rung (env/.env always won);
    // now `semantius use` is meant to be the ultimate decision until changed,
    // so it must beat the shell environment instead of losing to it.
    test('the current host beats SEMANTIUS_ORG and SEMANTIUS_HOST from the shell', async () => {
      setCurrentHost('acme.semantius.cloud');
      await configForTests({
        env: { SEMANTIUS_ORG: 'other', SEMANTIUS_HOST: 'other.example.com' },
      });
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('current');
    });

    test('--host beats the current host', async () => {
      setCurrentHost('acme.semantius.cloud');
      await configForTests({ host: 'other.example.com' });
      expect(getHost()).toBe('other.example.com');
      expect(getHostSource()).toBe('flag');
    });

    test('a --token argument beats the current host', async () => {
      setCurrentHost('acme.semantius.cloud');
      await configForTests({ token: 'other:eyJ.e30.sig' });
      expect(getHost()).toBe('other.semantius.cloud');
      expect(getHostSource()).toBe('token');
    });

    test('no current host and nothing else → null, same as before', () => {
      expect(getHost()).toBeNull();
      expect(getHostSource()).toBeNull();
    });

    test('getMissingRequiredEnvVars is empty when only the current host supplies it', async () => {
      setCurrentHost('acme.semantius.cloud');
      await configForTests();
      expect(getMissingRequiredEnvVars()).toEqual([]);
    });
  });

  describe('cloud hosts', () => {
    test('resolves the control-plane record into host facts', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      const calls = stubFetch(() => json(RECORD));

      const facts = await resolveHost();

      expect(calls).toEqual(['https://api.semantius.cloud/organization/acme']);
      expect(facts).toEqual({
        mode: 'cloud',
        host: 'acme.semantius.cloud',
        org: 'acme',
        tenantId: RECORD.id,
        postgrestUrl:
          'https://ep-test.apirest.example.neon.tech/neondb/rest/v1',
        discoveryUrl:
          'https://acme.semantius.cloud/.well-known/oauth-protected-resource',
        tokenExchange: {
          method: 'POST',
          url: 'https://acme.semantius.cloud/token',
        },
        clientId: 'cli-client-id',
        apiBaseUrl: 'https://acme.semantius.ai',
        uiBaseUrl: 'https://acme.semantius.app',
      });
    });

    test('--host <org>.semantius.cloud is cloud with that org', async () => {
      await configForTests({
        env: { SEMANTIUS_ORG: 'other' },
        host: 'acme.semantius.cloud',
      });
      const calls = stubFetch(() => json(RECORD));
      const facts = await resolveHost();
      expect(facts.mode).toBe('cloud');
      expect(facts.org).toBe('acme');
      expect(calls).toEqual(['https://api.semantius.cloud/organization/acme']);
    });

    test('writes a cache without secrets and serves the next resolution from it', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      stubFetch(() => json(RECORD));
      const first = await resolveHost();

      const path = getHostCachePath('acme.semantius.cloud');
      expect(path).toBe(join(cacheDir, 'acme.semantius.cloud.json'));
      const cached = JSON.parse(await readFile(path, 'utf8'));
      expect(Object.keys(cached.record).sort()).toEqual([
        'client_id_cli',
        'id',
        'postgrest_url',
      ]);
      if (process.platform !== 'win32') {
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }

      // New process (in-memory memo cleared): the cache answers, no fetch.
      setHostCacheDirForTests(cacheDir);
      const calls = stubFetch(() => {
        throw new Error('network must not be used on a cache hit');
      });
      expect(await resolveHost()).toEqual(first);
      expect(calls).toEqual([]);
    });

    test('an expired cache entry (older than 24 h) is refetched', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      const path = getHostCachePath('acme.semantius.cloud');
      await writeFile(
        path,
        JSON.stringify({
          fetched_at: new Date(
            Date.now() - HOST_CACHE_TTL_MS - 1000,
          ).toISOString(),
          record: {
            id: 'stale',
            postgrest_url: 'https://stale.example/rest',
            client_id_cli: null,
          },
        }),
      );
      const calls = stubFetch(() => json(RECORD));
      const facts = await resolveHost();
      expect(calls.length).toBe(1);
      expect(facts.tenantId).toBe(RECORD.id);
    });

    test('deleteHostCache (the --reset-cache action) forces a refetch', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      stubFetch(() => json(RECORD));
      await resolveHost();
      const path = deleteHostCache('acme.semantius.cloud');
      expect(existsSync(path)).toBe(false);

      const calls = stubFetch(() => json(RECORD));
      await resolveHost();
      expect(calls.length).toBe(1);
    });

    test('parallel resolutions share one control-plane request', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      const calls = stubFetch(() => json(RECORD));
      await Promise.all([resolveHost(), resolveHost(), resolveHost()]);
      expect(calls.length).toBe(1);
    });

    test('unknown org → HOST_RESOLUTION_FAILED', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'nope' } });
      stubFetch(() => new Response('not found', { status: 404 }));
      await expect(resolveHost()).rejects.toThrow(
        /^Error \[HOST_RESOLUTION_FAILED\]: organization "nope" not found/,
      );
    });

    test('server error and unreachable control plane → HOST_RESOLUTION_FAILED', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      stubFetch(() => new Response('boom', { status: 502 }));
      await expect(resolveHost()).rejects.toThrow(
        /^Error \[HOST_RESOLUTION_FAILED\]: .*returned 502/,
      );

      stubFetch(() => {
        throw new Error('getaddrinfo ENOTFOUND api.semantius.cloud');
      });
      await expect(resolveHost()).rejects.toThrow(
        /^Error \[HOST_RESOLUTION_FAILED\]: could not reach the Semantius control plane/,
      );
    });

    test('a record without postgrest_url → HOST_RESOLUTION_FAILED', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
      stubFetch(() => json({ id: 'x', name: 'Acme' }));
      await expect(resolveHost()).rejects.toThrow('HOST_RESOLUTION_FAILED');
    });

    test('no host configured → HOST_RESOLUTION_FAILED naming ORG and --host', async () => {
      await expect(resolveHost()).rejects.toThrow(
        'set SEMANTIUS_ORG or --host',
      );
    });
  });

  describe('self-hosted hosts', () => {
    test('--host https://x.example.com resolves from fixed paths without network', async () => {
      await configForTests({ host: 'https://x.example.com' });
      const calls = stubFetch(() => {
        throw new Error('self-hosted resolution must not fetch');
      });

      const facts = await resolveHost();

      expect(calls).toEqual([]);
      expect(facts).toEqual({
        mode: 'selfhosted',
        host: 'x.example.com',
        org: null,
        tenantId: null,
        postgrestUrl: 'https://x.example.com/rest',
        discoveryUrl:
          'https://x.example.com/.well-known/oauth-protected-resource',
        tokenExchange: {
          method: 'GET',
          url: 'https://x.example.com/api/auth/token',
        },
        clientId: 'semantius-cli',
        apiBaseUrl: 'https://x.example.com/api',
        uiBaseUrl: 'https://x.example.com',
      });
      expect(existsSync(getHostCachePath('x.example.com'))).toBe(false);
    });

    test('any host outside the Semantius cloud domains is self-hosted', async () => {
      await configForTests({ host: 'x.example.com' });
      expect(getHostMode()).toBe('selfhosted');
      await configForTests({ host: 'acme.semantius.cloud' });
      expect(getHostMode()).toBe('cloud');
      // The web-app name of a cloud org is mapped, not treated as self-hosted.
      await configForTests({ host: 'acme.semantius.app' });
      expect(getHostMode()).toBe('cloud');
      expect(getHost()).toBe('acme.semantius.cloud');
    });

    test('the default config has no cube server', async () => {
      await configForTests({ host: 'https://x.example.com' });
      const config = getDefaultConfig();
      expect(Object.keys(config.mcpServers)).toEqual(['crud']);
      expect(config.mcpServers.crud).toEqual({ postgrest: true });
    });
  });

  describe('org propagation', () => {
    test('a cloud --host overrides SEMANTIUS_ORG', async () => {
      await configForTests({
        env: { SEMANTIUS_ORG: 'from-dotenv' },
        host: 'acme.semantius.cloud',
      });
      expect(configView().vars.SEMANTIUS_ORG).toBe('acme');
    });

    test('a cloud SEMANTIUS_HOST sets an unset SEMANTIUS_ORG', async () => {
      await configForTests({
        env: { SEMANTIUS_HOST: 'https://acme.semantius.cloud' },
      });
      expect(configView().vars.SEMANTIUS_ORG).toBe('acme');
    });

    test('a self-hosted host leaves SEMANTIUS_ORG alone', async () => {
      // SEMANTIUS_HOST, not --host: with --host the environment's org is not
      // used at all (session-only), so there would be nothing left to keep.
      await configForTests({
        env: {
          SEMANTIUS_ORG: 'keep',
          SEMANTIUS_HOST: 'https://x.example.com',
        },
      });
      expect(configView().vars.SEMANTIUS_ORG).toBe('keep');
    });

    // Regression: the org derived from the host used to be written with no
    // source attribution, so the next resolution read it as a *shell* value,
    // resolved at the shell layer, and suppressed the .env's own org-bound
    // credential as "never reached". The configuration is now resolved once:
    // the host, then the credential and the org that follow from it.

    test("a .env's org-bound API key survives propagateOrg (source org)", async () => {
      const projectDir = await mkdtemp(join(tmpdir(), 'semantius-host-prop-'));
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_API_KEY=acme:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });

        expect(isSessionOnlyHost()).toBe(false);
        expect(configView().vars.SEMANTIUS_ORG).toBe('acme');
        expect(getHost()).toBe('acme.semantius.cloud');
        expect(getHostSource()).toBe('org');
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-secret');
        expect(getCredentialSource()).toBe('apikey');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test("a .env's cloud HOST keeps its dotenv source after propagateOrg, and its bound key", async () => {
      const projectDir = await mkdtemp(join(tmpdir(), 'semantius-host-prop-'));
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_HOST=acme.semantius.cloud\nSEMANTIUS_API_KEY=acme:sk-secret\n',
        );
        await configForTests({ cwd: projectDir });

        expect(isSessionOnlyHost()).toBe(false);
        expect(getHost()).toBe('acme.semantius.cloud');
        expect(getHostSource()).toMatch(/^dotenv:.*\.env$/);
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-secret');
        expect(getCredentialSource()).toBe('apikey');
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('a shell-only ORG still resolves after propagateOrg', async () => {
      await configForTests({
        env: { SEMANTIUS_ORG: 'Acme' },
      });
      expect(configView().vars.SEMANTIUS_ORG).toBe('acme');
      expect(getHost()).toBe('acme.semantius.cloud');
      expect(getHostSource()).toBe('org');
    });
  });

  describe('--crud-mcp config routing', () => {
    let emptyDir: string;

    beforeEach(async () => {
      emptyDir = await mkdtemp(join(tmpdir(), 'semantius-host-cfg-'));
      await configForTests({
        cwd: emptyDir, // no mcp_servers.json → built-in default config
        env: { SEMANTIUS_ORG: 'test-org', SEMANTIUS_API_KEY: 'test-key' },
      });
    });

    afterEach(async () => {
      await rm(emptyDir, { recursive: true, force: true });
    });

    test('without --crud-mcp crud is the local PostgREST layer', async () => {
      const config = await serversForTests();
      expect(config.mcpServers.crud).toEqual({ postgrest: true });
    });

    test('--crud-mcp routes crud through the remote MCP server', async () => {
      await configForTests({ crudMcp: true });
      const config = await serversForTests();
      expect(config.mcpServers.crud).toEqual({
        url: 'https://test-org.semantius.ai/mcp',
        headers: { 'x-api-key': 'test-key' },
      });
    });

    test('SEMANTIUS_CRUD_MCP=1 does the same and keeps tool filters', async () => {
      const configPath = join(emptyDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            crud: { postgrest: true, disabledTools: ['delete_*'] },
          },
        }),
      );
      await configForTests({ env: { SEMANTIUS_CRUD_MCP: '1' }, configPath });
      const config = await serversForTests();
      expect(config.mcpServers.crud).toEqual({
        url: 'https://test-org.semantius.ai/mcp',
        headers: { 'x-api-key': 'test-key' },
        disabledTools: ['delete_*'],
      });
    });

    test('an explicit url crud entry is left as configured', async () => {
      const configPath = join(emptyDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: { crud: { url: 'https://custom.example.com/mcp' } },
        }),
      );
      await configForTests({ crudMcp: true, configPath });
      const config = await serversForTests();
      expect(config.mcpServers.crud).toEqual({
        url: 'https://custom.example.com/mcp',
      });
    });
  });

  test('info labels the local layer "Transport: postgrest" with its URL', () => {
    const text = formatServerDetails(
      'crud',
      { postgrest: 'https://pg.example.com/rest' },
      [],
    );
    expect(text).toContain('Transport: postgrest');
    expect(text).toContain('URL: https://pg.example.com/rest');
    expect(formatServerDetails('crud', { url: 'https://x/mcp' }, [])).toContain(
      'Transport: HTTP',
    );
  });
});

describe('host CLI surface', () => {
  const cliPath = join(import.meta.dir, '..', 'src', 'index.ts');
  const noServersConfig = join(import.meta.dir, 'fixtures', 'no-servers.json');
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'semantius-host-cli-'));
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  async function runCli(
    args: string[],
    env: Record<string, string> = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const proc = Bun.spawn(['bun', 'run', cliPath, ...args], {
      env: {
        ...process.env,
        // Controlled so the repo .env cannot fill them in.
        SEMANTIUS_API_KEY: '',
        SEMANTIUS_ORG: '',
        SEMANTIUS_JWT: '',
        SEMANTIUS_HOST: '',
        SEMANTIUS_CRUD_MCP: '',
        SEMANTIUS_FEATURES: '',
        SEMANTIUS_NO_DAEMON: '1',
        SEMANTIUS_MAX_RETRIES: '0',
        APPDATA: configDir,
        LOCALAPPDATA: configDir,
        HOME: configDir,
        ...env,
      },
      stdin: null,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const exitCode = await proc.exited;
    return {
      stdout: await new Response(proc.stdout).text(),
      stderr: await new Response(proc.stderr).text(),
      exitCode,
    };
  }

  test('relaxed gate: a host without credentials passes the startup check', async () => {
    const result = await runCli([
      '--host',
      'https://x.example.com',
      '-c',
      noServersConfig,
      'info',
      'utils',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('--host matching a bound credential works even with a conflicting stray SEMANTIUS_HOST', async () => {
    // chooseHost() returns on --host before the env-layer loop (where
    // SEMANTIUS_HOST / the bound credential would be compared) ever runs, so
    // that stray conflict is never reached, let alone reported.
    const result = await runCli(
      [
        '--host',
        'acme.semantius.cloud',
        '-c',
        noServersConfig,
        'info',
        'utils',
      ],
      {
        SEMANTIUS_HOST: 'other.example.com',
        SEMANTIUS_JWT: 'acme:eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.sig',
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('HOST_CONFLICT');
  });

  test('--host without a value is a missing argument', async () => {
    const result = await runCli(['--host']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('MISSING_ARGUMENT');
  });

  test('an invalid --host is rejected before anything runs', async () => {
    const result = await runCli(['--host', 'ftp://x.example.com', 'info']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('INVALID_HOST');
  });

  test('--crud-mcp on a self-hosted host → NOT_AVAILABLE', async () => {
    const result = await runCli([
      '--host',
      'https://x.example.com',
      '--crud-mcp',
      '-c',
      noServersConfig,
      'info',
      'utils',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'Error [NOT_AVAILABLE]: --crud-mcp needs the Semantius cloud MCP server; self-hosted instances have none',
    );
  });

  test('SEMANTIUS_CRUD_MCP=1 on a self-hosted host → NOT_AVAILABLE', async () => {
    const result = await runCli(['-c', noServersConfig, 'info', 'utils'], {
      SEMANTIUS_HOST: 'https://x.example.com',
      SEMANTIUS_CRUD_MCP: '1',
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Error [NOT_AVAILABLE]: --crud-mcp');
  });

  test('call cube / info cube on a self-hosted host → NOT_AVAILABLE', async () => {
    const expected =
      'Error [NOT_AVAILABLE]: the cube (analytics) server is not available on self-hosted instances';
    // No config file → the built-in default config, which has no cube on self-hosted.
    const env = {
      SEMANTIUS_CONFIG_PATH: '',
      SEMANTIUS_FEATURES: 'analytics_server',
    };
    const call = await runCli(
      ['--host', 'https://x.example.com', 'call', 'cube', 'discover', '{}'],
      env,
    );
    expect(call.exitCode).toBe(1);
    expect(call.stderr).toContain(expected);

    const info = await runCli(
      ['--host', 'https://x.example.com', 'info', 'cube'],
      env,
    );
    expect(info.exitCode).toBe(1);
    expect(info.stderr).toContain(expected);
  });

  // No host and no credentials: the refusal comes before every other error.
  test('analytics_server off: every command that names cube is refused', async () => {
    for (const args of [
      ['info', 'cube'],
      ['info', 'cube', 'discover'],
      ['tools', 'cube'],
      ['call', 'cube'],
      ['call', 'cube', 'load', '{bad'],
      ['cube'],
      ['cube', 'discover'],
      ['cube/discover'],
    ]) {
      const result = await runCli(args);
      expect(result.stderr.trim()).toBe(
        'Error [NOT_AVAILABLE]: Analytics server is not available. Do not try to use it in this session at all.',
      );
      expect(result.stdout).toBe('');
      expect(result.exitCode).toBe(1);
    }
  }, 30_000);

  test('analytics_server off: the listing and grep --all leave cube out', async () => {
    const config = join(configDir, 'mcp_servers.json');
    await writeFile(
      config,
      '{"mcpServers":{"cube":{"url":"http://127.0.0.1:9/mcp"}}}',
    );
    for (const args of [['info'], ['grep', '--all', '*']]) {
      const result = await runCli([
        '--host',
        'https://x.example.com',
        '-c',
        config,
        ...args,
      ]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('get_csvschema');
      expect(result.stdout + result.stderr).not.toContain('cube');
    }
  });

  test('--reset-cache and --reset-jwt-cache also reset the host cache', async () => {
    for (const flag of ['--reset-cache', '--reset-jwt-cache']) {
      const result = await runCli(
        [flag, '-c', noServersConfig, 'info', 'utils'],
        { SEMANTIUS_ORG: 'semantius-cli-test-org' },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain('Host cache reset:');
      expect(result.stderr).toContain(
        'semantius-cli-test-org.semantius.cloud.json',
      );
    }
  });

  test('--help documents --host, -c/--config, --crud-mcp and --reset-cache', async () => {
    const result = await runCli(['--help']);
    expect(result.exitCode).toBe(0);
    for (const text of [
      '-c, --config <path>',
      'Also: SEMANTIUS_CONFIG_PATH',
      '--host <hostname>',
      '--crud-mcp',
      '--reset-cache',
      'SEMANTIUS_HOST',
      'SEMANTIUS_CRUD_MCP=1',
    ]) {
      expect(result.stdout).toContain(text);
    }
    // Left out on purpose (AGENTS.md, "Configuration is read in one place").
    expect(result.stdout).not.toContain('SEMANTIUS_FEATURES');
  });
});
