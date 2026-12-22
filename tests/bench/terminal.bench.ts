import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// `pnpm bench:terminal`: runs src/renderer/demo/terminalBench.ts in the
// `?demo` preview and prints a report (also written to
// test-results/terminal-bench.json). Not part of CI and asserts no limits:
// compare a run before and after a change on the same machine.
// `TODEX_BENCH_MB` sets the flood size per corpus (default 8).

type BenchWindow = Window & { __todexTerminalBench?: (options?: { megabytes?: number }) => Promise<unknown> };

test('terminal throughput, latency and switching', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/?demo&theme=dark');
  await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 60_000 });
  const megabytes = Number(process.env.TODEX_BENCH_MB) || 8;
  const result = await page.evaluate(
    (size) => (window as BenchWindow).__todexTerminalBench!({ megabytes: size }),
    megabytes,
  ) as {
    renderer: string;
    flood: Array<Record<string, number | string>>;
    burst: Record<string, number | string>;
    drainAfterStopMs: number;
    idleEchoMs: { p50: number; p95: number };
    floodEchoMs: { p50: number; p95: number; dropped: number; sent: number };
    showMs: { p50: number; p95: number };
  };
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/terminal-bench.json', `${JSON.stringify(result, null, 2)}\n`);
  console.log(`renderer: ${result.renderer}`);
  console.table([...result.flood, { ...result.burst, corpus: `${result.burst.corpus} ×4 burst` }]);
  console.log(`drain after output stops: ${result.drainAfterStopMs} ms`);
  console.log(`idle echo: p50 ${result.idleEchoMs.p50} ms, p95 ${result.idleEchoMs.p95} ms`);
  console.log(`echo during flood: p50 ${result.floodEchoMs.p50} ms, p95 ${result.floodEchoMs.p95} ms, skipped ${result.floodEchoMs.dropped}/${result.floodEchoMs.sent}`);
  console.log(`show a parked terminal: p50 ${result.showMs.p50} ms, p95 ${result.showMs.p95} ms`);
});
