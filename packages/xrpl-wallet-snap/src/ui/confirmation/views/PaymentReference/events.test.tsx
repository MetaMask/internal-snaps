import {
  getInterfaceContextIfExists,
  updateInterfaceIfExists,
} from '@metamask/snap-networks-utils';
import * as SnapUtils from '@metamask/snap-networks-utils';
import type { UserInputEvent } from '@metamask/snaps-sdk';
import { UserInputEventType } from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';

import {
  ConfirmationContextRefresherKey,
  RefreshConfirmationContextHandler,
} from '../../../../handlers/cronjob/refreshConfirmationContext';
import { ConfirmationInterfaceKey, FetchStatus } from '../../api';
import { renderConfirmationView } from '../render';
import * as ConfirmationRender from '../render';
import { DestinationTagEditFormNames } from './constants';
import { createEventHandlers } from './events';

const formSubmitEvent = (paymentReference: string): UserInputEvent => ({
  type: UserInputEventType.FormSubmitEvent,
  name: DestinationTagEditFormNames.Form,
  value: { [DestinationTagEditFormNames.Input]: paymentReference },
});

const buttonEvent = (name: string): UserInputEvent => ({
  type: UserInputEventType.ButtonClickEvent,
  name,
});

const allRefresherKeys = [
  ConfirmationContextRefresherKey.Prices,
  ConfirmationContextRefresherKey.Scan,
  ConfirmationContextRefresherKey.Transaction,
];

const scheduleArgs = {
  scope: 'xrpl:0',
  interfaceId: 'interface-id',
  interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
  refresherKeys: allRefresherKeys,
};

const liveSendContext = {
  interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
  scope: 'xrpl:0',
  transaction: 'xdr',
  accountId: 'account-id',
  transactionsFetchStatus: FetchStatus.Fetched,
  enabledRefresherKeys: allRefresherKeys,
  backgroundEventId: 'live-event',
};

