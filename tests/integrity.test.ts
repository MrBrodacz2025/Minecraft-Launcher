import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron-log', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { normalizeHash, resolveInside, safeExtractZip, sanitizeEntryName } from '../src/services/Integrity';

describe('normalizeHash', () => {
  const sha1 = 'A'.repeat(40);
  const sha256 = 'b'.repeat(64);
  const sha512 = 'c'.repeat(128);

  it('accepts padded, uppercase and sidecar-shaped digests', () => {
    expect(normalizeHash(`  ${sha1.toLowerCase()}  `, 'sha1')).toBe(sha1.toLowerCase());
    expect(normalizeHash(`${sha1}  file.jar`, 'sha1')).toBe(sha1.toLowerCase());
    expect(normalizeHash(sha256, 'sha256')).toBe(sha256);
    expect(normalizeHash(sha512, 'sha512')).toBe(sha512);
  });

  it('rejects wrong lengths, non-hex and non-strings', () => {
    expect(normalizeHash(sha1, 'sha256')).toBeNull();
    expect(normalizeHash('z'.repeat(40), 'sha1')).toBeNull();
    expect(normalizeHash(undefined, 'sha1')).toBeNull();
    expect(normalizeHash(123, 'sha1')).toBeNull();
    expect(normalizeHash('', 'sha1')).toBeNull();
  });
});

describe('sanitizeEntryName', () => {
  it('normalizes safe archive paths', () => {
    expect(sanitizeEntryName('mods/example.jar')).toBe('mods/example.jar');
    expect(sanitizeEntryName('mods//./example.jar')).toBe('mods/example.jar');
    expect(sanitizeEntryName('mods\\example.jar')).toBe('mods/example.jar');
  });

  it.each([
    ['../evil.txt'],
    ['mods/../../evil.txt'],
    ['/etc/passwd'],
    ['/absolute/path'],
    ['C:/Windows/System32/calc.exe'],
    ['C:\\Windows\\System32\\calc.exe'],
    ['\\\\server\\share\\file'],
    ['mods/\u0000evil.jar'],
    ['mods/\u001fevil.jar'],
    ['__MACOSX/._file'],
    ['a'.repeat(256)],
    [''],
  ])('rejects %j', (entryName) => {
    expect(sanitizeEntryName(entryName)).toBeNull();
  });
});

describe('resolveInside', () => {
  const base = path.resolve(os.tmpdir(), 'endergate-test-base');

  it('resolves descendants inside the base directory', () => {
    expect(resolveInside(base, 'mods/example.jar')).toBe(path.resolve(base, 'mods/example.jar'));
  });

  it('returns null for anything that escapes the base directory', () => {
    expect(resolveInside(base, '../outside.txt')).toBeNull();
    expect(resolveInside(base, 'mods/../../outside.txt')).toBeNull();
    expect(resolveInside(base, '/etc/passwd')).toBeNull();
  });
});

describe('safeExtractZip', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'endergate-zip-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('extracts safe entries and skips zip-slip entries', () => {
    const zipPath = path.join(workDir, 'archive.zip');
    const destDir = path.join(workDir, 'dest');
    const zip = new AdmZip();
    zip.addFile('mods/good.txt', Buffer.from('good'));
    zip.addFile('AA/evil.txt', Buffer.from('bad'));
    zip.writeZip(zipPath);

    // adm-zip sanitizes names passed to addFile(), so patch the raw entry name
    // in both the local header and central directory to a traversal path.
    const raw = fs.readFileSync(zipPath);
    const marker = Buffer.from('AA/evil.txt');
    const traversal = Buffer.from('../evil.txt');
    let offset = raw.indexOf(marker);
    while (offset !== -1) {
      traversal.copy(raw, offset);
      offset = raw.indexOf(marker, offset + marker.length);
    }
    fs.writeFileSync(zipPath, raw);

    const result = safeExtractZip(zipPath, destDir, { label: 'test.zip' });

    expect(fs.readFileSync(path.join(destDir, 'mods', 'good.txt'), 'utf8')).toBe('good');
    expect(fs.existsSync(path.join(workDir, 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(destDir, 'evil.txt'))).toBe(false);
    expect(result.extracted).toBe(1);
    expect(result.skipped).toBe(1);
  });

  it('honours the skipEntry filter', () => {
    const zipPath = path.join(workDir, 'filter.zip');
    const destDir = path.join(workDir, 'dest-filter');
    const zip = new AdmZip();
    zip.addFile('META-INF/MANIFEST.MF', Buffer.from('manifest'));
    zip.addFile('data/file.txt', Buffer.from('data'));
    zip.writeZip(zipPath);

    const result = safeExtractZip(zipPath, destDir, {
      skipEntry: (name) => name.startsWith('META-INF/'),
    });

    expect(result.extracted).toBe(1);
    expect(fs.existsSync(path.join(destDir, 'META-INF', 'MANIFEST.MF'))).toBe(false);
    expect(fs.existsSync(path.join(destDir, 'data', 'file.txt'))).toBe(true);
  });
});
