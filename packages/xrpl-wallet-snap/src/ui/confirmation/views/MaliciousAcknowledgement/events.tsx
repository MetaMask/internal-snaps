import type { InputChangeEvent } from '@metamask/snaps-sdk';

import type {
  UserInputUiEventHandler,
  UserInputUiEventHandlerContext,
} from '../../userInput';
import { resolveInterface } from '../../../../utils';
import { ConfirmationInterfaceKey } from '../../api';
import type { FetchStatus } from '../../api';
import {
  getPaymentReferenceFromContext,
  shouldDisableConfirmation,
} from '../../utils';
import { reRenderConfirmation } from '../render';
import { MaliciousAcknowledgementFormNames } from './constants';

/**
 * Opens the malicious acknowledgement screen when the user clicks "Review alerts".
 *
 * @param options - The user input handler context.
 */
async function onReviewClick(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, context } = options;
  if (!context) {
    return;
  }
  await reRenderConfirmation(id, context, {
    acknowledgementScreen: true,
    acknowledged: false,
  });
}

/**
 * Tracks the risk-acknowledgement checkbox so the "Confirm" button can enable.
 *
 * @param options - The user input handler context.
 */
async function onAcknowledgeChange(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, event, context } = options;
  if (!context) {
    return;
  }
  const acknowledged = Boolean((event as InputChangeEvent).value);
  await reRenderConfirmation(id, context, { acknowledged });
}

/**
 * Confirms the transaction after the user acknowledged the malicious-scan risk.
 *
 * The proceed button is already disabled in the UI until the box is checked;
 * this re-checks `acknowledged` defensively so we never resolve the interface
 * for an unacknowledged risk.
 *
 * It also re-applies the confirmation footer's block guard: while the user was
 * on the acknowledgement screen, a background refresher may have invalidated the
 * transaction (failed re-validation) or left the scan pending. Rather than
 * silently swallowing the click, we send the user back to the confirmation view
 * where the disabled Confirm button and the validation/scan banner explain why they can't proceed.
 *
 * @param options - The user input handler context.
 */
async function onProceedClick(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, context } = options;
  if (context?.acknowledged !== true) {
    return;
  }

  if (
    shouldDisableConfirmation({
      scanFetchStatus: context.scanFetchStatus as FetchStatus | undefined,
      transactionsFetchStatus: context.transactionsFetchStatus as
        | FetchStatus
        | undefined,
    })
  ) {
    await reRenderConfirmation(id, context, {
      acknowledgementScreen: false,
      acknowledged: false,
    });
    return;
  }

  // Confirm-send needs the UI destinationTag in the dialog result; other flows keep a boolean.
  if (
    context.interfaceKey === ConfirmationInterfaceKey.ConfirmSendTransaction
  ) {
    await resolveInterface(id, {
      confirmed: true,
      destinationTag: getPaymentReferenceFromContext(context),
    });
    return;
  }

  await resolveInterface(id, true);
}

/**
 * Returns from the acknowledgement screen to the confirmation view.
 *
 * @param options - The user input handler context.
 */
async function onBackClick(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, context } = options;
  if (!context) {
    return;
  }
  await reRenderConfirmation(id, context, {
    acknowledgementScreen: false,
    acknowledged: false,
  });
}

/**
 * Create the shared malicious-acknowledgement event handlers.
 *
 * @returns Object containing event handlers keyed by form element name.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return {
    [MaliciousAcknowledgementFormNames.Review]: onReviewClick,
    [MaliciousAcknowledgementFormNames.Acknowledge]: onAcknowledgeChange,
    [MaliciousAcknowledgementFormNames.Proceed]: onProceedClick,
    [MaliciousAcknowledgementFormNames.Back]: onBackClick,
  };
}
