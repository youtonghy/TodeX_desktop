import { useEffect, useRef, useState } from 'react';
import { applyConfigSync, collectConfigSync, nextConfigSyncBaseline, planConfigSync, type ConfigSyncBaseline } from '@todex/protocol/configSync';
import { ipcServerUrl } from '@todex/protocol/ipcServerUrl';
import { providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import type { ContainerPrefs } from '../../../preload/containerTypes';
import { useT } from '../../i18n';
import { loadJson, saveJson } from '../../lib/storage';
import {
  ContainerPrepareError,
  installableAgents,
  pickPrepareSource,
  prepareContainerAgent,
  type ContainerPrepareEngine,
  type ContainerPrepareOutcome,
} from '../../session/containerPrepare';
import { isContainerProfile, useContainerProfileIds } from '../../session/containerProfileIds';
import { CONTAINER_PREFS_KEY } from '../../session/containerPrefs';
import { NATIVE_INSTANCE } from '../../session/daemonPeers';
import { CONFIG_SYNC_STORAGE_KEY, backendApi } from '../../session/helpers';
import type { BackendPrepareGate } from '../../session/useTodeXSession';
import type { ContainerPrepSession } from '../../session/sessionTypes';
import { toast } from '../ui/toast-store';

const ENGINE: ContainerPrepareEngine = {
  collect: collectConfigSync,
  plan: planConfigSync,
  apply: applyConfigSync,
  nextBaseline: nextConfigSyncBaseline,
};

/** A sync this recent is not repeated for the next conversation with the same agent. */
const RESYNC_AFTER_MS = 10 * 60_000;

/** Stored baselines per `source->target` pair, shared with the config sync page. */
type StoredBaselines = Record<string, ConfigSyncBaseline>;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Gets a TodeX container ready for a conversation's first send (Settings →
 * TodeX Container → Copy agent config when a conversation starts): the agent's
 * CLI is installed if the container lacks it, then that agent's config is
 * copied from the host backend. Also tells the composer which agents a
 * container can install that way. Renders nothing.
 */
