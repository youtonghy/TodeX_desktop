import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MASKED_SECRET,
  buildSettingsConfig,
  claudeUnmanagedKeys,
  extractFormValues,
  isClaudeManagedKey,
  nextImportedProvider,
  validateModelForm,
} from '../src/renderer/lib/agentProviders.ts';

const claude = (env: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ name: 'P', settingsConfig: { ...extra, env } });

test('a Claude Code key read from ANTHROPIC_API_KEY is written back there, masked or not', () => {
  const source = claude({ ANTHROPIC_API_KEY: MASKED_SECRET, ANTHROPIC_BASE_URL: 'https://a' });
  const form = extractFormValues('claude-code', source);
  assert.equal(form.apiKey, MASKED_SECRET);
  const env = buildSettingsConfig('claude-code', form, source).env as Record<string, unknown>;
  assert.equal(env.ANTHROPIC_API_KEY, MASKED_SECRET);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
});

test('new Claude Code profiles and ones with an auth token use ANTHROPIC_AUTH_TOKEN', () => {
  const fresh = buildSettingsConfig('claude-code', { ...extractFormValues('claude-code'), apiKey: 'sk' }).env as Record<string, unknown>;
  assert.deepEqual(fresh, { ANTHROPIC_AUTH_TOKEN: 'sk' });
  const both = claude({ ANTHROPIC_AUTH_TOKEN: 'a', ANTHROPIC_API_KEY: 'b' });
  const env = buildSettingsConfig('claude-code', { ...extractFormValues('claude-code', both), apiKey: 'c' }, both).env as Record<string, unknown>;
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'c');
  assert.equal(env.ANTHROPIC_API_KEY, 'b');
});

test('clearing Claude Code form fields removes their env keys', () => {
  const source = claude({ ANTHROPIC_BASE_URL: 'https://a', ANTHROPIC_API_KEY: 'k', ANTHROPIC_MODEL: 'm', OTHER: '1' }, { permissions: {} });
  const form = { ...extractFormValues('claude-code', source), baseUrl: ' ', apiKey: '', model: '' };
  assert.deepEqual(buildSettingsConfig('claude-code', form, source), { permissions: {}, env: { OTHER: '1' } });
});

test('Claude Code model alias mappings round-trip and clear cleanly', () => {
  const source = claude({
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: MASKED_SECRET,
    ANTHROPIC_MODEL: 'deepseek-chat',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-reasoner',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-chat',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
    ANTHROPIC_SMALL_FAST_MODEL: 'deepseek-v4-flash',
    ANTHROPIC_CUSTOM_HEADERS: 'x-org: acme',
  });
  const form = extractFormValues('claude-code', source);
  assert.equal(form.opusModel, 'deepseek-reasoner');
  assert.equal(form.sonnetModel, 'deepseek-chat');
  assert.equal(form.haikuModel, 'deepseek-v4-flash');
  assert.equal(form.smallFastModel, 'deepseek-v4-flash');
  const next = buildSettingsConfig('claude-code', {
    ...form,
    opusModel: 'deepseek-v4-pro',
    smallFastModel: ' ',
  }, source);
  assert.deepEqual(next.env, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: MASKED_SECRET,
    ANTHROPIC_MODEL: 'deepseek-chat',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-v4-pro',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-chat',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
    ANTHROPIC_CUSTOM_HEADERS: 'x-org: acme',
  });
});

test('nextImportedProvider picks the first unused imported id and numbered label', () => {
  assert.deepEqual(nextImportedProvider([], '已导入'), { id: 'imported', name: '已导入' });
  assert.deepEqual(nextImportedProvider(['imported'], '已导入'), { id: 'imported-2', name: '已导入 2' });
  assert.deepEqual(nextImportedProvider(['imported', 'imported-2', 'other'], 'Imported'), { id: 'imported-3', name: 'Imported 3' });
});

