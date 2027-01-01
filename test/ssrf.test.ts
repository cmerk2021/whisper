import { describe, expect, it } from 'vitest';
import { FetchError, isBlockedIp, safeFetch } from '../src/util/ssrf.js';

describe('SSRF guard: IP ranges', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'fc00::abcd',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '0:0:0:0:0:ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    '[::1]',
    'fe80::1%eth0',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(['1.1.1.1', '8.8.8.8', '162.159.128.233', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isBlockedIp(ip)).toBe(false),
  );
});

describe('SSRF guard: URL checks (no network)', () => {
  const opts = { maxBytes: 1024, timeoutMs: 2000 };
  it('rejects non-https', async () => {
    await expect(safeFetch('http://example.com/a.png', opts)).rejects.toBeInstanceOf(FetchError);
  });
  it('rejects private IP literals', async () => {
    await expect(safeFetch('https://127.0.0.1/a.png', opts)).rejects.toThrow(/blocked/);
    await expect(safeFetch('https://[::1]/a.png', opts)).rejects.toThrow(/blocked/);
    await expect(safeFetch('https://169.254.169.254/latest', opts)).rejects.toThrow(/blocked/);
  });
  it('rejects localhost names and credentials', async () => {
    await expect(safeFetch('https://localhost/a.png', opts)).rejects.toBeInstanceOf(FetchError);
    await expect(safeFetch('https://user:pw@example.com/a.png', opts)).rejects.toBeInstanceOf(FetchError);
  });
  it('rejects garbage', async () => {
    await expect(safeFetch('not a url', opts)).rejects.toBeInstanceOf(FetchError);
  });
});
