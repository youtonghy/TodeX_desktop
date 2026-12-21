import { useEffect, useMemo, useRef, useState } from 'react';
import { IconArrowDownSLine, IconArrowUpSLine, IconGlobalLine, IconStopCircleLine } from '@/components/foundations/icons/icons';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { IconAction } from '@/components/ui/icon-action';
import { toast } from '@/components/ui/toast-store';
import type { AgentBrowserFrame } from '@todex/protocol/agentDesktop';
import type { LiveViewSession } from '../session/sessionTypes';
import { useT } from '../i18n';
import { backendApi } from '../session/helpers';
import { useConversationRuntime } from '../session/conversationStore';

/** A frame decoded into a bitmap, or the latest screenshot as a data URL. */
type Still = { shotId: string; dataUrl: string };

type Base64Decoding = { fromBase64?: (this: Uint8ArrayConstructor, value: string) => Uint8Array<ArrayBuffer> };

/** Frame bytes from base64: the native decoder where the runtime has one,
 * otherwise atob into a preallocated buffer. */
function decodeFrameBytes(data: string): Uint8Array<ArrayBuffer> {
  const fromBase64 = (Uint8Array as Uint8ArrayConstructor & Base64Decoding).fromBase64;
  if (typeof fromBase64 === 'function') return fromBase64.call(Uint8Array, data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * The agent's browser tab for one conversation, live: it runs on the
 * backend's computer and streams here over the session socket while this
 * view is shown. Without a live frame the latest screenshot stands in.
 * `pane` fills a side-panel tab and streams while `isActive`; `card` is
 * pinned above the composer while the tab is open, and streams unless
 * folded.
 */
export function AgentBrowserLiveView({ session, conversationId, isActive = true, variant = 'pane' }: {
  session: LiveViewSession;
  /** The local conversation id. */
  conversationId: string;
  isActive?: boolean;
  variant?: 'pane' | 'card';
}) {
  const t = useT();
  const card = variant === 'card';
  const [folded, setFolded] = useState(false);
  const streaming = card ? !folded : isActive;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [live, setLive] = useState(false);
  const [closed, setClosed] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [still, setStill] = useState<Still | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const api = useMemo(
    () => backendApi(session.settings),
    [session.settings.deviceSecret, session.settings.encryptionProtocol, session.settings.encryptionPublicKey, session.settings.transportVerified, session.settings.serverUrl],
  );
  const state = useConversationRuntime(session.stores, conversationId)?.desktopBrowser;
  // The backend knows the conversation by its v2 id, not the local one.
  const backendConversationId = session.conversations.find(item => item.id === conversationId)?.v2ConversationId ?? conversationId;
  // One backward pass per actions change, not three array copies per render.
  const { latest, page, latestShotId } = useMemo(() => {
    const actions = state?.actions ?? [];
    let pageAction: (typeof actions)[number] | undefined;
    let shotId: string | undefined;
    for (let index = actions.length - 1; index >= 0 && (!pageAction || !shotId); index--) {
      const action = actions[index];
      if (!pageAction && action.ok && (action.url || action.title)) pageAction = action;
      if (!shotId && action.shotId) shotId = action.shotId;
    }
    return { latest: actions.at(-1), page: pageAction, latestShotId: shotId };
  }, [state?.actions]);
  const { watchAgentBrowser } = session;

  // A new tab lifetime (the agent opened a page again) is not the closed tab
  // an earlier `closed` frame reported.
  const tabSince = state?.tabSince;
  useEffect(() => { setClosed(false); }, [tabSince]);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  // Live frames while shown; only the newest frame waits for decoding.
  useEffect(() => {
    if (!streaming || !visible) {
      setLive(false);
      return;
    }
    let alive = true;
    let decoding = false;
    let pending: AgentBrowserFrame | null = null;
    const draw = async (frame: AgentBrowserFrame) => {
      if (frame.closed) {
        setLive(false);
        setClosed(true);
        return;
      }
      decoding = true;
      try {
        const bytes = decodeFrameBytes(frame.data);
        const bitmap = await createImageBitmap(new Blob([bytes], { type: frame.mimeType }));
        const canvas = canvasRef.current;
        if (alive && canvas) {
          // Assigning a size reallocates and clears the canvas, even when it
          // is unchanged; frames of a steady viewport only draw.
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
          setLive(true);
          setClosed(false);
        }
        bitmap.close();
      } catch {
        // A corrupt frame is skipped; the next one replaces it.
      } finally {
        decoding = false;
        const next = pending;
        pending = null;
        if (alive && next) void draw(next);
      }
    };
    const unwatch = watchAgentBrowser(backendConversationId, (frame) => {
      if (decoding) pending = frame;
      else void draw(frame);
    });
    return () => {
      alive = false;
      unwatch();
    };
  }, [backendConversationId, streaming, visible, watchAgentBrowser]);

  // Without live frames: the latest screenshot the agent took.
  useEffect(() => {
    if (live || !latestShotId || still?.shotId === latestShotId) return;
    let alive = true;
    void api.getAgentShot(backendConversationId, latestShotId)
      .then(shot => { if (alive) setStill({ shotId: latestShotId, dataUrl: shot.dataUrl }); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [api, backendConversationId, latestShotId, live, still?.shotId]);

  const stop = async () => {
    setStopping(true);
    try {
      await api.revokeAgentDesktop(backendConversationId, 'browser');
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : t('agentBrowser.stopFailed'));
    } finally {
      setStopping(false);
    }
  };

  const open = Boolean(state?.tabOpen) && !closed;
  const screen = (
    <>
      <canvas ref={canvasRef} className={live ? 'h-full w-full object-contain' : 'hidden'} aria-label={t('agentBrowser.frame')} />
      {!live && still ? <img src={still.dataUrl} alt={t('agentBrowser.screenshot')} className="h-full w-full object-contain" /> : null}
      {!live && !still ? (
        <p className="px-6 text-center text-body-regular text-text-secondary">{open ? t('agentBrowser.waiting') : t('agentBrowser.closed')}</p>
      ) : null}
    </>
  );
  if (card) {
    // Only while the agent's tab is open; the side panel keeps the history.
    if (!open) return null;
    return (
      <div className="mb-3 overflow-hidden rounded-2xl border border-chart-8 bg-background-primary-default">
        <div className="flex items-center gap-2 px-3 py-2">
          <IconGlobalLine className="size-4 shrink-0 text-foreground-icon-secondary" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-caption-1-medium text-text-primary">{page?.title || page?.url || t('agentBrowser.title')}</p>
            {latest ? <p className="truncate text-caption-1-regular text-text-tertiary">{latest.summary}{page?.url ? ` · ${page.url}` : ''}</p> : null}
          </div>
          {live ? <Chip variant="caption" color="yellow">{t('agentBrowser.live')}</Chip> : null}
          <IconAction
            icon={folded ? IconArrowUpSLine : IconArrowDownSLine}
            size="sm"
            aria-label={folded ? t('computerLive.expand') : t('computerLive.collapse')}
            onClick={() => setFolded(value => !value)}
          />
          <Button size="small" variant="danger" leadingIcon={IconStopCircleLine} disabled={stopping} onClick={() => { void stop(); }}>
            {t('agentBrowser.stop')}
          </Button>
        </div>
        {folded ? null : <div className="flex h-60 items-center justify-center bg-background-secondary-default">{screen}</div>}
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-separator-border px-3 py-2">
        <IconGlobalLine className="size-4 shrink-0 text-foreground-icon-secondary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body-medium text-text-primary">{page?.title || page?.url || t('agentBrowser.title')}</p>
          <p className="truncate text-caption-1-regular text-text-tertiary">
            {latest ? `${latest.summary}${page?.url ? ` · ${page.url}` : ''}` : t('agentBrowser.host', { host: state?.deviceName || t('computerLive.host') })}
          </p>
        </div>
        {live ? <Chip variant="caption" color="yellow">{t('agentBrowser.live')}</Chip> : null}
        <Button size="small" variant="danger" leadingIcon={IconStopCircleLine} disabled={!open || stopping} onClick={() => { void stop(); }}>
          {t('agentBrowser.stop')}
        </Button>
      </div>
      {/* Outlined so the user always sees which page the agent controls. */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-background-secondary-default outline outline-2 -outline-offset-2 outline-chart-8">
        {screen}
      </div>
    </div>
  );
}
