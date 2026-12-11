import { hkdfSha256 } from '@metamask/cryptography/hkdf';

/**
 * Experimental post-quantum seed derivation for the WPN-2717 spike. Not
 * production code.
 *
 * The derivation is spike-local: HKDF-SHA256 (via @metamask/cryptography,
 * WebCrypto-backed) over snap entropy with a per-scheme info tag, modeled on
 * the Solana PQ key registry spec style. It is NOT ERC-8499 (which covers
 * SLH-DSA seeds derived from a BIP-39 mnemonic) and NOT the final Solana
 * registry derivation; conformance to either is a separate experiment.
 */

const HKDF_SALT = new TextEncoder().encode('WPN-2717 PQ spike');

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
