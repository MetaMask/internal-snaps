import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';
import type { UserInputUiEventHandler } from '../../userInput';

export const ConfirmSignChangeMptOptOutFormNames = {
  Cancel: 'confirm-sign-change-mpt-opt-out-cancel',
  Confirm: 'confirm-sign-change-mpt-opt-out-confirm',
} as const;

export type ConfirmSignChangeMptOptOutFormNames =
  (typeof ConfirmSignChangeMptOptOutFormNames)[keyof typeof ConfirmSignChangeMptOptOutFormNames];

/**
 * Create event handlers for MPT opt-out confirmation.
 *
 * @returns Object containing event handlers.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return createBooleanResolveHandlers(ConfirmSignChangeMptOptOutFormNames);
}
