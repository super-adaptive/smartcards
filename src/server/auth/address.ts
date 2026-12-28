// Client addresses for the sign-in limiter: parsing, CIDR ranges, the trusted-proxy rule and per-/64 buckets.
// Pure, so it runs under Vitest and Bun alike.

/** An address as its bytes: 4 for IPv4, 16 for IPv6. */
type Bytes = number[];

function parseV4(text: string): Bytes | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return bytes.every((b) => b >= 0 && b <= 255) ? bytes : undefined;
}

function parseV6(text: string): Bytes | undefined {
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const groups = (half: string): number[] | undefined => {
    if (half === '') return [];
    const out: number[] = [];
    const parts = half.split(':');
    for (const [i, part] of parts.entries()) {
      if (i === parts.length - 1 && part.includes('.')) {
        const v4 = parseV4(part);
        if (!v4) return undefined;
        out.push(((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number));
      } else if (/^[0-9a-f]{1,4}$/i.test(part)) out.push(Number.parseInt(part, 16));
      else return undefined;
    }
    return out;
  };
  const head = groups(halves[0] as string);
  const tail = halves.length === 2 ? groups(halves[1] as string) : [];
  if (!head || !tail) return undefined;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  const all = [...head, ...Array<number>(missing).fill(0), ...tail];
  return all.flatMap((g) => [g >> 8, g & 0xff]);
}

/**
 * The address's bytes, with an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) read as the IPv4 address it carries.
 * Brackets and a zone (`%en0`) are dropped. Undefined when it is not an address.
 */
export function parseAddress(raw: string): Bytes | undefined {
  const text = raw
    .trim()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/%.*$/, '');
  if (!text.includes(':')) return parseV4(text);
  const bytes = parseV6(text);
  if (!bytes) return undefined;
  const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  return mapped ? bytes.slice(12) : bytes;
}

function format(bytes: Bytes): string {
  if (bytes.length === 4) return bytes.join('.');
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((((bytes[i] as number) << 8) | (bytes[i + 1] as number)).toString(16));
  return groups.join(':');
}

function masked(bytes: Bytes, prefix: number): Bytes {
  return bytes.map((b, i) => {
    const bits = Math.max(0, Math.min(8, prefix - i * 8));
    return b & ((0xff << (8 - bits)) & 0xff);
  });
}

/** An address or a CIDR range, both as one or more ranges. */
export interface AddressRange {
  bytes: Bytes;
  prefix: number;
}

/**
 * Reads `--trusted-proxy` / SMARTCARDS_TRUSTED_PROXIES: addresses and CIDR ranges, IPv4 or IPv6, separated by
 * commas. Throws naming the entry it can't read.
 */
export function parseRanges(list: string): AddressRange[] {
  return list
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((entry) => {
      const [addr = '', bits, extra] = entry.split('/');
      const bytes = extra === undefined ? parseAddress(addr) : undefined;
      // A mapped IPv4 range written as IPv6 (::ffff:10.0.0.0/104) is read as the IPv4 range.
      const shift = bytes?.length === 4 && addr.includes(':') ? 96 : 0;
      const written = bits === undefined ? undefined : /^\d{1,3}$/.test(bits) ? Number(bits) : Number.NaN;
      const prefix = written === undefined ? (bytes?.length ?? 0) * 8 : written - shift;
      if (!bytes || !(prefix >= 0 && prefix <= bytes.length * 8)) {
        throw new Error(`--trusted-proxy: "${entry}" is not an address or a CIDR range such as 10.0.0.0/8 or fd00::/8`);
      }
      return { bytes: masked(bytes, prefix), prefix };
    });
}

function inRange(bytes: Bytes, range: AddressRange): boolean {
  if (bytes.length !== range.bytes.length) return false;
  return masked(bytes, range.prefix).every((b, i) => b === range.bytes[i]);
}

export function isTrusted(address: string, trusted: AddressRange[]): boolean {
  const bytes = parseAddress(address);
  return !!bytes && trusted.some((r) => inRange(bytes, r));
}

/**
 * Who sent the request. Without a trusted peer that is the peer, and `X-Forwarded-For` is ignored: anyone can write it.
 * From a trusted proxy it is the rightmost forwarded address that is not itself a trusted proxy, since each proxy appends
 * the address it saw and only the entries our own proxies added can be believed. When every entry is trusted, the
 * leftmost is the client; an entry that is not an address ends the walk with the peer.
 */
export function clientAddress(
  peer: string | undefined,
  forwardedFor: string | undefined,
  trusted: AddressRange[],
): string | undefined {
  if (peer === undefined || !forwardedFor || !isTrusted(peer, trusted)) return peer;
  const hops = forwardedFor
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  let client = peer;
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] as string;
    const bytes = parseAddress(hop);
    if (!bytes) return client;
    client = format(bytes);
    if (!trusted.some((r) => inRange(bytes, r))) return client;
  }
  return client;
}

/**
 * The key an address counts under: IPv4 as itself (a mapped IPv6 address as its IPv4), IPv6 by its /64, since one
 * client usually holds a whole /64. Something that is not an address counts as written.
 */
export function addressBucket(address: string): string {
  const bytes = parseAddress(address);
  if (!bytes) return address;
  return bytes.length === 4 ? format(bytes) : `${format(masked(bytes, 64))}/64`;
}

/** 127.0.0.0/8 and ::1, mapped forms included. */
export function isLoopback(address: string): boolean {
  const bytes = parseAddress(address);
  if (!bytes) return false;
  return bytes.length === 4 ? bytes[0] === 127 : bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1;
}
