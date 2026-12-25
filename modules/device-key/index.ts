// SPDX-License-Identifier: MPL-2.0
import { requireNativeModule } from 'expo-modules-core';

export type Protection = 'strongbox' | 'tee' | 'software';

type DeviceKeyNative = {
  create(alias: string): Promise<{ publicKey: string; protection: Protection }>;
  publicKey(alias: string): Promise<string | null>;
  sign(alias: string, text: string): Promise<string>;
  remove(alias: string): Promise<void>;
  /** Android, builds that know them: the car's reader key (car/haReader.ts), which signs while the
   * phone is locked, and only the request for HA Bridge's page. `create` and `remove` of the
   * car's key remove it. The new one's public key. */
  createReader?(alias: string): Promise<string>;
  signReader?(alias: string, text: string): Promise<string>;
  removeReader?(alias: string): Promise<void>;
  /** iOS only: deletes every car signing key created by this app (fresh-install cleanup). */
  removeAll?(): Promise<void>;
};

/** P-256 keys in the Android Keystore, one per car; alias `car-<16 hex>`. */
export const DeviceKey = requireNativeModule<DeviceKeyNative>('DeviceKey');
