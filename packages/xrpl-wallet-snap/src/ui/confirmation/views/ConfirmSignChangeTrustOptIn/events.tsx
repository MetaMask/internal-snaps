import type { UserInputUiEventHandler } from '../../userInput';
import { createBooleanResolveHandlers } from '../../createBooleanResolveHandlers';

export const ConfirmSignChangeTrustOptInFormNames = {
  Cancel: 'confirm-sign-change-trust-opt-in-cancel',
  Confirm: 'confirm-sign-change-trust-opt-in-confirm',
} as const;

export type ConfirmSignChangeTrustOptInFormNames =
  (typeof ConfirmSignChangeTrustOptInFormNames)[keyof typeof ConfirmSignChangeTrustOptInFormNames];

/**
 * Create event handlers for trustline opt-in confirmation.
 *
 * @returns Object containing event handlers.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return createBooleanResolveHandlers(ConfirmSignChangeTrustOptInFormNames);
}
