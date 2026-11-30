import type { UserInputUiEventHandler } from '../../userInput';
import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';

export const ConfirmSignChangeTrustOptOutFormNames = {
  Cancel: 'confirm-sign-change-trust-opt-out-cancel',
  Confirm: 'confirm-sign-change-trust-opt-out-confirm',
} as const;

export type ConfirmSignChangeTrustOptOutFormNames =
  (typeof ConfirmSignChangeTrustOptOutFormNames)[keyof typeof ConfirmSignChangeTrustOptOutFormNames];

/**
 * Create event handlers for trustline opt-out confirmation.
 *
 * @returns Object containing event handlers.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return createBooleanResolveHandlers(ConfirmSignChangeTrustOptOutFormNames);
}
