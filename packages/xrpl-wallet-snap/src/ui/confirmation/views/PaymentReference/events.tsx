import type {
  UserInputUiEventHandler,
  UserInputUiEventHandlerContext,
} from '../../userInput';
import { reRenderConfirmation } from '../render';
import { DestinationTagEditFormNames } from './constants';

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
 * Saves the destinationTag onto confirmation context and restarts the open-time
 * preference-enabled refreshers so clearing a required destinationTag cannot leave
 * Confirm enabled on a stale success.
 *
 * @param _options - The user input handler context.
 */
async function onSaveSubmit(
  _options: UserInputUiEventHandlerContext,
): Promise<void> {
  // TODO: Implement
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
