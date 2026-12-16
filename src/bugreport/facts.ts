// SPDX-License-Identifier: MPL-2.0
/** What a bug report says of this phone: the app's version, the system's, the model. */
import { Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { currentLanguage } from '../i18n';
import type { PhoneFacts } from './compose';

export function phoneFacts(): PhoneFacts {
  const appVersion = CarLink.appVersion().name;
  const language = currentLanguage();
  if (Platform.OS === 'ios') {
    return { appVersion, platform: 'ios', system: String(Platform.Version), device: Platform.isPad ? 'iPad' : 'iPhone', language };
  }
  const made = Platform.constants as { Release?: unknown; Manufacturer?: unknown; Model?: unknown };
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return { appVersion, platform: 'android', system: text(made.Release),
    device: `${text(made.Manufacturer)} ${text(made.Model)}`.trim(), language };
}
