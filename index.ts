// SPDX-License-Identifier: MPL-2.0
import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';
import App from './src/App';
import { capture } from './src/capture';

// Captures (scripts/capture_screens.py) show no development warning over the screens.
if (capture) LogBox.ignoreAllLogs();

registerRootComponent(App);
