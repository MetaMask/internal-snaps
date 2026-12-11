import type { Asset } from '@metamask/assets-controller';

import { assertSupportedNetwork } from '../../../constants';
import type { AssetEntity } from '../../../entities/assets';
import { toRawAmount } from '../../../utils/conversion';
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
 * Reads the native TRX balance metadata carried by the Accounts API.
 *
 * @param metadata - The `metadata` of the controller balance, if any.
 * @returns The known sections, or `undefined` when none is present.
 */
const readNativeBalanceMetadata = (
  metadata: unknown,
): TronNativeBalanceMetadata | undefined => {
  if (!isRecord(metadata)) {
    return undefined;
  }

  const energy = readResource(metadata.energy);
  const bandwidth = readResource(metadata.bandwidth);
  const staking = readStaking(metadata.staking);

  return energy || bandwidth || staking
    ? { energy, bandwidth, staking }
    : undefined;
};

/**
 * Maps an AssetsController asset to the Snap's {@link AssetEntity} shape.
 *
 * The AssetsController returns balances in the asset's human-readable unit
 * (i.e. with decimals already applied, e.g. TRX rather than Sun), so the
 * source amount is used directly as the UI amount and the raw amount is
 * derived from it.
 *
 * @param accountId - Keyring account ID.
 * @param asset - Asset returned by AssetsController.
 * @returns Mapped asset entity.
 */
export function mapControllerAsset(
  accountId: string,
  asset: Asset,
): AssetEntity {
  const assetId = asset.id;
  const decimals = asset.metadata.decimals ?? 0;
  const symbol = asset.metadata.symbol ?? '';
  const iconUrl = asset.metadata.image ?? '';
  const { amount } = asset.balance;
  const { metadata } = asset.balance as { metadata?: unknown };
  const nativeMetadata = readNativeBalanceMetadata(metadata);

  return {
    assetType: assetId,
    keyringAccountId: accountId,
    network: assertSupportedNetwork(asset.chainId),
    symbol,
    decimals,
    rawAmount: toRawAmount(amount, decimals),
    uiAmount: amount,
    iconUrl,
    ...(nativeMetadata ? { metadata: nativeMetadata } : {}),
  };
}
