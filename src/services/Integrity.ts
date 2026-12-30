/**
 * File integrity verification and archive extraction hardening.
 *
 * Everything downloaded from a remote host must match a hash published by that
 * host before it reaches the JVM: a launcher that spawns what it just fetched is
 * an execution primitive, so verification failures abort instead of warning.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import log from 'electron-log';
import AdmZip from 'adm-zip';
import axios from 'axios';

const execFileAsync = promisify(execFile);

export type HashAlgorithm = 'sha1' | 'sha256' | 'sha512';

const HEX_ONLY = /^[0-9a-fA-F]+$/;
const HASH_LENGTHS: Record<HashAlgorithm, number> = { sha1: 40, sha256: 64, sha512: 128 };

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}

/**
 * Accepts a digest from any API shape (padding, uppercase, `.sha1` sidecar files
 * that carry `filename` after the digest) and returns lowercase hex, or null.
 */
export function normalizeHash(raw: unknown, algorithm: HashAlgorithm): string | null {
  if (typeof raw !== 'string') return null;
  const candidate = raw.trim().split(/[\s,]+/)[0].toLowerCase();
  if (!HEX_ONLY.test(candidate)) return null;
  return candidate.length === HASH_LENGTHS[algorithm] ? candidate : null;
}

export function computeFileHash(filePath: string, algorithm: HashAlgorithm = 'sha1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function verifyFileHash(
  filePath: string,
  expected: unknown,
  algorithm: HashAlgorithm = 'sha1'
): Promise<boolean> {
  const normalized = normalizeHash(expected, algorithm);
  if (!normalized) return false;

  const actual = await computeFileHash(filePath, algorithm);
  const actualBuf = Buffer.from(actual, 'hex');
  const expectedBuf = Buffer.from(normalized, 'hex');
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Strict gate: a malformed/absent expected hash is a failure, not a skip.
 * The offending file is deleted so a retry re-downloads it.
 */
export async function assertFileHash(
  filePath: string,
  expected: unknown,
  algorithm: HashAlgorithm,
  label: string
): Promise<void> {
  const normalized = normalizeHash(expected, algorithm);
  if (!normalized) {
    removeQuietly(filePath);
    throw new IntegrityError(`${label}: no valid ${algorithm} hash published, refusing to use the downloaded file`);
  }

  let actual: string;
  try {
    actual = await computeFileHash(filePath, algorithm);
  } catch (error) {
    throw new IntegrityError(`${label}: cannot read downloaded file (${(error as Error).message})`);
  }

  if (actual !== normalized) {
    removeQuietly(filePath);
    throw new IntegrityError(
      `${label}: ${algorithm} mismatch (expected ${normalized.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`
    );
  }

  log.info(`${label}: ${algorithm} verified`);
}

/** Reads a `<artifact>.sha1` / `.sha256` sidecar from the same host as the artifact. */
export async function fetchSidecarHash(artifactUrl: string, algorithm: HashAlgorithm): Promise<string | null> {
  try {
    const response = await axios.get<string>(`${artifactUrl}.${algorithm}`, {
      responseType: 'text',
      timeout: 15000,
      maxContentLength: 4096,
    });
    return normalizeHash(response.data, algorithm);
  } catch (error) {
    log.warn(`Sidecar ${algorithm} unavailable for ${artifactUrl}: ${(error as Error).message}`);
    return null;
  }
}

/**
 * Turns an archive entry name into a path that is guaranteed to stay inside the
 * extraction root. Returns null for anything an attacker could escape with:
 * traversal, absolute paths, drive letters, UNC, NUL/control chars, symlinks
 * smuggled as data.
 */
export function sanitizeEntryName(entryName: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!entryName || /[\u0000-\u001f\u007f]/.test(entryName)) return null;

  const unified = entryName.replace(/\\/g, '/');
  if (unified.startsWith('/')) return null;
  if (/^[a-zA-Z]:/.test(unified)) return null;

  const kept: string[] = [];
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    if (segment.charCodeAt(0) === 0x2e /* leading dot-dot guard */ && segment.includes('..')) return null;
    if (segment === '__MACOSX') return null;
    if (segment.length > 255) return null;
    kept.push(segment);
  }

  return kept.length > 0 ? kept.join('/') : null;
}

/** Resolves `relativePath` under `baseDir`, or null when it escapes the root. */
export function resolveInside(baseDir: string, relativePath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, relativePath);

  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const check = (value: string) => (caseInsensitive ? value.toLowerCase() : value);

  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (!check(resolved).startsWith(check(prefix))) return null;
  return resolved;
}

