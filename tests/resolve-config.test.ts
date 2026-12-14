/**
 * resolveConfig (src/config.ts) as the one reader of the configuration:
 *
 * - nothing else in src/ reads process.env, but the readers allowed to;
 * - what used to be decided twice is decided once: --auth for the MCP route,
 *   --env for the daemon, the .env beside a config file for the startup
 *   checks and the logger, a --token for -h / -v.
 *
 * The spawned cases run from a directory with no .env, with the user config
 * dir redirected, so neither the repository's .env nor a developer's own
 * global .env or current host can leak in.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { transformConfigWithJwt } from '../src/client';
import { resolveConfig } from '../src/config';
import { DAEMON_CONFIG_ENV } from '../src/daemon';
import { configForTests } from './helpers/config';

const srcDir = join(import.meta.dir, '..', 'src');
const cliPath = join(srcDir, 'index.ts');
const JWT = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.sig';

describe('process.env is read in the allowed places only', () => {
  /**
   * The files that may read process.env, and what: the platform's own
   * variables, the profile directories, the daemon's handoff, the snapshot
   * main() configures from (and its one write), and the guard around the
   * vendored code. A configuration variable read anywhere else is the getter
   * pattern coming back: read it from getConfig() instead.
   */
  const ALLOWED: Record<string, RegExp | undefined> = {
    'auth/environment.ts':
      /process\.env\.(BROWSER|DISPLAY|WAYLAND_DISPLAY|CI)\b/,
    'output.ts': /process\.env\.NO_COLOR\b/,
    'config.ts': /process\.env\.(APPDATA|LOCALAPPDATA|HOME)\b/,
    'daemon.ts': undefined,
    'index.ts': undefined,
    'local-tools/crud/isolate.ts': undefined,
  };

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory())
        return entry.name === 'vendor' ? [] : sourceFiles(path);
      return entry.name.endsWith('.ts') ? [path] : [];
    });
  }

  test('every process.env outside a comment is on the list', () => {
    const offending: string[] = [];
    for (const path of sourceFiles(srcDir)) {
      const file = relative(srcDir, path).replaceAll('\\', '/');
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const code = line.trim();
        if (
          code.startsWith('*') ||
          code.startsWith('//') ||
          code.startsWith('/*')
        )
          return;
        if (code.includes('Bun.env')) {
          offending.push(`${file}:${index + 1}: ${code}`);
          return;
        }
        if (!code.includes('process.env')) return;
        if (file in ALLOWED) {
          const pattern = ALLOWED[file];
          if (!pattern || pattern.test(code)) return;
        }
        offending.push(`${file}:${index + 1}: ${code}`);
      });
    }
    expect(offending).toEqual([]);
  });
});

describe('--auth decides the credential once', () => {
  test('--auth apikey with a JWT set: the MCP route keeps the API key', async () => {
    await configForTests({
      env: {
        SEMANTIUS_JWT: 'eyJ.e30.sig',
        SEMANTIUS_API_KEY: 'sk-test-secret',
        SEMANTIUS_DISABLE_JWT_CACHE: '1',
      },
      auth: 'apikey',
    });
    const result = (await transformConfigWithJwt('crud', {
      url: 'https://test-org.semantius.ai/mcp',
      headers: { 'x-api-key': 'sk-test-secret' },
    })) as { headers: Record<string, string> };
    expect(result.headers.Authorization).toBeUndefined();
    expect(result.headers['x-api-key']).toBe('sk-test-secret');
  });

  test('--auth jwt with an API key set: the MCP route sends no key', async () => {
    await configForTests({
      env: {
        SEMANTIUS_HOST: 'x.example.com',
        SEMANTIUS_API_KEY: 'sk-test-secret',
        SEMANTIUS_DISABLE_JWT_CACHE: '1',
      },
      auth: 'jwt',
    });
    const result = (await transformConfigWithJwt('crud', {
      url: 'https://x.example.com/mcp',
      headers: { 'x-api-key': 'sk-test-secret' },
    })) as { headers: Record<string, string> };
    expect(result.headers['x-api-key']).toBeUndefined();
  });

  test('a key written into a server entry still goes to that server', async () => {
    await configForTests({ env: { SEMANTIUS_DISABLE_JWT_CACHE: '1' } });
    const result = (await transformConfigWithJwt('custom', {
      url: 'https://custom.example.com/mcp',
      headers: { 'x-api-key': 'sk-literal' },
    })) as { headers: Record<string, string> };
    expect(result.headers['x-api-key']).toBe('sk-literal');
  });
});

