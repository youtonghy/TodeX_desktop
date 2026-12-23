/** Settings a browser may be allowed to change (src/main/webAccess/policy.ts). */
export type WebAccessGrant = 'cli' | 'ssh' | 'agent-tools' | 'agent-calling' | 'smart-voice' | 'history-cleanup';

export type WebAccessBrowser = {
  id: string;
  name: string;
  address: string;
  approvedAt: number;
  lastSeenAt: number;
};

/** A browser waiting to be allowed on this desktop. */
export type WebAccessRequest = { id: string; matchCode: string; name: string; address: string; expiresAt: number };

export type WebAccessState = {
  enabled: boolean;
  /** The server is listening. */
  running: boolean;
  /** Why it is not, although enabled. */
  error: string | null;
  port: number;
  /** Addresses to open, the likeliest first. */
  urls: string[];
  /** SHA-256 fingerprint of the certificate browsers ask about. */
  fingerprint: string | null;
  grants: WebAccessGrant[];
  browsers: WebAccessBrowser[];
  requests: WebAccessRequest[];
};
