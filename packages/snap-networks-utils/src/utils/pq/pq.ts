import { hkdfSha256 } from "@metamask/cryptography/hkdf";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";

/**
 * Experimental post-quantum module for the WPN-2717 spike. Not production code.
 *
 * Seed derivation is spike-local: HKDF-SHA256 (via @metamask/cryptography,
 * WebCrypto-backed) over snap entropy with a per-scheme info tag, modeled on
 * the Solana PQ key registry spec style. It is
 * NOT ERC-8499 (which covers SLH-DSA seeds derived from a BIP-39 mnemonic) and
 * NOT the final Solana registry derivation; conformance to either is a
 * separate experiment.
 */

/** ML-DSA-44 (FIPS 204) seed length in bytes. */
export const ML_DSA_44_SEED_LENGTH = 32;

/** SLH-DSA-SHA2-128s (FIPS 205) seed length in bytes (3n). */
export const SLH_DSA_SHA2_128S_SEED_LENGTH = 48;

const HKDF_SALT = new TextEncoder().encode("WPN-2717 PQ spike");

/**
 * Derives a scheme seed from input entropy using HKDF-SHA256 with the given
 * per-scheme info tag.
 *
 * @param entropy - Input entropy bytes (at least 32 bytes; enforced by
 * @metamask/cryptography).
 * @param infoTag - Per-scheme HKDF info tag, e.g. `'ml-dsa-44'`.
 * @param length - Seed length in bytes required by the scheme.
 * @returns The derived seed.
 */
export async function derivePqSeed(
  entropy: Uint8Array,
  infoTag: string,
  length: number,
): Promise<Uint8Array> {
  return hkdfSha256(
    entropy,
    HKDF_SALT,
    new TextEncoder().encode(infoTag),
    length,
  );
}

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
    await derivePqSeed(entropy, "ml-dsa-44", ML_DSA_44_SEED_LENGTH),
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
      "slh-dsa-sha2-128s",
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

// Falcon-512 is deferred to the crypto layer because it needs expanded-key storage.
