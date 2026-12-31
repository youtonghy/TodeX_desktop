// Demo-preview fixtures: a fictional "Lumen" team with a few workspaces,
// conversations and the backend data the panels read. Everything here is
// served by the in-memory transport in ./transport.ts.
import type {
  AgentProvidersResponse,
  CliVersionsResponse,
  ConversationEvent,
  ConversationManifest,
  McpCatalog,
  ProviderCapabilities,
  ProviderDescriptor,
  ProviderKind,
  ProviderModelDescriptor,
  ProviderQuotasResponse,
  SkillCatalog,
} from '@todex/protocol/v2';
import type { KanbanTask, WorkspaceRecord } from '@todex/protocol/todex';
import type { UsageRecord } from '@todex/protocol/mobileParity';
import type { AgentDesktopSettings } from '@todex/protocol/agentDesktop';
import type { SshHostsResponse, SshKeysResponse } from '@todex/protocol/ssh';
import type { GitHubIssueItem, GitHubListPage, GitHubPullRequestItem, GitHubRunItem, GitLogPage, GitPullRequestSnapshot, GitScanResult, GitStatusSummary, GitWorkingTreeDiff, GitWorkspaceSnapshot } from '../lib/gitWorkspace';
import type { ConversationRecord } from '../session/helpers';

export const DEMO_SERVER_URL = 'http://127.0.0.1:7399';
/** The second backend of `?demo&backends=2` (the config sync preview). */
export const DEMO_SECOND_SERVER_URL = 'http://127.0.0.1:7398';
/** The unreachable backend of `?demo&backends=offline`. */
export const DEMO_OFFLINE_SERVER_URL = 'http://127.0.0.1:7396';
export const DEMO_OFFLINE_BACKEND_ID = 'demo-offline';
export const DEMO_ROOT = '/home/demo/projects';

const NOW = Date.now();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const iso = (time: number) => new Date(time).toISOString();

function workspace(id: string, name: string, extra: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id,
    name,
    path: `${DEMO_ROOT}/${name}`,
    sessionId: `session-${id}`,
    tenantId: 'local',
    threadId: '',
    model: 'opus',
    reasoningEffort: 'high',
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - HOUR,
    ...extra,
  };
}

export const demoWorkspaces: WorkspaceRecord[] = [
  workspace('ws-lumen-web', 'lumen-web', { groupId: 'grp-lumen', groupName: 'Lumen', sortOrder: 0, updatedAt: NOW - 5 * MINUTE }),
  workspace('ws-lumen-api', 'lumen-api', { groupId: 'grp-lumen', groupName: 'Lumen', sortOrder: 1 }),
  workspace('ws-design-tokens', 'design-tokens', { sortOrder: 2, icon: 'palette', iconColor: '#7C5CFC' }),
  workspace('ws-infra', 'infra-scripts', { sortOrder: 3, model: 'gpt-5.5' }),
];

/** Cached workspaces of the offline backend (`?demo&backends=offline`). */
export const demoOfflineWorkspaces: WorkspaceRecord[] = [
  workspace('ws-g14-firmware', 'g14-firmware', { backendConnectionId: DEMO_OFFLINE_BACKEND_ID, sortOrder: 2 }),
  workspace('ws-g14-dotfiles', 'dotfiles', { backendConnectionId: DEMO_OFFLINE_BACKEND_ID, sortOrder: 4 }),
];

const capabilities: ProviderCapabilities = {
  nativeResume: true,
  cancel: true,
  permissions: true,
  toolEvents: true,
  nativeSkills: true,
  nativeMcp: true,
  managedMcp: true,
  modelSelection: true,
  imageInput: true,
  imageInputMode: 'model',
  streaming: true,
  followUpQueue: true,
  backendQueue: true,
  scheduledConversations: true,
  permissionConfig: {
    modes: ['ask', 'accept-edits', 'auto', 'full-access'],
    defaultMode: 'auto',
    supportsPlan: true,
  },
};

function model(id: string, displayName: string, description: string, extra: Partial<ProviderModelDescriptor> = {}): ProviderModelDescriptor {
  return {
    id,
    displayName,
    description,
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'high',
    contextWindow: 200_000,
    imageInput: true,
    ...extra,
  };
}

export const demoModels: Partial<Record<ProviderKind, ProviderModelDescriptor[]>> = {
  'claude-code': [
    model('opus', 'Opus', '最强推理，适合复杂重构', { isDefault: true, family: 'opus' }),
    model('sonnet', 'Sonnet', '速度与质量均衡', { family: 'sonnet' }),
  ],
  codex: [
    model('gpt-5.5', 'GPT-5.5', '默认编码模型', { isDefault: true, contextWindow: 272_000 }),
    model('gpt-5.5-mini', 'GPT-5.5 mini', '轻量快速', { contextWindow: 272_000 }),
  ],
  pi: [model('pi-default', 'Pi Default', 'Pi 默认模型', { isDefault: true, supportedReasoningEfforts: ['medium'] })],
};

export const demoClaudeThirdPartyPinnedModels: ProviderModelDescriptor[] = [
  model('accounts/fireworks/models/deepseek-v4p1-flash-1214', 'accounts/fireworks/models/deepseek-v4p1-flash-1214', 'Custom model', { isDefault: true, pinned: true, contextWindow: 1_048_576 }),
  model('accounts/fireworks/routers/glm-5p3-flash-ultrafast', 'glm-5p3-flash-ultrafast', 'Custom Opus model', { pinned: true, contextWindow: 1_000_000 }),
  model('accounts/fireworks/models/hy4p1-flash', 'accounts/fireworks/models/hy4p1-flash', 'Custom Haiku model', { pinned: true, contextWindow: 262_144 }),
];

export const demoClaudeThirdPartyExtraModels: ProviderModelDescriptor[] = [
  model('accounts/fireworks/models/deepseek-v4p1-flash', 'accounts/fireworks/models/deepseek-v4p1-flash', 'Claude gateway model', { contextWindow: 1_048_576 }),
  model('accounts/fireworks/models/kimi-k3p1-pro', 'accounts/fireworks/models/kimi-k3p1-pro', 'Claude gateway model', { contextWindow: 262_144 }),
  model('accounts/fireworks/models/qwen4-max', 'accounts/fireworks/models/qwen4-max', 'Claude gateway model', { contextWindow: 262_144 }),
];

function provider(id: ProviderKind, displayName: string, available: boolean, unavailableReason?: string, extra: Partial<ProviderCapabilities> = {}): ProviderDescriptor {
  return {
    id,
    displayName,
    available,
    ...(unavailableReason ? { unavailableReason } : {}),
    profiles: ['default'],
    capabilities: { ...capabilities, ...extra },
    models: demoModels[id] ?? [],
  };
}

export const demoProviders: ProviderDescriptor[] = [
  provider('claude-code', 'Claude Code', true, undefined, { claudeRegionPreflight: true, controlActions: ['cancel', 'interrupt', 'fork'], privateConversations: 'native', backgroundTaskStop: true,
    permissionConfig: { ...capabilities.permissionConfig, supportsReplan: true } }),
  provider('codex', 'Codex CLI', true, undefined, { controlActions: ['cancel', 'interrupt', 'retry', 'fork', 'forkAt', 'compact', 'goal'], privateConversations: 'scrubbed' }),
  provider('pi', 'Pi', true),
  provider('opencode', 'OpenCode', false, 'opencode is not installed'),
  provider('antigravity', 'Antigravity', false, "executable 'agy' was not found"),
  provider('deepseek-harness', 'DeepSeek Harness', true),
];

// --- Conversation journals ---------------------------------------------------

type Journal = { manifest: ConversationManifest; events: ConversationEvent[] };

class JournalBuilder {
  readonly events: ConversationEvent[] = [];
  private time: number;
  private turn = 0;
  private turnId = '';

  constructor(private readonly conversationId: string, private readonly provider: ProviderKind, startedAt: number) {
    this.time = startedAt;
  }

  /** Any other event, e.g. `goal.updated`. */
  event(type: string, payload: Record<string, unknown>) {
    this.push(type, payload);
    return this;
  }

  private push(type: string, payload: Record<string, unknown>, gapMs = 6_000) {
    this.time += gapMs;
    this.events.push({
      schemaVersion: 2,
      eventId: `${this.conversationId}-e${this.events.length + 1}`,
      conversationId: this.conversationId,
      sequence: this.events.length + 1,
      time: iso(this.time),
      type,
      provider: this.provider,
      payload: { turnId: this.turnId, ...payload },
    });
  }

  user(content: string) {
    this.turn += 1;
    this.turnId = `${this.conversationId}-t${this.turn}`;
    this.push('message.created', { role: 'user', content }, 40_000);
    this.push('turn.started', { status: 'running' }, 800);
    return this;
  }

  think(thinking: string) {
    this.push('thought.delta', { thinking }, 3_000);
    return this;
  }

