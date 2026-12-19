import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

import type { PqKeyPair } from './types';

// https://nvlpubs.nist.gov/nistpubs/fips/standard/fips.205-2024.pdf
const SLH_DSA_SHA2_128S_SEED = 48;
const SLH_DSA_SHA2_128S_PUBLIC_KEY = 32;
const SLH_DSA_SHA2_128S_SECRET_KEY = 64;
const SLH_DSA_SHA2_128S_SIGNATURE = 7856;

/** SLH-DSA-SHA2-128s (FIPS 205) seed length in bytes (3n). */
export const SLH_DSA_SHA2_128S_SEED_LENGTH = SLH_DSA_SHA2_128S_SEED;

/** SLH-DSA-SHA2-128s (FIPS 205) public key length in bytes (n). */
export const SLH_DSA_SHA2_128S_PUBLIC_KEY_LENGTH = SLH_DSA_SHA2_128S_PUBLIC_KEY;

/** SLH-DSA-SHA2-128s (FIPS 205) secret key length in bytes (2n). */
export const SLH_DSA_SHA2_128S_SECRET_KEY_LENGTH =
  SLH_DSA_SHA2_128S_SECRET_KEY;

/** SLH-DSA-SHA2-128s (FIPS 205) signature length in bytes. */
export const SLH_DSA_SHA2_128S_SIGNATURE_LENGTH =
  SLH_DSA_SHA2_128S_SIGNATURE;

/**
 * Generate an SLH-DSA-SHA2-128s key pair deterministically from a seed.
 *
 * @param seed - The 48-byte seed (e.g. from {@link deriveSeed}).
 * @returns The key pair.
 * @throws If the seed is not exactly 48 bytes.
 */
export function generateSlhDsaSha2_128sKeyPair(seed: Uint8Array): PqKeyPair {
  if (seed.length !== SLH_DSA_SHA2_128S_SEED) {
    throw new Error(
      `Invalid seed length: Seed must be exactly ${SLH_DSA_SHA2_128S_SEED} bytes for SLH-DSA-SHA2-128s.`,
    );
  }

  return slh_dsa_sha2_128s.keygen(seed);
}

/**
 * Sign the given message with SLH-DSA-SHA2-128s.
 *
 * @param message - The message bytes to sign.
 * @param secretKey - The 64-byte SLH-DSA-SHA2-128s secret key.
 * @returns The 7856-byte signature.
 * @throws If the secret key is not exactly 64 bytes.
 */
export function signSlhDsaSha2_128s(
  message: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  if (secretKey.length !== SLH_DSA_SHA2_128S_SECRET_KEY) {
    throw new Error(
      `Invalid secret key length: Secret key must be exactly ${SLH_DSA_SHA2_128S_SECRET_KEY} bytes for SLH-DSA-SHA2-128s.`,
    );
  }

  return slh_dsa_sha2_128s.sign(message, secretKey);
}

/**
 * Verify an SLH-DSA-SHA2-128s signature.
 *
 * @param signature - The 7856-byte signature.
 * @param message - The signed message bytes.
 * @param publicKey - The 32-byte SLH-DSA-SHA2-128s public key.
 * @returns Whether the signature is valid.
 * @throws If the signature or public key lengths are wrong.
 */
export function verifySlhDsaSha2_128s(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (signature.length !== SLH_DSA_SHA2_128S_SIGNATURE) {
    throw new Error(
      `Invalid signature length: Signature must be exactly ${SLH_DSA_SHA2_128S_SIGNATURE} bytes for SLH-DSA-SHA2-128s.`,
    );
  }
  if (publicKey.length !== SLH_DSA_SHA2_128S_PUBLIC_KEY) {
    throw new Error(
      `Invalid public key length: Public key must be exactly ${SLH_DSA_SHA2_128S_PUBLIC_KEY} bytes for SLH-DSA-SHA2-128s.`,
    );
  }

  return slh_dsa_sha2_128s.verify(signature, message, publicKey);
}
