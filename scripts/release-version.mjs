#!/usr/bin/env node
/**
 * Release version calculator for the EnderGate branch model.
 *
 *   stable  (main) -> minor + 1 (adds 0.1.0): 1.1.0 -> 1.2.0, 1.99.0 -> 1.100.0,
 *                    1.100.0 -> 2.0.0 (the 0.x.0 counter rolls over at 100)
 *   nightly (dev)  -> patch + 1 with a "-nightly" suffix, without limit:
 *                    1.1.0 -> 1.1.1-nightly -> 1.1.2-nightly -> ...
 *
 * Usage:
 *   node scripts/release-version.mjs --channel stable            # prints next version
 *   node scripts/release-version.mjs --channel nightly --write   # also updates package.json and lock
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_STABLE_MINOR = 100;

export function nextVersion(current, channel) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(String(current).trim());
  if (!match) {
    throw new Error(`Unsupported version format: ${current}`);
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  if (channel === 'nightly') {
    return `${major}.${minor}.${patch + 1}-nightly`;
  }

  if (channel === 'stable') {
    if (minor >= MAX_STABLE_MINOR) {
      return `${major + 1}.0.0`;
    }
    return `${major}.${minor + 1}.0`;
  }

  throw new Error(`Unknown release channel: ${channel}`);
}

function parseArgs(argv) {
  const args = { channel: null, write: false, root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write') {
      args.write = true;
    } else if (arg === '--channel') {
      args.channel = argv[++i];
    } else if (arg === '--root') {
      args.root = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!args.channel) {
    throw new Error('Missing --channel <stable|nightly>');
  }
  return args;
}

function writeVersion(root, version) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = version;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  const lockPath = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = version;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = version;
    }
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pkgPath = path.join(args.root, 'package.json');
  const current = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
  const next = nextVersion(current, args.channel);

  if (args.write) {
    writeVersion(args.root, next);
  }

  process.stdout.write(`${next}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
