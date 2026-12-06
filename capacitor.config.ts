import type { CapacitorConfig } from '@capacitor/cli';

// Wraps the built web app (dist/) as the Popp Chains phone app.
const config: CapacitorConfig = {
  appId: 'com.poppchains.camera',
  appName: 'Popp Chains',
  webDir: 'dist',
  android: { allowMixedContent: false },
  ios: { contentInset: 'never' }
};

export default config;
