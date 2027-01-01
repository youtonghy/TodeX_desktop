import { execFileSync } from 'node:child_process';

const SHORT_COMMIT_LENGTH = 7;

export type BuildMetadata = {
  version: string;
  date: string;
  branch: string;
  commit: string;
};

type GitRunner = (args: string[], cwd: string) => string;

function runGit(args: string[], cwd: string): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return '';
  }
}

export function normalizeCommit(value: string | undefined): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return '';
  if (/^[0-9a-f]{8,40}$/i.test(trimmed)) {
    return trimmed.slice(0, SHORT_COMMIT_LENGTH);
  }
  return trimmed;
}

export function resolveBuildMetadata(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  git?: GitRunner;
} = {}): BuildMetadata {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const git = options.git ?? runGit;

  const version = env.TODEX_BUILD_VERSION?.trim() || 'DEV0.0.0';
  const date = env.TODEX_BUILD_DATE?.trim() || now.toISOString().slice(0, 10);

  let branch = env.TODEX_BUILD_BRANCH?.trim()
    || env.GITHUB_HEAD_REF?.trim()
    || env.GITHUB_REF_NAME?.trim()
    || '';
  if (!branch) {
    const head = git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    if (head && head !== 'HEAD') {
      branch = head;
    } else {
      branch = git(['describe', '--tags', '--exact-match'], cwd);
    }
  }

  const rawCommit = env.TODEX_BUILD_COMMIT?.trim()
    || env.GITHUB_SHA?.trim()
    || git(['rev-parse', '--short=7', 'HEAD'], cwd);
  const commit = normalizeCommit(rawCommit);

  return { version, date, branch, commit };
}
