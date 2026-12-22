import { networkInterfaces } from 'node:os';

/** Private, link-local and loopback IPv4 (also as an IPv4-mapped IPv6 address). */
export function isLocalNetworkAddress(address: string | undefined): boolean {
  const parts = (address ?? '').replace(/^::ffff:/i, '').split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Interfaces that lead to virtual machines or tunnels rather than the LAN. */
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|utun|tun|tap|bridge|awdl|llw)|vEthernet|VirtualBox|VMware/i;

/** This computer's LAN addresses, physical interfaces first. */
export function lanAddresses(interfaces = networkInterfaces()): string[] {
  const found = Object.entries(interfaces).flatMap(([name, items]) => (items ?? [])
    .filter((item) => item.family === 'IPv4' && !item.internal && isLocalNetworkAddress(item.address) && !item.address.startsWith('169.254.'))
    .map((item) => ({ address: item.address, virtual: VIRTUAL.test(name) })));
  found.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return [...new Set(found.map((item) => item.address))];
}

/** Whether a `Host` names this computer the way the settings page spells it:
 * a private IPv4 address, `localhost`, or an mDNS name. A public name that
 * was rebound to this address is none of these. */
export function isAllowedHost(host: string | undefined): boolean {
  const match = (host ?? '').match(/^([a-z0-9.-]+)(?::\d{1,5})?$/i);
  if (!match) return false;
  const name = match[1].toLowerCase();
  return name === 'localhost' || /^[a-z0-9-]+\.local$/.test(name) || isLocalNetworkAddress(name);
}
