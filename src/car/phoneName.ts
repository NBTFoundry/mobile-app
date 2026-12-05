// SPDX-License-Identifier: MPL-2.0
/** Platform display name supplied to the common pairing proposal. */
import { Platform } from 'react-native';
import { cleanPhoneName } from '../protocol/signing';
export const phoneName = () => cleanPhoneName(String((Platform.constants as { Model?: string }).Model ?? 'Phone'));
