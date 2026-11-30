import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';
import type { UserInputUiEventHandler } from '../../userInput';

export const ConfirmSignChangeMptOptInFormNames = {
  Cancel: 'confirm-sign-change-mpt-opt-in-cancel',
  Confirm: 'confirm-sign-change-mpt-opt-in-confirm',
} as const;

export type ConfirmSignChangeMptOptInFormNames =
  (typeof ConfirmSignChangeMptOptInFormNames)[keyof typeof ConfirmSignChangeMptOptInFormNames];

/**
 * Create event handlers for MPT opt-in confirmation.
 *
 * @returns Object containing event handlers.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return createBooleanResolveHandlers(ConfirmSignChangeMptOptInFormNames);
}
