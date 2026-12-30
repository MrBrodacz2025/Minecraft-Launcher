import { describe, expect, it } from 'vitest';

import { isAllowedExternalUrl } from '../src/services/UrlPolicy';

describe('isAllowedExternalUrl', () => {
  it.each([
    'https://example.com',
    'https://www.curseforge.com/minecraft/mc-mods/example',
    'http://localhost:8080/path?q=1',
    '  https://modrinth.com/mod/example  ',
    'HTTPS://EXAMPLE.COM',
  ])('allows web URL %s', (url) => {
    expect(isAllowedExternalUrl(url)).toBe(true);
  });

  it.each([
    'file:///etc/passwd',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'ms-msdt:/id PCWDiagnostic',
    'smb://attacker/share/file',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'chrome://settings',
    'not a url',
    '',
    '   ',
    'https://',
  ])('rejects %s', (url) => {
    expect(isAllowedExternalUrl(url)).toBe(false);
  });

  it('rejects non-string input', () => {
    expect(isAllowedExternalUrl(undefined)).toBe(false);
    expect(isAllowedExternalUrl(null)).toBe(false);
    expect(isAllowedExternalUrl(42)).toBe(false);
    expect(isAllowedExternalUrl({ toString: () => 'https://example.com' })).toBe(false);
  });

  it('rejects URLs longer than the limit', () => {
    const longUrl = `https://example.com/${'a'.repeat(2048)}`;
    expect(isAllowedExternalUrl(longUrl)).toBe(false);
  });
});
