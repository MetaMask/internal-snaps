import type { WalletTx } from '@metamask/bitcoindevkit';
import type { JsonSLIP10Node } from '@metamask/key-tree';
import { SLIP10Node } from '@metamask/key-tree';
import {
  KeyringEvent,
  TransactionStatus,
  TransactionType,
} from '@metamask/keyring-api';
import { emitSnapKeyringEvent } from '@metamask/keyring-snap-sdk';
import {
  toAnalyticsEventStatus,
  toAnalyticsOrigin,
  toAnalyticsStatus,
  toAnalyticsTransactionType,
} from '@metamask/snap-networks-utils';
import type {
  GetClientStatusResult,
  ComponentOrElement,
  GetInterfaceContextResult,
  GetInterfaceStateResult,
  GetPreferencesResult,
  Json,
} from '@metamask/snaps-sdk';
import { DialogType } from '@metamask/snaps-sdk';

import type {
  BitcoinAccount,
  Logger,
  SnapClient,
  TransactionBroadcastEventType,
  TransactionConfirmationEventType,
} from '../entities';
import {
  computeDisplayBalanceSats,
  TrackingSnapEvent,
  networkToCurrencyUnit,
  AssertionError,
} from '../entities';
import {
  addressTypeToCaip,
  networkToCaip19,
  networkToScope,
} from '../handlers';
import { mapToTransaction } from '../handlers/mappings';
import { trackError } from '../utils/errors';
import { formatBtcAmount } from '../utils/format-btc';

export class SnapClientAdapter implements SnapClient {
  readonly #logger: Logger;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  async getPrivateEntropy(derivationPath: string[]): Promise<JsonSLIP10Node> {
    const source = derivationPath[0] === 'm' ? undefined : derivationPath[0];
    const path = ['m', ...derivationPath.slice(1)];

