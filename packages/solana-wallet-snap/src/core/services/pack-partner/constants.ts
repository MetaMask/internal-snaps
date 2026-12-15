import { InvalidParamsError } from '@metamask/snaps-sdk';
import { address } from '@solana/kit';
import type { Address } from '@solana/kit';

import { Network } from '../../constants/solana';

/** Maximum user-paid network fee, including priority fees: 0.0001 SOL. */
export const PACK_PARTNER_MAX_FEE = 100_000n;

type PackPartnerNetworkConfig = Readonly<{
  signers: readonly Address[];
  memoPrograms: readonly Address[];
  usdcMint: Address;
  buyback: Readonly<{
    core?: Readonly<{ collection: Address }>;
    pnft?: Readonly<{ collection: Address; ruleSet: Address }>;
    nft?: Readonly<{ collection: Address }>;
    'cnft-core'?: Readonly<{ collection: Address }>;
  }>;
}>;

/**
 * Reviewed network policies only. Never inherit another cluster's trust anchors.
 * Signers and memo programs rotate independently: retain both reviewed addresses
 * during a migration. Each transaction must use exactly one trusted signer.
 * Pack Partner's standard names are used unchanged in config, request types
 * and nft-standards/ filenames. Each profile pins its collection.
 * An absent profile is disabled; validators never inherit another network's policy.
 */
export const PACK_PARTNER_NETWORK_CONFIGS: Readonly<
  Partial<Record<Network, PackPartnerNetworkConfig>>
> = Object.freeze({
  [Network.Mainnet]: Object.freeze({
    signers: Object.freeze([
      address('GachaNgyXTU3zFogQ8Z5jR2BLXs8215X2AtEH18VxJq3'),
    ]),
    memoPrograms: Object.freeze([
      address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    ]),
    usdcMint: address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'),
    buyback: Object.freeze({
      core: Object.freeze({
        collection: address('CCryptUfeFSZ3Fgc9FLeKrhLVAP67FSqi1GuVoj9CRac'),
      }),
      pnft: Object.freeze({
        // https://www.metaplex.com/docs/smart-contracts/token-auth-rules/mplx-rule-sets
        ruleSet: address('eBJLFYPxJmMGKuFwpDWkzxZeUrad92kZRC5BJLpzyT9'),
        collection: address('CCryptWBYktukHDQ2vHGtVcmtjXxYzvw8XNVY64YN2Yf'),
      }),
      nft: Object.freeze({
        collection: address('CCryptWBYktukHDQ2vHGtVcmtjXxYzvw8XNVY64YN2Yf'),
      }),
      'cnft-core': Object.freeze({
        collection: address('CCryptUfeFSZ3Fgc9FLeKrhLVAP67FSqi1GuVoj9CRac'),
      }),
    }),
  }),
  [Network.Devnet]: Object.freeze({
    signers: Object.freeze([
      address('A4ahkivAG4NoZAE8Sy4qv8nn2DU9yoXRQcttuCeGtTJv'),
    ]),
    memoPrograms: Object.freeze([
      address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    ]),
    usdcMint: address('Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr'),
    buyback: Object.freeze({
      'cnft-core': Object.freeze({
        collection: address('CCryptUfeFSZ3Fgc9FLeKrhLVAP67FSqi1GuVoj9CRac'),
      }),
    }),
  }),
});

/**
 * Trusted authorities selected inside the Snap, never supplied by Mobile.
 *
 * @param scope - Explicitly requested Solana network.
 * @returns The pinned payment authorities, memo programs, mint and buyback policy.
 */
export function getPackPartnerNetworkConfig(
  scope: Network,
): PackPartnerNetworkConfig {
  const config = Object.hasOwn(PACK_PARTNER_NETWORK_CONFIGS, scope)
    ? PACK_PARTNER_NETWORK_CONFIGS[scope]
    : undefined;
  if (!config) {
    throw new InvalidParamsError(
      `No Pack Partner configuration for network: ${String(scope)}`,
    ) as Error;
  }
  return config;
}
