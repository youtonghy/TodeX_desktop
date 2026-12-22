import { X509Certificate } from 'node:crypto';
import { generate } from 'selfsigned';

export type TlsIdentity = { key: string; cert: string };

const DAY_MS = 24 * 60 * 60 * 1000;
/** Apple platforms refuse server certificates valid for longer. */
const VALID_DAYS = 820;
const RENEW_BEFORE_MS = 30 * DAY_MS;

/** Browsers grant WebCrypto, the clipboard and the microphone only to HTTPS
 * pages. No authority signs for a LAN address, so this computer signs its own
 * certificate and each browser asks once whether to trust it. It is kept
 * across restarts and address changes, or every browser would ask again. */
export async function createTlsIdentity(addresses: readonly string[], hostname: string): Promise<TlsIdentity> {
  const now = Date.now();
  const names = new Set(['localhost', hostname.toLowerCase()].filter((name) => /^[a-z0-9.-]+$/.test(name)));
  const pems = await generate([{ name: 'commonName', value: 'TodeX Desktop' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    // Clocks on the LAN differ a little.
    notBeforeDate: new Date(now - DAY_MS),
    notAfterDate: new Date(now + VALID_DAYS * DAY_MS),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          ...[...names].map((value) => ({ type: 2 as const, value })),
          ...['127.0.0.1', ...addresses].map((ip) => ({ type: 7 as const, ip })),
        ],
      },
    ],
  });
  return { key: pems.private, cert: pems.cert };
}

export function isUsableTlsIdentity(value: unknown): value is TlsIdentity {
  const identity = value as Partial<TlsIdentity> | null | undefined;
  if (typeof identity?.key !== 'string' || typeof identity.cert !== 'string') return false;
  try {
    return Date.parse(new X509Certificate(identity.cert).validTo) - Date.now() > RENEW_BEFORE_MS;
  } catch {
    return false;
  }
}

/** What the browser's certificate viewer shows as the SHA-256 fingerprint. */
export function certificateFingerprint(identity: TlsIdentity): string {
  return new X509Certificate(identity.cert).fingerprint256;
}
