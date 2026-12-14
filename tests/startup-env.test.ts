/**
 * Tests for startup environment variable validation.
 *
 * At startup the CLI only requires a resolvable host: SEMANTIUS_ORG (which may
 * come from an "org:" prefix on either credential), SEMANTIUS_HOST or --host.
 * Credentials are not checked at startup — a command that needs them fails
 * with exit 5 when it authenticates.
 */

import { afterEach, beforeEach, describe, test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordHost, setCurrentHost, setHostsIndexDirForTests } from '../src/hosts-index';

describe('Startup env variable validation', () => {
  const cliPath = join(import.meta.dir, '..', 'src', 'index.ts');

  // A spawned CLI reads the real user config dir (APPDATA / HOME) for the
  // current host (hosts.json) unless redirected — without this, a
  // developer's own recorded current host would leak into these "no host
  // configured" expectations.
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'semantius-startup-env-'));
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  /**
   * Run the CLI with explicit control over SEMANTIUS_API_KEY, SEMANTIUS_ORG,
   * SEMANTIUS_JWT and SEMANTIUS_HOST. Omit a variable from the overrides map
   * to simulate it being unset.
   */
  async function runCliWithEnv(
    args: string[],
    envOverrides: Record<string, string | undefined>,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    // Build env: start from process.env but strip the vars we want to control,
    // then apply the caller's overrides.
    const {
      SEMANTIUS_API_KEY: _k,
      SEMANTIUS_ORG: _o,
      SEMANTIUS_JWT: _j,
      SEMANTIUS_HOST: _h,
      ...baseEnv
    } = process.env as Record<string, string | undefined>;
    // Explicitly set controlled vars to empty string so that Bun's .env auto-loading
    // and the CLI's own .env reading cannot fill them in when they should be "missing".
    // Bun respects OS env over .env file values, and an empty string is treated as
    // "not set" by the startup check (!process.env[v]).
    const env: Record<string, string> = {
      SEMANTIUS_API_KEY: '',
      SEMANTIUS_ORG: '',
      SEMANTIUS_JWT: '',
      SEMANTIUS_HOST: '',
    };
    // The profile redirect goes after the inherited environment: spread
    // before it, the real APPDATA / HOME won, and with them a developer's
    // own current host and stored session.
    for (const [key, value] of Object.entries({
      ...baseEnv,
      APPDATA: configDir,
      LOCALAPPDATA: configDir,
      HOME: configDir,
      ...envOverrides,
    })) {
      if (value !== undefined) {
        env[key] = value;
      }
    }

    const proc = Bun.spawn(['bun', 'run', cliPath, ...args], {
      env: { ...env, SEMANTIUS_NO_DAEMON: '1' },
      stdin: null,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    return { stdout, stderr, exitCode };
  }

  test('passes the startup check without credentials (checked when a command authenticates)', async () => {
    const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
      SEMANTIUS_ORG: 'test-org',
      // SEMANTIUS_API_KEY / SEMANTIUS_JWT intentionally omitted
    });
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('errors when no host is configured', async () => {
    const result = await runCliWithEnv(['grep', '*'], {
      SEMANTIUS_API_KEY: 'test-api-key',
      // SEMANTIUS_ORG / SEMANTIUS_HOST intentionally omitted
    });
    expect(result.exitCode).toBe(1); // CLIENT_ERROR — the host is config, not auth
    expect(result.stderr).toContain('MISSING_ENV_VAR');
    expect(result.stderr).toContain('SEMANTIUS_ORG');
    expect(result.stderr).toContain('set SEMANTIUS_ORG or --host');
  });

  test('errors when nothing is set, naming only the host', async () => {
    const result = await runCliWithEnv(['grep', '*'], {
      // Everything intentionally omitted
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('MISSING_ENV_VAR');
    expect(result.stderr).toContain('SEMANTIUS_ORG');
    expect(result.stderr).not.toContain('SEMANTIUS_API_KEY');
  });

  test('SEMANTIUS_HOST satisfies the host requirement', async () => {
    const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
      SEMANTIUS_HOST: 'https://x.example.com',
    });
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('--host satisfies the host requirement', async () => {
    const result = await runCliWithEnv(
      ['--host', 'x.example.com', 'grep', 'nonexistent-tool-xyz'],
      {},
    );
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('succeeds past env check when both variables are set', async () => {
    const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
      SEMANTIUS_API_KEY: 'test-api-key',
      SEMANTIUS_ORG: 'test-org',
    });
    // Env check passes — any further error is about config/server, not missing vars
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('--help works without env vars (no startup check for help/version)', async () => {
    const result = await runCliWithEnv(['--help'], {
      // Both omitted
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  test('--version works without env vars (no startup check for help/version)', async () => {
    const result = await runCliWithEnv(['--version'], {
      // Both omitted
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('MISSING_ENV_VAR');
  });

  describe('org-prefixed credentials', () => {
    test('org: prefix on SEMANTIUS_API_KEY satisfies the ORG requirement', async () => {
      const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
        SEMANTIUS_API_KEY: 'test-org:test-api-key',
        // SEMANTIUS_ORG intentionally omitted — comes from the prefix
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('malformed prefix (empty org) does not satisfy ORG', async () => {
      const result = await runCliWithEnv(['grep', '*'], {
        SEMANTIUS_API_KEY: ':test-api-key',
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('MISSING_ENV_VAR');
      expect(result.stderr).toContain('SEMANTIUS_ORG');
    });
  });

  describe('SEMANTIUS_JWT static token', () => {
    test('JWT + ORG passes env check without an API key', async () => {
      const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
        SEMANTIUS_JWT: 'test-jwt',
        SEMANTIUS_ORG: 'test-org',
        // SEMANTIUS_API_KEY intentionally omitted
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('org-prefixed JWT alone passes env check', async () => {
      const result = await runCliWithEnv(['grep', 'nonexistent-tool-xyz'], {
        SEMANTIUS_JWT: 'test-org:test-jwt',
        // No API key, no ORG — both derived from the JWT value
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('JWT without any org still requires a host', async () => {
      const result = await runCliWithEnv(['grep', '*'], {
        SEMANTIUS_JWT: 'test-jwt',
      });
      expect(result.exitCode).toBe(1); // CLIENT_ERROR — only the host is missing
      expect(result.stderr).toContain('MISSING_ENV_VAR');
      expect(result.stderr).toContain('SEMANTIUS_ORG');
      expect(result.stderr).not.toContain('SEMANTIUS_API_KEY');
    });

    test('SEMANTIUS_JWT does not satisfy --env PROD check', async () => {
      const result = await runCliWithEnv(['--env', 'PROD', 'grep', '*'], {
        SEMANTIUS_JWT: 'test-org:test-jwt',
        // PROD_* intentionally not set
      });
      expect(result.exitCode).toBe(1); // PROD_ORG is missing
      expect(result.stderr).toContain('PROD_ORG');
    });

    test('org-prefixed PROD_JWT satisfies --env PROD check', async () => {
      const result = await runCliWithEnv(['--env', 'PROD', 'grep', 'nonexistent-tool-xyz'], {
        PROD_JWT: 'test-org:test-jwt',
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });
  });

  describe('--env prefix flag', () => {
    test('--env PROD requires PROD_ORG instead of SEMANTIUS_ORG', async () => {
      const result = await runCliWithEnv(['--env', 'PROD', 'grep', '*'], {
        PROD_API_KEY: 'test-key',
        // PROD_ORG intentionally omitted
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('MISSING_ENV_VAR');
      expect(result.stderr).toContain('PROD_ORG');
      expect(result.stderr).not.toContain('SEMANTIUS_ORG');
    });

    test('--env prefix is case-insensitive (lowercased prefix is uppercased)', async () => {
      const result = await runCliWithEnv(['--env', 'prod', 'grep', '*'], {
        PROD_API_KEY: 'test-key',
        // PROD_ORG intentionally omitted
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('PROD_ORG');
    });

    test('--env PROD passes env check when PROD vars are set', async () => {
      const result = await runCliWithEnv(['--env', 'PROD', 'grep', 'nonexistent-tool-xyz'], {
        PROD_API_KEY: 'test-key',
        PROD_ORG: 'test-org',
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('SEMANTIUS vars do not satisfy --env PROD check', async () => {
      const result = await runCliWithEnv(['--env', 'PROD', 'grep', '*'], {
        SEMANTIUS_API_KEY: 'test-key',
        SEMANTIUS_ORG: 'test-org',
        // PROD_* intentionally not set
      });
      expect(result.exitCode).toBe(1); // PROD_ORG is missing
      expect(result.stderr).toContain('MISSING_ENV_VAR');
    });
  });

  describe('binding, the current host, and conflicts', () => {
    let configDir: string;
    let savedAppData: string | undefined;
    let savedLocalAppData: string | undefined;
    let savedHome: string | undefined;

    beforeEach(async () => {
      configDir = await mkdtemp(join(tmpdir(), 'semantius-startup-hosts-'));
      savedAppData = process.env.APPDATA;
      savedLocalAppData = process.env.LOCALAPPDATA;
      savedHome = process.env.HOME;
    });

    afterEach(async () => {
      if (savedAppData !== undefined) process.env.APPDATA = savedAppData;
      else delete process.env.APPDATA;
      if (savedLocalAppData !== undefined) {
        process.env.LOCALAPPDATA = savedLocalAppData;
      } else delete process.env.LOCALAPPDATA;
      if (savedHome !== undefined) process.env.HOME = savedHome;
      else delete process.env.HOME;
      setHostsIndexDirForTests(undefined);
      await rm(configDir, { recursive: true, force: true });
    });

    /**
     * Records `host` as current in configDir's hosts.json (the same dir
     * every spawned child in this describe block is pointed at via
     * runWithConfigDir), so a startup check against it sees a real current host.
     */
    function seedCurrentHost(host: string): void {
      process.env.APPDATA = configDir;
      process.env.LOCALAPPDATA = configDir;
      process.env.HOME = configDir;
      setHostsIndexDirForTests(undefined); // force a re-read under the dir just set
      recordHost(host, { mode: 'selfhosted', org: null });
      setCurrentHost(host);
    }

    async function runWithConfigDir(
      args: string[],
      envOverrides: Record<string, string | undefined>,
    ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
      return runCliWithEnv(args, {
        ...envOverrides,
        APPDATA: configDir,
        LOCALAPPDATA: configDir,
        HOME: configDir,
      });
    }

    test('an org-prefixed credential alone passes the startup check (the binding rung)', async () => {
      const result = await runWithConfigDir(['grep', 'nonexistent-tool-xyz'], {
        SEMANTIUS_API_KEY: 'test-org:test-key',
      });
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('a recorded current host alone passes the startup check', async () => {
      seedCurrentHost('x.example.com');
      const result = await runWithConfigDir(['grep', 'nonexistent-tool-xyz'], {});
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('a bare API key next to the current host is ignored, not an error', async () => {
      seedCurrentHost('x.example.com');
      const result = await runWithConfigDir(['grep', 'nonexistent-tool-xyz'], {
        SEMANTIUS_API_KEY: 'bare-key',
      });
      expect(result.stderr).not.toContain('CREDENTIAL_WITHOUT_HOST');
      expect(result.stderr).not.toContain('MISSING_ENV_VAR');
    });

    test('SEMANTIUS_HOST plus an org-bound credential naming a different host is a HOST_CONFLICT', async () => {
      const result = await runWithConfigDir(['grep', '*'], {
        SEMANTIUS_HOST: 'self.example.com',
        SEMANTIUS_API_KEY: 'acme:test-key',
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Error [HOST_CONFLICT]:');
      expect(result.stderr).toContain('acme.semantius.cloud');
      expect(result.stderr).toContain('self.example.com');
    });

    test('a credential bound with key@host alone names the host', async () => {
      // hosts makes no request, and prints the host this invocation resolves.
      const result = await runWithConfigDir(['hosts', '--json'], {
        SEMANTIUS_API_KEY: 'test-key@https://semantius.example.com:8443',
      });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).current).toEqual({
        host: 'semantius.example.com:8443',
        source: 'org',
      });
    });

    test('SEMANTIUS_HOST plus a credential bound to another host is a HOST_CONFLICT', async () => {
      const result = await runWithConfigDir(['grep', '*'], {
        SEMANTIUS_HOST: 'self.example.com',
        SEMANTIUS_API_KEY: 'test-key@other.example.com',
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Error [HOST_CONFLICT]:');
      expect(result.stderr).toContain('other.example.com');
      expect(result.stderr).toContain('self.example.com');
    });
  });
});