export function ContainerConversationPrep({ session }: { session: ContainerPrepSession }) {
  const t = useT();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const containerIds = useContainerProfileIds();
  const containerIdsRef = useRef(containerIds);
  containerIdsRef.current = containerIds;
  const tRef = useRef(t);
  tRef.current = t;
  // `target:provider` → the run in flight; `source->target:provider` → when it last synced.
  const inFlight = useRef(new Map<string, Promise<{ installed: boolean } | null>>());
  const lastSync = useRef(new Map<string, number>());
  const noSourceNoted = useRef(new Set<string>());
  // Bumped after an install, so the installable list is read again.
  const [refreshTick, setRefreshTick] = useState(0);

  const isContainer = (profile: { id: string; serverUrl: string }) => (
    isContainerProfile(profile, containerIdsRef.current)
    || sessionRef.current.backendLinkStatus[profile.id]?.serverVersion?.deployment === 'container'
  );

  const sourceFor = (targetId: string) => {
    const current = sessionRef.current;
    return pickPrepareSource(current.backendConnections, targetId, {
      isContainer,
      openedAt: (id) => (current.backendLinkStatus[id]?.state === 'open' ? current.backendLinkStatus[id]?.openedAt ?? 0 : undefined),
      nativeUrl: ipcServerUrl(NATIVE_INSTANCE),
    });
  };

  const backendFor = (backendId: string) => {
    const current = sessionRef.current;
    return {
      // Writes carrying whole skill bundles or provider exports can be slow.
      api: backendApi(current.settingsForBackend(backendId), { timeout: 60_000 }),
      workspace: current.backendLinkStatus[backendId]?.serverVersion?.scratch_workspace_root ?? '',
    };
  };

  const report = (outcome: ContainerPrepareOutcome, agent: string) => {
    const tr = tRef.current;
    if (outcome.failed.length) {
      toast.warning(tr('container.prepare.partial', { count: outcome.failed.length, agent }), {
        description: outcome.failed.map((result) => `${result.key}: ${result.error ?? ''}`).join('\n'),
      });
    }
    if (outcome.skipped.length) {
      toast.info(tr('container.prepare.skipped', { count: outcome.skipped.length }), {
        description: outcome.skipped.map((entry) => entry.label).join(', '),
      });
    }
    if (outcome.homePaths.length) {
      toast.info(tr('container.prepare.homePaths'), { description: outcome.homePaths.join(', ') });
    }
    if (outcome.readErrors.length) {
      toast.warning(tr('container.prepare.readErrors'), { description: outcome.readErrors.join('\n') });
    }
  };

  const prepare = async (backendId: string, provider: ProviderKind, onProgress: Parameters<BackendPrepareGate['prepare']>[2]) => {
    const current = sessionRef.current;
    const profile = current.backendConnections.find((item) => item.id === backendId);
    if (!profile || !isContainer(profile)) return null;
    const prefs = await loadJson<ContainerPrefs>(CONTAINER_PREFS_KEY, {});
    if (prefs?.autoSyncConfig === false) return null;
    const agent = current.v2ProvidersByBackend[backendId]?.find((item) => item.id === provider)?.displayName ?? providerDisplayName(provider);
    const source = sourceFor(backendId);
    if (!source && !noSourceNoted.current.has(backendId)) {
      noSourceNoted.current.add(backendId);
      toast.info(tRef.current('container.prepare.noSource'));
    }
    const syncKey = source ? `${source.id}->${backendId}:${provider}` : '';
    const recent = syncKey ? Date.now() - (lastSync.current.get(syncKey) ?? 0) < RESYNC_AFTER_MS : false;
    try {
      const outcome = await prepareContainerAgent({
        provider,
        target: { id: backendId, backend: backendFor(backendId), cli: backendApi(current.settingsForBackend(backendId), { timeout: 60_000 }) },
        source: source ? { id: source.id, backend: backendFor(source.id) } : null,
        skipSync: recent,
        engine: ENGINE,
        loadBaseline: async (pair) => (await loadJson<StoredBaselines>(CONFIG_SYNC_STORAGE_KEY, {}))?.[pair] ?? {},
        saveBaseline: async (pair, baseline) => {
          const stored = (await loadJson<StoredBaselines>(CONFIG_SYNC_STORAGE_KEY, {})) ?? {};
          await saveJson(CONFIG_SYNC_STORAGE_KEY, { ...stored, [pair]: baseline });
        },
        onProgress,
      });
      if (outcome.synced) lastSync.current.set(syncKey, Date.now());
      if (outcome.installed) setRefreshTick((value) => value + 1);
      report(outcome, agent);
      // Refresh the provider list whenever a CLI was installed or config was written
      // (e.g. an account was synced and activated), so the next create sees fresh availability.
      return { installed: outcome.installed || outcome.written > 0 };
    } catch (error) {
      const stage = error instanceof ContainerPrepareError ? error.stage : 'sync';
      throw new Error(tRef.current(stage === 'install' ? 'container.prepare.installFailed' : 'container.prepare.syncFailed', { agent, error: errorText(error) }));
    }
  };

  useEffect(() => {
    session.setBackendPrepareGate({
      prepare: (backendId, provider, onProgress) => {
        const key = `${backendId}:${provider}`;
        const running = inFlight.current.get(key);
        if (running) return running;
        const run = prepare(backendId, provider, onProgress).finally(() => inFlight.current.delete(key));
        inFlight.current.set(key, run);
        return run;
      },
    });
    return () => session.setBackendPrepareGate(null);
  }, [session.setBackendPrepareGate]);

  // Which agents each connected container can install on a first send:
  // missing there, installable, and (when a host backend is connected) usable on the host.
  const openContainers = session.backendConnections
    .filter((profile) => {
      const link = session.backendLinkStatus[profile.id];
      return link?.state === 'open'
        && (isContainerProfile(profile, containerIds) || link.serverVersion?.deployment === 'container');
    })
    .map((profile) => `${profile.id}@${session.backendLinkStatus[profile.id]?.epoch ?? 0}`)
    .join(',');
  const hostAgents = (targetId: string): ProviderKind[] | null => {
    const source = sourceFor(targetId);
    const providers = source ? session.v2ProvidersByBackend[source.id] : undefined;
    return providers ? providers.filter((item) => item.available).map((item) => item.id) : null;
  };
  const hostSignature = openContainers ? openContainers.split(',').map((entry) => (hostAgents(entry.split('@')[0]) ?? []).join('+')).join(',') : '';

  useEffect(() => {
    let cancelled = false;
    const current = sessionRef.current;
    const open = new Set(openContainers ? openContainers.split(',').map((entry) => entry.split('@')[0]) : []);
    for (const profile of current.backendConnections) {
      if (!open.has(profile.id)) current.setInstallableProviders(profile.id, []);
    }
    for (const backendId of open) {
      void (async () => {
        const prefs = await loadJson<ContainerPrefs>(CONTAINER_PREFS_KEY, {});
        if (prefs?.autoSyncConfig === false) {
          if (!cancelled) sessionRef.current.setInstallableProviders(backendId, []);
          return;
        }
        const { clis } = await backendApi(sessionRef.current.settingsForBackend(backendId)).listCliVersions();
        if (cancelled) return;
        const host = hostAgents(backendId);
        const installable = installableAgents(clis).filter((id) => !host || host.includes(id));
        sessionRef.current.setInstallableProviders(backendId, installable);
      })().catch((error: unknown) => console.warn('container: listing installable agents failed', error));
    }
    return () => { cancelled = true; };
  }, [openContainers, hostSignature, refreshTick]);

  return null;
}
