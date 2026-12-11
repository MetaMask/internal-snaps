import type { Asset } from '@metamask/assets-controller';

import { Network } from '../../../constants';
import { readNativeBalanceMetadata } from './nativeBalanceMetadata';

/**
 * Builds a controller asset whose balance carries the given raw metadata.
 *
 * @param metadata - The raw balance metadata to attach.
 * @returns The controller asset.
 */
function buildAsset(metadata: unknown): Asset {
  return {
    id: `${Network.Mainnet}/slip44:195`,
    chainId: Network.Mainnet,
    balance: { amount: '1', metadata },
    metadata: {
      type: 'native',
      symbol: 'TRX',
      name: 'Tron',
      decimals: 6,
    },
    price: {
      assetPriceType: 'fungible',
      price: 0,
      lastUpdated: 0,
      usdPrice: 0,
    },
    fiatValue: 0,
  } as unknown as Asset;
}

describe('readNativeBalanceMetadata', () => {
  const metadata = {
    energy: { available: '400', limit: '500' },
    bandwidth: { available: '925', limit: '1000' },
    staking: {
      energy: '305',
      bandwidth: '206',
      rewards: '7',
      inLockPeriod: '11',
      readyForWithdrawal: '12',
    },
  };

  it('returns the resource and staking sections when present', () => {
    expect(readNativeBalanceMetadata(buildAsset(metadata))).toStrictEqual(
      metadata,
    );
  });

  it('coerces numeric values to strings', () => {
    expect(
      readNativeBalanceMetadata(
        buildAsset({
          energy: { available: 400, limit: 500 },
          staking: {
            energy: 305,
            bandwidth: 206,
            rewards: 7,
            inLockPeriod: 11,
            readyForWithdrawal: 12,
          },
        }),
      ),
    ).toStrictEqual({
      energy: { available: '400', limit: '500' },
      bandwidth: undefined,
      staking: {
        energy: '305',
        bandwidth: '206',
        rewards: '7',
        inLockPeriod: '11',
        readyForWithdrawal: '12',
      },
    });
  });

  it('returns undefined when the balance carries no metadata', () => {
    expect(readNativeBalanceMetadata(buildAsset(undefined))).toBeUndefined();
  });

  it('returns undefined for a missing asset', () => {
    expect(readNativeBalanceMetadata(undefined)).toBeUndefined();
    expect(readNativeBalanceMetadata(null)).toBeUndefined();
  });

  it('drops malformed sections while keeping the valid ones', () => {
    expect(
      readNativeBalanceMetadata(
        buildAsset({
          energy: { available: 'not-a-number', limit: '500' },
          bandwidth: { available: '925', limit: '1000' },
          staking: { energy: '305' },
        }),
      ),
    ).toStrictEqual({
      energy: undefined,
      bandwidth: metadata.bandwidth,
      staking: undefined,
    });
  });

  it('returns undefined when every section is malformed', () => {
    expect(
      readNativeBalanceMetadata(
        buildAsset({
          energy: { available: 'not-a-number', limit: '500' },
          staking: { energy: '305' },
        }),
      ),
    ).toBeUndefined();
  });
});
