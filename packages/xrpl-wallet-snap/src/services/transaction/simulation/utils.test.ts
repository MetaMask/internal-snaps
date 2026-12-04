import { BigNumber } from 'bignumber.js';

import {
  RequiresDestinationTagException,
  TransactionValidationException,
  TrustlineExceedLimitException,
} from '../exceptions';
import type { AccountState } from './api';
import {
  applyTransferRate,
  createdAccount,
  getAccount,
  getSpendable,
  maxDeliverableUnderTransferRate,
  shouldSkipValidationException,
} from './utils';

function account(nativeRawBalance: string): AccountState {
  return {
    nativeRawBalance: new BigNumber(nativeRawBalance),
    ownerCount: 0,
    sponsoringAccountCount: 0,
    sponsoringOwnerCount: 0,
    sponsoredOwnerCount: 0,
    paysOwnBaseReserve: true,
    requireDestTag: false,
    globalFreeze: false,
    requireAuthorization: false,
    transferRate: 0,
    trustlines: new Map(),
    mptokens: new Map(),
  };
}

describe('simulation utils', () => {
  it('matches skipExceptions by class or subclass', () => {
    expect(
      shouldSkipValidationException(
        [RequiresDestinationTagException],
        RequiresDestinationTagException,
      ),
    ).toBe(true);
    expect(
      shouldSkipValidationException(
        [TransactionValidationException],
        TrustlineExceedLimitException,
      ),
    ).toBe(true);
    expect(
      shouldSkipValidationException(
        [TrustlineExceedLimitException],
        RequiresDestinationTagException,
      ),
    ).toBe(false);
    expect(
      shouldSkipValidationException(undefined, RequiresDestinationTagException),
    ).toBe(false);
  });

  it('subtracts the 1 XRP base reserve from spendable drops', () => {
    expect(getSpendable(account('10000000')).toFixed(0)).toBe('9000000');
  });

  it('returns a preloaded account and rejects a missing one', () => {
    const state = { accounts: new Map([['rSender', account('1')]]) };

    expect(getAccount(state, 'rSender').nativeRawBalance.toFixed(0)).toBe('1');
    expect(() => getAccount(state, 'rMissing')).toThrow(
      TransactionValidationException,
    );
  });

  it('creates an account funded by the payment amount', () => {
    const created = createdAccount(new BigNumber('1000000'));

    expect(created.nativeRawBalance.toFixed(0)).toBe('1000000');
    expect(created.trustlines.size).toBe(0);
  });

  it('applies TransferRate via transferRateToDecimal', () => {
    const amount = new BigNumber('100');
    expect(applyTransferRate(amount, 0).toString()).toBe('100');
    expect(applyTransferRate(amount, 1_000_000_000).toString()).toBe('100');
    expect(applyTransferRate(amount, 1_010_000_000).toString()).toBe('101');
  });
});

describe('maxDeliverableUnderTransferRate', () => {
  it('returns the balance when there is no transfer fee', () => {
    expect(
      maxDeliverableUnderTransferRate(new BigNumber('100'), 0).toString(),
    ).toBe('100');
  });

  it('returns floor(balance / (1 + fee)) when that debit already fits', () => {
    const balance = new BigNumber('100');
    const max = maxDeliverableUnderTransferRate(balance, 1_010_000_000);

    expect(max.toFixed(15)).toBe('99.009900990099009');
    expect(applyTransferRate(max, 1_010_000_000).lte(balance)).toBe(true);
  });

  it('trims one unit when ROUND_UP on apply still exceeds a >15 dp balance', () => {
    // 100.0000000000000005 / 1.01 → ROUND_DOWN → 99.009900990099010
    // applyTransferRate → 100.000000000000001 > balance → minus 1e-15
    const balance = new BigNumber('100.0000000000000005');
    const max = maxDeliverableUnderTransferRate(balance, 1_010_000_000);

    expect(max.toFixed(15)).toBe('99.009900990099009');
    expect(applyTransferRate(max, 1_010_000_000).lte(balance)).toBe(true);
  });
});
