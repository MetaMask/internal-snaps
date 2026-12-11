import type { CaipAssetType } from '@metamask/keyring-api';
import { InvalidParamsError } from '@metamask/snaps-sdk';
import { BigNumber } from 'bignumber.js';

export const ZERO = BigNumber(0);

export const ACCOUNT_ACTIVATION_FEE_TRX = BigNumber(1);
export const MEMO_FEE_TRX = BigNumber(1);
export const SUN_IN_TRX = 1_000_000;
export const FALLBACK_GET_TRANSACTION_FEE_SUN = 1000;
export const FALLBACK_GET_ENERGY_FEE_SUN = 100;
export const FALLBACK_ENERGY_PRICE_SUN = 420;
/**
 * Default `getAccountUpgradeCost` (WitnessCreateContract burn) in SUN = 9,999 TRX.
 *
 * @see https://developers.tron.network/docs/super-representatives
 */
export const FALLBACK_ACCOUNT_UPGRADE_COST_SUN = 9_999_000_000;
/**
 * 101 TRX
 */
export const FEE_LIMIT = 101_000_000;
/**
 * 37 TRX.
 */
export const FALLBACK_FEE = 37_000_000;

/**
 * Destination used to quote a send whose recipient is not known yet. The Tron
 * zero address cannot be used because token contracts, USDT in particular,
 * reject transfers to it and the fee simulation reverts. This is a generated
 * Mainnet address with no account and no transactions, so it stays inactive
 * and prices the transfer as a first-time recipient.
 */
export const INACTIVE_ACCOUNT_ADDRESS = 'TRyXGPbtYou2SjEki7Bk9NYF8BFRrFv7mu';
export const CONSENSYS_SR_NODE_ADDRESS = 'TVMwGfdDz58VvM7yTzGMWWSHsmofSxa9jH';

/**
 * ISO 8601 duration for the initial transaction tracking delay.
 * Aligned with Tron's ~3-second block time so the first poll isn't wasted.
 */
export const TRACK_TX_INTERVAL = 'PT3S';

/**
 * Maximum number of attempts to track a transaction confirmation.
 * With a three-second poll interval and five attempts, this covers ~15 seconds.
 */
export const TRACK_TX_MAX_ATTEMPTS = 5;

/**
 * Default `getCreateAccountFee` in SUN (0.1 TRX). Burned when the sender
 * lacks enough *staked* Bandwidth to activate a new account.
 *
 * @see https://developers.tron.network/docs/account#activating-an-account
 */
export const FALLBACK_CREATE_ACCOUNT_FEE_SUN = 100_000;

/**
 * Default `getCreateNewAccountFeeInSystemContract` in SUN (1 TRX).
 */
export const FALLBACK_CREATE_NEW_ACCOUNT_FEE_SUN = 1_000_000;

export const Network = {
  Mainnet: 'tron:728126428',
  Nile: 'tron:3448148188',
  Shasta: 'tron:2494104990',
} as const;

export const ActiveNetwork: Record<Network, boolean> = {
  [Network.Mainnet]: true,
  [Network.Nile]: false,
  [Network.Shasta]: false,
};

export type Network = (typeof Network)[keyof typeof Network];

const NETWORK_SCOPES: readonly string[] = Object.values(Network);

export const isSupportedNetwork = (scope: string): scope is Network =>
  NETWORK_SCOPES.includes(scope);

export const assertSupportedNetwork = (scope: string): Network => {
  if (!isSupportedNetwork(scope)) {
    throw new InvalidParamsError(`Unsupported network: "${scope}"`) as Error;
  }

  return scope;
};

export const isActiveNetwork = (scope: string): scope is Network => {
  if (!isSupportedNetwork(scope)) {
    return false;
  }
  return ActiveNetwork[scope];
};

