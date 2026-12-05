/**
 * The address a limit is counted against. One IPv4 address is one subscriber, but an
 * IPv6 subscriber is handed a whole /64: counting each of its 2^64 addresses apart
 * would give one person an endless supply of fresh counters.
 */
import { isIP } from 'node:net';

/** The eight groups of an IPv6 address, zero-run expanded. */
function expandIpv6(address: string): string[] {
  const [head = '', tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = address.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0;
  return [...left, ...Array.from({ length: missing }, () => '0'), ...right].map((group) =>
    group.replace(/^0+(?=.)/, '')
  );
}

/** What to count a request under: the IPv4 address, or the /64 of an IPv6 one. */
export function limitKeyOf(ip: string | undefined | null): string {
  if (!ip) return 'unknown';
  let address = ip.trim().toLowerCase();
  // An IPv4 client reaching an IPv6 socket.
  if (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4) address = address.slice(7);
  // A zone ("%eth0") names an interface, not a different peer.
  address = address.split('%')[0]!;
  if (isIP(address) === 6) return `${expandIpv6(address).slice(0, 4).join(':')}::/64`;
  return address;
}