  /** Id of the latest `tool()` call. */
  lastToolCallId = '';

  tool(toolName: string, args: Record<string, unknown>, result?: string) {
    const toolCallId = `${this.turnId}-call${this.events.length}`;
    this.lastToolCallId = toolCallId;
    this.push('tool.started', { toolCallId, toolName, arguments: args }, 2_500);
    if (result !== undefined) this.push('tool.completed', { toolCallId, toolName, arguments: args, result, isError: false }, 4_000);
    return this;
  }

  /** A call a subagent made, tagged with its run (`subagentId`). */
  subagentTool(subagentId: string, toolName: string, args: Record<string, unknown>, result: string) {
    const toolCallId = `${subagentId}:call${this.events.length}`;
    this.push('tool.started', { toolCallId, toolName, arguments: args, subagentId }, 2_500);
    this.push('tool.completed', { toolCallId, toolName, arguments: args, result, isError: false, subagentId }, 4_000);
    return this;
  }

  /** Ends the turn on `text`; `waitingOn` lists background tasks the agent
   * still waits on afterwards (`background_tasks_pending`). */
  answer(text: string, usage: { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }, waitingOn?: Record<string, unknown>[]) {
    this.push('message.completed', {
      role: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      block: { category: 'assistant_final', id: `${this.turnId}-answer`, turnId: this.turnId, phase: 'completed' },
    }, 5_000);
    this.push('usage.updated', {
      model: usage.model,
      contextWindow: 200_000,
      usage: { last: { ...usage, total: usage.input + usage.output } },
    }, 200);
    if (waitingOn) {
      this.push('provider.event', {
        providerMethod: 'background_tasks_pending',
        metadata: { taskIds: waitingOn.map(task => task.taskId), tasks: waitingOn },
      }, 100);
    }
    this.push('turn.completed', { status: 'completed' }, 300);
    return this;
  }

  get lastTime() {
    return this.time;
  }
}

function journal(
  id: string,
  workspaceRecord: WorkspaceRecord,
  providerKind: ProviderKind,
  title: string,
  startedAt: number,
  build: (journalBuilder: JournalBuilder) => void,
): Journal {
  const builder = new JournalBuilder(id, providerKind, startedAt);
  build(builder);
  const running = builder.events.at(-1)?.type !== 'turn.completed';
  return {
    events: builder.events,
    manifest: {
      schemaVersion: 2,
      id,
      provider: providerKind,
      ownerId: 'local',
      workspace: workspaceRecord.path,
      workspaceId: workspaceRecord.id,
      title,
      providerProfile: 'default',
      status: running ? 'running' : 'idle',
      lastSequence: builder.events.length,
      createdAt: iso(startedAt),
      updatedAt: iso(builder.lastTime),
    },
  };
}

const [lumenWeb, lumenApi, designTokens, infra] = demoWorkspaces;

const checkoutAnswer = `已把结账页的三处校验收敛成一个 schema，并补上了单元测试。

### 改动概览

| 文件 | 说明 |
| --- | --- |
| \`src/checkout/schema.ts\` | 新增，集中定义地址、联系方式和支付字段 |
| \`src/checkout/useCheckoutForm.ts\` | 改为基于 schema 推导类型与默认值 |
| \`src/checkout/*Form.tsx\` | 删除各自的内联校验，统一读取 \`errors\` |
| \`src/checkout/schema.test.ts\` | 新增 14 个用例 |

### 关键实现

\`\`\`ts
export const checkoutSchema = z.object({
  contact: z.object({
    email: z.string().email('请输入有效的邮箱地址'),
    phone: z.string().regex(/^1\\d{10}$/, '手机号格式不正确'),
  }),
  address: addressSchema,
  payment: paymentSchema.refine(luhnCheck, { message: '卡号校验失败', path: ['cardNumber'] }),
});

export type CheckoutValues = z.infer<typeof checkoutSchema>;
\`\`\`

### 验证

- \`pnpm test checkout\`：**14 passed**
- \`pnpm typecheck\`：通过
- 手动检查了地址自动补全和卡号分组输入，行为与之前一致

下一步建议把 \`PaymentForm\` 的异步卡 BIN 查询也接入 schema 的 \`superRefine\`，这样错误提示能统一出现在字段下方。`;

const copyAnswer = `错误提示已统一为中文，颜色改用设计规范里的语义 token：

1. 字段错误使用 \`text-danger\`，不再写死十六进制颜色。
2. 提示文案集中到 \`src/checkout/messages.ts\`，方便后续接入 i18n。
3. 表单底部的汇总提示改用 HeroUI \`Alert status="danger"\`。

浅色和暗色模式下都检查过对比度，均满足 WCAG AA。`;

/** The plan the smart conversation handed in before its handoff. */
const SMART_DEMO_PLAN = '1. 拆出 `readExport.ts`\n2. 拆出 `color.ts`（OKLCH 换算）\n3. 拆出 `emit.ts`（CSS 与 d.ts）\n4. 补快照测试';

