import type { Transaction } from '@metamask/keyring-api';
import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import BigNumber from 'bignumber.js';

import { KnownCaip19Id } from '../../../constants/solana';

// A function that returns true if it believes that the passed transaction is a spam, or false if it believes it's legitimate.
type SpamDetector = (
  transaction: Transaction,
  account: ExtendedKeyringAccount,
) => boolean;

/**
 * Spam Detector #1: It categorizes transactions as spam if they receive less than 0.001 SOL.
 *
 * @param transaction - The transaction to evaluate.
 * @param account - The account associated with the transaction.
 * @returns Whether the transaction passes the minimum SOL amount check (true = passes/legitimate).
 */
const isSolAmountLowerThanThreshold: SpamDetector = (
  transaction,
  account,
): boolean => {
  const { to, type, status } = transaction;
  const { address } = account;

  // This checker only applies to receive transactions or failed transactions.
  const isApplicable =
    type === TransactionType.Receive || status === TransactionStatus.Failed;

  if (!isApplicable) {
    return false;
  }

  const { hasReceivedSOL, receivedSOLAmount } = to.reduce(
    (acc, toItem) => {
      if (
        toItem.address === address &&
        toItem.asset?.fungible &&
        (toItem.asset.type === KnownCaip19Id.SolMainnet ||
          toItem.asset.type === KnownCaip19Id.SolDevnet)
      ) {
        return {
          hasReceivedSOL: true,
          receivedSOLAmount: acc.receivedSOLAmount.plus(toItem.asset.amount),
        };
      }

      return acc;
    },
    { hasReceivedSOL: false, receivedSOLAmount: new BigNumber(0) },
  );

  return hasReceivedSOL && receivedSOLAmount.isLessThan(0.001);
};

/**
 * Spam Detector #2: It categorizes receive transactions that only receive zero amounts (of any fungible asset) as spam.
 *
 * @param transaction - The transaction to evaluate.
 * @param account - The account associated with the transaction.
 * @returns Whether the transaction only receives zero amounts to the account (true = spam).
 */
const isZeroAmountReceive: SpamDetector = (transaction, account): boolean => {
  const { to, type } = transaction;
  const { address } = account;

  if (type !== TransactionType.Receive) {
    return false;
  }

  const receivedItems = to.filter((toItem) => toItem.address === address);

  return (
    receivedItems.length > 0 &&
    receivedItems.every(
      (toItem) =>
        toItem.asset?.fungible === true &&
        new BigNumber(toItem.asset.amount).isZero(),
    )
  );
};

/**
 * Evaluates the legitimacy of a transaction based on various detectors.
 *
 * @param transaction - The transaction to evaluate.
 * @param account - The account associated with the transaction.
 * @returns True if the transaction is spam, false if it's legitimate.
 */
export function isSpam(
  transaction: Transaction,
  account: ExtendedKeyringAccount,
): boolean {
  const detectors: SpamDetector[] = [
    isSolAmountLowerThanThreshold,
    isZeroAmountReceive,
    // Register more detectors here.
  ];

  return detectors.some((detect) => detect(transaction, account));
}