export const KnownCaip19Id = {
  TrxMainnet: `${Network.Mainnet}/slip44:195`,
  TrxNile: `${Network.Nile}/slip44:195`,
  TrxShasta: `${Network.Shasta}/slip44:195`,

  UsdtMainnet: `${Network.Mainnet}/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`,

  /**
   * Staked Tron
   */
  TrxStakedForBandwidthMainnet: `${Network.Mainnet}/slip44:195-staked-for-bandwidth`,
  TrxStakedForBandwidthNile: `${Network.Nile}/slip44:195-staked-for-bandwidth`,
  TrxStakedForBandwidthShasta: `${Network.Shasta}/slip44:195-staked-for-bandwidth`,

  TrxStakedForEnergyMainnet: `${Network.Mainnet}/slip44:195-staked-for-energy`,
  TrxStakedForEnergyNile: `${Network.Nile}/slip44:195-staked-for-energy`,
  TrxStakedForEnergyShasta: `${Network.Shasta}/slip44:195-staked-for-energy`,

  /**
   * TRX Ready for Withdrawal (unstaked TRX that has completed the withdrawal period)
   */
  TrxReadyForWithdrawalMainnet: `${Network.Mainnet}/slip44:195-ready-for-withdrawal`,
  TrxReadyForWithdrawalNile: `${Network.Nile}/slip44:195-ready-for-withdrawal`,
  TrxReadyForWithdrawalShasta: `${Network.Shasta}/slip44:195-ready-for-withdrawal`,

  /**
   * Staking Rewards TRX
   */
  TrxStakingRewardsMainnet: `${Network.Mainnet}/slip44:195-staking-rewards`,
  TrxStakingRewardsNile: `${Network.Nile}/slip44:195-staking-rewards`,
  TrxStakingRewardsShasta: `${Network.Shasta}/slip44:195-staking-rewards`,

  /**
   * TRX in Lock Period (unstaked but waiting for lock period to end)
   */
  TrxInLockPeriodMainnet: `${Network.Mainnet}/slip44:195-in-lock-period`,
  TrxInLockPeriodNile: `${Network.Nile}/slip44:195-in-lock-period`,
  TrxInLockPeriodShasta: `${Network.Shasta}/slip44:195-in-lock-period`,

  /**
   * Tron Resource Assets
   */
  EnergyMainnet: `${Network.Mainnet}/slip44:energy`,
  EnergyNile: `${Network.Nile}/slip44:energy`,
  EnergyShasta: `${Network.Shasta}/slip44:energy`,

  MaximumEnergyMainnet: `${Network.Mainnet}/slip44:maximum-energy`,
  MaximumEnergyNile: `${Network.Nile}/slip44:maximum-energy`,
  MaximumEnergyShasta: `${Network.Shasta}/slip44:maximum-energy`,

  BandwidthMainnet: `${Network.Mainnet}/slip44:bandwidth`,
  BandwidthNile: `${Network.Nile}/slip44:bandwidth`,
  BandwidthShasta: `${Network.Shasta}/slip44:bandwidth`,

  MaximumBandwidthMainnet: `${Network.Mainnet}/slip44:maximum-bandwidth`,
  MaximumBandwidthNile: `${Network.Nile}/slip44:maximum-bandwidth`,
  MaximumBandwidthShasta: `${Network.Shasta}/slip44:maximum-bandwidth`,
} as const;

export type KnownCaip19Id = (typeof KnownCaip19Id)[keyof typeof KnownCaip19Id];