test('Claude Code managed keys match the backend list', () => {
  for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
    assert.equal(isClaudeManagedKey('env', name), true, name);
  }
  assert.equal(isClaudeManagedKey('env', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS'), false);
  assert.equal(isClaudeManagedKey('top', 'model'), true);
  assert.equal(isClaudeManagedKey('top', 'apiKeyHelper'), true);
  assert.equal(isClaudeManagedKey('top', 'permissions'), false);
  assert.deepEqual(
    claudeUnmanagedKeys({ model: 'x', permissions: {}, env: { ANTHROPIC_MODEL: 'm', HTTP_PROXY: 'p' } }),
    ['permissions', 'env.HTTP_PROXY'],
  );
});

const codexConfig = `model_provider = "gw"
model = "gpt-5"
model_reasoning_effort = "high"
model_context_window = 272000
approval_policy = "never"

[model_providers.gw]
name = "Gateway"
base_url = "https://gw/v1"
model_context_window = 1
`;

test('Codex effort and context window round-trip through the form', () => {
  const source = { name: 'Gateway', settingsConfig: { auth: { OPENAI_API_KEY: MASKED_SECRET }, config: codexConfig } };
  const form = extractFormValues('codex', source);
  assert.equal(form.reasoningEffort, 'high');
  assert.equal(form.contextWindow, '272000');
  const config = buildSettingsConfig('codex', { ...form, reasoningEffort: 'xhigh', contextWindow: '1048576' }, source).config as string;
  assert.match(config, /^model_reasoning_effort = "xhigh"$/m);
  assert.match(config, /^model_context_window = 1048576$/m);
  assert.match(config, /^approval_policy = "never"$/m);
});

test('clearing Codex effort and context window drops only the top-level keys', () => {
  const source = { name: 'Gateway', settingsConfig: { auth: {}, config: codexConfig } };
  const form = { ...extractFormValues('codex', source), reasoningEffort: '', contextWindow: ' ' };
  const config = buildSettingsConfig('codex', form, source).config as string;
  assert.doesNotMatch(config, /model_reasoning_effort/);
  assert.doesNotMatch(config, /^model_context_window = 272000$/m);
  // A same-named key inside a table is not the top-level setting.
  assert.match(config, /^model_context_window = 1$/m);
  assert.match(config, /^base_url = "https:\/\/gw\/v1"$/m);
});

const piSource = (model: Record<string, unknown>) => ({ name: 'Gateway', settingsConfig: { api: 'openai-responses', models: [model] } });

test('an undeclared Pi input list stays undeclared; toggling image writes it', () => {
  const source = piSource({ id: 'm', compat: { supportsStore: true } });
  const form = extractFormValues('pi', source);
  assert.equal(form.models[0].imageInput, null);
  const untouched = asRecordModels(buildSettingsConfig('pi', form, source))[0];
  assert.equal('input' in untouched, false);
  assert.deepEqual(untouched.compat, { supportsStore: true });
  const withImage = { ...form, models: [{ ...form.models[0], imageInput: true }] };
  assert.deepEqual(asRecordModels(buildSettingsConfig('pi', withImage, source))[0].input, ['text', 'image']);
  const textOnly = { ...form, models: [{ ...form.models[0], imageInput: false }] };
  assert.deepEqual(asRecordModels(buildSettingsConfig('pi', textOnly, source))[0].input, ['text']);
});

test('Pi prices round-trip, drop cleared ones, keep tiers, and clear together', () => {
  const source = piSource({ id: 'm', input: ['text', 'image'], cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, tiers: [{ above: 200000 }] } });
  const form = extractFormValues('pi', source);
  assert.equal(form.models[0].imageInput, true);
  assert.deepEqual(form.models[0].cost, { input: '3', output: '15', cacheRead: '0.3', cacheWrite: '3.75' });
  const edited = { ...form, models: [{ ...form.models[0], cost: { input: '2.5', output: '10', cacheRead: '', cacheWrite: '' } }] };
  assert.deepEqual(asRecordModels(buildSettingsConfig('pi', edited, source))[0].cost, { input: 2.5, output: 10, tiers: [{ above: 200000 }] });
  const cleared = { ...form, models: [{ ...form.models[0], cost: { input: '', output: '', cacheRead: '', cacheWrite: '' } }] };
  assert.equal('cost' in asRecordModels(buildSettingsConfig('pi', cleared, source))[0], false);
  const invalid = { ...form, models: [{ ...form.models[0], cost: { ...form.models[0].cost, output: '-1' } }] };
  assert.equal(validateModelForm('pi', invalid, source), 'ap.invalidCost');
});

test('OpenCode writes image input under modalities and snake_case cache prices', () => {
  const source = { name: 'OC', settingsConfig: { models: { m: { limit: { context: 1000, output: 100 }, cost: { input: 1, output: 2, cache_read: 0.1 } } } } };
  const form = extractFormValues('opencode', source);
  assert.equal(form.models[0].imageInput, null);
  assert.deepEqual(form.models[0].cost, { input: '1', output: '2', cacheRead: '0.1', cacheWrite: '' });
  // An untouched partial cost survives as is.
  const same = (buildSettingsConfig('opencode', form, source).models as Record<string, Record<string, unknown>>).m;
  assert.deepEqual(same.cost, { input: 1, output: 2, cache_read: 0.1 });
  const edited = { ...form, models: [{ ...form.models[0], imageInput: true, cost: { ...form.models[0].cost, input: '' } }] };
  const entry = (buildSettingsConfig('opencode', edited, source).models as Record<string, Record<string, unknown>>).m;
  assert.deepEqual(entry.modalities, { input: ['text', 'image'], output: ['text'] });
  assert.deepEqual(entry.cost, { input: 0, output: 2, cache_read: 0.1 });
});

test('DeepSeek Harness routes declare input but never cost', () => {
  const source = { name: 'GW', settingsConfig: { api: 'openai-completions', models: [{ id: 'm', input: ['text'] }] } };
  const form = extractFormValues('deepseek-harness', source);
  assert.equal(form.models[0].imageInput, false);
  const edited = { ...form, models: [{ ...form.models[0], imageInput: true, cost: { input: 'x', output: '', cacheRead: '', cacheWrite: '' } }] };
  assert.equal(validateModelForm('deepseek-harness', edited, source), null);
  const entry = asRecordModels(buildSettingsConfig('deepseek-harness', edited, source))[0];
  assert.deepEqual(entry.input, ['text', 'image']);
  assert.equal('cost' in entry, false);
});

function asRecordModels(settings: Record<string, unknown>): Record<string, unknown>[] {
  return settings.models as Record<string, unknown>[];
}
