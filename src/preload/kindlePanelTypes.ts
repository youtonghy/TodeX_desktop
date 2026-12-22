export const KINDLE_REFRESH_INTERVALS = [5, 10, 30, 60, 120, 180] as const;
export type KindleRefreshInterval = (typeof KINDLE_REFRESH_INTERVALS)[number];

export type KindlePanelState = {
  enabled: boolean;
  /** The HTTP server is currently listening. */
  running: boolean;
  /** Why it is not listening, although enabled. */
  error: string | null;
  port: number;
  /** Polling refresh interval sent to the Kindle client, in seconds. */
  refreshIntervalSec: KindleRefreshInterval;
  /** LAN addresses reachable from the Kindle, likeliest first. */
  urls: string[];
  /** Local browser preview URL while running. */
  previewUrl: string | null;
};
