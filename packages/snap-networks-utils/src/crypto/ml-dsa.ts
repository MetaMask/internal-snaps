import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

import type { PqKeyPair } from './types';

// https://nvlpubs.nist.gov/nistpubs/fips/standard/fips.204-2024.pdf
const ML_DSA_44_SEED = 32;
const ML_DSA_44_PUBLIC_KEY = 1312;
const ML_DSA_44_SECRET_KEY = 2560;
const ML_DSA_44_SIGNATURE = 2420;

/** ML-DSA-44 (FIPS 204) seed length in bytes. */
export const ML_DSA_44_SEED_LENGTH = ML_DSA_44_SEED;

/** ML-DSA-44 (FIPS 204) public key length in bytes. */
export const ML_DSA_44_PUBLIC_KEY_LENGTH = ML_DSA_44_PUBLIC_KEY;

/** ML-DSA-44 (FIPS 204) secret key length in bytes. */
export const ML_DSA_44_SECRET_KEY_LENGTH = ML_DSA_44_SECRET_KEY;

/** ML-DSA-44 (FIPS 204) signature length in bytes. */
export const ML_DSA_44_SIGNATURE_LENGTH = ML_DSA_44_SIGNATURE;

/**
 * Generate an ML-DSA-44 key pair deterministically from a seed.
 *
 * @param seed - The 32-byte seed (e.g. from {@link deriveSeed}).
 * @returns The key pair.
 * @throws If the seed is not exactly 32 bytes.
 */
export function generateMlDsa44KeyPair(seed: Uint8Array): PqKeyPair {
  if (seed.length !== ML_DSA_44_SEED) {
    throw new Error(
      `Invalid seed length: Seed must be exactly ${ML_DSA_44_SEED} bytes for ML-DSA-44.`,
    );
  }

  return ml_dsa44.keygen(seed);
}

/**
 * Sign the given message with ML-DSA-44, deterministically: the same secret
 * key and message always produce the same signature bytes (noble's
 * `extraEntropy: false`, FIPS 204 deterministic signing).
 *
 * @param message - The message bytes to sign.
 * @param secretKey - The 2560-byte ML-DSA-44 secret key.
 * @returns The 2420-byte signature.
 * @throws If the secret key is not exactly 2560 bytes.
 */
export function signMlDsa44(
  message: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  if (secretKey.length !== ML_DSA_44_SECRET_KEY) {
    throw new Error(
      `Invalid secret key length: Secret key must be exactly ${ML_DSA_44_SECRET_KEY} bytes for ML-DSA-44.`,
    );
  }

  return ml_dsa44.sign(message, secretKey, { extraEntropy: false });
}

/**
 * Verify an ML-DSA-44 signature.
 *
 * @param signature - The 2420-byte signature.
 * @param message - The signed message bytes.
 * @param publicKey - The 1312-byte ML-DSA-44 public key.
 * @returns Whether the signature is valid.
 * @throws If the signature or public key lengths are wrong.
 */
export function verifyMlDsa44(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (signature.length !== ML_DSA_44_SIGNATURE) {
    throw new Error(
      `Invalid signature length: Signature must be exactly ${ML_DSA_44_SIGNATURE} bytes for ML-DSA-44.`,
    );
  }
  if (publicKey.length !== ML_DSA_44_PUBLIC_KEY) {
    throw new Error(
      `Invalid public key length: Public key must be exactly ${ML_DSA_44_PUBLIC_KEY} bytes for ML-DSA-44.`,
    );
  }

  return ml_dsa44.verify(signature, message, publicKey);
}
