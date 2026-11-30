import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';
import type { UserInputUiEventHandler } from '../../userInput';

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
