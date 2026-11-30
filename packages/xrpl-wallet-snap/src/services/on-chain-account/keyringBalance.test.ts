import { BigNumber } from 'bignumber.js';

import type { KnownCaip19IouAssetId, KnownCaip19MptAssetId } from '../../api';
import { IOU_DECIMAL_PLACES, NATIVE_ASSET_SYMBOL } from '../../constants';
import { OnChainAssetType } from './api';
import type { IouAssetBalance, MptAssetBalance } from './api';
import {
  getDefaultBalanceEntry,
  MptBalanceEntryStruct,
  MptHolderStatus,
  mptAuthorizedFromHolderStatus,
  mptHolderStatusFromLedgerAuthorized,
  toIouBalanceEntry,
  toMptBalanceEntry,
  toNativeBalanceEntry,
} from './keyringBalance';

const issuer = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const iouAssetId = `xrpl:0/token:USD.${issuer}` as KnownCaip19IouAssetId;
const rlusdHexCode = '524C555344000000000000000000000000000000';
const rlusdIouAssetId =
  `xrpl:0/token:${rlusdHexCode}.${issuer}` as KnownCaip19IouAssetId;
const issuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const mptAssetId = `xrpl:0/xls33:${issuanceId}` as KnownCaip19MptAssetId;

function iouBalance(
  balance: string,
  limit: string,
  peerAuthorized?: boolean,
  assetId: KnownCaip19IouAssetId = iouAssetId,
): IouAssetBalance {
  return {
    type: OnChainAssetType.Iou,
    assetId,
    balance: new BigNumber(balance),
    decimals: IOU_DECIMAL_PLACES,
    limit: new BigNumber(limit),
    qualityIn: 0,
    qualityOut: 0,
    peerAuthorized,
  };
}

function mptBalance(amount: string, mptAuthorized?: number): MptAssetBalance {
  return {
    type: OnChainAssetType.Mpt,
    assetId: mptAssetId,
    mptAmount: new BigNumber(amount),
    lockedAmount: new BigNumber(0),
    balance: new BigNumber(amount),
    decimals: 6,
    ...(mptAuthorized === undefined ? {} : { mptAuthorized }),
  };
}

describe('toNativeBalanceEntry', () => {
  it('formats amount in display units and keeps spendable and reserve metadata in drops', () => {
    expect(
      toNativeBalanceEntry({
        nativeBalance: new BigNumber(1_500_000),
        spendableBalance: new BigNumber(500_000),
        minimumReserveBalance: new BigNumber(1_000_000),
      }),
    ).toStrictEqual({
      unit: NATIVE_ASSET_SYMBOL,
      amount: '1.5',
      metadata: {
        spendableBalance: '500000',
        minimumReserveBalance: '1000000',
      },
    });
  });
});

describe('toIouBalanceEntry', () => {
  it('uses the currency code, 15 decimal places, and a formatted amount', () => {
    expect(toIouBalanceEntry(iouBalance('1.5', '10'))).toStrictEqual({
      unit: 'USD',
      amount: '1.5',
      metadata: {
        limit: '10',
      },
    });
  });

  it('keeps a small amount as a decimal string', () => {
    expect(
      toIouBalanceEntry(iouBalance('0.00000001', '0', false)),
    ).toStrictEqual({
      unit: 'USD',
      amount: '0.00000001',
      metadata: {
        limit: '0',
      },
    });
  });

  it('denormalizes 160-bit hex currency codes to the ticker', () => {
    expect(
      toIouBalanceEntry(iouBalance('1.5', '10', undefined, rlusdIouAssetId)),
    ).toStrictEqual({
      unit: 'RLUSD',
      amount: '1.5',
      metadata: {
        limit: '10',
      },
    });
  });
});

describe('mptAuthorizedFromHolderStatus', () => {
  it('is false for opted-in without issuer authorization', () => {
    expect(mptAuthorizedFromHolderStatus(MptHolderStatus.HolderOptedIn)).toBe(
      false,
    );
  });

  it('is true when the issuer-authorized bit is set', () => {
    expect(
      mptAuthorizedFromHolderStatus(
        // eslint-disable-next-line no-bitwise -- HolderOptedIn | IssuerAuthorized
        MptHolderStatus.HolderOptedIn | MptHolderStatus.IssuerAuthorized,
      ),
    ).toBe(true);
  });
});

describe('mptHolderStatusFromLedgerAuthorized', () => {
  it('is holder opted-in when the ledger flag is unset', () => {
    expect(mptHolderStatusFromLedgerAuthorized(undefined)).toBe(
      MptHolderStatus.HolderOptedIn,
    );
    expect(mptHolderStatusFromLedgerAuthorized(false)).toBe(
      MptHolderStatus.HolderOptedIn,
    );
  });

  it('adds issuer-authorized when the ledger flag is true', () => {
    expect(mptHolderStatusFromLedgerAuthorized(true)).toBe(
      // eslint-disable-next-line no-bitwise -- HolderOptedIn | IssuerAuthorized
      MptHolderStatus.HolderOptedIn | MptHolderStatus.IssuerAuthorized,
    );
  });
});

describe('toMptBalanceEntry', () => {
  it('reports holder opted-in when status is omitted', () => {
    expect(toMptBalanceEntry(mptBalance('1500000'))).toStrictEqual({
      unit: issuanceId,
      amount: '1.5',
      metadata: {
        status: MptHolderStatus.HolderOptedIn,
      },
    });
  });

  it('passes through the holder status bitmask', () => {
    expect(
      toMptBalanceEntry(
        mptBalance(
          '1500000',
          // eslint-disable-next-line no-bitwise -- HolderOptedIn | IssuerAuthorized
          MptHolderStatus.HolderOptedIn | MptHolderStatus.IssuerAuthorized,
        ),
      ),
    ).toStrictEqual({
      unit: issuanceId,
      amount: '1.5',
      metadata: {
        status:
          // eslint-disable-next-line no-bitwise -- combine disjoint MptHolderStatus bits
          MptHolderStatus.HolderOptedIn | MptHolderStatus.IssuerAuthorized,
      },
    });
  });

  it('keeps Inactive when mptAuthorized is 0', () => {
    expect(
      toMptBalanceEntry(mptBalance('0', MptHolderStatus.Inactive)),
    ).toStrictEqual({
      unit: issuanceId,
      amount: '0',
      metadata: {
        status: MptHolderStatus.Inactive,
      },
    });
  });
});

describe('MptBalanceEntryStruct status default', () => {
  it('defaults status to inactive when metadata omits it', () => {
    expect(
      MptBalanceEntryStruct.create({
        unit: issuanceId,
        amount: '0',
        metadata: {},
      }).metadata,
    ).toStrictEqual({ status: MptHolderStatus.Inactive });
  });
});

describe('getDefaultBalanceEntry', () => {
  it('returns a zero native balance entry', () => {
    expect(getDefaultBalanceEntry()).toStrictEqual({
      unit: NATIVE_ASSET_SYMBOL,
      amount: '0',
      metadata: {
        spendableBalance: '0',
        minimumReserveBalance: '0',
      },
    });
  });
});
