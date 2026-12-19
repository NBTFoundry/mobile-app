// SPDX-License-Identifier: MPL-2.0
import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';
import App from './src/App';

// Captures (scripts/capture_screens.py) show no development warning over the screens.
if (__DEV__ && process.env.EXPO_PUBLIC_NBT_CAPTURE === '1') LogBox.ignoreAllLogs();

registerRootComponent(App);