export const demoJournals: Journal[] = [
  journal('9b2f6c1e-4a7d-4f1e-9c3a-1d2e3f4a5b6c', lumenWeb, 'claude-code', '重构结账页表单校验', NOW - 3 * HOUR, (j) => {
    j.user('结账页的表单校验逻辑分散在三个组件里，帮我统一成一个 schema，并补上单元测试。')
      .think('先找出现有的校验分布在哪些文件，确认字段与规则，再决定用 zod 收敛成一个 schema，最后补测试。')
      .tool('Grep', { pattern: 'validate|errors\\.', path: 'src/checkout' }, 'src/checkout/AddressForm.tsx:42:  const validate = (values) => {\nsrc/checkout/PaymentForm.tsx:18:  if (!luhn(cardNumber)) errors.cardNumber = ...\nsrc/checkout/ContactForm.tsx:27:  errors.email = isEmail(email) ? undefined : ...')
      .tool('Read', { file_path: 'src/checkout/PaymentForm.tsx' }, 'export function PaymentForm() {\n  const [errors, setErrors] = useState({});\n  // 18 行内联校验……\n}')
      .tool('Write', { file_path: 'src/checkout/schema.ts' }, 'File created successfully at: src/checkout/schema.ts')
      .tool('Edit', { file_path: 'src/checkout/useCheckoutForm.ts', old_string: 'useState<FormErrors>', new_string: 'useForm<CheckoutValues>' }, 'The file src/checkout/useCheckoutForm.ts has been updated.')
      .tool('Bash', { command: 'pnpm test checkout', description: 'Run checkout unit tests' }, ' ✓ src/checkout/schema.test.ts (14 tests) 38ms\n\n Test Files  1 passed (1)\n      Tests  14 passed (14)')
      .answer(checkoutAnswer, { model: 'opus', input: 48_200, output: 6_420, cacheRead: 182_000, cacheWrite: 12_400 });
    j.user('顺便把 @src/checkout/messages.ts 里的错误提示文案改成中文，颜色和 [文件:设计规范.md] 保持一致。')
      .tool('Edit', { file_path: 'src/checkout/messages.ts' }, 'The file src/checkout/messages.ts has been updated.')
      .tool('Bash', { command: 'pnpm lint src/checkout', description: 'Lint checkout' }, '✔ No problems found')
      .answer(copyAnswer, { model: 'opus', input: 21_300, output: 2_150, cacheRead: 96_000, cacheWrite: 4_100 });
  }),
  journal('3c8d1f2a-6b4e-4d9a-8f1b-2a3b4c5d6e7f', lumenWeb, 'codex', '排查 Safari 下商品卡片抖动', NOW - 25 * MINUTE, (j) => {
    // Codex warns about its own config file and auto-reviews a command
    // (`provider_warning` / `auto_review` notices) while it works through a plan.
    j.user('Safari 17 下商品卡片在滚动时会抖动，帮我查一下原因。')
      .event('provider.event', {
        provider: 'codex', providerMethod: 'provider_warning', nativeMethod: 'configWarning',
        metadata: { kind: 'config', reason: 'Codex is ignoring 1 unrecognized configuration setting: `mcp_servers.context7.type`', path: '~/.codex/config.toml' },
      })
      .think('抖动通常来自 sticky 元素与 transform 的组合，或图片尺寸在加载后变化。先搜索 sticky 和 will-change。')
      .tool('shell', { command: ['rg', '-n', 'position: sticky|will-change', 'src/catalog'] }, 'src/catalog/ProductCard.css:12:  position: sticky;\nsrc/catalog/ProductCard.css:13:  will-change: transform;')
      // Codex's working plan (`turn/plan/updated`), shown above the composer.
      .event('plan.updated', {
        provider: 'codex', explanation: '先确认抖动来源，再用 WebKit 测试复现并修复。',
        steps: [
          { text: '定位 sticky 与 will-change 的组合', status: 'completed' },
          { text: '用 WebKit 跑商品卡片测试复现抖动', status: 'in_progress' },
          { text: '移除多余的 will-change 并补回归测试', status: 'pending' },
        ],
      })
      .event('provider.event', {
        provider: 'codex', providerMethod: 'auto_review', nativeMethod: 'item/autoApprovalReview/completed',
        metadata: { status: 'approved', reason: 'pnpm exec playwright test --project=webkit catalog', riskLevel: 'low', rationale: 'Runs the project\'s own tests; no writes outside the workspace.' },
      })
      .event('provider.event', {
        provider: 'codex', providerMethod: 'provider_warning', nativeMethod: 'guardianWarning',
        metadata: { kind: 'guardian', reason: 'Automatic approval review approved (risk: low, authorization: high): Runs the project\'s own WebKit tests inside the workspace.' },
      })
      .tool('shell', { command: ['pnpm', 'exec', 'playwright', 'test', '--project=webkit', 'catalog'] });
  }),
  journal('5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9', lumenWeb, 'pi', '为订单列表加分页', NOW - 2 * DAY, (j) => {
    j.user('订单列表一次加载全部数据太慢了，改成游标分页，每页 20 条。')
      .tool('read', { path: 'src/orders/OrderList.tsx' }, 'export function OrderList() { … }')
      .tool('edit', { path: 'src/orders/useOrders.ts' }, 'Applied 1 edit.')
      .answer('已改为游标分页：`useOrders` 返回 `fetchNextPage`，列表底部使用 HeroUI Pro `ListView` 的加载更多。首屏请求从 1.8 MB 降到 64 KB。', { model: 'pi-default', input: 18_000, output: 1_900, cacheRead: 0, cacheWrite: 0 });
  }),
  journal('7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', lumenApi, 'claude-code', '支付回调幂等处理', NOW - 1 * DAY, (j) => {
    j.user('支付网关会重复推送回调，订单偶尔被记两次账。请加上幂等处理。')
      .tool('Read', { file_path: 'internal/payment/webhook.go' }, 'func HandleWebhook(w http.ResponseWriter, r *http.Request) { … }')
      .tool('Edit', { file_path: 'internal/payment/webhook.go' }, 'The file internal/payment/webhook.go has been updated.')
      .tool('Bash', { command: 'go test -race -count=20 ./internal/payment/...', run_in_background: true }, 'Command running in background with ID: b4k9q2xt');
    // The turn ended while the race test still runs: Claude reports back in a
    // turn of its own, so the conversation shows it is still working.
    j.answer('回调现在以 `event_id` 作为幂等键写入 `payment_events` 表（唯一索引），重复推送会直接返回 200 而不再记账。并发重放测试已在后台运行，结果出来后我会继续汇报。', { model: 'sonnet', input: 32_000, output: 3_400, cacheRead: 64_000, cacheWrite: 6_000 },
      [{ taskId: 'b4k9q2xt', description: '并发重放测试（-race，20 轮）', taskType: 'local_bash', toolUseId: j.lastToolCallId }]);
  }),
  journal('2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a', designTokens, 'codex', '同步 HeroUI 主题变量', NOW - 4 * DAY, (j) => {
    j.user('把设计系统导出的 CSS 变量同步到 tokens 包里。')
      .tool('shell', { command: ['pnpm', 'build:tokens'] }, 'Built 96 tokens → dist/tokens.css')
      .answer('已同步 96 个 token，色相统一为 253.83，并生成了浅色与暗色两套变量。', { model: 'gpt-5.5', input: 12_000, output: 1_100, cacheRead: 40_000, cacheWrite: 0 });
    j.user('再检查一遍暗色模式的对比度。')
      .answer('暗色模式下 4 处文本对比度不足，已调整为 4.5:1 以上。', { model: 'gpt-5.5', input: 9_000, output: 800, cacheRead: 30_000, cacheWrite: 0 });
    j.event('goal.updated', { provider: 'codex', goal: { objective: '让所有组件通过 WCAG AA 对比度检查', status: 'active', tokensUsed: 184_000, timeUsedSeconds: 1_260, tokenBudget: null } });
  }),
  // Smart work mode: Claude plans with one model; once the plan is approved
  // the backend hands it off (`plan_handoff`) to the execute model.
  journal('8e9f0a1b-2c3d-4e5f-8a6b-7c8d9e0f1a2b', designTokens, 'claude-code', '拆分主题构建脚本', NOW - 5 * DAY, (j) => {
    j.user('build-tokens.ts 已经 600 多行了，先出个拆分方案，确认后再动手。')
      .think('先读构建脚本，按职责划分：读取导出、颜色换算、写 CSS 与类型声明。')
      .tool('Read', { file_path: 'scripts/build-tokens.ts' }, 'export async function buildTokens() {\n  // 读取 Figma 导出、换算 OKLCH、写入 dist……\n}')
      .tool('ExitPlanMode', { plan: SMART_DEMO_PLAN }, 'User has approved your plan.')
      .event('permission.requested', {
        permissionId: 'perm-smart-plan', kind: 'plan', title: "Approve Claude's plan?",
        details: { tool_name: 'ExitPlanMode', input: { plan: SMART_DEMO_PLAN }, plan: SMART_DEMO_PLAN },
        options: [{ optionId: 'approve', kind: 'allow_once', name: 'Approve' }, { optionId: 'request_changes', kind: 'reject_once', name: 'Request changes' }],
      })
      .event('permission.resolved', { permissionId: 'perm-smart-plan', outcome: 'allow_once', optionId: 'approve' })
      .event('provider.event', {
        provider: 'claude-code', providerMethod: 'plan_handoff',
        metadata: { workMode: 'implement', model: 'opus', reasoningEffort: 'medium', permissionMode: 'auto', applied: 'now', reason: 'plan_approved' },
      })
      .tool('Write', { file_path: 'scripts/tokens/color.ts' }, 'File created successfully at: scripts/tokens/color.ts')
      .tool('Bash', { command: 'pnpm build:tokens && pnpm test tokens', description: 'Build tokens and run tests' }, 'Built 96 tokens → dist/tokens.css\n ✓ tokens.snap.test.ts (3 tests)')
      .answer('已按计划拆成 `readExport.ts`、`color.ts` 和 `emit.ts` 三个模块，`build-tokens.ts` 只负责串联，输出与拆分前逐字节一致，并补了 3 个快照测试。', { model: 'opus', input: 26_000, output: 2_600, cacheRead: 88_000, cacheWrite: 5_200 });
  }),
];

/** The smart work mode conversation (Claude Code), already handed off to execution. */
export const demoSmartConversationId = '8e9f0a1b-2c3d-4e5f-8a6b-7c8d9e0f1a2b';

/** Local record fields a manifest does not carry (seeded into the store). */
export function demoConversationRecord(journal: Journal, record: ConversationRecord): ConversationRecord {
  return journal.manifest.id === demoSmartConversationId
    ? { ...record, mode: 'smart', smartPhase: 'execute', smartPhaseSequence: journal.manifest.lastSequence }
    : record;
}

// `?demo&board=busy` (and the site's `?autoplay` walkthrough): one
// conversation waits on a permission prompt, so the home board shows its
// waiting list.
if (typeof location !== 'undefined') {
  const params = new URLSearchParams(location.search);
  if (params.get('board') === 'busy' || params.has('autoplay')) {
    demoJournals[3].manifest.status = 'waiting_permission';
  }
  // `?demo&conversations=many`: lumen-web gets enough conversations to page
  // its sidebar list.
  if (params.get('conversations') === 'many') {
    const titles = ['补充购物车单元测试', '升级 React Router', '清理未使用的依赖', '修复深色模式图标', '优化首屏图片加载', '整理埋点事件命名'];
    titles.forEach((title, index) => {
      demoJournals.push(journal(`c0ffee00-0000-4000-8000-00000000000${index}`, lumenWeb, 'codex', title, NOW - (6 + index) * DAY, (j) => {
        j.user(title).answer('已完成。', { model: 'gpt-5.5', input: 4_000, output: 300, cacheRead: 0, cacheWrite: 0 });
      }));
    });
  }
}

// `?approval=acp`: an ACP agent (agy) waits on a command, a file write and an
// MCP tool at once, with the details the backend lifts from its requests.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('approval') === 'acp') {
  const options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
  const ask = (permissionId: string, details: Record<string, unknown>) => ({ permissionId, kind: 'tool', title: 'Allow ACP tool call?', details, options });
  demoJournals.push(journal('4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c', lumenWeb, 'antigravity', '清理构建缓存', NOW - 5 * MINUTE, (j) => {
    j.user('清掉旧的构建缓存，并记录到变更日志。')
      .event('permission.requested', ask('perm-acp-command', {
        tool_name: 'run_command', command: 'rm -rf dist .cache && pnpm build', cwd: '/Users/demo/lumen-web/packages/app', description: '清理缓存后重新构建',
      }))
      .event('permission.requested', ask('perm-acp-file', {
        tool_name: 'write_file', description: 'File CHANGELOG.md', paths: ['/Users/demo/lumen-web/CHANGELOG.md'],
      }))
      .event('permission.requested', ask('perm-acp-mcp', {
        tool_name: 'mcp_context7_query-docs', inputPreview: '{\n  "libraryId": "/vitejs/vite",\n  "query": "build cache directory"\n}',
      }));
  }));
  demoJournals.at(-1)!.manifest.status = 'waiting_permission';
}

