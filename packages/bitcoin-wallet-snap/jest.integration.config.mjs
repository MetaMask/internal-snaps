// @ts-check
/**
 * @type {import('ts-jest').JestConfigWithTsJest}
 */
const config = {
  preset: '@metamask/snaps-jest',
  transform: {
    '^.+\\.(t|j)sx?$': 'ts-jest',
  },
  // `@metamask/snaps-sdk` v13 depends on ESM-only packages (e.g.
  // `@metamask/utils` v12), which Jest must transform to run.
  transformIgnorePatterns: ['/node_modules/(?!@metamask/)'],
  testMatch: ['**/integration-test/**/*.test.ts'],
};

export default config;
