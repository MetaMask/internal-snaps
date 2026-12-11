/**
 * Shared types for the post-quantum crypto module.
 */

/**
 * A post-quantum key pair, per FIPS 204 / FIPS 205 secret-key and public-key
 * terminology.
 */
export type PqKeyPair = {
  publicKey: Uint8Array<ArrayBuffer>;
  secretKey: Uint8Array<ArrayBuffer>;
};