    return snap.request({
      method: 'snap_getBip32Entropy',
      params: {
        path,
        curve: 'secp256k1',
        source,
      },
    });
  }

  async getPublicEntropy(derivationPath: string[]): Promise<SLIP10Node> {
    const slip10 = await this.getPrivateEntropy(derivationPath);
    return (await SLIP10Node.fromJSON(slip10)).neuter();
  }

  async emitAccountBalancesUpdatedEvent(
    accounts: BitcoinAccount[],
  ): Promise<void> {
    const balances = accounts.reduce<
      Record<string, Record<string, { amount: string; unit: string }>>
    >(
      (acc, account) => ({
        ...acc,
        [account.id]: {
          [networkToCaip19[account.network]]: {
            amount: formatBtcAmount(computeDisplayBalanceSats(account)),
            unit: networkToCurrencyUnit[account.network],
          },
        },
      }),
      {},
    );

    return emitSnapKeyringEvent(snap, KeyringEvent.AccountBalancesUpdated, {
      balances,
    });
  }

  async emitAccountTransactionsUpdatedEvent(
    account: BitcoinAccount,
    txs: WalletTx[],
    sendersByTxid?: Map<string, string[]>,
  ): Promise<void> {
    return emitSnapKeyringEvent(snap, KeyringEvent.AccountTransactionsUpdated, {
      transactions: {
        [account.id]: txs.map((tx) =>
          mapToTransaction(
            account,
            tx,
            sendersByTxid?.get(tx.txid.toString()) ?? [],
          ),
        ),
      },
    });
  }

  async createInterface(
    ui: ComponentOrElement,
    context: Record<string, Json>,
  ): Promise<string> {
    return snap.request({
      method: 'snap_createInterface',
      params: { ui, context },
    });
  }

  async updateInterface(
    id: string,
    ui: ComponentOrElement,
    context: Record<string, Json>,
  ): Promise<void> {
    await snap.request({
      method: 'snap_updateInterface',
      params: { id, ui, context },
    });
  }

  async displayInterface<ResolveType>(id: string): Promise<ResolveType | null> {
    return (await snap.request({
      method: 'snap_dialog',
      params: { id },
    })) as unknown as ResolveType;
  }

  async displayConfirmation<ResolveType>(
    id: string,
  ): Promise<ResolveType | null> {
    return (await snap.request({
      method: 'snap_dialog',
      params: { type: DialogType.Confirmation, id },
    })) as unknown as ResolveType;
  }

  async displayUserPrompt<ResolveType>(
    id: string,
  ): Promise<ResolveType | null> {
    return (await snap.request({
      method: 'snap_dialog',
      params: { id },
    })) as unknown as ResolveType;
  }

  async getInterfaceState(id: string): Promise<GetInterfaceStateResult> {
    return snap.request({
      method: 'snap_getInterfaceState',
      params: { id },
    });
  }

  async getInterfaceContext(id: string): Promise<GetInterfaceContextResult> {
    return snap.request({
      method: 'snap_getInterfaceContext',
      params: { id },
    });
  }

  async resolveInterface(id: string, value: Json): Promise<void> {
    await snap.request({
      method: 'snap_resolveInterface',
      params: { id, value },
    });
  }

  /**
   * Schedules a background event.
   *
   * @param options - The options for the background event.
   * @param options.method - The method to call.
   * @param options.params - The params to pass to the method.
   * @param options.duration - The duration to wait before the event is scheduled.
   * @returns A promise that resolves to a string.
   */
  async scheduleBackgroundEvent({
    method,
    params = {},
    duration,
  }: {
    method: string;
    params?: Record<string, Json>;
    duration: string;
  }): Promise<string> {
    return snap.request({
      method: 'snap_scheduleBackgroundEvent',
      params: {
        duration,
        request: {
          method,
          params,
        },
      },
    });
  }

  async cancelBackgroundEvent(id: string): Promise<void> {
    await snap.request({
      method: 'snap_cancelBackgroundEvent',
      params: {
        id,
      },
    });
  }

  async getPreferences(): Promise<GetPreferencesResult> {
    return snap.request({
      method: 'snap_getPreferences',
    });
  }

  async getClientStatus(): Promise<GetClientStatusResult> {
    return snap.request({
      method: 'snap_getClientStatus',
    });
  }

  async emitTrackingEvent(
    eventType: TransactionBroadcastEventType,
    account: BitcoinAccount,
    tx: WalletTx,
    origin: string,
    transactionType: TransactionType,
    transactionStatus?: TransactionStatus,
  ): Promise<void> {
    const transactionKey =
      eventType === TrackingSnapEvent.MissedTransactionsDiscovered
        ? 'transaction_hash'
        : 'tx_id';

    await this.#trackEvent(eventType, () => {
      const impliedStatus = toAnalyticsEventStatus(eventType);

      // A terminal status wins when the caller has one. Otherwise the event
      // reports the status its step implies, and an event outside the lifecycle
      // (such as "Transaction Received") reports none.
      let status: string | undefined = impliedStatus;
      if (transactionStatus !== undefined) {
        status = toAnalyticsStatus(transactionStatus);
      }

      return {
        origin,
        ...toAnalyticsOrigin(origin),
        message: this.#getTrackingMessage(eventType),
        chain_id_caip: networkToScope[account.network],
        account_type: addressTypeToCaip[account.addressType],
        ...(status === undefined ? {} : { status }),
        transaction_type: toAnalyticsTransactionType(transactionType),
        [transactionKey]: tx.txid.toString(),
      };
    });
  }

  async trackTransactionAdded(
    account: BitcoinAccount,
    origin: string,
    transactionType: TransactionType,
  ): Promise<void> {
    await this.#trackConfirmationEvent(
      TrackingSnapEvent.TransactionAdded,
      account,
      origin,
      transactionType,
    );
  }

  async trackTransactionApproved(
    account: BitcoinAccount,
    origin: string,
    transactionType: TransactionType,
  ): Promise<void> {
    await this.#trackConfirmationEvent(
      TrackingSnapEvent.TransactionApproved,
      account,
      origin,
      transactionType,
    );
  }

  async trackTransactionRejected(
    account: BitcoinAccount,
    origin: string,
    transactionType: TransactionType,
  ): Promise<void> {
    await this.#trackConfirmationEvent(
      TrackingSnapEvent.TransactionRejected,
      account,
      origin,
      transactionType,
    );
  }

  /**
   * Tracks a confirmation event, which happens before the transaction is
   * broadcast, so no transaction ID is available yet.
   *
   * @param eventType - The confirmation event type.
   * @param account - The account the transaction belongs to.
   * @param origin - The origin/source that triggered this event.
   * @param transactionType - The classification of the transaction.
   */
  async #trackConfirmationEvent(
    eventType: TransactionConfirmationEventType,
    account: BitcoinAccount,
    origin: string,
    transactionType: TransactionType,
  ): Promise<void> {
    await this.#trackEvent(eventType, () => ({
      origin,
      ...toAnalyticsOrigin(origin),
      message: this.#getTrackingMessage(eventType),
      chain_id_caip: networkToScope[account.network],
      account_type: addressTypeToCaip[account.addressType],
      // Every confirmation event is a lifecycle step, so it always has one.
      status: toAnalyticsEventStatus(eventType),
      transaction_type: toAnalyticsTransactionType(transactionType),
    }));
  }

  /**
   * Sends a tracking event, logging (but not throwing) on failure.
   *
   * Event properties are resolved lazily so that failures while building them
   * are contained and never break the caller's flow.
   *
   * @param eventType - The event type to track.
   * @param getProperties - Resolves the event properties.
   */
  async #trackEvent(
    eventType: TrackingSnapEvent,
    getProperties: () => Record<string, Json>,
  ): Promise<void> {
    try {
      await snap.request({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: eventType,
            properties: getProperties(),
          },
        },
      });
    } catch (error) {
      this.#logger.error(`Failed to track event: ${eventType}`, error);
    }
  }

  /**
   * Resolves the user-facing message for a transaction tracking event.
   *
   * @param eventType - The transaction event type.
   * @returns The event message.
   */
  #getTrackingMessage(
    eventType: TransactionBroadcastEventType | TransactionConfirmationEventType,
  ): string {
    switch (eventType) {
      case TrackingSnapEvent.TransactionAdded:
        return 'Snap transaction added';
      case TrackingSnapEvent.TransactionApproved:
        return 'Snap transaction approved';
      case TrackingSnapEvent.TransactionRejected:
        return 'Snap transaction rejected';
      case TrackingSnapEvent.TransactionFinalized:
        return 'Snap transaction finalized';
      case TrackingSnapEvent.TransactionSubmitted:
        return 'Snap transaction submitted';
      case TrackingSnapEvent.TransactionReorged:
        return 'Snap transaction reorged';
      case TrackingSnapEvent.TransactionReceived:
        return 'Snap transaction received';
      case TrackingSnapEvent.MissedTransactionsDiscovered:
        return 'Snap discovered missed transaction';
      default:
        throw new AssertionError(`Unhandled tracking event type`, {
          eventType,
        });
    }
  }

  async emitTrackingError(error: Error): Promise<void> {
    await trackError(error);
  }

  async startTrace(name: string): Promise<boolean> {
    try {
      await snap.request({
        method: 'snap_startTrace',
        params: {
          name,
        },
      });
      return true;
    } catch (error) {
      this.#logger.error(`Failed to start trace`, error);
      return false;
    }
  }

  async endTrace(name: string): Promise<void> {
    try {
      await snap.request({
        method: 'snap_endTrace',
        params: {
          name,
        },
      });
    } catch (error) {
      this.#logger.error(`Failed to end trace`, error);
    }
  }
}
