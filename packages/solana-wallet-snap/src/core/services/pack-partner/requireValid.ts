import { InvalidParamsError } from '@metamask/snaps-sdk';

/**
 * Reject inconclusive checks; no fallback to the generic transaction signer.
 *
 * @param condition - The condition required to sign.
 * @param message - Reason for rejecting the transaction.
 */
export function requireValid(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new InvalidParamsError(`Pack Partner: ${message}`) as Error;
  }
}
