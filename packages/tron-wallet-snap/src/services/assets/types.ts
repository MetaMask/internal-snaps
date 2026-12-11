import { CaipAssetTypeStruct } from '@metamask/keyring-api';
import { pattern } from '@metamask/superstruct';
import { definePattern } from '@metamask/utils';

import type { Network } from '../../constants';

export type NativeCaipAssetType = `${Network}/slip44:195`;
export type StakedCaipAssetType = `${Network}/slip44:195-staked-for-${
  | 'energy'
  | 'bandwidth'}`;
export type ReadyForWithdrawalCaipAssetType =
  `${Network}/slip44:195-ready-for-withdrawal`;
export type StakingRewardsCaipAssetType =
  `${Network}/slip44:195-staking-rewards`;
export type InLockPeriodCaipAssetType = `${Network}/slip44:195-in-lock-period`;
export type ResourceCaipAssetType = `${Network}/slip44:${
  | 'energy'
  | 'bandwidth'}`;
export type TokenCaipAssetType = `${Network}/${'trc10' | 'trc20'}:${string}`;
export type NftCaipAssetType = `${Network}/trc721:${string}`;

/**
 * Native TRX balance metadata, matching the shape the Accounts API reports on
 * the TRX balance and that the AssetsController stores.
 *
 * Energy and bandwidth values are raw resource units. Staking values are in
 * sun, like the native balance amount. Sections are optional because the
 * controller may not have fetched them yet.
 */
export type TronNativeBalanceMetadata = {
  energy?: { available: string; limit: string };
  bandwidth?: { available: string; limit: string };
  staking?: {
    energy: string;
    bandwidth: string;
    rewards: string;
    inLockPeriod: string;
    readyForWithdrawal: string;
  };
};

/**
 * Validates a TRON native CAIP-19 ID (e.g., "tron:728126428/slip44:195")
 */
export const NativeCaipAssetTypeStruct = definePattern<NativeCaipAssetType>(
  'NativeCaipAssetType',
  /^tron:(728126428|3448148188|2494104990)\/slip44:195$/u,
);

/**
 * Validates a TRON staked CAIP-19 ID (e.g., "tron:728126428/slip44:195-staked-for-energy")
 */
export const StakedCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:195-staked-for-(energy|bandwidth)$/u,
);

/**
 * Validates a TRON ready-for-withdrawal CAIP-19 ID (e.g., "tron:728126428/slip44:195-ready-for-withdrawal")
 */
export const ReadyForWithdrawalCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:195-ready-for-withdrawal$/u,
);

/**
 * Validates a TRON staking-rewards CAIP-19 ID (e.g., "tron:728126428/slip44:195-staking-rewards")
 */
export const StakingRewardsCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:195-staking-rewards$/u,
);

/**
 * Validates a TRON in-lock-period CAIP-19 ID (e.g., "tron:728126428/slip44:195-in-lock-period")
 */
export const InLockPeriodCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:195-in-lock-period$/u,
);

/**
 * Validates a TRON native CAIP-19 ID for resources (e.g., "tron:728126428/energy" or "tron:728126428/bandwidth")
 */
export const ResourceCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:(energy|bandwidth)$/u,
);

/**
 * Validates a TRON maximum resource CAIP-19 ID (e.g., "tron:728126428/slip44:maximum-energy")
 */
export const MaximumResourceCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/slip44:maximum-(energy|bandwidth)$/u,
);

/**
 * Validates a TRON token CAIP-19 ID (e.g., "tron:728126428/trc10:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t")
 */
export const TokenCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/(trc10|trc20):[a-zA-Z0-9]+$/u,
);

/**
 * Validates a TRON NFT CAIP-19 ID (e.g., "tron:728126428/trc721:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
 */
export const NftCaipAssetTypeStruct = pattern(
  CaipAssetTypeStruct,
  /^tron:(728126428|3448148188|2494104990)\/trc721:[a-zA-Z0-9]+$/u,
);
