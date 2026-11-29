#!/usr/bin/env node
// BoardUI source lives in the private sibling checkout ../TodeX_boardui (README
// "Development"). Fail early with a clear message instead of hundreds of
// unresolved '@/components/base/…' imports.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const boardUi = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'TodeX_boardui', 'src');
if (!existsSync(boardUi)) {
  console.error(`check-boardui: BoardUI source not found at ${boardUi}.`);
  console.error('Clone the private youtonghy/TodeX_boardui repository next to this checkout.');
  process.exit(1);
}
