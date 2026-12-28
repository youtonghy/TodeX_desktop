#!/usr/bin/env node
// The sibling checkouts this app builds from (TodeX_protocol and the private
// TodeX_boardui) are pinned to exact commits in ci/sibling-revisions.json.
// CI checks them out at those commits and runs this script to prove the
// checkout matches; a build must never pick up whatever a sibling branch's
// HEAD happens to be.
//
// Usage:
//   node scripts/sibling-revisions.mjs                 verify ../<name> checkouts
//   node scripts/sibling-revisions.mjs --get <name>    print the pinned SHA
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const revisionsFile = join(root, 'ci', 'sibling-revisions.json');
const SHA = /^[0-9a-f]{40}$/;

function fail(message) {
  console.error(`[todex-desktop] sibling revision check failed: ${message}`);
  process.exit(1);
}

function loadRevisions() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(revisionsFile, 'utf8'));
  } catch (error) {
    fail(`cannot read ${revisionsFile}: ${error instanceof Error ? error.message : error}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(`${revisionsFile} must be a JSON object of repository name to commit SHA`);
  }
  const entries = Object.entries(parsed);
  if (!entries.length) fail(`${revisionsFile} is empty`);
  for (const [name, sha] of entries) {
    if (typeof sha !== 'string' || !SHA.test(sha)) {
      fail(`${name} must be pinned to a full 40-character lowercase commit SHA, got ${JSON.stringify(sha)}`);
    }
  }
  return parsed;
}

function headOf(path) {
  try {
    return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch (error) {
    fail(`cannot read HEAD of ${path}: ${error instanceof Error ? error.message : error}`);
  }
}

const revisions = loadRevisions();
const args = process.argv.slice(2);

if (args[0] === '--get') {
  const name = args[1];
  if (!name || !Object.hasOwn(revisions, name)) {
    fail(`unknown repository ${JSON.stringify(name)} (pinned: ${Object.keys(revisions).join(', ')})`);
  }
  console.log(revisions[name]);
  process.exit(0);
}

if (args.length) fail(`unknown arguments: ${args.join(' ')}`);

let failed = false;
for (const [name, expected] of Object.entries(revisions)) {
  const path = resolve(root, '..', name);
  if (!existsSync(path)) {
    console.error(`[todex-desktop] ${name} is missing at ${path} (expected commit ${expected})`);
    failed = true;
    continue;
  }
  const actual = headOf(path);
  if (actual !== expected) {
    console.error(`[todex-desktop] ${name} is at ${actual}, but ci/sibling-revisions.json pins ${expected}`);
    failed = true;
    continue;
  }
  console.log(`[todex-desktop] ${name} ok ${actual}`);
}

if (failed) process.exit(1);
