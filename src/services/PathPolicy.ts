/**
 * Path and JVM argument policy for everything that reaches `spawn()`.
 *
 * The renderer is not trusted: one XSS in the mod list would otherwise turn
 * `launcher:launch` into an arbitrary-exec primitive, because `javaPath`,
 * `gameDirectory`, `modpackPath` and `jvmArguments` all flow into argv. Enforced
 * here: a JVM binary must come from a known install root, a directory must be a
 * launcher-managed root or one the human picked in a native dialog, and JVM flags
 * must be on an allowlist.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Store from 'electron-store';
import log from 'electron-log';

import { getLauncherDirectory, getDefaultGameDirectory } from '../shared/constants';
import { isValidJvmToken } from './Integrity';

export interface PathVerdict {
  ok: boolean;
  /** Fully resolved path (realpath where it exists). */
  resolved: string;
  reason?: string;
}

interface PathPolicyStore {
  approvedDirectories: string[];
}

const JAVA_BINARY = /^(java|javaw)(\.exe)?$/i;
const MAX_PATH_LENGTH = 500;

let store: Store<PathPolicyStore> | null = null;

function getStore(): Store<PathPolicyStore> {
  if (!store) {
    store = new Store<PathPolicyStore>({
      name: 'path-policy',
      cwd: getLauncherDirectory(),
      defaults: { approvedDirectories: [] },
    });
  }
  return store;
}

/** Roots that may legitimately contain a JVM executable or game directory. */
export function getManagedRoots(): string[] {
  const roots = [
    getLauncherDirectory(),
    getDefaultGameDirectory(),
    path.join(getLauncherDirectory(), 'java'),
    path.join(getLauncherDirectory(), 'modpacks'),
  ];

  // JavaService installs managed JDKs under Electron userData, which is normally
  // the launcher directory but can differ when the app name is overridden.
  try {
    const userData = require('electron').app.getPath('userData');
    if (typeof userData === 'string') {
      roots.push(userData, path.join(userData, 'java'));
    }
  } catch {
    // app is not ready yet (import time); the launcher directory still covers it
  }

  return unique(roots);
}

export function getSystemJavaRoots(): string[] {
  switch (process.platform) {
    case 'win32':
      return unique([
        joinEnv('ProgramFiles', 'Java'),
        joinEnv('ProgramFiles', 'Eclipse Adoptium'),
        joinEnv('ProgramFiles', 'Microsoft'),
        joinEnv('ProgramW6432', 'Eclipse Adoptium'),
        joinEnv('ProgramFiles(x86)', 'Java'),
        joinEnv('LOCALAPPDATA', 'Programs', 'Eclipse Adoptium'),
      ]).filter(isDefined);
    case 'darwin':
      return [
        '/Library/Java/JavaVirtualMachines',
        '/System/Library/Java/JavaVirtualMachines',
        path.join(osHome(), '.sdkman/candidates/java'),
        '/opt/homebrew/opt',
        '/usr/local/opt',
      ];
    default:
      return [
        '/usr/lib/jvm',
        '/usr/java',
        '/opt/java',
        '/usr/lib64/jvm',
        path.join(osHome(), '.sdkman/candidates/java'),
        path.join(osHome(), '.local/share/Java'),
        '/opt/homebrew/opt',
      ];
  }
}

export function getApprovedDirectories(): string[] {
  try {
    return getStore().get('approvedDirectories') || [];
  } catch (error) {
    log.warn('Path policy store unreadable:', (error as Error).message);
    return [];
  }
}

/**
 * Called when a human chooses a folder in the native dialog. The renderer cannot
 * invent this list, which is what separates "user picked it" from "attacker typed
 * it".
 */
export function approveDirectory(directory: string): void {
  const resolved = safeRealpath(directory) ?? path.resolve(directory);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;

  const approved = getApprovedDirectories();
  if (approved.includes(resolved)) return;

  approved.push(resolved);
  getStore().set('approvedDirectories', approved.slice(-32));
  log.info(`Path policy: approved directory ${resolved}`);
}

/**
 * A directory configured before the policy existed must keep working, otherwise
 * upgrading would lock people out of their own installs.
 */
export function bootstrapTrustedPaths(candidate: string | undefined): void {
  if (!candidate) return;
  const resolved = safeRealpath(candidate);
  if (resolved && fs.existsSync(resolved)) {
    approveDirectory(resolved);
  }
}

function trustedDirectoryRoots(): string[] {
  return unique([...getManagedRoots(), ...getApprovedDirectories()]);
}

