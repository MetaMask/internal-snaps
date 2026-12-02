import type { UserInputEvent } from '@metamask/snaps-sdk';
import { FormSubmitEventStruct } from '@metamask/snaps-sdk';
import {
  array,
  assert,
  nonempty,
  optional,
  string,
  type,
} from '@metamask/superstruct';
import type { Json } from '@metamask/utils';

import { KnownCaip2ChainIdStruct } from '../../../../api';
import { getDestinationTagValidationErrorKey } from '../../../../handlers/clientRequest/utils';
import type { ConfirmationDataContext } from '../../../../handlers/cronjob/refreshConfirmationContext';
import {
  ConfirmationContextRefresherKey,
  ConfirmationContextRefresherKeyStruct,
  RefreshConfirmationContextHandler,
} from '../../../../handlers/cronjob/refreshConfirmationContext';
import {
  Duration,
  getInterfaceContextIfExists,
  updateInterfaceIfExists,
} from '../../../../utils';
import { ConfirmationInterfaceKeyStruct, FetchStatus } from '../../api';
import type {
  UserInputUiEventHandler,
  UserInputUiEventHandlerContext,
} from '../../userInput';
import { reRenderConfirmation, renderConfirmationView } from '../render';
import { DestinationTagEditFormNames } from './constants';

/**
 * Context fields required to save a destinationTag and restart confirmation refresh.
 */
const PaymentReferenceSaveContextStruct = type({
  scope: KnownCaip2ChainIdStruct,
  interfaceKey: ConfirmationInterfaceKeyStruct,
  backgroundEventId: optional(string()),
  enabledRefresherKeys: nonempty(array(ConfirmationContextRefresherKeyStruct)),
});

/**
 * Opens the destinationTag edit screen from send confirmation.
 *
 * @param options - The user input handler context.
 */
async function onOpenClick(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, context } = options;
  if (!context) {
    return;
  }
  await reRenderConfirmation(id, context, {
    destinationTagScreen: true,
    destinationTagError: null,
    destinationTagDraft: null,
  });
}

/**
 * Reads the destinationTag field from a form submit event.
 *
 * @param event - The form submit event.
 * @returns Trimmed destinationTag string, or empty when absent.
 */
function destinationTagFromSubmitEvent(event: UserInputEvent): string {
  if (!FormSubmitEventStruct.is(event)) {
    return '';
  }

  const value = event.value[DestinationTagEditFormNames.Input];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Saves the destinationTag onto confirmation context and restarts the open-time
 * preference-enabled refreshers so clearing a required destinationTag cannot leave
 * Confirm enabled on a stale success.
 *
 * @param options - The user input handler context.
 */
async function onSaveSubmit(
  options: UserInputUiEventHandlerContext,
): Promise<void> {
  const { id, event, context } = options;
  if (!context) {
    return;
  }

  const destinationTag = destinationTagFromSubmitEvent(event);
  const destinationTagValidationError =
    getDestinationTagValidationErrorKey(destinationTag);
  if (destinationTagValidationError) {
    // Keep the submitted text in `destinationTagDraft` so the input is not reset, without
    // committing it as the saved destinationTag (Back must not persist drafts).
    await reRenderConfirmation(id, context, {
      destinationTagDraft: destinationTag,
      destinationTagError: destinationTagValidationError,
    });
    return;
  }

  // Prefer the latest interface snapshot — click-time `context` can lag a
  // prices/scan write between Open and Save.
  const interfaceContext =
    await getInterfaceContextIfExists<ConfirmationDataContext>(id);
  const baseContext = interfaceContext ?? context;

  try {
    assert(baseContext, PaymentReferenceSaveContextStruct);

    const { scope, interfaceKey, backgroundEventId, enabledRefresherKeys } =
      baseContext;

    // Only reset slices that were preference-enabled at open.
    const nextContext: Record<string, Json> = {
      ...baseContext,
      destinationTag,
      destinationTagDraft: null,
      destinationTagScreen: false,
      destinationTagError: null,
      // Clear any prior banner; the restarted transaction refresher will set a
      // new error (e.g. requireDestTag again) or leave it cleared on success.
      errorMessage: null,
    };
    if (
      enabledRefresherKeys.includes(ConfirmationContextRefresherKey.Transaction)
    ) {
      nextContext.transactionsFetchStatus = FetchStatus.Fetched;
    }
    if (enabledRefresherKeys.includes(ConfirmationContextRefresherKey.Scan)) {
      nextContext.scanFetchStatus = FetchStatus.Fetching;
    }

    const nextBackgroundEventId =
      await RefreshConfirmationContextHandler.scheduleBackgroundEvent(
        {
          scope,
          interfaceId: id,
          interfaceKey,
          refresherKeys: enabledRefresherKeys,
        },
        Duration.OneSecond,
        { replaceEventId: backgroundEventId },
      );

    const contextWithEventId = {
      ...nextContext,
      backgroundEventId: nextBackgroundEventId,
    };
    await updateInterfaceIfExists(
      id,
      renderConfirmationView(interfaceKey, contextWithEventId),
      contextWithEventId,
    );
  } catch {
    await reRenderConfirmation(id, baseContext, {
      destinationTagScreen: true,
      destinationTagDraft: destinationTag,
      destinationTagError: 'confirmation.destinationTag.error.saveFailed',
    });
  }
}

/**
 * Returns from the destinationTag edit screen to the confirmation view without
 * committing any in-progress draft.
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
    destinationTagScreen: false,
    destinationTagError: null,
    destinationTagDraft: null,
  });
}

/**
 * Create destinationTag-edit event handlers for send confirmation.
 *
 * @returns Object containing event handlers keyed by form element name.
 */
export function createEventHandlers(): Record<string, UserInputUiEventHandler> {
  return {
    [DestinationTagEditFormNames.Open]: onOpenClick,
    [DestinationTagEditFormNames.Form]: onSaveSubmit,
    [DestinationTagEditFormNames.Back]: onBackClick,
  };
}
