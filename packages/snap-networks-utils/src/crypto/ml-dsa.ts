import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

import { derivePqSeed } from './hkdf';

/**
 * Experimental ML-DSA-44 (FIPS 204) wrappers for the WPN-2717 spike. Not
 * production code.
 *
 * Falcon-512 is deferred to the crypto layer because it needs expanded-key
 * storage.
 */

/** ML-DSA-44 seed length in bytes. */
export const ML_DSA_44_SEED_LENGTH = 32;

/**
 * Derives an ML-DSA-44 keypair deterministically from entropy.
 *
 * @param entropy - Input entropy bytes.
 * @returns The keypair.
 */
export async function deriveMlDsa44Keys(entropy: Uint8Array): Promise<{
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}> {
  return ml_dsa44.keygen(
    await derivePqSeed(entropy, 'ml-dsa-44', ML_DSA_44_SEED_LENGTH),
  );
}

/**
 * Signs a message with ML-DSA-44 deterministically (same secret key and
 * message always produce the same signature bytes).
 *
 * @param message - Message bytes to sign.
 * @param secretKey - Secret key bytes.
 * @returns The signature.
 */
export function signMlDsa44(
  message: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  return ml_dsa44.sign(message, secretKey, { extraEntropy: false });
}

/**
 * Verifies an ML-DSA-44 signature.
 *
 * @param signature - Signature bytes.
 * @param message - Signed message bytes.
 * @param publicKey - Public key bytes.
 * @returns Whether the signature is valid.
 */
export function verifyMlDsa44(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  return ml_dsa44.verify(signature, message, publicKey);
}