function javaRoots(): string[] {
  return unique([...getManagedRoots(), ...getSystemJavaRoots(), ...getApprovedDirectories()]);
}

/** Resolves symlinks for the deepest existing ancestor, keeps the tail intact. */
function resolveExistingAncestor(target: string): { realBase: string; tail: string[] } | null {
  let current = target;
  const tail: string[] = [];

  for (let depth = 0; depth < 32; depth++) {
    const real = safeRealpath(current);
    if (real !== null) {
      return { realBase: real, tail: tail.reverse() };
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    tail.push(path.basename(current));
    current = parent;
  }
  return null;
}

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function isInside(child: string, parent: string): boolean {
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const rel = path.relative(caseInsensitive ? parent.toLowerCase() : parent, caseInsensitive ? child.toLowerCase() : child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function rejectNonAbsolute(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return 'path is empty';
  if (trimmed.length > MAX_PATH_LENGTH) return 'path is too long';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return 'path contains control characters';
  if (!path.isAbsolute(trimmed)) return 'path must be absolute';
  return null;
}

/**
 * Validates a JVM executable path offered by the renderer.
 * Requires: absolute path, existing regular file, `java`/`javaw` name, inside a
 * managed/system/approved Java root after symlink resolution, and on POSIX a
 * binary that is not group/world writable and is owned by root or this user.
 */
export function validateJavaExecutable(candidate: string | undefined): PathVerdict {
  if (!candidate) return { ok: false, resolved: '', reason: 'no Java path supplied' };

  const resolved = path.resolve(candidate);
  const absoluteProblem = rejectNonAbsolute(candidate);
  if (absoluteProblem) return { ok: false, resolved, reason: absoluteProblem };

  if (!JAVA_BINARY.test(path.basename(resolved))) {
    return { ok: false, resolved, reason: 'not a Java executable (expected java or javaw)' };
  }

  const real = safeRealpath(resolved);
  if (real === null) return { ok: false, resolved, reason: 'file does not exist' };

  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch (error) {
    return { ok: false, resolved: real, reason: `cannot stat: ${(error as Error).message}` };
  }
  if (!stat.isFile()) return { ok: false, resolved: real, reason: 'not a regular file' };

  const inside = javaRoots().some((root) => {
    const realRoot = safeRealpath(root) ?? root;
    return isInside(real, realRoot);
  });
  if (!inside) {
    return {
      ok: false,
      resolved: real,
      reason: 'Java binary is outside the launcher, system JVM and user-approved directories',
    };
  }

  if (process.platform !== 'win32') {
    if (stat.mode & 0o022) {
      return { ok: false, resolved: real, reason: 'Java binary is writable by group or others' };
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
    if (stat.uid !== 0 && stat.uid !== uid) {
      return { ok: false, resolved: real, reason: 'Java binary is owned by another user' };
    }
    if (!(stat.mode & 0o111)) {
      return { ok: false, resolved: real, reason: 'Java binary is not executable' };
    }
  }

  return { ok: true, resolved: real };
}

/**
 * Validates a game/modpack directory. `allowMissing` is used for paths the
 * launcher is about to create inside an already trusted root.
 */
export function validateDirectory(candidate: string | undefined, label: string, allowMissing = true): PathVerdict {
  if (!candidate) return { ok: false, resolved: '', reason: `${label} is not set` };

  const resolved = path.resolve(candidate);
  const absoluteProblem = rejectNonAbsolute(candidate);
  if (absoluteProblem) return { ok: false, resolved, reason: absoluteProblem };

  const anchors = trustedDirectoryRoots().map((root) => safeRealpath(root) ?? root);
  const ancestor = resolveExistingAncestor(resolved);

  if (!ancestor) {
    return { ok: false, resolved, reason: `${label} has no existing parent directory` };
  }

  const finalPath = ancestor.tail.length > 0 ? path.join(ancestor.realBase, ...ancestor.tail) : ancestor.realBase;
  const inside = anchors.some((root) => isInside(finalPath, root));

  if (!inside) {
    return {
      ok: false,
      resolved: finalPath,
      reason: `${label} is outside the launcher directories and the folders you picked in the file dialog`,
    };
  }

  if (!allowMissing && !fs.existsSync(finalPath)) {
    return { ok: false, resolved: finalPath, reason: `${label} does not exist` };
  }

  if (fs.existsSync(finalPath) && !fs.statSync(finalPath).isDirectory()) {
    return { ok: false, resolved: finalPath, reason: `${label} is not a directory` };
  }

  return { ok: true, resolved: finalPath };
}

// ==================== JVM ARGUMENTS ====================

/** Flags that load code, change the classpath, or write files outside the game dir. */
const DENIED_ARG_PREFIXES = [
  '-javaagent',
  '-agentlib',
  '-agentpath',
  '-Xbootclasspath',
  '-Xpatch',
  '--patch-module',
  '--patch-raw',
  '--module-path',
  '--add-modules',
  '--limit-modules',
  '-module',
  '-cp',
  '-classpath',
  '-jar',
  '-lib',
  '--add-exports',
  '--add-opens',
  '--enable-native-access',
  '-Xrunjdwp',
  '-Xdebug',
  '-agentlib:jdwp',
  '--add-opens=java.base',
];

/** `-D` properties that are code-execution or config-injection vectors. */
const DENIED_PROPERTIES = [
  'java.security.policy',
  'java.security.manager',
  'java.security.auth.login.config',
  'java.protocol.handler.pkgs',
  'sun.misc',
  'jdk.internal',
  'javax.script',
  'javax.net.debug',
  'log4j',
  'log4j2',
  'slf4j',
  'java.util.logging.config.file',
  'java.util.logging.manager',
  'sun.java.command',
  'nashorn',
  'graal.',
];

/** `-XX` keys that execute commands or redirect crash output to arbitrary files. */
const DENIED_XX_KEYS = [
  'OnOutOfMemoryError',
  'OnErrorJvm',
  'CompileCommand',
  'CompileCommandFile',
  'ErrorFile',
  'ForkJoin',
  'PathToGcLog',
  'UnlockDiagnosticVMOptions',
];

export interface JvmArgSanitization {
  accepted: string[];
  rejected: Array<{ token: string; reason: string }>;
}

export function sanitizeJvmArguments(raw: string | undefined): JvmArgSanitization {
  const accepted: string[] = [];
  const rejected: Array<{ token: string; reason: string }> = [];

  if (!raw) return { accepted, rejected };

  const tokens = raw.split(/\s+/).filter((token) => token.length > 0);

  if (tokens.length > 100) {
    return { accepted, rejected: [{ token: `<${tokens.length} arguments>`, reason: 'too many JVM arguments (max 100)' }] };
  }

  for (const token of tokens) {
    const reason = checkJvmToken(token);
    if (reason) {
      rejected.push({ token, reason });
    } else {
      accepted.push(token);
    }
  }

  return { accepted, rejected };
}

function checkJvmToken(token: string): string | null {
  if (token.startsWith('@')) return 'argument files (@file) are not allowed';
  if (!isValidJvmToken(token)) return 'only -/-- JVM flags are allowed, no shell metacharacters';
  if (token.includes('..')) return 'path traversal in argument value';

  const normalised = token.toLowerCase();

  for (const denied of DENIED_ARG_PREFIXES) {
    if (normalised === denied.toLowerCase() || normalised.startsWith(denied.toLowerCase())) {
      return `"${denied}" can load code or change the module graph`;
    }
  }

  if (normalised.startsWith('-d')) {
    const property = token.slice(2).split('=')[0];
    for (const denied of DENIED_PROPERTIES) {
      if (property.toLowerCase().startsWith(denied.toLowerCase())) {
        return `-D${denied} can inject code or replace logging config`;
      }
    }
  }

  if (normalised.startsWith('-xx:')) {
    const key = token.slice(4).replace(/^\+|-/, '').split('=')[0];
    for (const denied of DENIED_XX_KEYS) {
      if (key.toLowerCase() === denied.toLowerCase()) {
        return `-XX:${denied} can execute commands or write outside the game directory`;
      }
    }
  }

  if (normalised.startsWith('-xlog') && token.toLowerCase().includes('file=')) {
    return '-Xlog file output is restricted';
  }

  return null;
}

/** Hard gate used before spawn: blocked flags abort the launch with a clear cause. */
export function assertJvmArguments(raw: string | undefined): string[] {
  const { accepted, rejected } = sanitizeJvmArguments(raw);
  if (rejected.length > 0) {
    const detail = rejected.map((item) => `${item.token} (${item.reason})`).join('; ');
    throw new Error(`Blocked JVM arguments: ${detail}`);
  }
  return accepted;
}

// ==================== helpers ====================

function joinEnv(variable: string, ...segments: string[]): string | null {
  const base = process.env[variable];
  if (!base) return null;
  return path.join(base, ...segments);
}

function osHome(): string {
  return os.homedir();
}

function unique(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.filter(isDefined).map((value) => path.resolve(value))));
}

function isDefined(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}