describe('a daemon resolves the settings of the CLI that started it', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'semantius-resolve-daemon-'));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  test('from the environment handed down, whatever the files around it say', async () => {
    // The CLI: a config file elsewhere, with a .env beside it.
    const configDir = join(projectDir, 'config');
    await mkdir(configDir);
    await writeFile(join(configDir, 'mcp_servers.json'), '{"mcpServers":{}}');
    await writeFile(
      join(configDir, '.env'),
      'SEMANTIUS_TIMEOUT=60\nSEMANTIUS_MAX_RETRIES=0\n',
    );
    const execPath = join(projectDir, 'semantius');
    const cli = resolveConfig({
      configPath: join(configDir, 'mcp_servers.json'),
      env: {},
      cwd: projectDir,
      execPath,
      userConfigDir: projectDir,
      home: projectDir,
    });
    // The daemon: no -c, and a .env of its own in the directory it runs in.
    await writeFile(join(projectDir, '.env'), 'SEMANTIUS_TIMEOUT=5\n');
    const daemon = resolveConfig({
      env: cli.vars,
      cwd: projectDir,
      execPath,
      userConfigDir: projectDir,
      home: projectDir,
      readFiles: false,
    });
    const settings = (c: typeof cli) => [
      c.timeoutMs,
      c.connectTimeoutMs,
      c.maxRetries,
      c.retryDelayMs,
      c.daemonIdleMs,
      c.debug,
    ];
    expect(cli.timeoutMs).toBe(60_000);
    expect(settings(daemon)).toEqual(settings(cli));
  });
});

describe('the CLI, configured once', () => {
  let projectDir: string;
  let profileDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'semantius-resolve-cwd-'));
    profileDir = await mkdtemp(join(tmpdir(), 'semantius-resolve-profile-'));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
    await rm(profileDir, { recursive: true, force: true });
  });

  async function runCli(
    args: string[],
    env: Record<string, string> = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    // Left out rather than blanked: a variable set in the shell, even to '',
    // is never overridden by a .env, and these tests are about the .env.
    const shell = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith('SEMANTIUS_'),
      ),
    );
    const proc = Bun.spawn(['bun', 'run', cliPath, ...args], {
      cwd: projectDir,
      env: {
        ...shell,
        SEMANTIUS_NO_DAEMON: '1',
        SEMANTIUS_MAX_RETRIES: '0',
        APPDATA: profileDir,
        LOCALAPPDATA: profileDir,
        HOME: profileDir,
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

  /** An MCP servers file with a .env beside it, in a directory of its own. */
  async function configBeside(dotenv: string): Promise<string> {
    const dir = join(projectDir, 'config');
    await mkdir(dir);
    await writeFile(
      join(dir, 'mcp_servers.json'),
      '{"mcpServers":{"utils":{}}}',
    );
    await writeFile(join(dir, '.env'), dotenv);
    return join(dir, 'mcp_servers.json');
  }

  test('--host with --auth apikey is an option error, not a crash', async () => {
    const result = await runCli([
      '--host',
      'acme.semantius.cloud',
      '--auth',
      'apikey',
      'whoami',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'Error [INVALID_OPTION]: --auth apikey cannot be combined with --host',
    );
    expect(result.stderr).toContain(
      'set SEMANTIUS_HOST to pair a host with SEMANTIUS_API_KEY',
    );
  });

  test('-h and -v see the host a --token names, wherever the flag stands', async () => {
    for (const args of [
      ['-h', '--token', `acme:${JWT}`],
      ['--token', `acme:${JWT}`, '-v'],
    ]) {
      const result = await runCli(args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toContain('No host configured');
    }
  });

  test('a CRUD_MCP in the .env beside the config file meets the self-hosted check', async () => {
    const config = await configBeside('SEMANTIUS_CRUD_MCP=1\n');
    const result = await runCli([
      '--host',
      'https://x.example.com',
      '-c',
      config,
      'info',
      'utils',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Error [NOT_AVAILABLE]: --crud-mcp');
  });

  test('a LOG_FILE in the .env beside the config file turns logging on', async () => {
    const logPath = join(projectDir, 'semantius.jsonl');
    const config = await configBeside(`SEMANTIUS_LOG_FILE=${logPath}\n`);
    const result = await runCli([
      '--host',
      'https://x.example.com',
      '-c',
      config,
      'info',
      'utils',
    ]);
    expect(result.exitCode).toBe(0);
    expect(existsSync(logPath)).toBe(true);
    const entry = JSON.parse(
      readFileSync(logPath, 'utf8').trim().split('\n')[0],
    );
    expect(entry.exit_code).toBe(0);
  });

  // POSIX only, like every daemon: there is none on Windows.
  test.skipIf(process.platform === 'win32')(
    'a daemon runs with the settings of the --env it was started under',
    async () => {
      const proc = Bun.spawn(
        [
          process.execPath,
          cliPath,
          '--daemon',
          `env-test-${process.pid}`,
          '--env',
          'PROD',
        ],
        {
          cwd: projectDir,
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
          env: {
            ...process.env,
            HOME: profileDir,
            [DAEMON_CONFIG_ENV]: JSON.stringify({
              postgrestProxy: 'http://127.0.0.1:9',
            }),
            // Idle for a second under PROD; ten minutes under the default.
            PROD_DAEMON_TIMEOUT: '1',
            SEMANTIUS_DAEMON_TIMEOUT: '600',
          },
        },
      );
      const started = Date.now();
      const exitCode = await Promise.race([
        proc.exited,
        Bun.sleep(15_000).then(() => undefined),
      ]);
      if (exitCode === undefined) proc.kill();
      // Its idle timeout ran out (exit 0, a second in), rather than it
      // failing to start (exit 1) or living on under the default prefix.
      expect(exitCode).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    },
    30_000,
  );
});
