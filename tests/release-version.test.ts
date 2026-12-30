import { describe, expect, it } from 'vitest';

import { nextVersion } from '../scripts/release-version.mjs';

describe('nextVersion (stable / main)', () => {
  it.each([
    ['1.1.0', '1.2.0'],
    ['1.2.0', '1.3.0'],
    ['1.99.0', '1.100.0'],
    ['1.100.0', '2.0.0'],
    ['2.100.0', '3.0.0'],
    ['1.1.0-beta.1', '1.2.0'],
    ['1.100.3-nightly', '2.0.0'],
  ])('bumps %s to %s', (current, expected) => {
    expect(nextVersion(current, 'stable')).toBe(expected);
  });
});

describe('nextVersion (nightly / dev)', () => {
  it.each([
    ['1.1.0', '1.1.1-nightly'],
    ['1.1.1-nightly', '1.1.2-nightly'],
    ['1.1.99-nightly', '1.1.100-nightly'],
    ['1.100.0', '1.100.1-nightly'],
    ['2.0.0', '2.0.1-nightly'],
  ])('bumps %s to %s', (current, expected) => {
    expect(nextVersion(current, 'nightly')).toBe(expected);
  });
});

describe('nextVersion errors', () => {
  it('rejects unknown channels', () => {
    expect(() => nextVersion('1.1.0', 'beta')).toThrow(/Unknown release channel/);
  });

  it('rejects malformed versions', () => {
    expect(() => nextVersion('not-a-version', 'stable')).toThrow(/Unsupported version format/);
    expect(() => nextVersion('1.2', 'nightly')).toThrow(/Unsupported version format/);
  });
});
