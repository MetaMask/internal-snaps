import { parseProofOfOwnershipMessage as parseSharedProofOfOwnershipMessage } from '@metamask/snap-networks-utils';
import type { ProofOfOwnershipMessage } from '@metamask/snap-networks-utils';

import { ValidDestinationTagStruct } from '../../api';
import { XrplAddressStruct } from '../../api/address';
import {
  CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO,
  MAX_IOU,
} from '../../constants';
import type { Transaction } from '../../services/transaction';
import {
  DepositNotAuthorizedException,
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  InvalidDestinationTagException,
  MptHoldingNotFoundException,
  RemoveMptWithNonZeroBalanceException,
  RemoveTrustlineWithNonZeroBalanceException,
  RequiresDestinationTagException,
  TransactionExpireException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
} from '../../services/transaction';
import type { LocalizedMessage } from '../../utils';
import { ChangeTrustOptAction } from './api';

/**
 * TrustSet limit for opt-in / opt-out.
 *
 * Delete always clears (`'0'`). Add uses the request limit, or {@link MAX_IOU}
 * when omitted — never fall through to the builder's `limit ?? '0'` default.
 *
 * @param action - Add or Delete.
 * @param limit - Optional Add limit from the RPC request.
 * @returns Limit string.
 */
export function resolveChangeTrustLimit(
  action: ChangeTrustOptAction,
  limit?: string,
): string {
  if (action === ChangeTrustOptAction.Delete) {
    return '0';
  }
  return limit ?? MAX_IOU;
}

/**
 * Guards the user-approved fee during submit-time transaction refresh.
 *
 * Allows the refreshed fee to be up to
 * {@link CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO} times the fee on
 * {@link params.confirmedTransaction}. Larger increases fail closed.
 *
 * @param params - Confirmed and refreshed transaction pair.
 * @param params.confirmedTransaction - Draft transaction from when the confirmation dialog opened.
 * @param params.refreshedTransaction - Transaction rebuilt after confirmation from fresh on-chain state.
 * @throws {TransactionValidationException} When the refreshed fee exceeds the buffer.
 */
export function assertRefreshedTransactionFeeWithinBuffer(params: {
  confirmedTransaction: Transaction;
  refreshedTransaction: Transaction;
}): void {
  // We only check the fee here, not the operations. That's fine for send and
  // change-trust: the rebuild keeps the same asset, amount and destination from
  // the request, so the only thing that can change is payment vs createAccount
  // (when the destination gets funded/unfunded), and both move the same funds.
  const { confirmedTransaction, refreshedTransaction } = params;
  const maxAllowedFee = confirmedTransaction.fee.multipliedBy(
    CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO,
  );
  if (refreshedTransaction.fee.gt(maxAllowedFee)) {
    throw new TransactionValidationException(
      'Refreshed transaction fee exceeds confirmed fee buffer',
    );
  }
}

/**
 * Maps a displayable transaction validation error to its confirmation banner copy.
 *
 * Shared by send and change-trust confirmations. Unmapped subclasses fall back
 * to `confirmation.txnError.generic`.
 *
 * @param error - The validation error shown in the confirmation banner.
 * @param senderAddress - The sender account address, used to tell destination
 * vs own-account trustline failures apart.
 * @returns The localized message key for the banner subtitle.
 */
export function getTxnErrorMessageKey(
  error: unknown,
  senderAddress: string,
): LocalizedMessage {
  if (error instanceof InvalidDestinationTagException) {
    return 'confirmation.destinationTag.error.invalid';
  }
  if (error instanceof DepositNotAuthorizedException) {
    return 'confirmation.txnError.depositNotAuthorized';
  }
  if (error instanceof InsufficientBalanceException) {
    return 'confirmation.txnError.insufficientBalance';
  }
  if (error instanceof InsufficientBalanceToCoverFeeException) {
    return 'confirmation.txnError.insufficientBalanceToCoverFee';
  }
  if (error instanceof InsufficientBalanceToCoverBaseReserveException) {
    return 'confirmation.txnError.insufficientBalanceToCoverBaseReserve';
  }
  if (error instanceof RequiresDestinationTagException) {
    return 'confirmation.txnError.requireDestTag';
  }
  if (error instanceof InvalidAmountForCreateAccountException) {
    return 'confirmation.txnError.invalidCreateAccountAmount';
  }
  if (error instanceof InvalidAssetForCreateAccountException) {
    return 'confirmation.txnError.invalidCreateAccountAsset';
  }
  if (error instanceof TrustlineNotAuthorizedException) {
    return 'confirmation.txnError.trustlineNotAuthorized';
  }
  if (error instanceof TrustlineNotFoundException) {
    return error.accountAddress === senderAddress
      ? 'confirmation.txnError.trustlineNotFoundOnAccount'
      : 'confirmation.txnError.trustlineNotFound';
  }
  if (error instanceof TrustlineExceedLimitException) {
    return 'confirmation.txnError.trustlineExceedLimit';
  }
  if (error instanceof RemoveTrustlineWithNonZeroBalanceException) {
    return 'confirmation.txnError.trustlineNonZeroBalance';
  }
  if (error instanceof MptHoldingNotFoundException) {
    return error.accountAddress === senderAddress
      ? 'confirmation.txnError.mptHoldingNotFoundOnAccount'
      : 'confirmation.txnError.mptHoldingNotFound';
  }
  if (error instanceof RemoveMptWithNonZeroBalanceException) {
    return 'confirmation.txnError.mptNonZeroBalance';
  }
  if (error instanceof TransactionExpireException) {
    return 'confirmation.txnError.expired';
  }
  return 'confirmation.txnError.generic';
}

/**
 * Validates a destination-tag string via {@link ValidDestinationTagStruct}.
 *
 * @param destinationTag - Raw destination tag from the confirmation UI.
 * @returns Locale error key, or `null` when empty/whitespace or valid.
 */
export function getDestinationTagValidationErrorKey(
  destinationTag: string,
): LocalizedMessage | null {
  if (destinationTag.trim() === '') {
    return null;
  }
  try {
    ValidDestinationTagStruct.create(destinationTag);
    return null;
  } catch {
    return 'confirmation.destinationTag.error.invalid';
  }
}

/**
 * Parses a proof-of-ownership message of format
 * `'metamask:proof-of-ownership:{nonce}:{address}'`.
 * Splits on the last `:` so opaque nonces may contain colons.
 *
 * @param message - The plaintext proof-of-ownership message.
 * @returns The parsed nonce and Xrpl address.
 * @throws Error if the message format is invalid.
 */
export function parseProofOfOwnershipMessage(
  message: string,
): ProofOfOwnershipMessage {
  const proofMessage = parseSharedProofOfOwnershipMessage(message);
  const { address } = proofMessage;

  if (!XrplAddressStruct.is(address)) {
    throw new Error('Invalid Xrpl address in proof-of-ownership message');
  }

  return proofMessage;
}
