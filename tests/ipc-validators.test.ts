import { describe, expect, it } from 'vitest';

import {
  launchConfigSchema,
  loaderTypeSchema,
  modpackFileSchema,
  settingsSchema,
  versionIdSchema,
} from '../src/main/ipc-validators';

const validLaunchConfig = {
  version: '1.20.1',
  loader: 'fabric',
  loaderVersion: '0.15.11',
  profile: {
    id: 'player-uuid',
    name: 'Player',
    accessToken: 'token',
    expiresAt: 1_900_000_000_000,
  },
  settings: {
    minMemory: 2048,
    maxMemory: 4096,
    resolution: { width: 854, height: 480 },
    fullscreen: false,
    jvmArguments: '-XX:+UseG1GC',
    gameDirectory: '/home/player/.minecraft',
    closeOnLaunch: false,
    showSnapshots: false,
    language: 'en',
    theme: 'dark',
    accentColor: '#3B82F6',
    autoUpdate: true,
    checkLoaderUpdates: true,
    loaderCheckInterval: 60,
  },
};

describe('versionIdSchema', () => {
  it.each(['1.20.1', '1.20.1-forge-47.2.0', 'fabric-loader-0.15.11-1.20.1', '23w45a', '1.20.1+mods'])(
    'accepts %s',
    (value) => {
      expect(versionIdSchema.safeParse(value).success).toBe(true);
    }
  );

  it.each(['', '.', '..', '../1.20.1', 'a/b', 'a\\b', '1.20.1 ', '1.20.1;rm -rf /', 'a'.repeat(201)])(
    'rejects %j',
    (value) => {
      expect(versionIdSchema.safeParse(value).success).toBe(false);
    }
  );
});

describe('loaderTypeSchema', () => {
  it('accepts known loaders only', () => {
    expect(loaderTypeSchema.safeParse('vanilla').success).toBe(true);
    expect(loaderTypeSchema.safeParse('neoforge').success).toBe(true);
    expect(loaderTypeSchema.safeParse('quilt').success).toBe(false);
    expect(loaderTypeSchema.safeParse('').success).toBe(false);
  });
});

describe('settingsSchema', () => {
  it('accepts partial settings and validates individual fields', () => {
    expect(settingsSchema.safeParse({}).success).toBe(true);
    expect(settingsSchema.safeParse({ accentColor: '#ff00aa' }).success).toBe(true);
    expect(settingsSchema.safeParse({ accentColor: 'red' }).success).toBe(false);
    expect(settingsSchema.safeParse({ maxMemory: 65537 }).success).toBe(false);
    expect(settingsSchema.safeParse({ minMemory: 1 }).success).toBe(false);
    expect(settingsSchema.safeParse({ jvmArguments: 'x'.repeat(2001) }).success).toBe(false);
  });
});

describe('modpackFileSchema', () => {
  const file = {
    id: '123',
    modpackId: '456',
    name: 'Example',
    versionNumber: '1.0.0',
    gameVersions: ['1.20.1'],
    loaders: ['fabric'],
    downloadUrl: 'https://cdn.example.com/file.zip',
    fileName: 'example.zip',
    fileSize: 1024,
    releaseType: 'release',
    datePublished: '2026-01-01T00:00:00Z',
  };

  it('accepts a well-formed modpack file', () => {
    expect(modpackFileSchema.safeParse(file).success).toBe(true);
  });

  it.each(['../evil.zip', 'dir/file.zip', 'dir\\file.zip', '..', '.', '', 'bad\u0000.zip'])(
    'rejects unsafe fileName %j',
    (fileName) => {
      expect(modpackFileSchema.safeParse({ ...file, fileName }).success).toBe(false);
    }
  );

  it('rejects oversized or malformed hashes', () => {
    expect(modpackFileSchema.safeParse({ ...file, hashes: { sha1: 'a'.repeat(129) } }).success).toBe(false);
  });
});

describe('launchConfigSchema', () => {
  it('accepts a valid launch config', () => {
    expect(launchConfigSchema.safeParse(validLaunchConfig).success).toBe(true);
  });

  it('rejects path traversal and unknown loaders', () => {
    expect(launchConfigSchema.safeParse({ ...validLaunchConfig, version: '../../etc' }).success).toBe(false);
    expect(launchConfigSchema.safeParse({ ...validLaunchConfig, loader: 'quilt' }).success).toBe(false);
  });

  it('rejects missing tokens and out-of-range memory', () => {
    const withoutToken = {
      ...validLaunchConfig,
      profile: { ...validLaunchConfig.profile, accessToken: '' },
    };
    expect(launchConfigSchema.safeParse(withoutToken).success).toBe(false);

    const tooMuchMemory = {
      ...validLaunchConfig,
      settings: { ...validLaunchConfig.settings, maxMemory: 1_000_000 },
    };
    expect(launchConfigSchema.safeParse(tooMuchMemory).success).toBe(false);
  });
});
