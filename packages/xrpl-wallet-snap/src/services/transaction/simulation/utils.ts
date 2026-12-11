import { BigNumber } from 'bignumber.js';
import { transferRateToDecimal } from 'xrpl';

import { IOU_DECIMAL_PLACES } from '../../../constants';
import type { AnyErrorConstructor } from '../../../utils';
import { calculateSpendableBalance } from '../../on-chain-account/utils';
import { TransactionValidationException } from '../exceptions';
import type { AccountState, SimulationState } from './api';

/**
 * Whether `exceptionClass` (or a subclass thereof) is listed in `skipExceptions`.
 *
 * @param skipExceptions - Optional list of validation exception constructors to suppress.
 * @param exceptionClass - The exception class about to be thrown / checked.
 * @returns True when validation should skip throwing this exception type.
 */
export function shouldSkipValidationException(
  skipExceptions: readonly AnyErrorConstructor[] | undefined,
  exceptionClass: AnyErrorConstructor,
): boolean {
  if (skipExceptions === undefined || skipExceptions.length === 0) {
    return false;
  }
  return skipExceptions.some(
    (skipped) =>
      skipped === exceptionClass || exceptionClass.prototype instanceof skipped,
  );
}

/**
 * Spendable XRP for the current reserve fields, in drops.
 *
 * @param account - Simulation account.
 * @returns Spendable drops.
 */
export function getSpendable(account: AccountState): BigNumber {
  return calculateSpendableBalance({
    nativeBalance: account.nativeRawBalance,
    ownerCount: account.ownerCount,
    sponsoringAccountCount: account.sponsoringAccountCount,
    sponsoringOwnerCount: account.sponsoringOwnerCount,
    sponsoredOwnerCount: account.sponsoredOwnerCount,
    paysOwnBaseReserve: account.paysOwnBaseReserve,
  });
}

/**
 * Returns an account that must already be in the snapshot.
 *
 * @param state - Simulation accounts.
 * @param accountId - Classic address.
 * @returns That account's state.
 */
export function getAccount(
  state: SimulationState,
  accountId: string,
): AccountState {
  const account = state.accounts.get(accountId);
  if (account === undefined) {
    throw new TransactionValidationException(
      `Account ${accountId} was not preloaded`,
    );
  }
  return account;
}

/**
 * State for an account created by a native payment in this transaction.
 *
 * @param amount - Starting balance in drops.
 * @returns A funded account with no trust lines.
 */
export function createdAccount(amount: BigNumber): AccountState {
  return {
    nativeRawBalance: amount,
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

/**
 * Scales an IOU delivery amount by the issuer `TransferRate`.
 *
 * `transferRateToDecimal` returns the fee portion (`0.01` for 1%). `0` and
 * `1000000000` both mean no fee. Rounds up to {@link IOU_DECIMAL_PLACES}.
 *
 * @param amount - Delivered amount (Payment `Amount`).
 * @param transferRate - AccountRoot `TransferRate` in billionths.
 * @returns Amount the sender must debit.
 */
export function applyTransferRate(
  amount: BigNumber,
  transferRate: number,
): BigNumber {
  const rateInDecimal = transferRateToDecimal(transferRate);
  if (rateInDecimal === '0') {
    return amount;
  }
  return amount
    .times(new BigNumber(1).plus(rateInDecimal))
    .decimalPlaces(IOU_DECIMAL_PLACES, BigNumber.ROUND_UP);
}

/**
 * Calculates the sender debit for a direct IOU payment. Issuer payouts and
 * redemptions are exempt from transfer fees.
 *
 * @param params - Delivered amount, payment parties, and issuer transfer rate.
 * @returns The amount debited from the sender.
 */
export function getIouPaymentDebit(params: {
  amount: BigNumber;
  senderId: string;
  destination: string;
  issuer: string;
  transferRate: number;
}): BigNumber {
  const { amount, senderId, destination, issuer, transferRate } = params;
  return senderId === issuer || destination === issuer
    ? amount
    : applyTransferRate(amount, transferRate);
}

/**
 * Maximum IOU delivery whose {@link applyTransferRate} debit fits in `balance`.
 *
 * @param balance - Trust-line balance in issued units.
 * @param transferRate - AccountRoot `TransferRate` in billionths.
 * @returns Max Payment `Amount` the sender can cover.
 */
export function maxDeliverableUnderTransferRate(
  balance: BigNumber,
  transferRate: number,
): BigNumber {
  const rateInDecimal = transferRateToDecimal(transferRate);
  if (rateInDecimal === '0' || balance.lte(0)) {
    return BigNumber.maximum(balance, 0);
  }

  // Smallest IOU step at 15 dp, e.g. 0.000000000000001
  const minimumBalanceUnit = new BigNumber(10).pow(-IOU_DECIMAL_PLACES);

  // e.g. balance 100.0000000000000005 (16 dp), 1% fee → / 1.01
  // → ROUND_DOWN 15 dp → 99.009900990099010
  let safeMax = balance
    .div(new BigNumber(1).plus(rateInDecimal))
    .decimalPlaces(IOU_DECIMAL_PLACES, BigNumber.ROUND_DOWN);

  // applyTransferRate can still exceed balance (e.g. → 100.000000000000001)
  // due to rounding up → trim 1 minimum unit till it fits; usually 0–1 iters
  while (
    safeMax.gt(0) &&
    applyTransferRate(safeMax, transferRate).gt(balance)
  ) {
    safeMax = safeMax.minus(minimumBalanceUnit);
  }

  return BigNumber.maximum(safeMax, 0);
}
