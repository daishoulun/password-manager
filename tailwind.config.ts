import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './popup.html',
    './options.html',
    './src/**/*.{ts,tsx}',
  ],
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      colors: {
        vault: {
          primary: '#1565c0',
          accent: '#2e7d32',
          danger: '#c62828',
          surface: '#ffffff',
        },
      },
    },
  },
  plugins: [],
};

export default config;
