import type { Asset } from '@metamask/assets-controller';

import type { TronNativeBalanceMetadata } from '../types';

const NUMERIC_STRING = /^\d+(\.\d+)?$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readAmount = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return NUMERIC_STRING.test(value) ? value : undefined;
  }

  return typeof value === 'number' && Number.isFinite(value)
    ? value.toString()
    : undefined;
};

const readResource = (
  value: unknown,
): { available: string; limit: string } | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }

  const available = readAmount(value.available);
  const limit = readAmount(value.limit);

  return available !== undefined && limit !== undefined
    ? { available, limit }
    : undefined;
};

const readStaking = (value: unknown): TronNativeBalanceMetadata['staking'] => {
  if (!isRecord(value)) {
    return undefined;
  }

  const energy = readAmount(value.energy);
  const bandwidth = readAmount(value.bandwidth);
  const rewards = readAmount(value.rewards);
  const inLockPeriod = readAmount(value.inLockPeriod);
  const readyForWithdrawal = readAmount(value.readyForWithdrawal);

  if (
    [energy, bandwidth, rewards, inLockPeriod, readyForWithdrawal].some(
      (amount) => amount === undefined,
    )
  ) {
    return undefined;
  }

  return {
    energy: energy as string,
    bandwidth: bandwidth as string,
    rewards: rewards as string,
    inLockPeriod: inLockPeriod as string,
    readyForWithdrawal: readyForWithdrawal as string,
  };
};

/**
 * Reads the native TRX balance metadata carried on an asset's balance.
 *
 * The AssetsController stores network-specific balance fields as untyped JSON.
 * This narrows them to the shape the Accounts API reports on the TRX balance
 * and the Snap writes back through the keyring `getAccountBalances` fallback.
 *
 * @param asset - The asset to read the balance metadata from, if any.
 * @returns The known sections, or `undefined` when none is present.
 */
export function readNativeBalanceMetadata(
  asset: Asset | null | undefined,
): TronNativeBalanceMetadata | undefined {
  if (!asset) {
    return undefined;
  }

  const { metadata } = asset.balance as { metadata?: unknown };
  if (!isRecord(metadata)) {
    return undefined;
  }

  const energy = readResource(metadata.energy);
  const bandwidth = readResource(metadata.bandwidth);
  const staking = readStaking(metadata.staking);

  return energy || bandwidth || staking
    ? { energy, bandwidth, staking }
    : undefined;
}