// `?links=file`: agy's answer links files with `file:///` URLs, one of them
// outside the workspace.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('links') === 'file') {
  demoJournals.push(journal('6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d', lumenWeb, 'antigravity', '梳理结账校验入口', NOW - 5 * MINUTE, (j) => {
    j.user('结账校验的入口在哪里？')
      .answer('校验规则集中在 [schema.ts](file:///home/demo/projects/lumen-web/src/checkout/schema.ts#L12-L40)，接口约定见 [结账 接口.md](file:///home/demo/projects/lumen-api/docs/%E7%BB%93%E8%B4%A6%20%E6%8E%A5%E5%8F%A3.md)。', { model: 'gemini', input: 4_000, output: 300, cacheRead: 0, cacheWrite: 0 });
  }));
}

// `?subagents=agy`: agy delegates a review to two subagents whose own calls
// stream into the turn; the trace folds each subagent's steps into one row.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('subagents') === 'agy') {
  const metal = 'c5d1c2ec-362e-40d1-a2a0-f713260b44b8';
  const core = '457f2657-7f5d-4cf3-9712-af0d771142e4';
  demoJournals.push(journal('3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', lumenApi, 'antigravity', '审查引擎内存占用', NOW - 5 * MINUTE, (j) => {
    j.user('审查当前引擎的实现，有没有能节省内存占用的地方？')
      .tool('invoke_subagent', { Prompt: '审查 siforge-metal 的缓冲区分配', Role: 'Metal Reviewer', TypeName: 'self' }, 'Subagent started.')
      .event('subagent.started', { subagentId: metal, agentId: metal, title: 'Metal Reviewer', status: 'running' })
      .subagentTool(metal, 'run_command', { CommandLine: 'cargo bench -p siforge-metal --bench alloc' }, 'alloc/256MiB  time: [41.2 ms 41.6 ms 42.1 ms]')
      .tool('invoke_subagent', { Prompt: '审查 siforge-core 的张量生命周期', Role: 'Core Reviewer', TypeName: 'self' }, 'Subagent started.')
      .event('subagent.started', { subagentId: core, agentId: core, status: 'running' })
      .subagentTool(core, 'view_file', { AbsolutePath: '/Users/demo/lumen-api/crates/siforge-core/src/tensor.rs' }, 'pub struct Tensor { … }')
      .subagentTool(metal, 'view_file', { AbsolutePath: '/Users/demo/lumen-api/crates/siforge-metal/src/buffer.rs' }, 'pub struct BufferPool { … }')
      .subagentTool(core, 'grep_search', { Query: 'clone()', SearchPath: '/Users/demo/lumen-api/crates/siforge-core/src' }, '12 results')
      .tool('run_command', { CommandLine: 'git log --oneline -5' }, 'a1b2c3d perf(metal): reuse staging buffers')
      .event('subagent.completed', { subagentId: metal, agentId: metal, status: 'completed' })
      .event('subagent.completed', { subagentId: core, agentId: core, status: 'completed' })
      .answer('两处可以省内存：`BufferPool` 释放后没有回收 staging 缓冲区；`Tensor` 在算子之间多拷贝了一次中间结果。', { model: 'gemini', input: 21_000, output: 900, cacheRead: 38_000, cacheWrite: 0 });
  }));
}

// `?agent-calls=waiting`: a parent conversation whose turn handed off work to
// a background child agent (`agent_run` with `background: true`); while the
// child still runs, the parent stays visibly working and waiting on its reply.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('agent-calls') === 'waiting') {
  const parentId = '9f8e7d6c-5b4a-4321-9876-543210fedcba';
  const childId = '1a2b3c4d-5e6f-4789-abcd-ef0123456789';
  const childTurnId = `${childId}-turn-1`;
  const task = '检查 src/checkout 下的表单校验并补齐遗漏的边界回归测试。';
  demoJournals.push(journal(parentId, lumenWeb, 'claude-code', '后台委派子 Agent 检查', NOW - 2 * MINUTE, (j) => {
    j.user('先把主流程接线改好，再让代码审查在后台把结账页校验查一遍。')
      .tool('Edit', { file_path: 'src/checkout/state.ts' }, 'The file src/checkout/state.ts has been updated.')
      .tool('mcp__todex_agents__agent_run', { preset: '代码审查', agent: 'codex', text: task, background: true },
        JSON.stringify({ conversationId: childId, turnId: childTurnId, status: 'running', output: '', error: null, background: true }))
      .event('agent.call.started', {
        childConversationId: childId,
        childTurnId,
        agent: 'codex',
        model: 'gpt-5.5-codex',
        reasoningEffort: 'high',
        text: task,
        title: 'Agent call · Codex',
        presetId: 'ap-reviewer',
        presetName: '代码审查',
        background: true,
        status: 'running',
        startedAt: iso(NOW - 45 * 1000),
      })
      .answer('主流程接线已更新完成。已将结账页表单校验与边界回归自检交由 `@agent:代码审查` 在后台执行，完成后会自动通知并继续联调。', { model: 'sonnet', input: 24_000, output: 1_800, cacheRead: 42_000, cacheWrite: 3_200 });
  }));
  const childJournal = journal(childId, lumenWeb, 'codex', 'Agent call · Codex', NOW - 45 * 1000, (j) => {
    j.user(task)
      .tool('shell', { command: 'rg -n "validate" src/checkout' }, 'src/checkout/schema.ts:12: validate(email)');
  });
  childJournal.manifest.parentConversationId = parentId;
  childJournal.manifest.agentPreset = { id: 'ap-reviewer', name: '代码审查' };
  childJournal.manifest.status = 'running';
  demoJournals.push(childJournal);
}

/** Two turns of end-to-end encrypted history appended to `target`: one this
 * device holds no key for, and one whose content failed its integrity check
 * (the envelopes the decryptor leaves, `detailLocked` / `detailCorrupt`). */
function appendUnreadableHistory(target: Journal) {
  let time = Date.parse(target.events.at(-1)!.time);
  const push = (turnId: string, type: string, payload: Record<string, unknown>) => {
    time += 6_000;
    target.events.push({
      schemaVersion: 2, eventId: `${target.manifest.id}-e${target.events.length + 1}`, conversationId: target.manifest.id,
      sequence: target.events.length + 1, time: iso(time), type, provider: target.manifest.provider, payload: { turnId, ...payload },
    });
  };
  for (const [suffix, flags] of [['locked', { detailLocked: true }], ['corrupt', { detailLocked: true, detailCorrupt: true }]] as const) {
    const turnId = `${target.manifest.id}-${suffix}`;
    push(turnId, 'turn.started', { status: 'running' });
    push(turnId, 'message.created', { role: 'user', ...flags });
    push(turnId, 'message.delta', { role: 'assistant', ...flags });
    push(turnId, 'turn.completed', { status: 'completed' });
  }
  target.manifest.lastSequence = target.events.length;
  target.manifest.updatedAt = iso(time);
}

// `?history=unreadable`: the open conversation ends with history this device
// cannot read, once locked and once damaged.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('history') === 'unreadable') {
  appendUnreadableHistory(demoJournals[0]);
}

function privateJournal(source: Journal): Journal {
  return { ...source, manifest: { ...source.manifest, ephemeral: true } };
}

// A private (RAM-only) conversation: its manifest echoes `ephemeral`. Only
// the in-memory backend lists it; it is never seeded into local storage.
export const demoPrivateJournal: Journal = privateJournal(journal('c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f', infra, 'claude-code', '轮换部署密钥', NOW - 40 * MINUTE, (j) => {
  j.user('帮我检查 rotate-keys.sh 在轮换部署密钥时有没有把旧密钥留在日志里。')
    .tool('Read', { file_path: 'scripts/rotate-keys.sh' }, '#!/usr/bin/env bash\nset -euo pipefail\n# 生成新密钥并更新 secret store……')
    .answer('脚本在 `set -x` 打开时会把旧密钥打印到 CI 日志。已改为只在调试块里临时开启 `set -x`，并在轮换前后用 `***` 遮盖密钥变量。', { model: 'sonnet', input: 14_000, output: 1_200, cacheRead: 0, cacheWrite: 0 });
}));

