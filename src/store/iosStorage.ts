// SPDX-License-Identifier: MPL-2.0
/** iOS storage hygiene: exclude app Documents from backups and clear leftover Keychain items
 * on a fresh install, while tightening accessibility on upgrades from earlier iOS builds. */
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { DeviceKey } from '../../modules/device-key';
import { clearAllCars, tightenCarStorage } from './cars';
import { clearHomeAssistant } from './homeAssistant';

const markerFile = () => new File(Paths.document, 'install.marker');

function hasPriorInstall(): boolean {
  return [
    new File(Paths.document, 'preferences.json'),
    new File(Paths.document, 'catalog.json'),
    new File(new Directory(Paths.document, 'library'), 'index.json'),
    new File(new Directory(Paths.document, 'crash-outbox'), 'state.json'),
    new File(Paths.document, 'crash-upload-budget.json'),
  ].some(file => file.exists);
}

function excludeFromBackup(uri: string): void {
  try {
    CarLink.excludeFromBackup?.(uri);
  } catch {
    // Best-effort: older native builds may lack the helper until the next TestFlight binary.
  }
}

function documentsUri(): string {
  const doc = Paths.document as Directory | string;
  return typeof doc === 'string' ? doc : doc.uri;
}

/** Runs once at startup before loading cars: excludes Documents from backups, preserves and
 * tightens existing pairings on upgrade, and clears leftover Keychain items on fresh install. */
export async function prepareIosStorage(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  excludeFromBackup(documentsUri());
  const libraryDir = new Directory(Paths.document, 'library');
  if (libraryDir.exists) excludeFromBackup(libraryDir.uri);
  try {
    const marker = markerFile();
    if (marker.exists) {
      excludeFromBackup(marker.uri);
      return;
    }
    if (hasPriorInstall()) {
      await tightenCarStorage();
    } else {
      const ids = await clearAllCars();
      await clearHomeAssistant().catch(() => undefined);
      for (const id of ids) {
        await DeviceKey.remove(`car-${id}`).catch(() => undefined);
      }
      if (DeviceKey.removeAll) {
        await DeviceKey.removeAll().catch(() => undefined);
      }
    }
    await marker.write('1');
    excludeFromBackup(marker.uri);
  } catch {
    // Never block app startup on a storage-hygiene failure.
  }
}
