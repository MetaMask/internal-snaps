/* eslint-disable import-x/no-nodejs-modules, no-restricted-globals -- Snap configuration executes in Node.js. */
import type { SnapConfig } from '@metamask/snaps-cli';
import { resolve } from 'path';

const config: SnapConfig = {
  input: resolve(__dirname, 'src/index.ts'),
  typescript: {
    enabled: true,
  },
  server: {
    port: 8080,
  },
  polyfills: false,
  preinstalled: {
    removable: false,
    hidden: true,
    hideSnapBranding: true,
  },
};

export default config;
/* eslint-enable import-x/no-nodejs-modules, no-restricted-globals */
