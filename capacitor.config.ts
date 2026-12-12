import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.troly.liquid3d',
  appName: 'Trợ Lý Liquid 3D',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
