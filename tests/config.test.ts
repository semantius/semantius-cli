/**
 * Unit tests for config module
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  featureIsEnabled,
  getServerConfig,
  listServerNames,
  isHttpServer,
  isStdioServer,
  getDefaultConfig,
  getMissingRequiredEnvVars,
  getUserConfigDir,
  getUserSecretsDir,
  migrateUserConfigDir,
  isSessionOnlyHost,
} from '../src/config';
import { getHost } from '../src/host';
import { setCurrentHost, setHostsIndexDirForTests } from '../src/hosts-index';
import {
  configForTests,
  configView,
  serversForTests,
} from './helpers/config';

describe('config', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'semantius-cli-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('loadConfig', () => {
    test('loads valid config from explicit path', async () => {
      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            test: { command: 'echo', args: ['hello'] },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      expect(config.mcpServers.test).toBeDefined();
      expect((config.mcpServers.test as any).command).toBe('echo');
    });

    test('throws on missing config file', async () => {
      const configPath = join(tempDir, 'nonexistent.json');
      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('not found');
    });

    test('uses built-in default config when no config file is found', async () => {
      // Run from a temp directory that has no mcp_servers.json to verify the
      // default config is returned instead of throwing.
      await configForTests({
        cwd: tempDir,
        env: {
          SEMANTIUS_API_KEY: 'test-key',
          SEMANTIUS_ORG: 'test-org',
          SEMANTIUS_FEATURES: 'analytics_server',
        },
      });

      const config = await serversForTests();

      expect(config.mcpServers.crud).toEqual({ postgrest: true });
      expect(config.mcpServers.cube).toBeDefined();
      expect((config.mcpServers.utils as any).builtin).toBe(true);
      expect((config.mcpServers.cube as any).url).toBe('https://test-org.semantius.io/mcp');
      expect((config.mcpServers.cube as any).headers['x-api-key']).toBe('test-key');
    });

    test('injects the built-in utils server', async () => {
      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            test: { command: 'echo' },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      expect((config.mcpServers.utils as any).builtin).toBe(true);
      expect(listServerNames(config)).toContain('utils');
    });

    test('user utils entry with url shadows the built-in server', async () => {
      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            utils: { url: 'https://example.com/mcp' },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      const utils = config.mcpServers.utils as any;
      expect(utils.url).toBe('https://example.com/mcp');
      expect(utils.builtin).toBeUndefined();
    });

    test('bare utils entry passes validation and merges filter overrides', async () => {
      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            utils: { allowedTools: ['get_csvschema'] },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      const utils = config.mcpServers.utils as any;
      expect(utils.builtin).toBe(true);
      expect(utils.allowedTools).toEqual(['get_csvschema']);
    });

    test('utils entry with both command and url still errors', async () => {
      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            utils: { command: 'echo', url: 'https://example.com' },
          },
        })
      );

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('both');
    });

    test('throws on invalid JSON', async () => {
      const configPath = join(tempDir, 'invalid.json');
      await writeFile(configPath, 'not valid json');

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('Invalid JSON');
    });

    test('throws on missing mcpServers key', async () => {
      const configPath = join(tempDir, 'bad_structure.json');
      await writeFile(configPath, JSON.stringify({ servers: {} }));

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('mcpServers');
    });

    test('substitutes environment variables', async () => {
      const configPath = join(tempDir, 'env_config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            test: {
              url: 'https://example.com',
              headers: { Authorization: 'Bearer ${TEST_MCP_TOKEN}' },
            },
          },
        })
      );

      await configForTests({
        configPath,
        env: { TEST_MCP_TOKEN: 'secret123' },
      });
      const config = await serversForTests();
      const server = config.mcpServers.test as any;
      expect(server.headers.Authorization).toBe('Bearer secret123');
    });

    test('handles missing env vars gracefully with SEMANTIUS_STRICT_ENV=false', async () => {
      const configPath = join(tempDir, 'missing_env.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            test: {
              command: 'echo',
              env: { TOKEN: '${NONEXISTENT_VAR}' },
            },
          },
        })
      );

      // Set non-strict mode to allow missing env vars with warning
      await configForTests({
        configPath,
        env: { SEMANTIUS_STRICT_ENV: 'false' },
      });
      const config = await serversForTests();
      const server = config.mcpServers.test as any;
      expect(server.env.TOKEN).toBe('');
    });

    test('throws error on missing env vars in strict mode (default)', async () => {
      // Strict mode is the default: nothing sets SEMANTIUS_STRICT_ENV.
      const configPath = join(tempDir, 'missing_env_strict.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            test: {
              command: 'echo',
              env: { TOKEN: '${ANOTHER_NONEXISTENT_VAR}' },
            },
          },
        })
      );

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('MISSING_ENV_VAR');
    });

    test('throws error on empty server config', async () => {
      const configPath = join(tempDir, 'empty_server.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            badserver: {},
          },
        })
      );

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('missing required field');
    });

    test('throws error on server with both command and url', async () => {
      const configPath = join(tempDir, 'both_types.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            mixed: {
              command: 'echo',
              url: 'https://example.com',
            },
          },
        })
      );

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('both "command" and "url"');
    });

    test('throws error on null server config', async () => {
      const configPath = join(tempDir, 'null_server.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            nullserver: null,
          },
        })
      );

      await configForTests({ configPath });
      await expect(serversForTests()).rejects.toThrow('Invalid server configuration');
    });
  });

  describe('getServerConfig', () => {
    test('returns server config by name', async () => {
      const configPath = join(tempDir, 'config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            server1: { command: 'cmd1' },
            server2: { command: 'cmd2' },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      const server = getServerConfig(config, 'server1');
      expect((server as any).command).toBe('cmd1');
    });

    test('throws on unknown server', async () => {
      const configPath = join(tempDir, 'config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: { known: { command: 'cmd' } },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      expect(() => getServerConfig(config, 'unknown')).toThrow('not found');
    });
  });

  describe('listServerNames', () => {
    test('returns all server names', async () => {
      const configPath = join(tempDir, 'config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            alpha: { command: 'a' },
            beta: { command: 'b' },
            gamma: { url: 'https://example.com' },
          },
        })
      );

      await configForTests({ configPath });
      const config = await serversForTests();
      const names = listServerNames(config);
      expect(names).toContain('alpha');
      expect(names).toContain('beta');
      expect(names).toContain('gamma');
      // The built-in utils server is always injected alongside configured ones
      expect(names).toContain('utils');
      expect(names.length).toBe(4);
    });
  });

  describe('type guards', () => {
    test('isHttpServer identifies HTTP config', () => {
      expect(isHttpServer({ url: 'https://example.com' })).toBe(true);
      expect(isHttpServer({ command: 'echo' })).toBe(false);
    });

    test('isStdioServer identifies stdio config', () => {
      expect(isStdioServer({ command: 'echo' })).toBe(true);
      expect(isStdioServer({ url: 'https://example.com' })).toBe(false);
    });
  });

  describe('getDefaultConfig', () => {
    test('has crud and cube servers', () => {
      const config = getDefaultConfig();
      expect(config.mcpServers.crud).toBeDefined();
      expect(config.mcpServers.cube).toBeDefined();
    });

    test('crud server is the local PostgREST layer resolved from the host', () => {
      expect(getDefaultConfig().mcpServers.crud).toEqual({ postgrest: true });
    });

    test('cube server is HTTP with correct URL template', () => {
      const cube = getDefaultConfig().mcpServers.cube as any;
      expect(cube.url).toContain('${SEMANTIUS_ORG}');
      expect(cube.url).toContain('semantius.io');
    });

    test('cube server uses SEMANTIUS_API_KEY in headers', () => {
      const cube = getDefaultConfig().mcpServers.cube as any;
      expect(cube.headers['x-api-key']).toBe('${SEMANTIUS_API_KEY}');
    });

    test('respects custom env prefix', async () => {
      await configForTests({ prefix: 'PROD' });
      const config = getDefaultConfig();
      const cube = config.mcpServers.cube as any;
      expect(cube.url).toContain('${PROD_ORG}');
      expect(cube.headers['x-api-key']).toBe('${PROD_API_KEY}');
    });
  });

  describe('features', () => {
    test('off unless SEMANTIUS_FEATURES lists them', async () => {
      expect(featureIsEnabled('analytics_server')).toBe(false);
      for (const [list, enabled] of [
        ['', false],
        ['other', false],
        ['analytics_server', true],
        ['other, Analytics_Server ,', true],
      ] as const) {
        await configForTests({ env: { SEMANTIUS_FEATURES: list } });
        expect(featureIsEnabled('analytics_server')).toBe(enabled);
      }
    });

    test('analytics_server off: cube is in no loaded configuration', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'test-org' } });
      expect(listServerNames(await serversForTests())).toEqual(['crud', 'utils']);

      const configPath = join(tempDir, 'mcp_servers.json');
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            cube: { url: 'https://example.com/mcp' },
            other: { url: 'https://example.com/mcp' },
          },
        })
      );
      await configForTests({ configPath });
      expect(listServerNames(await serversForTests())).toEqual(['other', 'utils']);
    });
  });

  describe('env prefix state', () => {
    test('the prefix is SEMANTIUS by default', () => {
      expect(configView().prefix).toBe('SEMANTIUS');
    });

    test('--env uppercases the prefix', async () => {
      await configForTests({ prefix: 'prod' });
      expect(configView().prefix).toBe('PROD');
    });
  });

  // An "org:" prefix on a credential: what the CLI binds it to, and the value
  // it then sends.
  describe('credential prefix', () => {
    async function apiKey(raw: string) {
      await configForTests({ env: { SEMANTIUS_API_KEY: raw } });
      const { host, credential } = configView();
      return { host, value: credential?.value };
    }

    test('value without colon is returned unchanged', async () => {
      expect(await apiKey('sk-abc-secret')).toEqual({
        host: null,
        value: 'sk-abc-secret',
      });
    });

    test('splits org:value at the first colon', async () => {
      expect(await apiKey('my-org:sk-abc-secret')).toEqual({
        host: 'my-org.semantius.cloud',
        value: 'sk-abc-secret',
      });
    });

    test('empty org side is treated as malformed (unchanged)', async () => {
      expect(await apiKey(':sk-abc')).toEqual({ host: null, value: ':sk-abc' });
    });

    test('empty value side is treated as malformed (unchanged)', async () => {
      expect(await apiKey('my-org:')).toEqual({ host: null, value: 'my-org:' });
    });

    test('splits at the FIRST colon, preserving the rest', async () => {
      expect(await apiKey('a:b:c')).toEqual({
        host: 'a.semantius.cloud',
        value: 'b:c',
      });
    });

    // <key>@<target>: an org id, the app URL, or any other host.
    test('key@<org id> binds that org', async () => {
      expect(await apiKey('sk-abc-secret@tests')).toEqual({
        host: 'tests.semantius.cloud',
        value: 'sk-abc-secret',
      });
    });

    test('key@<app URL> binds its org, with or without the scheme', async () => {
      for (const raw of [
        'sk-abc-secret@https://tests.semantius.app',
        'sk-abc-secret@tests.semantius.app',
        'sk-abc-secret@HTTPS://Tests.Semantius.App/',
      ]) {
        expect(await apiKey(raw)).toEqual({
          host: 'tests.semantius.cloud',
          value: 'sk-abc-secret',
        });
      }
    });

    test('key@<private URL> binds that host, port and all', async () => {
      expect(
        await apiKey('sk-abc-secret@https://semantius.example.com:8443'),
      ).toEqual({ host: 'semantius.example.com:8443', value: 'sk-abc-secret' });
      expect(await apiKey('sk-a@semantius.example.com')).toEqual({
        host: 'semantius.example.com',
        value: 'sk-a',
      });
      expect(await apiKey('sk-a@http://localhost:3000')).toEqual({
        host: 'localhost:3000',
        value: 'sk-a',
      });
      expect(await apiKey('sk-a@https://[::1]:8443')).toEqual({
        host: '[::1]:8443',
        value: 'sk-a',
      });
    });

    test('an empty side of the "@" is malformed (unchanged)', async () => {
      expect(await apiKey('sk-abc@')).toEqual({ host: null, value: 'sk-abc@' });
      expect(await apiKey('@acme')).toEqual({ host: null, value: '@acme' });
    });

    test('a host name before a colon is no org id: an error, not another org', async () => {
      for (const raw of [
        'semantius.example.com:sk-abc-secret',
        'semantius.example.com:8443:sk-abc-secret',
      ]) {
        await configForTests({ env: { SEMANTIUS_API_KEY: raw } });
        expect(configView().hostError).toBe(
          'Error [INVALID_CREDENTIAL]: SEMANTIUS_API_KEY starts with "semantius.example.com:", which is no organization id\n  Suggestion: Bind it to a host with an "@": <API key>@semantius.example.com',
        );
        expect(configView().credential).toBeNull();
      }
    });

    test('a target that is not a host is INVALID_HOST, without the key in the message', async () => {
      await configForTests({
        env: { SEMANTIUS_API_KEY: 'sk-abc-secret@https://acme.semantius.app/settings' },
      });
      expect(configView().hostError).toContain('Error [INVALID_HOST]');
      expect(configView().hostError).not.toContain('sk-abc-secret');

      await configForTests({ env: { SEMANTIUS_API_KEY: 'sk-abc-secret@ftp://x.example.com' } });
      expect(configView().hostError).toContain('unsupported scheme "ftp:"');
    });
  });

  // A credential bound with key@host follows the same rules as one bound to
  // an org: its own layer, and no silent pick against a HOST or ORG there.
  describe('credential bound with key@host', () => {
    beforeEach(() => configForTests());

    test('a self-hosted binding: self-hosted mode, source "org", the API key is the credential', async () => {
      await configForTests({
        env: { SEMANTIUS_API_KEY: 'sk-secret@https://semantius.example.com:8443' },
      });
      const view = configView();
      expect(view.host).toBe('semantius.example.com:8443');
      expect(view.hostMode).toBe('selfhosted');
      expect(view.hostSource).toBe('org');
      expect(view.credential).toEqual({ kind: 'apikey', value: 'sk-secret' });
      expect(view.vars.SEMANTIUS_API_KEY).toBe('sk-secret');
      // No org for a self-hosted host: a child process gets the host instead,
      // beside the stripped key.
      expect(view.vars.SEMANTIUS_ORG).toBeUndefined();
      expect(view.vars.SEMANTIUS_HOST).toBe('semantius.example.com:8443');
    });

    test('a semantius.app binding names the org', async () => {
      await configForTests({
        env: { SEMANTIUS_JWT: 'eyJ.e30.sig@https://tests.semantius.app' },
      });
      expect(configView().host).toBe('tests.semantius.cloud');
      expect(configView().hostMode).toBe('cloud');
      expect(configView().vars.SEMANTIUS_ORG).toBe('tests');
      expect(configView().credential).toEqual({ kind: 'jwt', value: 'eyJ.e30.sig' });
    });

    test('a HOST beside it that names the same host agrees; another host is a HOST_CONFLICT', async () => {
      await configForTests({
        env: {
          SEMANTIUS_HOST: 'semantius.example.com:8443',
          SEMANTIUS_API_KEY: 'sk-secret@https://semantius.example.com:8443',
        },
      });
      expect(configView().host).toBe('semantius.example.com:8443');

      await configForTests({ env: { SEMANTIUS_HOST: 'other.example.com' } });
      expect(configView().hostError).toMatch(
        /^Error \[HOST_CONFLICT\]: SEMANTIUS_API_KEY is bound to semantius\.example\.com:8443, but SEMANTIUS_HOST names other\.example\.com/,
      );
    });

    test('an ORG beside it that names the same org agrees; another org is a HOST_CONFLICT', async () => {
      await configForTests({
        env: {
          SEMANTIUS_ORG: 'tests',
          SEMANTIUS_API_KEY: 'sk-secret@https://tests.semantius.app',
        },
      });
      expect(configView().host).toBe('tests.semantius.cloud');

      await configForTests({ env: { SEMANTIUS_ORG: 'other' } });
      expect(configView().hostError).toMatch(
        /^Error \[HOST_CONFLICT\]: SEMANTIUS_API_KEY is bound to tests\.semantius\.cloud, but SEMANTIUS_ORG names other\.semantius\.cloud/,
      );
    });

    test('--auth apikey never sends a key bound to one host to another', async () => {
      // The JWT names the host at the org rung; the key beside it is bound
      // elsewhere.
      await configForTests({
        env: {
          SEMANTIUS_JWT: 'acme:eyJ.e30.sig',
          SEMANTIUS_API_KEY: 'sk-secret@https://x.example.com',
        },
        auth: 'apikey',
      });
      expect(configView().hostError).toBe(
        'Error [HOST_CONFLICT]: SEMANTIUS_API_KEY is bound to x.example.com, but the host of this invocation is acme.semantius.cloud\n  Suggestion: Use a credential issued for acme.semantius.cloud, or make x.example.com the host',
      );
      expect(configView().credential).toBeNull();
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-secret');

      // Without --auth the JWT is the credential, and it belongs there.
      await configForTests({ auth: undefined });
      expect(configView().host).toBe('acme.semantius.cloud');
      expect(configView().credential).toEqual({
        kind: 'jwt',
        value: 'eyJ.e30.sig',
      });
    });

    test('a bad binding at a layer the walk never reaches is not consulted', async () => {
      const projectDir = await mkdtemp(join(tmpdir(), 'semantius-cfg-url-'));
      try {
        await writeFile(
          join(projectDir, '.env'),
          'SEMANTIUS_API_KEY=forgotten.example.com:sk-secret\n',
        );
        await configForTests({
          env: { SEMANTIUS_HOST: 'x.example.com' },
          cwd: projectDir,
        });
        expect(configView().host).toBe('x.example.com');
        expect(configView().hostError).toBeUndefined();
        expect(configView().credential).toBeNull();
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });

    test('with --host the environment credential is unused, bad binding or not', async () => {
      await configForTests({
        env: { SEMANTIUS_API_KEY: 'semantius.example.com:sk-secret' },
        host: 'x.example.com',
      });
      expect(configView().hostError).toBeUndefined();
      expect(configView().credential).toBeNull();
    });
  });

  describe('credential env normalization', () => {
    beforeEach(() => configForTests());

    test('strips the org prefix from the API key, leaving SEMANTIUS_ORG untouched', async () => {
      await configForTests({
        env: {
          SEMANTIUS_API_KEY: 'key-org:sk-abc-secret',
          SEMANTIUS_ORG: 'env-org',
        },
      });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-abc-secret');
      expect(configView().vars.SEMANTIUS_ORG).toBe('env-org');
      // The key stays bound to its own org: here that contradicts the org
      // beside it, which is a conflict, never a silent pick.
      expect(configView().hostError).toContain(
        'SEMANTIUS_API_KEY is bound to key-org.semantius.cloud',
      );
    });

    test('bare API key leaves SEMANTIUS_ORG untouched', async () => {
      await configForTests({
        env: { SEMANTIUS_API_KEY: 'sk-abc-secret', SEMANTIUS_ORG: 'env-org' },
      });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-abc-secret');
      expect(configView().vars.SEMANTIUS_ORG).toBe('env-org');
    });

    test('strips the org prefix from the JWT, which then names the host', async () => {
      await configForTests({
        env: { SEMANTIUS_JWT: 'jwt-org:eyJhbGciOiJIUzI1NiJ9.e30.sig' },
      });
      expect(configView().vars.SEMANTIUS_JWT).toBe(
        'eyJhbGciOiJIUzI1NiJ9.e30.sig',
      );
      expect(getHost()).toBe('jwt-org.semantius.cloud');
    });

    test('both JWT and API key org prefixes are kept apart; SEMANTIUS_ORG stays untouched', async () => {
      await configForTests({
        env: {
          SEMANTIUS_API_KEY: 'key-org:sk-abc-secret',
          SEMANTIUS_JWT: 'jwt-org:eyJ.e30.sig',
          SEMANTIUS_ORG: 'env-org',
        },
      });
      expect(configView().vars.SEMANTIUS_ORG).toBe('env-org');
      expect(configView().hostError).toContain(
        'SEMANTIUS_JWT is bound to jwt-org.semantius.cloud',
      );
    });

    test('malformed prefixed values are left untouched', async () => {
      await configForTests({
        env: { SEMANTIUS_API_KEY: ':sk-abc', SEMANTIUS_JWT: 'my-org:' },
      });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe(':sk-abc');
      expect(configView().vars.SEMANTIUS_JWT).toBe('my-org:');
      expect(configView().vars.SEMANTIUS_ORG).toBeUndefined();
    });

    test('backfills empty API key in JWT-only mode', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'eyJ.e30.sig' } });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
    });

    test('backfills empty API key without any credential (OAuth-only sessions)', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: '' } });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
    });

    test('does not overwrite a set API key', async () => {
      await configForTests({ env: { SEMANTIUS_API_KEY: 'sk-abc-secret' } });
      expect(configView().vars.SEMANTIUS_API_KEY).toBe('sk-abc-secret');
    });

    test('is idempotent', async () => {
      await configForTests({
        env: {
          SEMANTIUS_API_KEY: 'key-org:sk-abc-secret',
          SEMANTIUS_JWT: 'jwt-org:eyJ.e30.sig',
        },
      });
      const vars = configView().vars;
      const after = {
        key: vars.SEMANTIUS_API_KEY,
        org: vars.SEMANTIUS_ORG,
        jwt: vars.SEMANTIUS_JWT,
      };
      await configForTests();
      expect(configView().vars.SEMANTIUS_API_KEY).toBe(after.key!);
      expect(configView().vars.SEMANTIUS_ORG).toBe(after.org!);
      expect(configView().vars.SEMANTIUS_JWT).toBe(after.jwt!);
    });

    test('respects the active env prefix and leaves other prefixes alone', async () => {
      await configForTests({
        prefix: 'PROD',
        env: {
          PROD_JWT: 'prod-org:eyJ.e30.sig',
          SEMANTIUS_JWT: 'sem-org:other.jwt.sig',
          SEMANTIUS_ORG: undefined,
        },
      });
      const vars = configView().vars;
      expect(vars.PROD_JWT).toBe('eyJ.e30.sig');
      expect(getHost()).toBe('prod-org.semantius.cloud');
      expect(vars.PROD_API_KEY).toBe('');
      expect(vars.SEMANTIUS_JWT).toBe('sem-org:other.jwt.sig');
      expect(vars.PROD_ORG).toBe('prod-org');
      expect(vars.SEMANTIUS_ORG).toBeUndefined();
    });

    test('no JWT when unset or empty', async () => {
      expect(configView().credential).toBeNull();
      await configForTests({ env: { SEMANTIUS_JWT: '' } });
      expect(configView().credential).toBeNull();
    });

    test('the JWT is the bare token', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'eyJ.e30.sig' } });
      expect(configView().credential).toEqual({
        kind: 'jwt',
        value: 'eyJ.e30.sig',
      });
    });

    test('the JWT has its org prefix stripped', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'my-org:eyJ.e30.sig' } });
      expect(configView().credential).toEqual({
        kind: 'jwt',
        value: 'eyJ.e30.sig',
      });
    });

    test('getMissingRequiredEnvVars: nothing set → the host is missing', () => {
      expect(getMissingRequiredEnvVars()).toEqual(['SEMANTIUS_ORG']);
    });

    test('getMissingRequiredEnvVars: ORG alone suffices (credentials are checked later)', async () => {
      await configForTests({ env: { SEMANTIUS_ORG: 'test-org' } });
      expect(getMissingRequiredEnvVars()).toEqual([]);
    });

    test('getMissingRequiredEnvVars: HOST alone suffices', async () => {
      await configForTests({ env: { SEMANTIUS_HOST: 'https://x.example.com' } });
      expect(getMissingRequiredEnvVars()).toEqual([]);
    });

    test('getMissingRequiredEnvVars: JWT alone still requires a host', async () => {
      await configForTests({ env: { SEMANTIUS_JWT: 'eyJ.e30.sig' } });
      expect(getMissingRequiredEnvVars()).toEqual(['SEMANTIUS_ORG']);
    });

    test('the default config resolves in JWT-only mode', async () => {
      await configForTests({
        cwd: tempDir,
        env: {
          SEMANTIUS_JWT: 'jwt-org:eyJ.e30.sig',
          SEMANTIUS_FEATURES: 'analytics_server',
        },
      });

      const config = await serversForTests();
      const cube = config.mcpServers.cube as any;
      expect(cube.url).toBe('https://jwt-org.semantius.io/mcp');
      // API key was backfilled to '' so strict substitution succeeds
      expect(cube.headers['x-api-key']).toBe('');
    });
  });

  describe('credential binding, --token argument, session-only hosts', () => {
    let hostsDir: string;

    beforeEach(async () => {
      hostsDir = await mkdtemp(join(tmpdir(), 'semantius-cfg-hosts-'));
      setHostsIndexDirForTests(hostsDir);
      await configForTests();
    });

    afterEach(async () => {
      setHostsIndexDirForTests(undefined);
      await rm(hostsDir, { recursive: true, force: true });
    });

    describe('what a credential binds', () => {
      test('nothing when nothing is bound', () => {
        expect(getHost()).toBeNull();
      });

      test('an org-prefixed API key binds its org', async () => {
        await configForTests({ env: { SEMANTIUS_API_KEY: 'acme:sk-secret' } });
        expect(getHost()).toBe('acme.semantius.cloud');
        expect(configView().credential).toEqual({
          kind: 'apikey',
          value: 'sk-secret',
        });
      });

      test('an org-prefixed JWT binds its org', async () => {
        await configForTests({ env: { SEMANTIUS_JWT: 'acme:eyJ.e30.sig' } });
        expect(getHost()).toBe('acme.semantius.cloud');
      });

      test('with both bound, the JWT names the host', async () => {
        await configForTests({
          env: {
            SEMANTIUS_API_KEY: 'key-org:sk-secret',
            SEMANTIUS_JWT: 'jwt-org:eyJ.e30.sig',
          },
        });
        expect(getHost()).toBe('jwt-org.semantius.cloud');
      });

      test('a bare (unprefixed) credential does not bind', async () => {
        await configForTests({
          env: { SEMANTIUS_API_KEY: 'sk-secret', SEMANTIUS_JWT: 'eyJ.e30.sig' },
        });
        expect(getHost()).toBeNull();
      });
    });

    describe('--token', () => {
      test('the token is the credential, not SEMANTIUS_JWT', async () => {
        await configForTests({
          env: { SEMANTIUS_JWT: 'env-org:env.jwt.sig' },
          token: 'token-org:token.jwt.sig',
        });
        expect(configView().credential).toEqual({
          kind: 'jwt',
          value: 'token.jwt.sig',
        });
        expect(getHost()).toBe('token-org.semantius.cloud');
      });

      test('SEMANTIUS_JWT is the credential when no token is given', async () => {
        await configForTests({ env: { SEMANTIUS_JWT: 'env-org:env.jwt.sig' } });
        expect(configView().credential).toEqual({
          kind: 'jwt',
          value: 'env.jwt.sig',
        });
      });
    });

    describe('session-only hosts ignore the environment credentials', () => {
      test('--host leaves the API key, JWT and org of the environment unused', async () => {
        await configForTests({
          env: { SEMANTIUS_API_KEY: 'acme:sk-secret' },
          host: 'x.example.com',
        });
        expect(configView().credential).toBeNull();
        expect(configView().vars.SEMANTIUS_API_KEY).toBe('');
        expect(configView().vars.SEMANTIUS_JWT).toBe('');
        expect(configView().vars.SEMANTIUS_ORG).toBe('');
      });

      test('a --token is still the credential over the current host', async () => {
        setCurrentHost('acme.semantius.cloud');
        await configForTests({ token: 'token-org:token.jwt.sig' });
        expect(configView().credential).toEqual({
          kind: 'jwt',
          value: 'token.jwt.sig',
        });
      });
    });

    describe('isSessionOnlyHost', () => {
      test('true with --host', async () => {
        await configForTests({ host: 'acme.semantius.cloud' });
        expect(isSessionOnlyHost()).toBe(true);
      });

      test('true for the current host', async () => {
        setCurrentHost('acme.semantius.cloud');
        await configForTests();
        expect(isSessionOnlyHost()).toBe(true);
      });

      test('false when a --token argument is set (no --host)', async () => {
        await configForTests({ token: 'acme:eyJ.e30.sig' });
        expect(isSessionOnlyHost()).toBe(false);
      });

      test('false for a plain SEMANTIUS_ORG host', async () => {
        await configForTests({ env: { SEMANTIUS_ORG: 'acme' } });
        expect(isSessionOnlyHost()).toBe(false);
      });

      test('false when nothing configures a host', () => {
        expect(isSessionOnlyHost()).toBe(false);
      });
    });
  });

  describe('getUserConfigDir', () => {
    test('returns a non-empty string', () => {
      const dir = getUserConfigDir();
      expect(typeof dir).toBe('string');
      expect(dir.length).toBeGreaterThan(0);
    });

    test('includes "semantius" in the path', () => {
      expect(getUserConfigDir().toLowerCase()).toContain('semantius');
    });

    test('returns platform-appropriate path', () => {
      const dir = getUserConfigDir();
      if (process.platform === 'win32') {
        // Should be under AppData\Roaming or USERPROFILE
        expect(dir).toMatch(/[Ss]emantius/);
      } else {
        expect(dir).toContain('.config/semantius');
      }
    });
  });

  describe('the product directory', () => {
    const DIR_VARS = ['APPDATA', 'LOCALAPPDATA', 'HOME'];
    let root: string;
    let saved: Record<string, string | undefined>;

    beforeEach(async () => {
      saved = {};
      for (const v of DIR_VARS) saved[v] = process.env[v];
      root = await mkdtemp(join(tmpdir(), 'semantius-product-'));
      for (const v of DIR_VARS) process.env[v] = root;
    });

    afterEach(async () => {
      for (const v of DIR_VARS) {
        if (saved[v] !== undefined) process.env[v] = saved[v];
        else delete process.env[v];
      }
      await rm(root, { recursive: true, force: true });
    });

    /** The vendor directory — what the CLI's own directory sits inside. */
    const vendorDir = (): string => dirname(getUserConfigDir());

    test('the CLI gets a directory of its own inside the vendor one', () => {
      expect(basename(vendorDir())).toBe('semantius');
      expect(basename(getUserConfigDir())).toBe('cli');
      // Credentials land in the product directory too, under their own root.
      expect(basename(getUserSecretsDir())).toBe('cli');
      expect(basename(dirname(getUserSecretsDir()))).toBe('semantius');
    });

    test('moves config left in the vendor directory into the product one', async () => {
      await mkdir(join(vendorDir(), 'hosts'), { recursive: true });
      await writeFile(join(vendorDir(), 'hosts.json'), '{"version":1}');
      await writeFile(join(vendorDir(), 'hosts', 'a.example.json'), '{}');
      await writeFile(join(vendorDir(), '.env'), 'SEMANTIUS_ORG=acme\n');

      migrateUserConfigDir();

      const target = getUserConfigDir();
      expect(readFileSync(join(target, 'hosts.json'), 'utf8')).toBe(
        '{"version":1}',
      );
      expect(existsSync(join(target, 'hosts', 'a.example.json'))).toBe(true);
      expect(readFileSync(join(target, '.env'), 'utf8')).toContain('acme');

      // Nothing readable left behind: a hosts.json in both places would be two
      // answers to "what is the current host", and the stale one wins as soon
      // as someone reads the vendor directory by hand.
      expect(existsSync(join(vendorDir(), 'hosts.json'))).toBe(false);
      expect(existsSync(join(vendorDir(), 'hosts'))).toBe(false);
      expect(existsSync(join(vendorDir(), '.env'))).toBe(false);
    });

    test('never overwrites what the product directory already holds', async () => {
      await mkdir(getUserConfigDir(), { recursive: true });
      await writeFile(join(getUserConfigDir(), 'hosts.json'), '{"which":"new"}');
      await writeFile(join(vendorDir(), 'hosts.json'), '{"which":"old"}');

      migrateUserConfigDir();

      expect(
        readFileSync(join(getUserConfigDir(), 'hosts.json'), 'utf8'),
      ).toContain('new');
    });

    test('is a no-op, and no error, with nothing to move', () => {
      migrateUserConfigDir();
      expect(existsSync(join(getUserConfigDir(), 'hosts.json'))).toBe(false);
    });
  });
});