describe('PaymentReference event handlers', () => {
  const handlers = createEventHandlers();
  let scheduleSpy: Mock<
    typeof RefreshConfirmationContextHandler.scheduleBackgroundEvent
  >;

  beforeEach(() => {
    vi.spyOn(SnapUtils, 'getInterfaceContextIfExists').mockResolvedValue(null);
    vi.spyOn(SnapUtils, 'updateInterfaceIfExists').mockResolvedValue(true);
    vi.spyOn(
      ConfirmationRender.confirmationRender,
      'renderConfirmationView',
    ).mockReturnValue(
      'RENDERED' as unknown as ReturnType<typeof renderConfirmationView>,
    );
    vi.clearAllMocks();
    scheduleSpy = vi
      .spyOn(RefreshConfirmationContextHandler, 'scheduleBackgroundEvent')
      .mockResolvedValue('new-event-id');
    vi.mocked(getInterfaceContextIfExists).mockResolvedValue(null);
    vi.mocked(
      ConfirmationRender.confirmationRender.renderConfirmationView,
    ).mockReturnValue(
      'RENDERED' as unknown as ReturnType<typeof renderConfirmationView>,
    );
  });

  afterEach(() => {
    scheduleSpy.mockRestore();
  });

  describe('Open', () => {
    it('shows the destination tag editor without cancelling cron', async () => {
      await handlers[DestinationTagEditFormNames.Open]?.({
        id: 'interface-id',
        event: buttonEvent(DestinationTagEditFormNames.Open),
        context: {
          interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
          errorMessage: 'confirmation.txnError.requireDestTag',
          backgroundEventId: 'live-event',
          destinationTagDraft: 'stale-draft',
        },
      });

      expect(getInterfaceContextIfExists).not.toHaveBeenCalled();
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTagScreen: true,
          destinationTagError: null,
          destinationTagDraft: null,
          backgroundEventId: 'live-event',
        }),
      );
    });

    it('no-ops when context is missing', async () => {
      await handlers[DestinationTagEditFormNames.Open]?.({
        id: 'interface-id',
        event: buttonEvent(DestinationTagEditFormNames.Open),
        context: null,
      });

      expect(updateInterfaceIfExists).not.toHaveBeenCalled();
    });
  });

  describe('Save', () => {
    it('restarts open-time enabled refresher keys using the latest event id', async () => {
      vi.mocked(getInterfaceContextIfExists).mockResolvedValue({
        ...liveSendContext,
        backgroundEventId: 'latest-event',
      });

      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('4242'),
        context: {
          ...liveSendContext,
          transactionsFetchStatus: FetchStatus.Error,
          errorMessage: 'confirmation.txnError.requireDestTag',
          backgroundEventId: 'stale-click-event',
        },
      });

      expect(scheduleSpy).toHaveBeenCalledWith(
        scheduleArgs,
        expect.anything(),
        { replaceEventId: 'latest-event' },
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '4242',
          destinationTagDraft: null,
          destinationTagScreen: false,
          errorMessage: null,
          transactionsFetchStatus: FetchStatus.Fetched,
          scanFetchStatus: FetchStatus.Fetching,
          backgroundEventId: 'new-event-id',
        }),
      );
    });

    it('schedules only preference-enabled keys from the open-time snapshot', async () => {
      const transactionOnly = [ConfirmationContextRefresherKey.Transaction];
      vi.mocked(getInterfaceContextIfExists).mockResolvedValue({
        ...liveSendContext,
        transactionsFetchStatus: FetchStatus.Error,
        enabledRefresherKeys: transactionOnly,
      });

      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('42'),
        context: {
          ...liveSendContext,
          transactionsFetchStatus: FetchStatus.Error,
        },
      });

      expect(scheduleSpy).toHaveBeenCalledWith(
        {
          ...scheduleArgs,
          refresherKeys: transactionOnly,
        },
        expect.anything(),
        { replaceEventId: 'live-event' },
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '42',
          transactionsFetchStatus: FetchStatus.Fetched,
          backgroundEventId: 'new-event-id',
        }),
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.not.objectContaining({
          scanFetchStatus: FetchStatus.Fetching,
        }),
      );
    });

    it('replaces the live event id during an in-flight tick so cron ownership aborts', async () => {
      // Click/open still see the in-flight tick id; Save must cancel that id and
      // persist a new one so the orphan tick observes ownership loss.
      vi.mocked(getInterfaceContextIfExists).mockResolvedValue({
        ...liveSendContext,
        scanFetchStatus: FetchStatus.Fetched,
        destinationTagScreen: true,
        backgroundEventId: 'in-flight-tick-event',
      });

      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('99'),
        context: {
          ...liveSendContext,
          scanFetchStatus: FetchStatus.Fetched,
          destinationTagScreen: true,
          backgroundEventId: 'in-flight-tick-event',
        },
      });

      expect(scheduleSpy).toHaveBeenCalledWith(
        scheduleArgs,
        expect.anything(),
        { replaceEventId: 'in-flight-tick-event' },
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '99',
          destinationTagScreen: false,
          backgroundEventId: 'new-event-id',
        }),
      );
    });

    it('restarts when clearing a destination tag so Confirm cannot stay enabled on stale success', async () => {
      vi.mocked(getInterfaceContextIfExists).mockResolvedValue({
        ...liveSendContext,
        scanFetchStatus: FetchStatus.Fetched,
        destinationTag: '4242',
      });

      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent(''),
        context: {
          ...liveSendContext,
          scanFetchStatus: FetchStatus.Fetched,
          destinationTag: '4242',
        },
      });

      expect(scheduleSpy).toHaveBeenCalledWith(
        scheduleArgs,
        expect.anything(),
        { replaceEventId: 'live-event' },
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '',
          destinationTagScreen: false,
          scanFetchStatus: FetchStatus.Fetching,
          backgroundEventId: 'new-event-id',
        }),
      );
    });

    it('keeps a draft and shows validation error without committing or rescheduling', async () => {
      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('not-a-tag'),
        context: {
          ...liveSendContext,
          destinationTag: '1234',
          errorMessage: 'confirmation.txnError.requireDestTag',
          transactionsFetchStatus: FetchStatus.Error,
        },
      });

      expect(scheduleSpy).not.toHaveBeenCalled();
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '1234',
          destinationTagDraft: 'not-a-tag',
          destinationTagError: 'confirmation.destinationTag.error.invalid',
        }),
      );
    });

    it('shows a save error when context cannot restart refresh', async () => {
      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('555'),
        context: {
          interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
          scope: 'xrpl:0',
        },
      });

      expect(scheduleSpy).not.toHaveBeenCalled();
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTagScreen: true,
          destinationTagDraft: '555',
          destinationTagError: 'confirmation.destinationTag.error.saveFailed',
        }),
      );
      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.not.objectContaining({
          destinationTag: '555',
        }),
      );
    });

    it('shows a save error when scheduling fails', async () => {
      vi.mocked(getInterfaceContextIfExists).mockResolvedValue(liveSendContext);
      scheduleSpy.mockRejectedValueOnce(new Error('schedule failed'));

      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('4242'),
        context: liveSendContext,
      });

      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTagScreen: true,
          destinationTagDraft: '4242',
          destinationTagError: 'confirmation.destinationTag.error.saveFailed',
        }),
      );
    });

    it('no-ops when context is missing', async () => {
      await handlers[DestinationTagEditFormNames.Form]?.({
        id: 'interface-id',
        event: formSubmitEvent('4242'),
        context: null,
      });

      expect(scheduleSpy).not.toHaveBeenCalled();
      expect(updateInterfaceIfExists).not.toHaveBeenCalled();
    });
  });

  describe('Back', () => {
    it('closes the editor without committing the draft destination tag', async () => {
      await handlers[DestinationTagEditFormNames.Back]?.({
        id: 'interface-id',
        event: buttonEvent(DestinationTagEditFormNames.Back),
        context: {
          interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
          destinationTag: '1234',
          destinationTagDraft: 'unsaved-draft',
          destinationTagError: 'confirmation.destinationTag.error.invalid',
          destinationTagScreen: true,
        },
      });

      expect(updateInterfaceIfExists).toHaveBeenCalledWith(
        'interface-id',
        'RENDERED',
        expect.objectContaining({
          destinationTag: '1234',
          destinationTagDraft: null,
          destinationTagError: null,
          destinationTagScreen: false,
        }),
      );
    });

    it('no-ops when context is missing', async () => {
      await handlers[DestinationTagEditFormNames.Back]?.({
        id: 'interface-id',
        event: buttonEvent(DestinationTagEditFormNames.Back),
        context: null,
      });

      expect(updateInterfaceIfExists).not.toHaveBeenCalled();
    });
  });
});
