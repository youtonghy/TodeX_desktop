import type { TodeXDesktopApi } from '../../preload/index';
import type { ContainerInfo, DockerEnvironment } from '../../preload/containerTypes';
import { DEMO_ROOT, DEMO_SERVER_URL } from './fixtures';

type ContainerBridge = TodeXDesktopApi['container'];

const environment: DockerEnvironment = {
  clientVersion: '28.3.0',
  serverVersion: '28.3.0',
  problem: null,
  problemDetail: null,
  composeVersion: '2.38.1',
  operatingSystem: 'Docker Desktop',
  rootless: false,
  userns: false,
  podman: false,
  imageTags: ['2.5.1'],
};

/** The demo backend itself, as a running container publishing its port. */
const container: ContainerInfo = {
  name: 'todex',
  managed: true,
  desktop: true,
  container: 'todex',
  state: 'running',
  health: 'healthy',
  image: 'ghcr.io/youtonghy/todex_container:2.5.1',
  listen: DEMO_SERVER_URL,
  port: Number(new URL(DEMO_SERVER_URL).port),
  formerPorts: [],
  mounts: [{ host: DEMO_ROOT, target: DEMO_ROOT }],
  sshAgent: false,
  socketPath: null,
  ipcInstance: null,
  ipcId: 'container-todex',
  startedAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
};

/**
 * `container=prepare`: Docker is available and the demo backend is a TodeX
 * container (Settings › TodeX Container, and a first send that installs the
 * agent). Nothing is ever started, stopped or changed.
 */
export function demoContainer(base: ContainerBridge): ContainerBridge {
  const done = async () => undefined;
  return {
    ...base,
    available: true,
    environment: async () => environment,
    list: async () => [container],
    logs: async () => '',
    start: done,
    stop: done,
    restart: done,
    pause: done,
    unpause: done,
    setMounts: async (_name, keep) => keep,
    detectSetup: async () => [],
  };
}