export const TRX_METADATA = {
  fungible: true as const,
  name: 'Tron',
  symbol: 'TRX',
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TRX_STAKED_FOR_BANDWIDTH_METADATA = {
  name: 'Staked for Bandwidth',
  symbol: 'sTRX-BANDWIDTH',
  fungible: true as const,
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TRX_STAKED_FOR_ENERGY_METADATA = {
  name: 'Staked for Energy',
  symbol: 'sTRX-ENERGY',
  fungible: true as const,
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TRX_READY_FOR_WITHDRAWAL_METADATA = {
  name: 'Ready for Withdrawal',
  symbol: 'trx-ready-for-withdrawal',
  fungible: true as const,
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TRX_STAKING_REWARDS_METADATA = {
  name: 'Staking Rewards',
  symbol: 'trx-staking-rewards',
  fungible: true as const,
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TRX_IN_LOCK_PERIOD_METADATA = {
  name: 'In Lock Period',
  symbol: 'trx-in-lock-period',
  fungible: true as const,
  decimals: 6,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const BANDWIDTH_METADATA = {
  name: 'Bandwidth',
  symbol: 'BANDWIDTH',
  fungible: true as const,
  decimals: 0,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const MAX_BANDWIDTH_METADATA = {
  name: 'Max Bandwidth',
  symbol: 'MAX-BANDWIDTH',
  fungible: true as const,
  decimals: 0,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const ENERGY_METADATA = {
  name: 'Energy',
  symbol: 'ENERGY',
  fungible: true as const,
  decimals: 0,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const MAX_ENERGY_METADATA = {
  name: 'Max Energy',
  symbol: 'MAX-ENERGY',
  fungible: true as const,
  decimals: 0,
  iconUrl:
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/tron/info/logo.png',
};

export const TokenMetadata = {
  [KnownCaip19Id.TrxMainnet]: {
    id: KnownCaip19Id.TrxMainnet,
    ...TRX_METADATA,
  },
  [KnownCaip19Id.TrxNile]: {
    id: KnownCaip19Id.TrxNile,
    ...TRX_METADATA,
  },
  [KnownCaip19Id.TrxShasta]: {
    id: KnownCaip19Id.TrxShasta,
    ...TRX_METADATA,
  },
  /**
   * Tron Staked for Bandwidth Metadata
   */
  [KnownCaip19Id.TrxStakedForBandwidthMainnet]: {
    id: KnownCaip19Id.TrxStakedForBandwidthMainnet,
    ...TRX_STAKED_FOR_BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.TrxStakedForBandwidthNile]: {
    id: KnownCaip19Id.TrxStakedForBandwidthNile,
    ...TRX_STAKED_FOR_BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.TrxStakedForBandwidthShasta]: {
    id: KnownCaip19Id.TrxStakedForBandwidthShasta,
    ...TRX_STAKED_FOR_BANDWIDTH_METADATA,
  },
  /**
   * Tron Staked for Energy Metadata
   */
  [KnownCaip19Id.TrxStakedForEnergyMainnet]: {
    id: KnownCaip19Id.TrxStakedForEnergyMainnet,
    ...TRX_STAKED_FOR_ENERGY_METADATA,
  },
  [KnownCaip19Id.TrxStakedForEnergyNile]: {
    id: KnownCaip19Id.TrxStakedForEnergyNile,
    ...TRX_STAKED_FOR_ENERGY_METADATA,
  },
  [KnownCaip19Id.TrxStakedForEnergyShasta]: {
    id: KnownCaip19Id.TrxStakedForEnergyShasta,
    ...TRX_STAKED_FOR_ENERGY_METADATA,
  },
  /**
   * TRX Ready for Withdrawal Metadata
   */
  [KnownCaip19Id.TrxReadyForWithdrawalMainnet]: {
    id: KnownCaip19Id.TrxReadyForWithdrawalMainnet,
    ...TRX_READY_FOR_WITHDRAWAL_METADATA,
  },
  [KnownCaip19Id.TrxReadyForWithdrawalNile]: {
    id: KnownCaip19Id.TrxReadyForWithdrawalNile,
    ...TRX_READY_FOR_WITHDRAWAL_METADATA,
  },
  [KnownCaip19Id.TrxReadyForWithdrawalShasta]: {
    id: KnownCaip19Id.TrxReadyForWithdrawalShasta,
    ...TRX_READY_FOR_WITHDRAWAL_METADATA,
  },
  /**
   * Staking Rewards Metadata
   */
  [KnownCaip19Id.TrxStakingRewardsMainnet]: {
    id: KnownCaip19Id.TrxStakingRewardsMainnet,
    ...TRX_STAKING_REWARDS_METADATA,
  },
  [KnownCaip19Id.TrxStakingRewardsNile]: {
    id: KnownCaip19Id.TrxStakingRewardsNile,
    ...TRX_STAKING_REWARDS_METADATA,
  },
  [KnownCaip19Id.TrxStakingRewardsShasta]: {
    id: KnownCaip19Id.TrxStakingRewardsShasta,
    ...TRX_STAKING_REWARDS_METADATA,
  },
  /**
   * TRX In Lock Period Metadata
   */
  [KnownCaip19Id.TrxInLockPeriodMainnet]: {
    id: KnownCaip19Id.TrxInLockPeriodMainnet,
    ...TRX_IN_LOCK_PERIOD_METADATA,
  },
  [KnownCaip19Id.TrxInLockPeriodNile]: {
    id: KnownCaip19Id.TrxInLockPeriodNile,
    ...TRX_IN_LOCK_PERIOD_METADATA,
  },
  [KnownCaip19Id.TrxInLockPeriodShasta]: {
    id: KnownCaip19Id.TrxInLockPeriodShasta,
    ...TRX_IN_LOCK_PERIOD_METADATA,
  },
  /**
   * Bandwidth Resource Metadata
   */
  [KnownCaip19Id.BandwidthMainnet]: {
    id: KnownCaip19Id.BandwidthMainnet,
    ...BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.BandwidthNile]: {
    id: KnownCaip19Id.BandwidthNile,
    ...BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.BandwidthShasta]: {
    id: KnownCaip19Id.BandwidthShasta,
    ...BANDWIDTH_METADATA,
  },
  /**
   * Max Bandwidth Metadata
   */
  [KnownCaip19Id.MaximumBandwidthMainnet]: {
    id: KnownCaip19Id.MaximumBandwidthMainnet,
    ...MAX_BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.MaximumBandwidthNile]: {
    id: KnownCaip19Id.MaximumBandwidthNile,
    ...MAX_BANDWIDTH_METADATA,
  },
  [KnownCaip19Id.MaximumBandwidthShasta]: {
    id: KnownCaip19Id.MaximumBandwidthShasta,
    ...MAX_BANDWIDTH_METADATA,
  },
  /**
   * Energy Resource Metadata
   */
  [KnownCaip19Id.EnergyMainnet]: {
    id: KnownCaip19Id.EnergyMainnet,
    ...ENERGY_METADATA,
  },
  [KnownCaip19Id.EnergyNile]: {
    id: KnownCaip19Id.EnergyNile,
    ...ENERGY_METADATA,
  },
  [KnownCaip19Id.EnergyShasta]: {
    id: KnownCaip19Id.EnergyShasta,
    ...ENERGY_METADATA,
  },
  /**
   * Max Energy Metadata
   */
  [KnownCaip19Id.MaximumEnergyMainnet]: {
    id: KnownCaip19Id.MaximumEnergyMainnet,
    ...MAX_ENERGY_METADATA,
  },
  [KnownCaip19Id.MaximumEnergyNile]: {
    id: KnownCaip19Id.MaximumEnergyNile,
    ...MAX_ENERGY_METADATA,
  },
  [KnownCaip19Id.MaximumEnergyShasta]: {
    id: KnownCaip19Id.MaximumEnergyShasta,
    ...MAX_ENERGY_METADATA,
  },
} as const;

export const Networks = {
  [Network.Mainnet]: {
    caip2Id: Network.Mainnet,
    cluster: 'mainnet',
    name: 'Tron Mainnet',
    nativeToken: TokenMetadata[KnownCaip19Id.TrxMainnet],
    stakedForBandwidth:
      TokenMetadata[KnownCaip19Id.TrxStakedForBandwidthMainnet],
    stakedForEnergy: TokenMetadata[KnownCaip19Id.TrxStakedForEnergyMainnet],
    readyForWithdrawal:
      TokenMetadata[KnownCaip19Id.TrxReadyForWithdrawalMainnet],
    stakingRewards: TokenMetadata[KnownCaip19Id.TrxStakingRewardsMainnet],
    inLockPeriod: TokenMetadata[KnownCaip19Id.TrxInLockPeriodMainnet],
    bandwidth: TokenMetadata[KnownCaip19Id.BandwidthMainnet],
    maximumBandwidth: TokenMetadata[KnownCaip19Id.MaximumBandwidthMainnet],
    energy: TokenMetadata[KnownCaip19Id.EnergyMainnet],
    maximumEnergy: TokenMetadata[KnownCaip19Id.MaximumEnergyMainnet],
  },
  [Network.Nile]: {
    caip2Id: Network.Nile,
    cluster: 'devnet',
    name: 'Tron Nile',
    nativeToken: TokenMetadata[KnownCaip19Id.TrxNile],
    stakedForBandwidth: TokenMetadata[KnownCaip19Id.TrxStakedForBandwidthNile],
    stakedForEnergy: TokenMetadata[KnownCaip19Id.TrxStakedForEnergyNile],
    readyForWithdrawal: TokenMetadata[KnownCaip19Id.TrxReadyForWithdrawalNile],
    stakingRewards: TokenMetadata[KnownCaip19Id.TrxStakingRewardsNile],
    inLockPeriod: TokenMetadata[KnownCaip19Id.TrxInLockPeriodNile],
    bandwidth: TokenMetadata[KnownCaip19Id.BandwidthNile],
    maximumBandwidth: TokenMetadata[KnownCaip19Id.MaximumBandwidthNile],
    energy: TokenMetadata[KnownCaip19Id.EnergyNile],
    maximumEnergy: TokenMetadata[KnownCaip19Id.MaximumEnergyNile],
  },
  [Network.Shasta]: {
    caip2Id: Network.Shasta,
    cluster: 'testnet',
    name: 'Tron Shasta',
    nativeToken: TokenMetadata[KnownCaip19Id.TrxShasta],
    stakedForBandwidth:
      TokenMetadata[KnownCaip19Id.TrxStakedForBandwidthShasta],
    stakedForEnergy: TokenMetadata[KnownCaip19Id.TrxStakedForEnergyShasta],
    readyForWithdrawal:
      TokenMetadata[KnownCaip19Id.TrxReadyForWithdrawalShasta],
    stakingRewards: TokenMetadata[KnownCaip19Id.TrxStakingRewardsShasta],
    inLockPeriod: TokenMetadata[KnownCaip19Id.TrxInLockPeriodShasta],
    bandwidth: TokenMetadata[KnownCaip19Id.BandwidthShasta],
    maximumBandwidth: TokenMetadata[KnownCaip19Id.MaximumBandwidthShasta],
    energy: TokenMetadata[KnownCaip19Id.EnergyShasta],
    maximumEnergy: TokenMetadata[KnownCaip19Id.MaximumEnergyShasta],
  },
} as const;

export const SNAP_OWNED_ASSETS: readonly CaipAssetType[] = [
  KnownCaip19Id.TrxStakedForBandwidthMainnet,
  KnownCaip19Id.TrxStakedForBandwidthNile,
  KnownCaip19Id.TrxStakedForBandwidthShasta,
  KnownCaip19Id.TrxStakedForEnergyMainnet,
  KnownCaip19Id.TrxStakedForEnergyNile,
  KnownCaip19Id.TrxStakedForEnergyShasta,
  KnownCaip19Id.TrxReadyForWithdrawalMainnet,
  KnownCaip19Id.TrxReadyForWithdrawalNile,
  KnownCaip19Id.TrxReadyForWithdrawalShasta,
  KnownCaip19Id.TrxStakingRewardsMainnet,
  KnownCaip19Id.TrxStakingRewardsNile,
  KnownCaip19Id.TrxStakingRewardsShasta,
  KnownCaip19Id.TrxInLockPeriodMainnet,
  KnownCaip19Id.TrxInLockPeriodNile,
  KnownCaip19Id.TrxInLockPeriodShasta,
  KnownCaip19Id.BandwidthMainnet,
  KnownCaip19Id.BandwidthNile,
  KnownCaip19Id.BandwidthShasta,
  KnownCaip19Id.MaximumBandwidthMainnet,
  KnownCaip19Id.MaximumBandwidthNile,
  KnownCaip19Id.MaximumBandwidthShasta,
  KnownCaip19Id.EnergyMainnet,
  KnownCaip19Id.EnergyNile,
  KnownCaip19Id.EnergyShasta,
  KnownCaip19Id.MaximumEnergyMainnet,
  KnownCaip19Id.MaximumEnergyNile,
  KnownCaip19Id.MaximumEnergyShasta,
];

/** @deprecated Use {@link SNAP_OWNED_ASSETS} instead. */
export const SPECIAL_ASSETS = SNAP_OWNED_ASSETS;

export const ESSENTIAL_ASSETS: string[] = [
  KnownCaip19Id.TrxMainnet,
  KnownCaip19Id.TrxNile,
  KnownCaip19Id.TrxShasta,
  ...SNAP_OWNED_ASSETS,
];