/** A long conversation (`?demo&turn-outline`): more events than one history
 * window holds, so its first turns open unloaded and the turn navigator lists
 * them from the backend's turn outline. */
export function demoLongJournal(): Journal {
  const steps = ['梳理现有的路由守卫', '把登录态检查移到中间件', '为过期 token 加刷新逻辑', '补齐守卫的单元测试', '处理并发刷新的竞态',
    '把错误页改成统一组件', '清理旧的 auth context', '给中间件加日志', '更新文档里的鉴权流程', '跑一遍端到端测试',
    '修复 Safari 下 cookie 丢失', '收尾：合并前自查'];
  return journal('5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b', lumenApi, 'claude-code', '重写鉴权中间件', NOW - 6 * HOUR, (j) => {
    steps.forEach((step, index) => {
      j.user(`第 ${index + 1} 步：${step}。`);
      for (let call = 0; call < 100; call++) {
        j.tool('Read', { file_path: `src/auth/step${index + 1}-${call}.ts` }, `// ${step}\nexport {};`);
      }
      j.answer(`${step}已完成。`, { model: 'opus', input: 9_000, output: 800, cacheRead: 40_000, cacheWrite: 1_200 });
    });
  });
}

export const demoActiveConversationId = demoJournals[0].manifest.id;

// --- Panel data ----------------------------------------------------------------

export const demoQuota: ProviderQuotasResponse = {
  providers: {
    codex: {
      provider: 'codex', scope: 'account', state: 'ok', planType: 'pro', fetchedAt: NOW - 2 * MINUTE,
      windows: [
        { id: 'primary', usedPercent: 32, resetsAt: Math.floor((NOW + 3 * HOUR) / 1000), durationMins: 300 },
        { id: 'secondary', usedPercent: 58, resetsAt: Math.floor((NOW + 4 * DAY) / 1000), durationMins: 10_080 },
      ],
    },
    'claude-code': {
      provider: 'claude-code', scope: 'account', state: 'ok', planType: 'max', fetchedAt: NOW - 5 * MINUTE,
      windows: [
        { id: 'five_hour', usedPercent: 81, resetsAt: Math.floor((NOW + 90 * MINUTE) / 1000), durationMins: 300 },
        { id: 'seven_day', usedPercent: 46, resetsAt: Math.floor((NOW + 5 * DAY) / 1000), durationMins: 10_080 },
      ],
    },
    antigravity: {
      provider: 'antigravity', scope: 'account', state: 'unavailable', reason: "executable 'agy' was not found",
    },
  },
};

export const demoCliVersions: CliVersionsResponse = {
  checkedAt: iso(NOW - 10 * MINUTE),
  clis: [
    { id: 'claude-code', kind: 'managed', name: 'Claude Code', installed: true, currentVersion: '2.1.296', latestVersion: '2.1.296', status: 'upToDate', upgradeSupported: true, installSupported: true },
    { id: 'codex', kind: 'managed', name: 'Codex', installed: true, currentVersion: '0.162.0', latestVersion: '0.163.1', status: 'updateAvailable', upgradeSupported: true, installSupported: true },
    { id: 'pi', kind: 'managed', name: 'Pi', installed: true, currentVersion: '1.1.0', latestVersion: '1.1.0', status: 'upToDate', upgradeSupported: true, installSupported: true },
    { id: 'opencode', kind: 'managed', name: 'OpenCode', installed: false, latestVersion: '1.18.35', status: 'notInstalled', upgradeSupported: true, installSupported: true },
    // Not installable here; the CLI manager explains why in a tooltip.
    { id: 'grok-build', kind: 'managed', name: 'Grok Build', installed: false, latestVersion: '0.9.4', status: 'notInstalled', upgradeSupported: false, installSupported: false, installUnavailableReason: 'authDisabled' },
    { id: 'deepseek-harness', kind: 'managed', name: 'DeepSeek Harness', installed: true, currentVersion: '0.2.1-rc.2', latestVersion: '0.2.1-rc.2', status: 'upToDate', upgradeSupported: true, installSupported: true },
  ],
};

export const demoAgentProviders: AgentProvidersResponse = {
  updatedAt: NOW - DAY,
  agents: {
    'claude-code': {
      agent: 'claude-code',
      mode: 'exclusive',
      currentProviderId: 'anthropic-official',
      live: { kind: 'exclusive', configured: true, config: null, matchesCurrent: true },
      providers: [
        { id: 'anthropic-official', name: 'Anthropic 官方', settingsConfig: {}, category: 'official', websiteUrl: 'https://www.anthropic.com', createdAt: NOW - 20 * DAY, updatedAt: NOW - 2 * DAY },
        {
          id: 'team-gateway',
          name: '团队网关',
          settingsConfig: {
            env: {
              ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
              ANTHROPIC_AUTH_TOKEN: '__TODEX_MASKED__',
              ANTHROPIC_MODEL: 'deepseek-chat',
              ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-reasoner',
              ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-chat',
              ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-chat',
            },
          },
          category: 'custom',
          notes: '按项目计费',
          createdAt: NOW - 9 * DAY,
          updatedAt: NOW - 9 * DAY,
        },
      ],
    },
    codex: {
      agent: 'codex',
      mode: 'exclusive',
      currentProviderId: 'openai-official',
      live: { kind: 'exclusive', configured: true, config: null, matchesCurrent: true },
      providers: [
        { id: 'openai-official', name: 'OpenAI 官方', settingsConfig: {}, category: 'official', createdAt: NOW - 15 * DAY, updatedAt: NOW - 3 * DAY },
      ],
    },
    // A Pi gateway whose models declare image input and prices, for the
    // per-model editor.
    pi: {
      agent: 'pi',
      mode: 'additive',
      currentProviderId: 'team-gateway',
      live: { kind: 'additive', providers: {}, selection: { providerId: 'team-gateway', modelId: 'gpt-6.2-astra' }, unmanagedProviders: [] },
      providers: [
        {
          id: 'team-gateway',
          name: '团队网关',
          settingsConfig: {
            api: 'openai-responses',
            baseUrl: 'https://gateway.example.com/v1',
            apiKey: '__TODEX_MASKED__',
            models: [
              {
                id: 'gpt-6.2-astra',
                contextWindow: 524288,
                maxTokens: 65536,
                reasoning: true,
                input: ['text', 'image'],
                cost: { input: 2.5, output: 10, cacheRead: 0.25, cacheWrite: 0 },
                thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: null },
              },
              { id: 'deepseek-flash', contextWindow: 524288, reasoning: true },
            ],
          },
          createdAt: NOW - 5 * DAY,
          updatedAt: NOW - 5 * DAY,
        },
      ],
    },
    'deepseek-harness': {
      agent: 'deepseek-harness',
      mode: 'additive',
      currentProviderId: 'team-gateway',
      live: {
        kind: 'additive',
        providers: {
          'deepseek-official': { apiKey: '__TODEX_MASKED__' },
          'team-gateway': { displayName: '团队网关', api: 'openai-completions', baseURL: 'https://gateway.example.com/v1', models: [{ id: 'qwen3-coder' }, { id: 'kimi-k2' }] },
        },
        selection: { providerId: 'team-gateway', modelId: 'qwen3-coder' },
        unmanagedProviders: [],
      },
      providers: [
        { id: 'deepseek-official', name: 'DeepSeek', settingsConfig: { apiKey: '__TODEX_MASKED__' }, createdAt: NOW - 6 * DAY, updatedAt: NOW - 6 * DAY },
        {
          id: 'team-gateway',
          name: '团队网关',
          settingsConfig: {
            displayName: '团队网关',
            api: 'openai-completions',
            baseURL: 'https://gateway.example.com/v1',
            apiKey: '__TODEX_MASKED__',
            models: [
              { id: 'qwen3-coder', contextWindow: 262144, reasoningEfforts: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null } },
              { id: 'kimi-k2', contextWindow: 131072 },
            ],
          },
          createdAt: NOW - 4 * DAY,
          updatedAt: NOW - 4 * DAY,
        },
      ],
    },
  },
};

export function demoSkills(providerKind: ProviderKind): SkillCatalog {
  return {
    provider: providerKind,
    skills: [
      { resourceId: `${providerKind}:skill:frontend-review`, name: 'frontend-review', description: '按设计规范审查 UI 的间距、层级与对比度', scope: 'project', source: '.claude/skills/frontend-review', active: true, valid: true },
      { resourceId: `${providerKind}:skill:release-notes`, name: 'release-notes', description: '根据合并的 PR 生成发布说明', scope: 'user', source: '~/.agents/shared/skills/release-notes', active: true, valid: true },
      { resourceId: `${providerKind}:skill:db-migration`, name: 'db-migration', description: '生成可回滚的数据库迁移脚本', scope: 'project', source: '.claude/skills/db-migration', active: false, valid: true },
      // Installed as a symlink (~/.claude/skills/plan-gate -> ~/.codex/skills/plan-gate): read-only.
      { resourceId: `${providerKind}:skill:plan-gate`, name: 'plan-gate', description: '复杂任务先只读调查并给出完整计划，批准后再实施', scope: 'user', source: '~/.claude/skills/plan-gate', active: true, valid: true, linked: true },
    ],
  };
}

