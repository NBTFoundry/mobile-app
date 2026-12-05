// SPDX-License-Identifier: MPL-2.0
/** Icon reads follow an explicit inventory refresh; rendering never opens a car connection. */
import { File } from 'expo-file-system';
import { CarError, type CarSession } from '../protocol/session';
import type { CarApp } from '../protocol/replies';
import { carIconKey, iconFile, keepIcon, ICON_MAX } from '../store/appIcons';
const missing = new Set<string>();
export async function readAppIcons(carId: string, apps: CarApp[], session: CarSession): Promise<void> {
  for (const app of apps) {
    const key = carIconKey(carId, app.id, app.sequence);
    if (iconFile(key) || missing.has(key)) continue;
    try {
      const saved = await session.download('/v1/apps/icon', { kind: 'text', text: `${app.id}\t${app.sequence}\n` },
        `icon-${carId}-${app.id}`.slice(0, 64));
      const source = new File(saved.uri);
      if (saved.size >= 57 && saved.size <= ICON_MAX) keepIcon(key, await source.bytes());
      source.delete();
    } catch (error) {
      if (error instanceof CarError && error.status === 400) return; // Older manager.
      if (error instanceof CarError && error.status === 404) missing.add(key);
    }
  }
}
