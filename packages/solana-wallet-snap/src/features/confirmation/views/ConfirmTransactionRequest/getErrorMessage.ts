import { i18n } from '@metamask/snap-networks-utils';

import type { TransactionScanError } from '../../../../core/services/transaction-scan/types';
import type { Preferences } from '../../../../core/types/snap';

/**
 * Maps error codes to user-friendly messages
 */
const ERROR_MESSAGES: Record<string, string> = {
  AccountAlreadyInUse: 'transactionScan.errors.accountAlreadyInUse',
  ResultWithNegativeLamports: 'transactionScan.errors.insufficientSol',
  SlippageToleranceExceeded: 'transactionScan.errors.slippageToleranceExceeded', // Jupiter
  ExceededDesiredSlippageLimit:
    'transactionScan.errors.slippageToleranceExceeded', // Raydium
  TransactionBlockhashExpired:
    'transactionScan.errors.transactionBlockhashExpired',
};

/**
 * Gets a user-friendly message from a transaction scan error.
 *
 * @param error - The error of the transaction scan.
 * @param preferences - The user preferences containing locale information.
 * @returns The translated copy for a mapped error code, otherwise the API
 * message, otherwise the unknown error copy.
 */
export function getErrorMessage(
  error: TransactionScanError,
  preferences: Preferences,
): string {
  const translate = i18n(preferences.locale);
  const { code, message } = error;

  const translationKey = code ? ERROR_MESSAGES[code] : undefined;

  if (translationKey) {
    return translate(translationKey as keyof typeof translate);
  }

  return message ?? translate('transactionScan.errors.unknownError');
}
