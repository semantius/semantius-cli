/**
 * Unit tests for MCP client module
 */

import { describe, test, expect } from 'bun:test';
import {
  type HttpServerConfig,
  type StdioServerConfig,
  isHttpServer,
  isStdioServer,
} from '../src/config';
import { isTransientError } from '../src/client';
import { configForTests, configView } from './helpers/config';

describe('client', () => {
  describe('server config type guards', () => {
    test('identifies HTTP server configs', () => {
      const httpConfig: HttpServerConfig = {
        url: 'https://mcp.example.com',
        headers: { Authorization: 'Bearer token' },
      };

      expect(isHttpServer(httpConfig)).toBe(true);
      expect(isStdioServer(httpConfig)).toBe(false);
    });

    test('identifies stdio server configs', () => {
      const stdioConfig: StdioServerConfig = {
        command: 'node',
        args: ['./server.js'],
        env: { DEBUG: 'true' },
      };

      expect(isStdioServer(stdioConfig)).toBe(true);
      expect(isHttpServer(stdioConfig)).toBe(false);
    });

    test('handles minimal HTTP config', () => {
      const minimalHttp: HttpServerConfig = {
        url: 'https://example.com',
      };

      expect(isHttpServer(minimalHttp)).toBe(true);
    });

    test('handles minimal stdio config', () => {
      const minimalStdio: StdioServerConfig = {
        command: 'echo',
      };

      expect(isStdioServer(minimalStdio)).toBe(true);
    });
  });

  describe('isTransientError', () => {
    test('detects transient errors by code', () => {
      const errWithCode = new Error('Connection failed') as NodeJS.ErrnoException;
      errWithCode.code = 'ECONNREFUSED';
      expect(isTransientError(errWithCode)).toBe(true);

      const timeoutErr = new Error('Timeout') as NodeJS.ErrnoException;
      timeoutErr.code = 'ETIMEDOUT';
      expect(isTransientError(timeoutErr)).toBe(true);

      const resetErr = new Error('Reset') as NodeJS.ErrnoException;
      resetErr.code = 'ECONNRESET';
      expect(isTransientError(resetErr)).toBe(true);
    });

    test('detects HTTP transient errors by message', () => {
      expect(isTransientError(new Error('502 Bad Gateway'))).toBe(true);
      expect(isTransientError(new Error('503 Service Unavailable'))).toBe(true);
      expect(isTransientError(new Error('504 Gateway Timeout'))).toBe(true);
      expect(isTransientError(new Error('429 Too Many Requests'))).toBe(true);
    });

    test('detects network-related errors by message', () => {
      expect(isTransientError(new Error('network error occurred'))).toBe(true);
      expect(isTransientError(new Error('network timeout'))).toBe(true);
      expect(isTransientError(new Error('connection reset by peer'))).toBe(true);
      expect(isTransientError(new Error('connection refused'))).toBe(true);
      expect(isTransientError(new Error('request timeout'))).toBe(true);
    });

    test('returns false for non-transient errors', () => {
      expect(isTransientError(new Error('Invalid JSON'))).toBe(false);
      expect(isTransientError(new Error('Permission denied'))).toBe(false);
      expect(isTransientError(new Error('Not found'))).toBe(false);
    });

    test('avoids false positives with word boundaries', () => {
      // Should NOT match - these contain numbers but not as HTTP status codes
      expect(isTransientError(new Error('Error at line 502 in file'))).toBe(false);
      expect(isTransientError(new Error('Port 5029 is in use'))).toBe(false);
      // Should NOT match - network is just part of a word
      expect(isTransientError(new Error('social network tool failed'))).toBe(false);
    });
  });

  describe('timeout (SEMANTIUS_TIMEOUT)', () => {
    test('returns default of 1800000ms (30 minutes)', async () => {
      await configForTests();
      expect(configView().timeoutMs).toBe(1800000);
    });

    test('respects SEMANTIUS_TIMEOUT env var', async () => {
      await configForTests({ env: { SEMANTIUS_TIMEOUT: '60' } });
      expect(configView().timeoutMs).toBe(60000);
    });

    test('ignores invalid values', async () => {
      await configForTests({ env: { SEMANTIUS_TIMEOUT: 'invalid' } });
      expect(configView().timeoutMs).toBe(1800000);
    });

    test('ignores negative values', async () => {
      await configForTests({ env: { SEMANTIUS_TIMEOUT: '-5' } });
      expect(configView().timeoutMs).toBe(1800000);
    });

    test('ignores zero', async () => {
      await configForTests({ env: { SEMANTIUS_TIMEOUT: '0' } });
      expect(configView().timeoutMs).toBe(1800000);
    });
  });

  describe('concurrency (SEMANTIUS_CONCURRENCY)', () => {
    test('returns default of 5', async () => {
      await configForTests();
      expect(configView().concurrency).toBe(5);
    });

    test('respects SEMANTIUS_CONCURRENCY env var', async () => {
      await configForTests({ env: { SEMANTIUS_CONCURRENCY: '10' } });
      expect(configView().concurrency).toBe(10);
    });

    test('ignores negative values', async () => {
      await configForTests({ env: { SEMANTIUS_CONCURRENCY: '-3' } });
      expect(configView().concurrency).toBe(5);
    });

    test('ignores zero', async () => {
      await configForTests({ env: { SEMANTIUS_CONCURRENCY: '0' } });
      expect(configView().concurrency).toBe(5);
    });

    test('ignores invalid values', async () => {
      await configForTests({ env: { SEMANTIUS_CONCURRENCY: 'many' } });
      expect(configView().concurrency).toBe(5);
    });
  });

  describe('max retries (SEMANTIUS_MAX_RETRIES)', () => {
    test('returns default of 3', async () => {
      await configForTests();
      expect(configView().maxRetries).toBe(3);
    });

    test('respects SEMANTIUS_MAX_RETRIES env var', async () => {
      await configForTests({ env: { SEMANTIUS_MAX_RETRIES: '5' } });
      expect(configView().maxRetries).toBe(5);
    });

    test('allows zero (disable retries)', async () => {
      await configForTests({ env: { SEMANTIUS_MAX_RETRIES: '0' } });
      expect(configView().maxRetries).toBe(0);
    });

    test('ignores negative values', async () => {
      await configForTests({ env: { SEMANTIUS_MAX_RETRIES: '-1' } });
      expect(configView().maxRetries).toBe(3);
    });
  });

  describe('retry delay (SEMANTIUS_RETRY_DELAY)', () => {
    test('returns default of 1000ms', async () => {
      await configForTests();
      expect(configView().retryDelayMs).toBe(1000);
    });

    test('respects SEMANTIUS_RETRY_DELAY env var', async () => {
      await configForTests({ env: { SEMANTIUS_RETRY_DELAY: '2000' } });
      expect(configView().retryDelayMs).toBe(2000);
    });

    test('ignores zero', async () => {
      await configForTests({ env: { SEMANTIUS_RETRY_DELAY: '0' } });
      expect(configView().retryDelayMs).toBe(1000);
    });

    test('ignores negative values', async () => {
      await configForTests({ env: { SEMANTIUS_RETRY_DELAY: '-500' } });
      expect(configView().retryDelayMs).toBe(1000);
    });
  });

  // Note: Actually testing connectToServer requires a real MCP server
  // Those tests are in the integration test suite
});
