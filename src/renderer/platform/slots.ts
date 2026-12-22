// Desktop pieces of the shared screens (see ./types.ts PlatformSlots):
// local backend and containers, updates and the Workbench browser tab.
import { useEffect, useRef } from 'react';
import { IconBox3Line, IconGlobalLine, IconHardDrive3Line, IconTabletLine } from '@/components/foundations/icons/icons';
import { toast } from '@/components/ui/toast-store';
import { BrowserPane } from '../components/BrowserPane';
import { ContainerSettings } from '../components/settings/ContainerSettings';
import { LocalBackendSettings } from '../components/settings/LocalBackendSettings';
import { UpdateSettings } from '../components/settings/UpdateSettings';
import { WebAccessBrowserSettings } from '../components/webAccess/WebAccessBrowserSettings';
import { WebAccessSettings } from '../components/webAccess/WebAccessSettings';
import { KindlePanelSettings } from '../components/kindlePanel/KindlePanelSettings';
import { useContainerWorkspaceFlow } from '../components/workspace/useContainerWorkspaceFlow';
import { useIpcDaemonConflicts } from '../session/useIpcDaemonConflicts';
import { useNativeIpcReminder } from '../session/useNativeIpcReminder';
import type { TodeXSession } from '../session/useTodeXSession';
import { useT } from '../i18n';
import { isWebAccessPage } from '../lib/webAccess';
import { AppOverlays } from './AppOverlays';
import { platform } from './index';
import type { PlatformSettingsSection, PlatformSlots } from './types';

const containersAvailable = () => window.todexDesktop.container.available;

/** The native "Check for Updates…" item shows the About settings page; a
 * release downloaded in the background offers a restart once per version. */
function useAppEffects(showSettings: (section: 'about') => void): void {
  const t = useT();
  const showRef = useRef(showSettings);
  showRef.current = showSettings;
  const tRef = useRef(t);
  tRef.current = t;
  const toastVersionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const { updates } = window.todexDesktop;
    const offShow = updates.onShow(() => showRef.current('about'));
    const offState = updates.onState((state) => {
      if (state.status !== 'downloaded' || !state.version || toastVersionRef.current === state.version) return;
      toastVersionRef.current = state.version;
      const tr = tRef.current;
      toast.success(tr('updates.readyToast', { version: state.version }), {
        description: tr('updates.downloadedHint'),
        timeout: 0,
        actionProps: { children: tr('updates.restart'), onPress: () => updates.install() },
      });
    });
    return () => {
      offShow();
      offState();
    };
  }, []);
}

function useSessionEffects(session: TodeXSession): void {
  useNativeIpcReminder(session, platform.productName);
  useIpcDaemonConflicts(session);
}

const LOCAL_BACKEND_SECTION: PlatformSettingsSection = { id: 'local-backend', labelKey: 'localBackend.title', icon: IconHardDrive3Line, Component: LocalBackendSettings };
const CONTAINER_SECTION: PlatformSettingsSection = { id: 'container', labelKey: 'container.title', icon: IconBox3Line, Component: ContainerSettings };
const WEB_ACCESS_SECTION: PlatformSettingsSection = { id: 'web-access', labelKey: 'webAccess.title', icon: IconGlobalLine, Component: WebAccessSettings };
const KINDLE_PANEL_SECTION: PlatformSettingsSection = { id: 'kindle-panel', labelKey: 'kindlePanel.title', icon: IconTabletLine, Component: KindlePanelSettings };

const desktopSlots: PlatformSlots = {
  useSessionEffects,
  useAppEffects,
  AppOverlays,
  // Running a backend or containers on this machine needs the main process.
  get settingsSections() {
    return [
      ...(window.todexDesktop.localBackend?.available ? [LOCAL_BACKEND_SECTION] : []),
      ...(window.todexDesktop.container?.available ? [CONTAINER_SECTION] : []),
      ...(window.todexDesktop.webAccess?.available ? [WEB_ACCESS_SECTION] : []),
      ...(window.todexDesktop.kindlePanel?.available ? [KINDLE_PANEL_SECTION] : []),
    ];
  },
  AboutExtras: UpdateSettings,
  BrowserPane,
  get containerWorkspaces() { return containersAvailable(); },
  useContainerWorkspaceFlow,
};

/** In a browser (lib/webAccess.ts) nothing of this computer is offered. */
const webAccessSlots: PlatformSlots = {
  useSessionEffects: () => undefined,
  useAppEffects: () => undefined,
  AppOverlays: null,
  settingsSections: [{ ...WEB_ACCESS_SECTION, Component: WebAccessBrowserSettings }],
  AboutExtras: null,
  BrowserPane: null,
  containerWorkspaces: false,
  useContainerWorkspaceFlow,
};

export const slots: PlatformSlots = isWebAccessPage ? webAccessSlots : desktopSlots;
