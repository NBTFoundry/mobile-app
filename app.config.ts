// SPDX-License-Identifier: MPL-2.0
import type { ExpoConfig } from 'expo/config';
import { runtimeVersion } from './plugins/runtimeVersion';

const PROJECT = 'c0c9d77a-d148-42f4-a01d-a84b3fee17c8';

const config: ExpoConfig = {
  name: 'NBT Manager',
  slug: 'manager',
  owner: 'nbtfoundry',
  version: '0.13.0',
  // Links from other apps: nbtmanager://pair?wifi=… (README, "Pairing from another app").
  scheme: 'nbtmanager',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  platforms: ['android', 'ios'],
  icon: './assets/icon.png',
  android: {
    package: 'org.nbtfoundry.manager',
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/adaptive-icon-monochrome.png',
      backgroundColor: '#1d5fa8',
    },
    versionCode: Number(process.env.NBT_VERSION_CODE || 41),
    permissions: ['INTERNET', 'ACCESS_NETWORK_STATE', 'CHANGE_NETWORK_STATE',
      'ACCESS_WIFI_STATE', 'CHANGE_WIFI_STATE', 'CAMERA'],
    blockedPermissions: ['android.permission.RECORD_AUDIO',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE',
      // From the template and SecureStore; nothing here uses them (no authenticated SecureStore).
      'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.VIBRATE',
      'android.permission.USE_BIOMETRIC', 'android.permission.USE_FINGERPRINT'],
  },
  // Builds (docs/ios.md), with device-key, car-link, and car-install native Swift/Rust modules.
  ios: {
    bundleIdentifier: 'org.nbtfoundry.manager',
    buildNumber: process.env.NBT_IOS_BUILD_NUMBER || '1',
    ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    supportsTablet: false,
    // Dark and tinted home screens (iOS 18 and later): scripts/ios_icons.py draws them.
    icon: { light: './assets/icon.png', dark: './assets/icon-dark.png', tinted: './assets/icon-tinted.png' },
    runtimeVersion: runtimeVersion(__dirname, 'ios'),
    // Mixed localizations: iOS shows the permission texts of `locales` in the phone's language.
    // Installer UI is hidden on iOS pending approval; the russh/rustls core remains bundled.
    infoPlist: { NSLocalNetworkUsageDescription: 'Reach your car over Wi-Fi or an Ethernet adapter.',
      CFBundleAllowMixedLocalizations: true, ITSAppUsesNonExemptEncryption: false },
    // Joining the car's Wi-Fi and finding its gateway by UDP broadcast (installer Enable SSH).
    entitlements: {
      'com.apple.developer.networking.HotspotConfiguration': true,
      'com.apple.developer.networking.multicast': true,
    },
  },
  // iOS permission texts (Info.plist), worded as src/i18n's pair.cameraWhy and common.joining.
  locales: {
    fr: { ios: { NSCameraUsageDescription: 'Permet de scanner le code Wi-Fi affiché par la voiture.',
      NSLocalNetworkUsageDescription: 'Permet de communiquer avec la voiture par Wi-Fi ou adaptateur Ethernet.' } },
    de: { ios: { NSCameraUsageDescription: 'Zum Scannen des WLAN-Codes im Fahrzeug.',
      NSLocalNetworkUsageDescription: 'Für die Verbindung mit dem Fahrzeug über WLAN oder einen Ethernet-Adapter.' } },
    it: { ios: { NSCameraUsageDescription: 'Scansiona il codice Wi-Fi dell’auto.',
      NSLocalNetworkUsageDescription: 'Comunicare con l’auto tramite Wi-Fi o adattatore Ethernet.' } },
    es: { ios: { NSCameraUsageDescription: 'Escanea el código Wi-Fi del coche.',
      NSLocalNetworkUsageDescription: 'Comunicarse con el coche mediante Wi-Fi o un adaptador Ethernet.' } },
    cs: { ios: { NSCameraUsageDescription: 'Slouží k načtení kódu Wi-Fi z obrazovky auta.',
      NSLocalNetworkUsageDescription: 'Slouží ke komunikaci s autem přes Wi-Fi nebo ethernetový adaptér.' } },
    pl: { ios: { NSCameraUsageDescription: 'Służy do zeskanowania kodu Wi-Fi z ekranu samochodu.',
      NSLocalNetworkUsageDescription: 'Służy do łączenia się z samochodem przez Wi-Fi lub adapter Ethernet.' } },
    pt: { ios: { NSCameraUsageDescription: 'Para ler o código Wi-Fi no ecrã do carro.',
      NSLocalNetworkUsageDescription: 'Para comunicar com o carro por Wi-Fi ou adaptador Ethernet.' } },
    ru: { ios: { NSCameraUsageDescription: 'Нужна, чтобы отсканировать код Wi-Fi на экране автомобиля.',
      NSLocalNetworkUsageDescription: 'Нужно для связи с автомобилем по Wi-Fi или через адаптер Ethernet.' } },
    ko: { ios: { NSCameraUsageDescription: '차량 화면의 Wi-Fi 코드를 스캔하는 데 사용합니다.',
      NSLocalNetworkUsageDescription: 'Wi-Fi 또는 이더넷 어댑터로 차량과 통신하는 데 사용합니다.' } },
    'zh-Hant': { ios: { NSCameraUsageDescription: '用於掃描車機螢幕上的 Wi-Fi 條碼。',
      NSLocalNetworkUsageDescription: '用於透過 Wi-Fi 或乙太網路轉接器與車機連線。' } },
    'zh-Hans': { ios: { NSCameraUsageDescription: '扫描车机屏幕上的 Wi-Fi 二维码。',
      NSLocalNetworkUsageDescription: '通过 Wi-Fi 或以太网适配器与车机通信。' } },
    ja: { ios: { NSCameraUsageDescription: '車両の画面の Wi-Fi コードを読み取るために使います。',
      NSLocalNetworkUsageDescription: 'Wi-Fi またはイーサネットアダプターを通じて車両と通信します。' } },
  },
  // The Expo project (expo.dev/accounts/nbtfoundry/projects/manager) used by EAS Update,
  // Expo Observe, and Expo Insights.
  extra: { eas: { projectId: PROJECT } },
  // Updates between store builds (docs/updates.md): for the native side this commit builds, and
  // never checked on their own (the user asks, src/store/appUpdate.ts). Kit builds
  // (scripts/build-release.sh) turn them off: a test build runs the code it was built from.
  runtimeVersion: runtimeVersion(__dirname),
  updates: {
    url: `https://u.expo.dev/${PROJECT}`,
    enabled: process.env.NBT_UPDATES !== '0',
    checkAutomatically: 'NEVER',
    fallbackToCacheTimeout: 0,
    ...(process.env.NBT_UPDATES !== '0'
      ? { requestHeaders: { 'expo-channel-name': process.env.NBT_UPDATES_CHANNEL || 'production' } }
      : {}),
  },
  plugins: [
    ['expo-splash-screen', {
      image: './assets/splash-light.png', imageWidth: 160, backgroundColor: '#f6f7fa',
      dark: { image: './assets/splash-dark.png', backgroundColor: '#111318' },
    }],
    ['expo-camera', { cameraPermission: 'Scan the Wi-Fi code on your car.', recordAudioAndroid: false,
      microphonePermission: false }],
    // No Face ID text on iOS: nothing reads SecureStore with authentication.
    ['expo-secure-store', { faceIDPermission: false }],
    // Target 36, not 37: Android 17 puts local addresses behind ACCESS_LOCAL_NETWORK.
    // Expo SDK 58's modules require compiling against 37, which changes no runtime behaviour.
    ['expo-build-properties', { android: { minSdkVersion: 29, compileSdkVersion: 37,
      targetSdkVersion: 36, buildArchs: ['arm64-v8a'] } }],
    // Diagnostics (src/store/diagnostics.ts): on, until the user turns them off in More › Settings.
    ['expo-observe', { consent: 'granted' }],
    './plugins/withCarApp',
  ],
};
export default config;
