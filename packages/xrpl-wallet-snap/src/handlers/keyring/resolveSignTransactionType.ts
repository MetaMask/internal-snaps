import { TransactionType } from '@metamask/keyring-api';
import type { Amount, MPTokenAuthorize, Payment, TrustSet } from 'xrpl';
import { MPTokenAuthorizeFlags } from 'xrpl';

import { XrplTransactionType } from '../../services/network';
import type { Transaction } from '../../services/transaction';
import {
  isIouPaymentAmt,
  isMptPaymentAmt,
} from '../../services/transaction/utils';

/**
 * Keyring analytics type for a dapp `keyring_signTransaction` envelope.
 *
 * Payments with the same spend/delivery currency are {@link TransactionType.Send}.
 * Cross-currency payments (SendMax vs Amount) are {@link TransactionType.Unknown}
 * until product confirms Swap classification (WPN-2740 follow-up).
 * TrustSet / MPTokenAuthorize map to approve vs disapprove from limit / flags.
 * Everything else is {@link TransactionType.Unknown}.
 *
 * @param transaction - Deserialized XRPL transaction being signed.
 * @returns Keyring {@link TransactionType} for analytics events.
 */
export function resolveSignTransactionType(
  transaction: Transaction,
): TransactionType {
  const raw = transaction.getRaw();

  switch (raw.TransactionType) {
    case XrplTransactionType.Payment:
      return isSameCurrencyPayment(raw)
        ? TransactionType.Send
        : TransactionType.Unknown;
    case XrplTransactionType.TrustSet:
      return isTrustSetOptOut(raw)
        ? TransactionType.TokenDisapprove
        : TransactionType.TokenApprove;
    case XrplTransactionType.MPTokenAuthorize:
      return isMptUnauthorize(raw)
        ? TransactionType.TokenDisapprove
        : TransactionType.TokenApprove;
    default:
      return TransactionType.Unknown;
  }
}

/**
 * Whether a Payment spends and delivers the same asset.
 *
 * Simple payments (no `SendMax`) are always same-currency. Path / swap-style
 * payments compare `SendMax` to `Amount`.
 *
 * @param payment - XRPL Payment JSON.
 * @returns `true` when spend and delivery assets match.
 */
export function isSameCurrencyPayment(payment: Payment): boolean {
  if (payment.SendMax === undefined) {
    return true;
  }
  return paymentAssetKey(payment.SendMax) === paymentAssetKey(payment.Amount);
}

/**
 * Stable asset identity for an XRPL payment amount (native, IOU, or MPT).
 *
 * @param amount - Payment `Amount` or `SendMax`.
 * @returns Comparison key.
 */
function paymentAssetKey(amount: Amount): string {
  if (typeof amount === 'string') {
    return 'XRP';
  }
  if (isMptPaymentAmt(amount)) {
    return `mpt:${amount.mpt_issuance_id.toUpperCase()}`;
  }
  if (isIouPaymentAmt(amount)) {
    return `iou:${amount.currency.toUpperCase()}.${amount.issuer}`;
  }
  return 'unknown';
}

/**
 * Trust line delete uses a zero `LimitAmount` value.
 *
 * @param trustSet - XRPL TrustSet JSON.
 * @returns `true` when this is an opt-out / delete.
 */
function isTrustSetOptOut(trustSet: TrustSet): boolean {
  return trustSet.LimitAmount.value === '0';
}

/**
 * Holder MPT unauthorize sets `tfMPTUnauthorize`.
 *
 * @param authorize - XRPL MPTokenAuthorize JSON.
 * @returns `true` when this is an opt-out / unauthorize.
 */
function isMptUnauthorize(authorize: MPTokenAuthorize): boolean {
  const { Flags } = authorize;
  /* eslint-disable no-bitwise -- XRPL Flags are uint32 bitmasks */
  if (typeof Flags === 'number') {
    return (Flags & MPTokenAuthorizeFlags.tfMPTUnauthorize) !== 0;
  }
  /* eslint-enable no-bitwise */
  if (Flags !== undefined && typeof Flags === 'object') {
    return Flags.tfMPTUnauthorize === true;
  }
  return false;
}
