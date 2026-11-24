import type { LocalizedMessage } from '@metamask/snap-networks-utils';
import { i18n } from '@metamask/snap-networks-utils';

import { isTransactionDeadlinePassedError } from '../../../services/transaction-scan/isTransactionDeadlinePassedError';
import type { TransactionScanError } from '../../../services/transaction-scan/types';
import type { Preferences } from '../../../types/snap';

/**
 * Maps error codes to user-friendly messages
 */
const ERROR_MESSAGES: Record<string, LocalizedMessage> = {
  // Add Tron-specific error codes here as needed
  GENERAL_INSUFFICIENT_FUNDS: 'transactionScan.errors.insufficientFunds',
  GENERAL_INVALID_ADDRESS: 'transactionScan.errors.invalidAddress',
  UNSUPPORTED_EIP712_MESSAGE: 'transactionScan.errors.unsupportedEIP712Message',
};

/**
 * Gets a user-friendly message from a transaction scan error.
 *
 * @param error - The error of the transaction scan.
 * @param preferences - The user preferences containing locale information.
 * @returns A user-friendly error message, or the original error code if no mapping exists.
 */
export function getErrorMessage(
  error: TransactionScanError,
  preferences: Preferences,
): string {
  const translate = i18n(preferences.locale);

  if (isTransactionDeadlinePassedError(error)) {
    return translate('transactionScan.errors.transactionDeadlinePassed');
  }

  const { code, type, message } = error;

  // Try to find a translation key for the error code
  const translationKey =
    (code && ERROR_MESSAGES[code]) ?? 'transactionScan.errors.unknownError';

  // Fall back to the raw message only when the error code is unknown
  if (message && translationKey === 'transactionScan.errors.unknownError') {
    return message;
  }

  try {
    // An empty error code is not a translation key, so it is returned as is.
    return translationKey ? translate(translationKey) : translationKey;
  } catch {
    // If translation fails, return a descriptive message based on the error
    return type ?? code ?? 'Unknown error';
  }
}
