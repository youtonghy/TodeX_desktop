import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCommit, resolveBuildMetadata } from './build-metadata.ts';

test('normalizeCommit trims and shortens long hex SHAs to 7 chars', () => {
  assert.equal(normalizeCommit('44e5ed1a2b3c4d5e6f708192a3b4c5d6e7f80910'), '44e5ed1');
  assert.equal(normalizeCommit('  a1b2c3d  '), 'a1b2c3d');
  assert.equal(normalizeCommit('release-tag'), 'release-tag');
  assert.equal(normalizeCommit('   '), '');
});

test('explicit TODEX_BUILD_* env vars win over GitHub env vars and git', () => {
  let gitCalled = false;
  const meta = resolveBuildMetadata({
    env: {
      TODEX_BUILD_VERSION: '2.3.4',
      TODEX_BUILD_DATE: '2026-10-20',
      TODEX_BUILD_BRANCH: 'release/2.3',
      TODEX_BUILD_COMMIT: '1234567890abcdef1234567890abcdef12345678',
      GITHUB_HEAD_REF: 'ignored-head',
      GITHUB_REF_NAME: 'ignored-ref',
      GITHUB_SHA: 'ffffffffffffffffffffffffffffffffffffffff',
    },
    now: new Date('2027-01-02T00:00:00Z'),
    git: () => {
      gitCalled = true;
      return 'should-not-run';
    },
  });

  assert.equal(gitCalled, false);
  assert.deepEqual(meta, {
    version: '2.3.4',
    date: '2026-10-20',
    branch: 'release/2.3',
    commit: '1234567',
  });
});

test('falls back to git branch, tag on detached HEAD, and UTC date', () => {
  const fromBranch = resolveBuildMetadata({
    env: {},
    now: new Date('2027-01-02T05:30:00Z'),
    git: (args) => {
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'feat/about';
      if (args[0] === 'rev-parse' && args[1] === '--short=7') return 'deadbee';
      return '';
    },
  });
  assert.deepEqual(fromBranch, {
    version: 'DEV0.0.0',
    date: '2027-01-02',
    branch: 'feat/about',
    commit: 'deadbee',
  });

  const fromTag = resolveBuildMetadata({
    env: {},
    now: new Date('2027-01-02T05:30:00Z'),
    git: (args) => {
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'HEAD';
      if (args[0] === 'describe') return 'v2.3.4';
      if (args[0] === 'rev-parse' && args[1] === '--short=7') return 'cafebab';
      return '';
    },
  });
  assert.deepEqual(fromTag, {
    version: 'DEV0.0.0',
    date: '2027-01-02',
    branch: 'v2.3.4',
    commit: 'cafebab',
  });
});

test('returns empty branch and commit when git is unavailable', () => {
  const meta = resolveBuildMetadata({
    env: {},
    now: new Date('2027-01-02T00:00:00Z'),
    git: () => '',
  });
  assert.deepEqual(meta, {
    version: 'DEV0.0.0',
    date: '2027-01-02',
    branch: '',
    commit: '',
  });
});
