import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

import { derivePqSeed } from './hkdf';

/**
 * Experimental SLH-DSA-SHA2-128s (FIPS 205) wrappers for the WPN-2717 spike.
 * Not production code.
 */

/** SLH-DSA-SHA2-128s seed length in bytes (3n). */
export const SLH_DSA_SHA2_128S_SEED_LENGTH = 48;

/**
 * Derives an SLH-DSA-SHA2-128s keypair deterministically from entropy.
 *
 * @param entropy - Input entropy bytes.
 * @returns The keypair.
 */
export async function deriveSlhDsaSha2_128sKeys(entropy: Uint8Array): Promise<{
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}> {
  return slh_dsa_sha2_128s.keygen(
    await derivePqSeed(
      entropy,
      'slh-dsa-sha2-128s',
      SLH_DSA_SHA2_128S_SEED_LENGTH,
    ),
  );
}

/**
 * Signs a message with SLH-DSA-SHA2-128s.
 *
 * @param message - Message bytes to sign.
 * @param secretKey - Secret key bytes.
 * @returns The signature.
 */
export function signSlhDsaSha2_128s(
  message: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  return slh_dsa_sha2_128s.sign(message, secretKey);
}

/**
 * Verifies an SLH-DSA-SHA2-128s signature.
 *
 * @param signature - Signature bytes.
 * @param message - Signed message bytes.
 * @param publicKey - Public key bytes.
 * @returns Whether the signature is valid.
 */
export function verifySlhDsaSha2_128s(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  return slh_dsa_sha2_128s.verify(signature, message, publicKey);
}
