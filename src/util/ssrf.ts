import { lookup as dnsLookup } from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

/**
 * SSRF-safe HTTPS downloader.
 *
 *  - https only, max 3 redirects, each hop re-validated
 *  - every resolved address is checked *at connect time* (custom `lookup`), so
 *    DNS rebinding between "check" and "connect" is not possible
 *  - IP-literal hosts are checked directly (Node skips `lookup` for them)
 *  - one overall timeout; the body is streamed and aborted once it exceeds the
 *    byte limit
 */

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (incl. cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
];

const V6_BLOCKED: [string, number][] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (deprecated)
  ['64:ff9b::', 96], // NAT64 – may map to internal v4
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 – may embed private v4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
];

const blockList = new net.BlockList();
for (const [a, p] of V4_BLOCKED) blockList.addSubnet(a, p, 'ipv4');
for (const [a, p] of V6_BLOCKED) blockList.addSubnet(a, p, 'ipv6');

/** True when the address must not be contacted. Unparseable input counts as blocked. */
export function isBlockedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(bare);
  if (family === 4) return blockList.check(bare, 'ipv4');
  // BlockList also applies the IPv4 rules to IPv4-mapped IPv6 addresses (::ffff:127.0.0.1).
  if (family === 6) return blockList.check(bare, 'ipv6');
  return true;
}

export class FetchError extends Error {
  constructor(
    message: string,
    public readonly userMessage: string,
  ) {
    super(message);
  }
}

const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as unknown as { address: string; family: number }[];
    if (!list.length) return callback(new Error('no addresses'), '', 0);
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad) return callback(new FetchError(`blocked address for ${hostname}`, 'That URL points to a private network address.'), '', 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

export interface SafeFetchOptions {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

function assertUrl(u: URL): void {
  if (u.protocol !== 'https:') throw new FetchError(`non-https url`, 'Only https:// image links are allowed.');
  if (u.username || u.password) throw new FetchError('credentials in url', 'URLs with credentials are not allowed.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedIp(host)) throw new FetchError('blocked ip literal', 'That URL points to a private network address.');
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) {
    throw new FetchError('blocked hostname', 'That URL points to a private network address.');
  }
}

function requestOnce(url: URL, opts: SafeFetchOptions, signal: AbortSignal): Promise<{ redirect: string } | { body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        lookup: safeLookup,
        signal,
        headers: { 'user-agent': 'WhisperBot/1.0 (+https://github.com/cmerk2021/whisper)', accept: 'image/*' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolve({ redirect: res.headers.location });
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new FetchError(`status ${status}`, `The image link returned HTTP ${status}.`));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > opts.maxBytes) {
          res.destroy();
          reject(new FetchError('too large (declared)', tooLargeMsg(opts.maxBytes)));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > opts.maxBytes) {
            res.destroy();
            reject(new FetchError('too large (streamed)', tooLargeMsg(opts.maxBytes)));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function tooLargeMsg(max: number): string {
  return `Images must be ${Math.round(max / 1024 / 1024)} MB or smaller.`;
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<Buffer> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxRedirects = opts.maxRedirects ?? 3;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new FetchError('invalid url', 'That is not a valid URL.');
    }
    for (let hop = 0; ; hop++) {
      assertUrl(url);
      const r = await requestOnce(url, opts, ac.signal);
      if ('body' in r) return r.body;
      if (hop >= maxRedirects) throw new FetchError('too many redirects', 'The image link redirected too many times.');
      url = new URL(r.redirect, url);
    }
  } catch (e) {
    if (ac.signal.aborted) throw new FetchError('timeout', 'The image took too long to download.');
    if (e instanceof FetchError) throw e;
    if ((e as { cause?: unknown }).cause instanceof FetchError) throw (e as { cause: FetchError }).cause;
    throw new FetchError(String((e as Error).message), 'Could not download that image.');
  } finally {
    clearTimeout(timer);
  }
}