export function demoMcp(providerKind: ProviderKind): McpCatalog {
  return {
    provider: providerKind,
    servers: [
      { resourceId: `${providerKind}:mcp:github`, name: 'github', provider: providerKind, scope: 'user', source: '~/.agents/shared/mcp.json', transport: 'http', enabled: true, active: true, tools: [{ name: 'search_issues', description: '搜索仓库 issue' }, { name: 'create_pull_request', description: '创建 PR' }] },
      { resourceId: `${providerKind}:mcp:postgres`, name: 'postgres', provider: providerKind, scope: 'project', source: '.mcp.json', transport: 'stdio', enabled: true, active: true, tools: [{ name: 'query', description: '只读 SQL 查询' }] },
    ],
  };
}

export const demoGitWorkspace = (path: string): GitWorkspaceSnapshot => ({
  repositoryPath: path,
  initialized: true,
  currentBranch: 'feat/checkout-schema',
  branches: [
    { name: 'feat/checkout-schema', current: true, remote: false },
    { name: 'main', current: false, remote: false },
    { name: 'origin/main', current: false, remote: true },
  ],
  worktrees: [{ path, branch: 'feat/checkout-schema', current: true, main: true, locked: false, dirty: true, accessible: true }],
  dirty: true,
});

export const demoGitStatus = (path: string): GitStatusSummary => ({
  repositoryPath: path,
  initialized: true,
  branch: 'feat/checkout-schema',
  worktreeKind: 'main',
  changedFiles: 4,
  additions: 186,
  deletions: 52,
  statsTruncated: false,
  upstream: 'origin/feat/checkout-schema',
  ahead: 2,
  behind: 0,
});

const demoGitCommits = [
  { subject: 'feat(checkout): validate the card form with `schema.ts`', authorName: 'Claude', ago: 12 * MINUTE, pushed: false },
  { subject: 'test: cover the checkout schema edge cases', authorName: 'Claude', ago: 40 * MINUTE, pushed: false },
  { subject: 'fix: keep the coupon field when the cart reloads', authorName: 'Lin Yue', ago: 3 * HOUR, pushed: true },
  { subject: 'refactor(checkout): split useCheckoutForm into steps', authorName: 'Lin Yue', ago: 5 * HOUR, pushed: true },
  { subject: 'docs: describe the payment retry flow', authorName: 'Mara Ortiz', ago: DAY, pushed: true },
  { subject: 'chore: bump the payments SDK', authorName: 'Mara Ortiz', ago: 2 * DAY, pushed: true },
  { subject: 'Merge branch main into feat/checkout-schema', authorName: 'Lin Yue', ago: 3 * DAY, pushed: true },
  { subject: 'perf: memoize the shipping rate lookup', authorName: 'Claude', ago: 4 * DAY, pushed: true },
].map((commit, index) => ({
  sha: `${(0x9c4e1a7 + index * 0x1f3b5).toString(16)}d2b8f06e5a3c91f47b0e6d2a8c5f13e9b`.slice(0, 40),
  subject: commit.subject,
  authorName: commit.authorName,
  authoredAt: Math.floor((NOW - commit.ago) / 1000),
  pushed: commit.pushed,
}));

export const demoGitLog = (path: string, skip: number, limit: number): GitLogPage => ({
  repositoryPath: path,
  initialized: true,
  commits: demoGitCommits.slice(skip, skip + limit),
  hasMore: skip + limit < demoGitCommits.length,
});

export const demoGitPullRequest = (path: string): GitPullRequestSnapshot => ({
  repositoryPath: path,
  initialized: true,
  branch: 'feat/checkout-schema',
  pullRequest: null,
});

const ago = (ms: number) => iso(NOW - ms);
const DEMO_REPO = 'github.com/lumen-labs/lumen-web';
const demoRepoUrl = 'https://github.com/lumen-labs/lumen-web';
const label = (name: string) => ({ name, color: '' });

const demoGitHubPullRequests: GitHubPullRequestItem[] = [
  { number: 214, title: 'Checkout: validate the card form with a shared schema', state: 'open', draft: false, author: 'lin-yue',
    headRef: 'feat/checkout-schema', baseRef: 'main', updatedAt: ago(20 * MINUTE), comments: 4, labels: [label('checkout'), label('frontend')],
    reviewDecision: 'review_required', checks: 'failure' },
  { number: 211, title: 'Cache shipping rates per region', state: 'open', draft: false, author: 'mara-ortiz',
    headRef: 'perf/shipping-cache', baseRef: 'main', updatedAt: ago(3 * HOUR), comments: 1, labels: [label('performance')],
    reviewDecision: 'approved', checks: 'success' },
  { number: 209, title: 'Order history: paginate the list', state: 'open', draft: true, author: 'claude',
    headRef: 'feat/order-pagination', baseRef: 'main', updatedAt: ago(DAY), comments: 0, labels: [], checks: 'pending' },
  { number: 205, title: 'Bump the payments SDK to 6.2', state: 'merged', draft: false, author: 'mara-ortiz',
    headRef: 'chore/payments-sdk', baseRef: 'main', updatedAt: ago(2 * DAY), comments: 2, labels: [label('dependencies')],
    reviewDecision: 'approved', checks: 'success' },
  { number: 198, title: 'Experiment: one-page checkout', state: 'closed', draft: false, author: 'lin-yue',
    headRef: 'exp/one-page', baseRef: 'main', updatedAt: ago(6 * DAY), comments: 7, labels: [], reviewDecision: 'changes_requested', checks: 'success' },
].map(pr => ({ ...pr, url: `${demoRepoUrl}/pull/${pr.number}` }));

const demoGitHubIssues: GitHubIssueItem[] = [
  { number: 220, title: 'Coupon disappears after the cart reloads on Safari', state: 'open', author: 'qa-bot', updatedAt: ago(45 * MINUTE),
    comments: 3, labels: [label('bug'), label('checkout')] },
  { number: 217, title: 'Card form accepts expired dates', state: 'open', author: 'lin-yue', updatedAt: ago(5 * HOUR), comments: 1, labels: [label('bug')] },
  { number: 212, title: 'Show delivery estimates on the product page', state: 'open', author: 'mara-ortiz', updatedAt: ago(2 * DAY),
    comments: 0, labels: [label('enhancement')] },
  { number: 190, title: 'Payment retry loops on a declined card', state: 'closed', stateReason: 'completed', author: 'qa-bot',
    updatedAt: ago(4 * DAY), comments: 5, labels: [label('bug')] },
  { number: 184, title: 'Support IE 11', state: 'closed', stateReason: 'not_planned', author: 'guest-user', updatedAt: ago(9 * DAY), comments: 2, labels: [] },
].map(issue => ({ ...issue, url: `${demoRepoUrl}/issues/${issue.number}` }));

const demoGitHubRuns = (): GitHubRunItem[] => {
  const head = demoGitCommits[0].sha;
  const base = { event: 'push', branch: 'feat/checkout-schema' };
  return [
    { id: 9101, runNumber: 812, workflow: 'CI', title: demoGitCommits[0].subject, ...base, headSha: head, status: 'completed', conclusion: 'failure',
      createdAt: ago(10 * MINUTE), startedAt: ago(10 * MINUTE), updatedAt: ago(10 * MINUTE - 252_000) },
    { id: 9100, runNumber: 433, workflow: 'Lint', title: demoGitCommits[0].subject, ...base, headSha: head, status: 'completed', conclusion: 'success',
      createdAt: ago(10 * MINUTE), startedAt: ago(10 * MINUTE), updatedAt: ago(10 * MINUTE - 48_000) },
    { id: 9097, runNumber: 811, workflow: 'CI', title: demoGitCommits[1].subject, ...base, headSha: demoGitCommits[1].sha, status: 'completed', conclusion: 'success',
      createdAt: ago(38 * MINUTE), startedAt: ago(38 * MINUTE), updatedAt: ago(38 * MINUTE - 301_000) },
    { id: 9095, runNumber: 140, workflow: 'Deploy preview', title: 'perf: cache shipping rates per region', event: 'pull_request', branch: 'perf/shipping-cache',
      headSha: '5be0c3d17f2a9e84b6c1d0a7e3f5b2c8d9e4a1f6', status: 'in_progress', createdAt: ago(2 * MINUTE), startedAt: ago(2 * MINUTE), updatedAt: ago(MINUTE) },
    { id: 9090, runNumber: 810, workflow: 'CI', title: 'Merge pull request #205 from chore/payments-sdk', event: 'push', branch: 'main',
      headSha: '0c7d2e9f4a1b8c3d6e5f7a2b9c0d1e4f8a3b6c5d', status: 'completed', conclusion: 'cancelled',
      createdAt: ago(2 * DAY), startedAt: ago(2 * DAY), updatedAt: ago(2 * DAY - 90_000) },
  ].map(run => ({ ...run, url: `${demoRepoUrl}/actions/runs/${run.id}` }));
};

