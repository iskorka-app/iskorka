import { describe, expect, it } from 'vitest';

import { isTrustedFrameUrl } from '../src/main/trusted-sender.ts';

const DEV_SERVER = 'http://localhost:23871/';

describe('isTrustedFrameUrl', () => {
  it('should trust the built renderer', () => {
    expect(isTrustedFrameUrl('app://renderer/index.html', undefined)).toBe(true);
  });

  it('should trust the dev server only in dev mode', () => {
    expect(isTrustedFrameUrl('http://localhost:23871/', DEV_SERVER)).toBe(true);
    expect(isTrustedFrameUrl('http://localhost:23871/', undefined)).toBe(false);
  });

  it.each([
    ['another host on the app scheme', 'app://evil/index.html'],
    ['a web page', 'https://example.com/'],
    ['a file URL', 'file:///etc/passwd'],
    ['another port on localhost', 'http://localhost:9999/'],
    ['a malformed URL', 'not a url'],
  ])('should reject %s', (_name, url) => {
    expect(isTrustedFrameUrl(url, DEV_SERVER)).toBe(false);
  });
});
