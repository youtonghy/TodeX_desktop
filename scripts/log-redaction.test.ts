import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactUrlQuery } from '../src/renderer/lib/logRedaction.ts';

test('query values are dropped while names, host and path stay', () => {
  assert.equal(
    redactUrlQuery('wss://host.example:7345/v2/ws?enc=x25519&client_key=abc&auth_sig=s1&auth_sig=s2'),
    'wss://host.example:7345/v2/ws?enc=[redacted]&client_key=[redacted]&auth_sig=[redacted]',
  );
  assert.equal(redactUrlQuery('http://127.0.0.1:7345/health'), 'http://127.0.0.1:7345/health');
});

test('unparseable URLs still lose everything after the query mark', () => {
  assert.equal(redactUrlQuery('/v2/ws?auth_sig=secret'), '/v2/ws?[redacted]');
  assert.equal(redactUrlQuery('not a url'), 'not a url');
});

test('main-process logs drop URL query values, tokens, signatures and verification codes', async () => {
  const { isSensitiveLogKey, redactForLog } = await import('../src/main/debugLogger.ts');
  for (const key of ['token', 'authToken', 'accessToken', 'refresh_token', 'secret', 'deviceSecret', 'signature', 'sig', 'auth_sig', 'authSig', 'verificationCode', 'password']) {
    assert.equal(isSensitiveLogKey(key), true, key);
  }
  for (const key of ['inputTokens', 'tokenCount', 'signal', 'design', 'code', 'exitCode', 'status', 'url']) {
    assert.equal(isSensitiveLogKey(key), false, key);
  }
  assert.deepEqual(redactForLog({ authToken: 'a', code: 404, nested: { verification_code: '12345-67890' } }), {
    authToken: '[REDACTED]',
    code: 404,
    nested: { verification_code: '[REDACTED]' },
  });
  assert.equal(
    redactForLog('open todex-ipc://local/v2/ws?device_id=d1&auth_sig=s1&client_key=k1 failed'),
    'open todex-ipc://local/v2/ws?device_id=[redacted]&auth_sig=[redacted]&client_key=[redacted] failed',
  );
  assert.equal(redactForLog('token=abc; signature: xyz'), 'token=[REDACTED]; signature: [REDACTED]');
  assert.equal(redactForLog('plain message with 3 tokens'), 'plain message with 3 tokens');
});

test('STORE-10: DebugLogger redacts once, batches async writes, and flushes cleanly', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DebugLogger } = await import('../src/main/debugLogger.ts');
  const dir = mkdtempSync(join(tmpdir(), 'todex-debug-log-'));
  try {
    const logPath = join(dir, 'debug.log');
    const logger = new DebugLogger({
      enabled: true,
      buildVersion: 'DEV0.0.0',
      configPath: join(dir, 'store.json'),
      logPath,
      chromiumLogPath: '',
    });
    logger.start();
    logger.write('info', 'ipc.call', { authToken: 'secret-1', url: 'https://host/ws?auth_sig=xyz&ok=1' });
    logger.write('debug', 'ipc.done', { ok: true });
    await logger.flush();
    const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 3);
    assert.equal(lines[1].data.authToken, '[REDACTED]');
    assert.equal(lines[1].data.url, 'https://host/ws?auth_sig=[redacted]&ok=[redacted]');
    assert.equal(lines[2].event, 'ipc.done');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-10: DebugLogger reserves capacity for error/fatal under trace burst and flushes fatal synchronously', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DebugLogger } = await import('../src/main/debugLogger.ts');
  const dir = mkdtempSync(join(tmpdir(), 'todex-debug-burst-'));
  try {
    const logPath = join(dir, 'debug.log');
    const logger = new DebugLogger({
      enabled: true,
      buildVersion: 'DEV0.0.0',
      configPath: join(dir, 'store.json'),
      logPath,
      chromiumLogPath: '',
    });
    // Saturate normal line budget (> 4096 lines) with trace logs.
    for (let i = 0; i < 4200; i += 1) {
      logger.write('trace', 'burst.trace', { i });
    }
    // Fatal entry must still be accepted via reserved critical capacity and flushed synchronously.
    logger.write('fatal', 'process.uncaughtException', { reason: 'boom' });
    logger.flushSync();
    const content = readFileSync(logPath, 'utf8');
    assert.ok(content.includes('"event":"process.uncaughtException"'));
    assert.ok(content.includes('"event":"debug.logger.dropped"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
