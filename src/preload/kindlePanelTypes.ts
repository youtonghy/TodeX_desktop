export type KindlePanelState = {
  enabled: boolean;
  /** The HTTP server is currently listening. */
  running: boolean;
  /** Why it is not listening, although enabled. */
  error: string | null;
  port: number;
  /** LAN addresses reachable from the Kindle, likeliest first. */
  urls: string[];
  /** Local browser preview URL while running. */
  previewUrl: string | null;
};