/** GET /v2/git/{pull-requests,issues,runs} for the demo repository: one page each. */
export function demoGitHubList(kind: string, path: string, query: URLSearchParams): GitHubListPage<'pull-requests' | 'issues' | 'runs'> {
  const state = query.get('state') ?? 'open';
  const matches = (itemState: string) => state === 'all' || (state === 'open' ? itemState === 'open' : itemState !== 'open');
  const branch = query.get('branch');
  const headSha = query.get('headSha');
  const items = kind === 'pull-requests' ? demoGitHubPullRequests.filter(pr => matches(pr.state))
    : kind === 'issues' ? demoGitHubIssues.filter(issue => matches(issue.state))
    : demoGitHubRuns().filter(run => (!branch || run.branch === branch) && (!headSha || run.headSha === headSha));
  return { repositoryPath: path, initialized: true, repository: DEMO_REPO, branch: 'feat/checkout-schema', items };
}

export const demoGitScan = (path: string): GitScanResult => ({
  repositories: [{
    path,
    name: path.split('/').pop() ?? path,
    branch: 'feat/checkout-schema',
    additions: 186,
    deletions: 52,
    ahead: 2,
    initialEligible: true,
    files: [
      { path: 'src/checkout/schema.ts', status: 'A', additions: 94, deletions: 0 },
      { path: 'src/checkout/schema.test.ts', status: 'A', additions: 61, deletions: 0 },
      { path: 'src/checkout/useCheckoutForm.ts', status: 'M', additions: 21, deletions: 38 },
      { path: 'src/checkout/PaymentForm.tsx', status: 'M', additions: 10, deletions: 14 },
    ],
  }],
});

// The working-tree diff the Git Diff pane shows: file headers, hunks, and
// added and removed lines.
export const demoGitDiff = (path: string): GitWorkingTreeDiff => ({
  repositoryPath: path,
  path: '',
  truncated: false,
  untracked: false,
  base: '4f1c2a9d7e3b8c6a5f0e1d2c3b4a5968778695a4',
  baseRef: 'upstream',
  diff: [
    'diff --git a/src/checkout/PaymentForm.tsx b/src/checkout/PaymentForm.tsx',
    'index 7a1e3c2..b94d0f8 100644',
    '--- a/src/checkout/PaymentForm.tsx',
    '+++ b/src/checkout/PaymentForm.tsx',
    '@@ -12,9 +12,7 @@ export function PaymentForm({ onSubmit }: PaymentFormProps) {',
    '   const form = useCheckoutForm();',
    '-  const [errors, setErrors] = useState<Record<string, string>>({});',
    '-  const validate = (values: CheckoutValues) => setErrors(runRules(values));',
    '+  const { errors, validate } = form;',
    ' ',
    '   return (',
    '     <form onSubmit={form.handleSubmit(onSubmit)}>',
    'diff --git a/src/checkout/schema.ts b/src/checkout/schema.ts',
    'new file mode 100644',
    'index 0000000..3d5e7a1',
    '--- /dev/null',
    '+++ b/src/checkout/schema.ts',
    '@@ -0,0 +1,4 @@',
    "+import { z } from 'zod';",
    '+',
    '+export const checkoutSchema = z.object({',
    "+  cardNumber: z.string().regex(/^\\d{16}$/),",
    '',
  ].join('\n'),
});

export const demoKanbanTasks: KanbanTask[] = [
  { id: 'task-1', workspaceId: lumenWeb.id, title: '结账页表单校验收敛', description: '统一 schema 并补测试', status: 'done', priority: 'medium', conversationId: demoJournals[0].manifest.id, conversationIds: [demoJournals[0].manifest.id], dueDate: new Date(NOW - 2 * DAY).toISOString().slice(0, 10), sortOrder: 0, createdAt: NOW - 3 * DAY, updatedAt: NOW - HOUR },
  { id: 'task-2', workspaceId: lumenWeb.id, title: 'Safari 卡片抖动', status: 'in-progress', priority: 'urgent', conversationId: demoJournals[1].manifest.id, conversationIds: [demoJournals[1].manifest.id], dueDate: new Date(NOW + 1 * DAY).toISOString().slice(0, 10), sortOrder: 1, createdAt: NOW - DAY, updatedAt: NOW - 25 * MINUTE },
  { id: 'task-3', workspaceId: lumenWeb.id, title: '订单列表虚拟滚动', description: '超过 500 条时启用', status: 'planned', priority: 'low', dueDate: new Date(NOW + 3 * DAY).toISOString().slice(0, 10), sortOrder: 2, createdAt: NOW - DAY, updatedAt: NOW - DAY },
  { id: 'task-4', workspaceId: lumenApi.id, title: '支付回调幂等', status: 'done', conversationId: demoJournals[3].manifest.id, conversationIds: [demoJournals[3].manifest.id], dueDate: new Date(NOW - 1 * DAY).toISOString().slice(0, 10), sortOrder: 0, createdAt: NOW - 2 * DAY, updatedAt: NOW - DAY },
  { id: 'task-6', workspaceId: lumenWeb.id, title: '首页首屏性能优化', description: 'LCP 降到 2s 以内', status: 'in-progress', priority: 'high', startDate: new Date(NOW - 1 * DAY).toISOString().slice(0, 10), dueDate: new Date(NOW + 3 * DAY).toISOString().slice(0, 10), sortOrder: 3, createdAt: NOW - 4 * DAY, updatedAt: NOW - 2 * HOUR },
  { id: 'task-6a', parentId: 'task-6', workspaceId: lumenWeb.id, title: '分析首屏瀑布图', description: '用 Lighthouse 跑首页，列出阻塞渲染的资源和耗时最长的请求。', status: 'done', conversationId: demoJournals[2].manifest.id, conversationIds: [demoJournals[2].manifest.id], sortOrder: 0, createdAt: NOW - 4 * DAY, updatedAt: NOW - 3 * DAY },
  { id: 'task-6b', parentId: 'task-6', workspaceId: lumenWeb.id, title: '图片改用 AVIF 并懒加载', description: '把首页的商品图换成 AVIF，首屏以下的图片加 loading="lazy"。', status: 'in-progress', priority: 'medium', sortOrder: 1, createdAt: NOW - 3 * DAY, updatedAt: NOW - 2 * HOUR },
  { id: 'task-6c', parentId: 'task-6', workspaceId: lumenWeb.id, title: '拆分首页 bundle', description: '按路由拆分首页 JS，确认首屏只加载必要的 chunk。', status: 'planned', schedule: { id: 'sched-demo-6c', at: new Date(NOW + DAY + 8 * 60 * 60_000 - new Date(NOW).getTimezoneOffset() * 60_000).toISOString().slice(0, 14) + '00', action: 'start', text: '按路由拆分首页 JS，确认首屏只加载必要的 chunk。', status: 'pending' }, sortOrder: 2, createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY },
  { id: 'task-5', workspaceId: infra.id, title: '夜间备份告警接入飞书', status: 'planned', priority: 'high', dueDate: new Date(NOW - 1 * DAY).toISOString().slice(0, 10), sortOrder: 0, createdAt: NOW - 5 * DAY, updatedAt: NOW - 5 * DAY },
  { id: 'task-7', workspaceId: infra.id, title: '日志迁移到 Loki', status: 'planned', priority: 'medium', dueDate: new Date(NOW + 3 * DAY).toISOString().slice(0, 10), sortOrder: 1, createdAt: NOW - 2 * DAY, updatedAt: NOW - 2 * DAY },
  { id: 'task-8', workspaceId: lumenWeb.id, title: '更新隐私政策页', status: 'planned', dueDate: new Date(NOW + 3 * DAY).toISOString().slice(0, 10), sortOrder: 4, createdAt: NOW - DAY, updatedAt: NOW - DAY },
];

