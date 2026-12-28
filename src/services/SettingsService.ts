import Store from 'electron-store';
import log from 'electron-log';

import { getLauncherDirectory, DEFAULT_SETTINGS } from '../shared/constants';
import { assertJvmArguments, validateDirectory, validateJavaExecutable } from './PathPolicy';
import type { LauncherSettings } from '../shared/types';

export class SettingsService {
  private store: Store<LauncherSettings>;

  constructor() {
    this.store = new Store<LauncherSettings>({
      name: 'settings',
      cwd: getLauncherDirectory(),
      defaults: DEFAULT_SETTINGS,
    });
  }

  async getSettings(): Promise<LauncherSettings> {
    return {
      minMemory: this.store.get('minMemory'),
      maxMemory: this.store.get('maxMemory'),
      resolution: this.store.get('resolution'),
      fullscreen: this.store.get('fullscreen'),
      jvmArguments: this.store.get('jvmArguments'),
      gameDirectory: this.store.get('gameDirectory'),
      javaPath: this.store.get('javaPath'),
      closeOnLaunch: this.store.get('closeOnLaunch'),
      showSnapshots: this.store.get('showSnapshots'),
      language: this.store.get('language'),
      theme: this.store.get('theme'),
      accentColor: this.store.get('accentColor'),
      autoUpdate: this.store.get('autoUpdate'),
      checkLoaderUpdates: this.store.get('checkLoaderUpdates'),
      loaderCheckInterval: this.store.get('loaderCheckInterval'),
    };
  }

  async setSettings(settings: Partial<LauncherSettings>): Promise<void> {
    log.info('Updating settings:', settings);

    // These three feed spawn(), so they are rejected here instead of only warned
    // about: a compromised renderer must not be able to park a rogue binary or
    // an agent flag in the settings store for the next launch.
    if (settings.jvmArguments !== undefined) {
      assertJvmArguments(settings.jvmArguments);
    }

    if (settings.gameDirectory !== undefined) {
      const verdict = validateDirectory(settings.gameDirectory, 'Game directory');
      if (!verdict.ok) {
        throw new Error(`Cannot save game directory: ${verdict.reason}`);
      }
      settings.gameDirectory = verdict.resolved;
    }

    if (settings.javaPath !== undefined && settings.javaPath !== '') {
      const verdict = validateJavaExecutable(settings.javaPath);
      if (!verdict.ok) {
        throw new Error(`Cannot save Java path: ${verdict.reason}`);
      }
      settings.javaPath = verdict.resolved;
    }

    for (const [key, value] of Object.entries(settings)) {
      if (value !== undefined) {
        this.store.set(key as keyof LauncherSettings, value);
      }
    }
  }

  get<K extends keyof LauncherSettings>(key: K): LauncherSettings[K] {
    return this.store.get(key);
  }

  set<K extends keyof LauncherSettings>(key: K, value: LauncherSettings[K]): void {
    this.store.set(key, value);
  }

  reset(): void {
    this.store.clear();
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      this.store.set(key as keyof LauncherSettings, value);
    }
    log.info('Settings reset to defaults');
  }

  getGameDirectory(): string {
    return this.store.get('gameDirectory');
  }

  getJavaPath(): string | undefined {
    return this.store.get('javaPath');
  }

  getRamSettings(): { min: number; max: number } {
    return {
      min: this.store.get('minMemory'),
      max: this.store.get('maxMemory'),
    };
  }

  getJvmArgs(): string {
    return this.store.get('jvmArguments');
  }
}
