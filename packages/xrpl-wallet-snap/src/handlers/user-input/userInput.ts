import type { Logger } from '@metamask/snap-networks-utils';
import type { InterfaceContext, UserInputEvent } from '@metamask/snaps-sdk';

import { createEventHandlers as createConfirmSendTransactionEvents } from '../../ui/confirmation/views/ConfirmSendTransaction/events';
import { createEventHandlers as createSignChangeMptOptInEvents } from '../../ui/confirmation/views/ConfirmSignChangeMptOptIn/events';
import { createEventHandlers as createSignChangeMptOptOutEvents } from '../../ui/confirmation/views/ConfirmSignChangeMptOptOut/events';
import { createEventHandlers as createSignChangeTrustOptInEvents } from '../../ui/confirmation/views/ConfirmSignChangeTrustOptIn/events';
import { createEventHandlers as createSignChangeTrustOptOutEvents } from '../../ui/confirmation/views/ConfirmSignChangeTrustOptOut/events';
import { createEventHandlers as createSignTransactionEvents } from '../../ui/confirmation/views/ConfirmSignTransaction/events';
import { createEventHandlers as createMaliciousAcknowledgementEvents } from '../../ui/confirmation/views/MaliciousAcknowledgement/events';
import { createEventHandlers as createDestinationTagEditEvents } from '../../ui/confirmation/views/PaymentReference/events';
import type { UserInputUiEventHandler } from './api';

export class UserInputHandler {
  readonly #logger: Logger;

  constructor({ logger }: { logger: Logger }) {
    this.#logger = logger.withPrefix('[👵 UserInputHandler]');
  }

  /**
   * Dispatches a confirmation UI user-input event to the matching handler.
   *
   * @param args - The request handler args as object.
   * @param args.id - The interface id associated with the event.
   * @param args.event - The event object.
   * @param args.context - The context object.
   * @returns A promise that resolves when the handler finishes.
   */
  async handle({
    id,
    event,
    context,
  }: {
    id: string;
    event: UserInputEvent;
    context: InterfaceContext | null;
  }): Promise<void> {
    this.#logger.debug('[👇 onUserInput]', id, event);

    if (!event.name) {
      return;
    }
    const uiEventHandlers: Record<string, UserInputUiEventHandler> = {
      ...createSignTransactionEvents(),
      ...createSignChangeTrustOptInEvents(),
      ...createSignChangeTrustOptOutEvents(),
      ...createSignChangeMptOptInEvents(),
      ...createSignChangeMptOptOutEvents(),
      ...createConfirmSendTransactionEvents(),
      ...createMaliciousAcknowledgementEvents(),
      ...createDestinationTagEditEvents(),
    };

    /**
     * Using the name of the event, route it to the correct handler
     */
    const handler = uiEventHandlers[event.name];

    if (!handler) {
      return;
    }

    await handler({ id, event, context });
  }
}