/** Two weeks of per-turn usage so the usage panel has a realistic spread. */
export const demoUsageRecords: UsageRecord[] = Array.from({ length: 42 }, (_, index) => {
  const providers = [
    { provider: 'claude-code', models: ['opus', 'sonnet'] },
    { provider: 'codex', models: ['gpt-5.5', 'gpt-5.5-mini'] },
    { provider: 'pi', models: ['pi-default'] },
  ] as const;
  const pick = providers[index % 5 === 4 ? 2 : index % 3 === 2 ? 1 : 0];
  const modelId = pick.models[index % pick.models.length];
  const scale = 1 + ((index * 37) % 11) / 4;
  const input = Math.round(14_000 * scale);
  const output = Math.round(1_800 * scale);
  return {
    id: `demo-usage-${index}`,
    conversationId: demoJournals[index % demoJournals.length].manifest.id,
    provider: pick.provider,
    model: modelId,
    turnId: `demo-turn-${index}`,
    scope: 'turn',
    inputTokens: input,
    outputTokens: output,
    // Codex counts cached tokens inside input; Claude Code reports them on top.
    cachedInputTokens: pick.provider === 'pi' ? 0 : Math.round(input * (pick.provider === 'codex' ? 0.62 : 2.4)),
    cacheWriteTokens: pick.provider === 'claude-code' ? Math.round(input * 0.25) : 0,
    totalTokens: input + output,
    cacheSemantics: pick.provider === 'codex' ? 'included' : pick.provider === 'claude-code' ? 'additional' : 'unknown',
    updatedAt: NOW - Math.round((index / 42) * 14 * DAY) - HOUR,
  };
});

export const demoAgentDesktop: AgentDesktopSettings = {
  enabled: true,
  computerEnabled: false,
  browser: {
    available: true,
    host: 'lumen-devbox',
    chromium: { version: '152.0.7977.78', installed: true, downloading: false, overridden: false },
    engine: 'chromium',
    engines: {
      kitesurf: { version: '2026.11.13-4a29038', installed: false, downloading: false, overridden: false, supported: true, available: false, reason: 'Kitesurf is not installed yet.' },
    },
    hostApproval: 'ask',
  },
  computer: {
    supported: true,
    available: true,
    host: 'lumen-devbox',
    platform: 'linux',
    permissions: { screen: true, accessibility: true },
  },
  computerEngine: 'native',
  computerEngines: {
    agentDesktop: { version: '1.0.2', installed: false, downloading: false, overridden: false, available: false, reason: 'agent-desktop is not installed yet.' },
  },
  cameraEnabled: true,
  camera: {
    supported: true,
    reason: null,
    host: 'lumen-devbox',
    platform: 'macos',
    permission: 'granted',
    permissionRequest: false,
    devices: [
      { id: 'demo-cam-builtin', name: 'FaceTime 高清摄像头', connected: true, allowed: true, inUse: false },
      { id: 'demo-cam-desk', name: '桌面 USB 摄像头', connected: true, allowed: true, inUse: false },
      { id: 'demo-cam-phone', name: 'iPhone 连续互通摄像头', connected: true, allowed: false, inUse: false },
    ],
    defaultDevice: 'demo-cam-builtin',
    capture: { mode: 'dynamic', fps: 1, sensitivity: 50 },
    maxSeconds: 600,
    maxFrames: 600,
    limits: {
      fps: { min: 0.2, max: 5 },
      sensitivity: { min: 1, max: 100 },
      maxSeconds: { min: 10, max: 3600 },
      maxFrames: { min: 10, max: 2000 },
    },
  },
};

// `?computer=ungranted`: a Mac whose backend has no OS permissions yet.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('computer') === 'ungranted' && demoAgentDesktop.computer) {
  demoAgentDesktop.computer = { ...demoAgentDesktop.computer, available: false, platform: 'macos', permissions: { screen: false, accessibility: false } };
}

/** A small project tree for the Files pane, keyed by directory path relative
 * to the workspace root; `/` marks a directory. */
const DEMO_TREE: Record<string, string[]> = {
  '': ['.github/', 'src/', 'public/', 'scripts/', '.env.example', '.gitignore', 'package.json', 'pnpm-lock.yaml', 'README.md', 'tsconfig.json', 'vite.config.ts'],
  '.github': ['workflows/'],
  '.github/workflows': ['ci.yml'],
  src: ['checkout/', 'components/', 'styles/', 'App.tsx', 'main.tsx'],
  'src/checkout': ['CheckoutForm.tsx', 'PaymentForm.tsx', 'messages.ts', 'schema.ts', 'schema.test.ts'],
  'src/components': ['Button.tsx', 'Card.tsx', 'icons/'],
  'src/components/icons': [],
  'src/styles': ['global.css', 'tokens.css'],
  public: ['favicon.svg', 'hero.avif', 'terms.pdf'],
  scripts: ['release.sh', 'seed.ts'],
};

export function demoWorkspaceEntries(cwd: string) {
  const root = DEMO_ROOT.replace(/\/$/, '');
  const relative = cwd.replace(/\/$/, '').startsWith(root) ? cwd.replace(/\/$/, '').slice(root.length).replace(/^\/+/, '') : null;
  const lumen = relative?.match(/^lumen-web\/?(.*)$/);
  const items = lumen ? DEMO_TREE[lumen[1]] : undefined;
  return {
    entries: (items ?? []).map((item) => ({
      name: item.replace(/\/$/, ''),
      path: item.replace(/\/$/, ''),
      kind: item.endsWith('/') ? 'directory' as const : 'file' as const,
    })),
  };
}

export function demoWorkspaceFile(path: string) {
  const name = path.split('/').pop() ?? path;
  return { name, path, mimeType: 'text/plain', sizeBytes: 120, text: `// ${name}\n// 演示文件内容\n` };
}

/** SSH hosts and FTP sites for the Terminal screen (`/v2/ssh/hosts`). */
export const demoSshHosts: SshHostsResponse = {
  localTerminal: true,
  hosts: [
    {
      alias: 'gs-dev',
      source: 'managed',
      agentAccess: true,
      resolved: { hostName: '157.230.18.42', user: 'dev', identityFiles: ['~/.ssh/id_ed25519'] },
      managed: { alias: 'gs-dev', hostName: '157.230.18.42', user: 'dev', identityFile: '~/.ssh/id_ed25519' },
    },
    {
      alias: 'pp-lax',
      source: 'managed',
      agentAccess: false,
      resolved: { hostName: '149.28.71.6', user: 'root', port: 2222, identityFiles: [] },
      managed: { alias: 'pp-lax', hostName: '149.28.71.6', user: 'root', port: 2222, authMethod: 'password' },
    },
    {
      alias: 'build-box',
      source: 'sshConfig',
      sourcePath: '/home/demo/.ssh/config',
      agentAccess: false,
      resolved: { hostName: '10.0.4.12', user: 'ci', proxyJump: 'gs-dev', identityFiles: ['~/.ssh/id_ed25519'] },
    },
  ],
  ftpSites: [
    { id: 'assets', name: '素材服务器', protocol: 'ftps', host: 'files.example.com', port: 21, user: 'deploy', initialDirectory: '/srv/assets' },
  ],
};

export const demoSshKeys: SshKeysResponse = {
  sshDirectory: '/home/demo/.ssh',
  agentAvailable: true,
  supportedAlgorithms: ['ed25519', 'rsa', 'ecdsa', 'mldsa44-ed25519'],
  keys: [
    {
      name: 'id_ed25519',
      privateKeyPath: '/home/demo/.ssh/id_ed25519',
      publicKeyPath: '/home/demo/.ssh/id_ed25519.pub',
      algorithm: 'ssh-ed25519',
      bits: 256,
      fingerprint: 'SHA256:q3J8m0b6P0xXkzS1v2B5cT9dY4wR7nL0eH2uA6fK1gM',
      comment: 'demo@todex',
      encrypted: false,
      loadedInAgent: true,
      publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoPreviewKeyOnlyNotARealKey000000000000 demo@todex',
      usedBy: ['build-box', 'gs-dev'],
    },
    {
      name: 'id_mldsa44_ed25519',
      privateKeyPath: '/home/demo/.ssh/id_mldsa44_ed25519',
      publicKeyPath: '/home/demo/.ssh/id_mldsa44_ed25519.pub',
      algorithm: 'ssh-mldsa44-ed25519',
      fingerprint: 'SHA256:Pq9mK4vT2xL7wR0nB5cY8dF1hJ3sA6eU0iO2gW4zM9k',
      comment: 'demo-pq@todex',
      encrypted: false,
      loadedInAgent: true,
      publicKey: 'ssh-mldsa44-ed25519 AAAAE3NzaC1tbGRzYTQ0LWVkMjU1MTkAAAVADemoPostQuantumPreviewKeyOnlyNotARealKey demo-pq@todex',
      usedBy: [],
    },
    {
      name: 'deploy_2026',
      privateKeyPath: '/home/demo/.ssh/deploy_2026',
      publicKeyPath: '/home/demo/.ssh/deploy_2026.pub',
      algorithm: 'ssh-ed25519',
      bits: 256,
      fingerprint: 'SHA256:Zk4pT1n8aV3sQ6yH0cL2wE9rB5uJ7mD1xF4gN8oP2iA',
      comment: 'deploy key',
      encrypted: false,
      loadedInAgent: false,
      publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoDeployKeyOnlyNotARealKey11111111111 deploy key',
      usedBy: [],
    },
  ],
};
