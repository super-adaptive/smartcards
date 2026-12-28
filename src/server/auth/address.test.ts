import { describe, expect, test } from 'vitest';
import { addressBucket, clientAddress, isLoopback, isTrusted, parseAddress, parseRanges } from './address';

describe('parseAddress', () => {
  test.each([
    ['10.0.0.1', [10, 0, 0, 1]],
    ['::ffff:10.0.0.1', [10, 0, 0, 1]],
    ['::FFFF:a00:1', [10, 0, 0, 1]],
    ['[::1]', [...Array(15).fill(0), 1]],
    ['fe80::1%en0', [0xfe, 0x80, ...Array(13).fill(0), 1]],
  ])('%s', (raw, bytes) => {
    expect(parseAddress(raw)).toEqual(bytes);
  });

  test.each(['', 'abc', '10.0.0', '10.0.0.256', '1::2::3', '1:2:3:4:5:6:7:8:9', 'g::1', '1:2:3:4:5:6:7'])(
    '%s is not an address',
    (raw) => {
      expect(parseAddress(raw)).toBeUndefined();
    },
  );
});

describe('parseRanges', () => {
  test('addresses and CIDR ranges, IPv4 and IPv6', () => {
    const ranges = parseRanges(' 10.0.0.0/8, 192.168.1.5 ,fd00::/8,::1');
    expect(isTrusted('10.200.3.4', ranges)).toBe(true);
    expect(isTrusted('::ffff:10.1.1.1', ranges)).toBe(true);
    expect(isTrusted('11.0.0.1', ranges)).toBe(false);
    expect(isTrusted('192.168.1.5', ranges)).toBe(true);
    expect(isTrusted('192.168.1.6', ranges)).toBe(false);
    expect(isTrusted('fd12:3456::1', ranges)).toBe(true);
    expect(isTrusted('fe00::1', ranges)).toBe(false);
    expect(isTrusted('::1', ranges)).toBe(true);
  });

  test('a mapped IPv4 range is read as the IPv4 range', () => {
    expect(isTrusted('10.9.9.9', parseRanges('::ffff:10.0.0.0/104'))).toBe(true);
  });

  test.each(['10.0.0.0/33', 'fd00::/129', 'proxy.local', '10.0.0.0/8/1', '10.0.0.0/x'])('refuses %s', (entry) => {
    expect(() => parseRanges(entry)).toThrow(entry);
  });

  test('an empty list trusts nothing', () => {
    expect(parseRanges('')).toEqual([]);
  });
});

describe('clientAddress', () => {
  const trusted = parseRanges('10.0.0.0/8,127.0.0.1');

  test('an untrusted peer: the header is ignored', () => {
    expect(clientAddress('203.0.113.9', '198.51.100.1', trusted)).toBe('203.0.113.9');
  });

  test('a trusted peer: the forwarded address', () => {
    expect(clientAddress('10.0.0.2', '198.51.100.1', trusted)).toBe('198.51.100.1');
    expect(clientAddress('::ffff:127.0.0.1', '2001:db8::7', trusted)).toBe('2001:db8:0:0:0:0:0:7');
  });

  test('the rightmost untrusted entry wins, so a client cannot choose its address', () => {
    expect(clientAddress('10.0.0.2', '1.2.3.4, 198.51.100.1, 10.0.0.3', trusted)).toBe('198.51.100.1');
  });

  test('every entry trusted: the leftmost', () => {
    expect(clientAddress('10.0.0.2', '10.1.1.1, 10.0.0.3', trusted)).toBe('10.1.1.1');
  });

  test('no header or an unreadable entry: the peer or the last good hop', () => {
    expect(clientAddress('10.0.0.2', undefined, trusted)).toBe('10.0.0.2');
    expect(clientAddress('10.0.0.2', 'unknown', trusted)).toBe('10.0.0.2');
    expect(clientAddress('10.0.0.2', '1.2.3.4, garbage, 10.0.0.3', trusted)).toBe('10.0.0.3');
  });

  test('without trusted proxies nothing is forwarded', () => {
    expect(clientAddress('127.0.0.1', '198.51.100.1', [])).toBe('127.0.0.1');
  });
});

describe('addressBucket', () => {
  test('two addresses in one /64 share a bucket, another /64 does not', () => {
    expect(addressBucket('2001:db8:1:2::1')).toBe(addressBucket('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(addressBucket('2001:db8:1:2::1')).toBe('2001:db8:1:2:0:0:0:0/64');
    expect(addressBucket('2001:db8:1:3::1')).not.toBe(addressBucket('2001:db8:1:2::1'));
  });

  test('IPv4 stays per address, a mapped one as its IPv4', () => {
    expect(addressBucket('::ffff:10.0.0.1')).toBe('10.0.0.1');
    expect(addressBucket('10.0.0.2')).toBe('10.0.0.2');
  });
});

test.each([
  ['127.0.0.1', true],
  ['127.8.9.10', true],
  ['::1', true],
  ['::ffff:127.0.0.2', true],
  ['10.0.0.1', false],
  ['::ffff:10.0.0.1', false],
  ['2001:db8::1', false],
])('%s is loopback: %s', (ip, loopback) => {
  expect(isLoopback(ip)).toBe(loopback);
});
