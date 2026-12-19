import { hkdfSha256 } from '@metamask/cryptography/hkdf';

import { ML_DSA_44_SEED_LENGTH } from './ml-dsa';
import { SLH_DSA_SHA2_128S_SEED_LENGTH } from './slh-dsa';

/**
 * Post-quantum seed derivation from wallet entropy.
 *
 * The derivation is MetaMask-defined and versioned: HKDF-SHA256 with a fixed
 * domain-separation salt and the scheme id as info, so each scheme gets an
 * independent seed from the same entropy. It follows the same labeled-salt
 * pattern as other key-derivation standards (e.g. the "HBKD/v1" salt in
 * ERC-8499).
 *
 * It is not ERC-8499 (which derives SLH-DSA seeds from a BIP-39 mnemonic) and
 * not the Solana PQ key registry derivation; conformance to those is tracked
 * as separate work. If an external standard for deriving these seeds from a
 * wallet secret is finalized, this module is the seam to swap.
 *
 * Changing {@link PQ_SEED_DERIVATION_SALT} (i.e. bumping its version) changes
 * every derived key: it is a deliberate, migration-requiring decision, never
 * a side effect of a refactor.
 */

/** Schemes supported by this module. Also used as the HKDF info field. */
export type PqScheme = 'ml-dsa-44' | 'slh-dsa-sha2-128s';

/**
 * Domain-separation salt for PQ seed derivation. Versioned: bump `v1` only
 * with an explicit migration plan, since it changes all derived keys.
 */
export const PQ_SEED_DERIVATION_SALT = 'metamask/pq-seed/v1';

const SEED_LENGTHS: Record<PqScheme, number> = {
  'ml-dsa-44': ML_DSA_44_SEED_LENGTH,
  'slh-dsa-sha2-128s': SLH_DSA_SHA2_128S_SEED_LENGTH,
};

/**
 * Derives a per-scheme seed from wallet entropy using HKDF-SHA256.
 *
 * The same entropy and scheme always derive the same seed; different schemes
 * derive independent seeds.
 *
 * @param entropy - Input entropy (at least 32 bytes; enforced by
 * `@metamask/cryptography`).
 * @param scheme - The scheme the seed is for. Selects the seed length.
 * @returns The derived seed, sized for the scheme.
 */
export async function deriveSeed(
  entropy: Uint8Array,
  scheme: PqScheme,
): Promise<Uint8Array> {
  return hkdfSha256(
    entropy,
    new TextEncoder().encode(PQ_SEED_DERIVATION_SALT),
    new TextEncoder().encode(scheme),
    SEED_LENGTHS[scheme],
  );
}
