import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';
import type { UserInputUiEventHandler } from '../../userInput';

export const ConfirmSignTransactionFormNames = {
  Cancel: 'confirm-sign-transaction-cancel',
  Confirm: 'confirm-sign-transaction-confirm',
} as const;

export type ConfirmSignTransactionFormNames =
  (typeof ConfirmSignTransactionFormNames)[keyof typeof ConfirmSignTransactionFormNames];

/**
 * Create event handlers for sign-transaction confirmation.
 *
 * @returns Object containing event handlers.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return createBooleanResolveHandlers(ConfirmSignTransactionFormNames);
}