/** Guards against writing through a symlink that a previous archive created. */
function isSymbolicLink(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export interface ExtractOptions {
  /** Extra per-entry rejection, e.g. META-INF or Forge `extract.exclude`. */
  skipEntry?: (entryName: string) => boolean;
  /** Label used in log lines and errors. */
  label?: string;
}

export interface ExtractResult {
  extracted: number;
  skipped: number;
}

/**
 * Extraction replacement for `extractAllTo` / `unzipper.Extract`, which both
 * honour entry names verbatim and are therefore zip-slip primitives.
 */
export function safeExtractZip(zipPath: string, destDir: string, options: ExtractOptions = {}): ExtractResult {
  const label = options.label ?? path.basename(zipPath);
  const zip = new AdmZip(zipPath);
  const result: ExtractResult = { extracted: 0, skipped: 0 };

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;

    const relative = sanitizeEntryName(entry.entryName);
    if (!relative) {
      result.skipped++;
      log.warn(`${label}: rejected unsafe archive entry "${entry.entryName}"`);
      continue;
    }

    if (options.skipEntry?.(relative)) {
      result.skipped++;
      continue;
    }

    const target = resolveInside(destDir, relative);
    if (!target) {
      result.skipped++;
      log.warn(`${label}: archive entry escaped the destination: "${entry.entryName}"`);
      continue;
    }

    if (isSymbolicLink(target)) {
      result.skipped++;
      log.warn(`${label}: refused to overwrite symlink at ${target}`);
      continue;
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    result.extracted++;
  }

  log.info(`${label}: extracted ${result.extracted} file(s), skipped ${result.skipped}`);
  return result;
}

/**
 * tar.gz extraction without a shell: contents are listed and path-checked first,
 * symlink targets are required to stay inside the root, then `tar` runs with
 * argument arrays and no ownership/permission import. Windows 10+ ships bsdtar
 * with the same flags.
 */
export async function safeExtractTarGz(tarPath: string, destDir: string, label = path.basename(tarPath)): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });

  const listing = await execFileAsync('tar', ['-tvzf', tarPath], { maxBuffer: 64 * 1024 * 1024 });
  const lines = listing.stdout.split('\n').filter((line) => line.length > 0);

  for (const line of lines) {
    const name = extractTarListName(line);
    if (name === null) {
      throw new IntegrityError(`${label}: unparseable tar listing line "${line.slice(0, 120)}" — extraction aborted`);
    }
    if (sanitizeEntryName(name.replace(/\/$/, '')) === null) {
      throw new IntegrityError(`${label}: archive contains unsafe path "${name}" — extraction aborted`);
    }

    // A symlink may only point at something already inside the destination root.
    const target = line.includes(' -> ') ? line.slice(line.lastIndexOf(' -> ') + 4) : null;
    if (target && !isTarLinkTargetSafe(destDir, name, target)) {
      throw new IntegrityError(`${label}: symlink "${name}" -> "${target}" escapes the destination — extraction aborted`);
    }
  }

  await execFileAsync('tar', ['-xzf', tarPath, '-C', destDir, '--no-same-owner', '--no-same-permissions'], {
    maxBuffer: 16 * 1024 * 1024,
  });

  log.info(`${label}: extracted ${lines.length} entrie(s) with path and symlink validation`);
}

/** `-t` long format is `<mode> <owner>/<group> <size> <date> <name> [-> target]`. */
function extractTarListName(line: string): string | null {
  const withoutTarget = line.includes(' -> ') ? line.slice(0, line.lastIndexOf(' -> ')) : line;
  const fields = withoutTarget.split(/\s+/);
  if (fields.length < 5) return null;
  const name = fields.slice(4).join(' ');
  return name.length > 0 ? name : null;
}

function isTarLinkTargetSafe(destDir: string, linkName: string, target: string): boolean {
  if (path.isAbsolute(target) || /^[a-zA-Z]:/.test(target)) return false;
  const linkParent = path.dirname(path.resolve(destDir, linkName));
  const resolvedTarget = path.resolve(linkParent, target);
  return resolveInside(destDir, path.relative(destDir, resolvedTarget)) !== null;
}

const JAVA_CLASS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

/**
 * A version JSON feeds `mainClass` straight into the spawn arguments, so it must
 * look like a class name and never like a flag (`-javaagent:x`, `@argfile`).
 */
export function isValidJavaClassName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && JAVA_CLASS_NAME.test(value);
}

export function isValidJvmToken(value: string): boolean {
  return value.length > 0 && value.length <= 256 && /^-[A-Za-z0-9_.:=,+\-/{}$[\]'"]+/.test(value);
}

function removeQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (error) {
    log.warn(`Failed to remove ${filePath}: ${(error as Error).message}`);
  }
}
