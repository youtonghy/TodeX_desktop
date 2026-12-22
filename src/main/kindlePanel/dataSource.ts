import { readFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { join } from 'node:path';

export type KindleConversationItem = {
  id: string;
  title: string;
  preview: string;
  workspace: string;
  workspacePath: string;
  provider: string;
  model: string;
  nativeStatus: string;
  statusLabel: string;
  statusKind: 'running' | 'waiting' | 'idle';
  updatedAt: number;
  goalObjective: string;
  todayTokens: number;
  todayTurns: number;
  totalTokens: number;
  totalTurns: number;
  at: number;
};

export type KindleTaskItem = {
  id: string;
  title: string;
  status: string;
  workspace: string;
};

export type KindleSnapshot = {
  now: Date;
  pickedDate: Date;
  dayOffset: number;
  backendOk: boolean;
  backendMs: number;
  procs: Array<{ program?: string }>;
  running: KindleConversationItem[];
  waiting: KindleConversationItem[];
  todayRows: KindleConversationItem[];
  allRows: KindleConversationItem[];
  todayTokens: number;
  pickedTokens: number;
  hourly: number[];
  agentShares: Array<[string, number]>;
  modelShares: Array<[string, number]>;
  openTasks: KindleTaskItem[];
  doneTasksCount: number;
  load1: number;
};

const WORKSPACES_KEY = 'todex.desktop.workspaces.v1';
const CONVERSATIONS_KEY = 'todex.desktop.conversations.v1';
const USAGE_KEY = 'todex.desktop.usageRecords.v1';
const FAILED_STATUS_RE = /error|failed|异常|失败/i;

const PROVIDER_LABELS: Record<string, string> = {
  codex: 'Codex CLI',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  pi: 'Pi',
  opencode: 'OpenCode',
  grok: 'Grok Build',
  devin: 'Devin',
  deepseek: 'DeepSeek',
};

type RawRecord = Record<string, unknown>;

function parseArray(value: unknown): RawRecord[] {
  let resolved = value;
  if (typeof resolved === 'string') {
    try {
      resolved = JSON.parse(resolved);
    } catch {
      return [];
    }
  }
  return Array.isArray(resolved) ? resolved.filter((item): item is RawRecord => Boolean(item && typeof item === 'object')) : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function providerDisplay(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (!key) return 'Agent';
  return PROVIDER_LABELS[key] ?? raw;
}

export function formatTokens(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) {
    const val = n / 10_000;
    return val >= 100 ? `${Math.round(val)}万` : `${val.toFixed(1)}万`;
  }
  return n.toLocaleString('en-US');
}

export function formatClock(tsMs: number): string {
  if (!tsMs) return '--:--';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatRelTime(tsMs: number, nowMs = Date.now()): string {
  if (!tsMs) return '';
  const diff = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}小时前`;
  return `${Math.floor(diff / 86_400)}天前`;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Exact port of `@todex/protocol/conversationRuntime.ts` `usageTotalTokens`. */
export function usageTotalTokens(record: RawRecord): number {
  if (typeof record.totalTokens === 'number' && Number.isFinite(record.totalTokens)) {
    return record.totalTokens;
  }
  let base = asNumber(record.inputTokens) + asNumber(record.outputTokens);
  if (record.cacheSemantics === 'additional') {
    base += asNumber(record.cachedInputTokens) + asNumber(record.cacheWriteTokens);
  }
  return base;
}

/** Exact port of `@todex/protocol/readPositions.ts` `hasUnseenEvents`. */
export function hasUnseenEvents(lastSequence: unknown, readSequence: unknown): boolean {
  return typeof readSequence === 'number' && typeof lastSequence === 'number' && lastSequence > readSequence;
}

/** Exact port of `src/renderer/session/conversationAttention.ts` `conversationAttention`. */
export function conversationAttention(conv: RawRecord): 'issue' | 'unread' | null {
  const nativeStatus = asString(conv.nativeStatus);
  if (conv.readSequence !== undefined && conv.readSequence !== null) {
    if (!hasUnseenEvents(conv.lastSequence, conv.readSequence)) return null;
    return FAILED_STATUS_RE.test(nativeStatus) ? 'issue' : 'unread';
  }
  const lastReadAt = asNumber(conv.lastReadAt);
  const updatedAt = asNumber(conv.updatedAt);
  if (FAILED_STATUS_RE.test(nativeStatus) && updatedAt > lastReadAt) return 'issue';
  const lastCompletedAt = asNumber(conv.lastCompletedAt);
  return lastCompletedAt > lastReadAt ? 'unread' : null;
}

export type KindleDataSourceOptions = {
  readStoreKey: (key: string) => unknown;
  checkHealth: () => Promise<{ ok: boolean; ms: number }>;
  agentDataDir?: string;
  now?: () => Date;
};

export class KindleDataSource {
  private readonly options: KindleDataSourceOptions;
  private readonly agentDir: string;
  private healthCache: { at: number; ok: boolean; ms: number } = { at: 0, ok: false, ms: 0 };

  constructor(options: KindleDataSourceOptions) {
    this.options = options;
    this.agentDir = options.agentDataDir ?? join(homedir(), '.todex-agent');
  }

  private async getHealth(): Promise<{ ok: boolean; ms: number }> {
    const now = Date.now();
    if (now - this.healthCache.at < 3000) {
      return { ok: this.healthCache.ok, ms: this.healthCache.ms };
    }
    const res = await this.options.checkHealth().catch(() => ({ ok: false, ms: 0 }));
    this.healthCache = { at: now, ok: res.ok, ms: res.ms };
    return res;
  }

  private readJsonFile(file: string): RawRecord | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.agentDir, file), 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RawRecord) : null;
    } catch {
      return null;
    }
  }

  async snapshot(dayOffset = 0): Promise<KindleSnapshot> {
    const now = this.options.now ? this.options.now() : new Date();
    const health = await this.getHealth();

    const workspaces = parseArray(this.options.readStoreKey(WORKSPACES_KEY));
    const conversationsRaw = parseArray(this.options.readStoreKey(CONVERSATIONS_KEY));
    const usageRecords = parseArray(this.options.readStoreKey(USAGE_KEY));

    const wsMap = new Map<string, { name: string; path: string }>();
    for (const w of workspaces) {
      const id = asString(w.id);
      const rawName = asString(w.name).trim();
      const rawPath = asString(w.path).trim();
      let name = '无工作区';
      if (rawName && !rawName.startsWith('/')) name = rawName;
      else if (rawPath) name = rawPath.replace(/\/+$/, '').split('/').pop() || rawPath;
      else if (rawName) name = rawName.replace(/\/+$/, '').split('/').pop() || rawName;
      if (id) wsMap.set(id, { name, path: rawPath });
    }
    const wsName = (id: string) => (!id || id === 'workspace-none' ? '无工作区' : wsMap.get(id)?.name ?? '无工作区');

    const conversations = conversationsRaw.filter(
      (c) => !c.archived && !c.ephemeral && !c.parentConversationId,
    );

    const todayKey = dayKey(now);
    const pickedDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
    const pickedKey = dayKey(pickedDate);

    const hourly = Array.from({ length: 24 }, () => 0);
    const byConvToday = new Map<string, { tokens: number; turns: Set<string>; at: number }>();
    const byConvTotal = new Map<string, { tokens: number; turns: Set<string>; at: number }>();
    const agentTotals = new Map<string, number>();
    const modelTotals = new Map<string, number>();
    let todayTokens = 0;

    for (const u of usageRecords) {
      const ts = asNumber(u.updatedAt);
      const tok = usageTotalTokens(u);
      const cid = asString(u.conversationId);
      const tid = asString(u.turnId) || asString(u.id);

      let tot = byConvTotal.get(cid);
      if (!tot) {
        tot = { tokens: 0, turns: new Set(), at: 0 };
        byConvTotal.set(cid, tot);
      }
      tot.tokens += tok;
      if (tid) tot.turns.add(tid);
      if (ts > tot.at) tot.at = ts;

      if (ts <= 0) continue;
      const dt = new Date(ts);
      const dk = dayKey(dt);
      if (dk === todayKey) {
        todayTokens += tok;
        let cur = byConvToday.get(cid);
        if (!cur) {
          cur = { tokens: 0, turns: new Set(), at: 0 };
          byConvToday.set(cid, cur);
        }
        cur.tokens += tok;
        if (tid) cur.turns.add(tid);
        if (ts > cur.at) cur.at = ts;
      }
      if (dk === pickedKey) {
        hourly[dt.getHours()] += tok;
        const p = providerDisplay(asString(u.provider));
        const m = asString(u.model) || '未知模型';
        agentTotals.set(p, (agentTotals.get(p) ?? 0) + tok);
        modelTotals.set(m, (modelTotals.get(m) ?? 0) + tok);
      }
    }

    const running: KindleConversationItem[] = [];
    const waiting: KindleConversationItem[] = [];
    const todayRows: KindleConversationItem[] = [];
    const allRows: KindleConversationItem[] = [];

    for (const c of conversations) {
      const id = asString(c.id);
      const ns = asString(c.nativeStatus).toLowerCase() || 'idle';
      const updatedAt = asNumber(c.updatedAt);
      const wid = asString(c.workspaceId);
      const tu = byConvToday.get(id);
      const totalU = byConvTotal.get(id);

      const item: KindleConversationItem = {
        id,
        title: (asString(c.title) || asString(c.preview) || '未命名对话').trim(),
        preview: asString(c.preview).trim(),
        workspace: wsName(wid),
        workspacePath: wsMap.get(wid)?.path ?? '',
        provider: providerDisplay(asString(c.provider)),
        model: asString(c.model),
        nativeStatus: ns,
        statusLabel: '空闲',
        statusKind: 'idle',
        updatedAt,
        goalObjective: asString(c.goalObjective),
        todayTokens: tu?.tokens ?? 0,
        todayTurns: tu?.turns.size ?? 0,
        totalTokens: totalU?.tokens ?? 0,
        totalTurns: totalU?.turns.size ?? 0,
        at: Math.max(tu?.at ?? 0, updatedAt),
      };

      if (ns === 'waiting_permission') {
        item.statusLabel = '等待授权';
        item.statusKind = 'waiting';
        waiting.push(item);
      } else if (ns === 'running') {
        item.statusLabel = '正在工作';
        item.statusKind = 'running';
        running.push(item);
      } else {
        const att = conversationAttention(c);
        if (att === 'issue') {
          item.statusLabel = '出错';
          item.statusKind = 'waiting';
          waiting.push(item);
        } else if (att === 'unread') {
          item.statusLabel = '未读回复';
          item.statusKind = 'waiting';
          waiting.push(item);
        }
      }

      allRows.push(item);
      if (byConvToday.has(id) || (updatedAt > 0 && dayKey(new Date(updatedAt)) === todayKey)) {
        todayRows.push(item);
      }
    }

    const byRecent = (a: KindleConversationItem, b: KindleConversationItem) => b.updatedAt - a.updatedAt;
    running.sort(byRecent);
    waiting.sort(byRecent);
    todayRows.sort((a, b) => b.at - a.at);
    const rank = (k: KindleConversationItem['statusKind']) => (k === 'running' ? 0 : k === 'waiting' ? 1 : 2);
    allRows.sort((a, b) => rank(a.statusKind) - rank(b.statusKind) || b.updatedAt - a.updatedAt);

    const procsRaw = this.readJsonFile('provider_processes.json')?.processes;
    const procs = Array.isArray(procsRaw) ? (procsRaw as Array<{ program?: string }>) : [];

    const tasksRaw = this.readJsonFile('kanban_tasks.json')?.tasks;
    const openTasks: KindleTaskItem[] = [];
    let doneTasksCount = 0;
    if (Array.isArray(tasksRaw)) {
      for (const t of tasksRaw) {
        if (!t || typeof t !== 'object') continue;
        const rec = t as RawRecord;
        if (rec.status === 'done') {
          doneTasksCount += 1;
        } else {
          openTasks.push({
            id: asString(rec.id),
            title: asString(rec.title) || '未命名任务',
            status: asString(rec.status) || 'todo',
            workspace: wsName(asString(rec.workspaceId)),
          });
        }
      }
    }

    const load1 = loadavg()[0] ?? 0;

    return {
      now,
      pickedDate,
      dayOffset,
      backendOk: health.ok,
      backendMs: health.ms,
      procs,
      running,
      waiting,
      todayRows,
      allRows,
      todayTokens,
      pickedTokens: hourly.reduce((acc, v) => acc + v, 0),
      hourly,
      agentShares: [...agentTotals.entries()].sort((a, b) => b[1] - a[1]),
      modelShares: [...modelTotals.entries()].sort((a, b) => b[1] - a[1]),
      openTasks,
      doneTasksCount,
      load1,
    };
  }
}
