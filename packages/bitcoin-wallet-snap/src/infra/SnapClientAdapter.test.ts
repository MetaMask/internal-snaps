import type { Amount, WalletTx } from '@metamask/bitcoindevkit';
import type { JsonSLIP10Node } from '@metamask/key-tree';
import { SLIP10Node } from '@metamask/key-tree';
import {
  KeyringEvent,
  TransactionStatus,
  TransactionType,
} from '@metamask/keyring-api';
import { SNAP_ACCOUNT_TYPE } from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import { DialogType, getJsonError } from '@metamask/snaps-sdk';
import { mock } from 'vitest-mock-extended';

import type {
  BitcoinAccount,
  Logger,
  TransactionBroadcastEventType,
} from '../entities';
import { AssertionError, TrackingSnapEvent } from '../entities';
import logger from '../utils/logger';
import { SnapClientAdapter } from './SnapClientAdapter';

const setupTest = () => {
  const mockLogger = mock<Logger>();
  const mockRequest = vi.fn();
  const snapClient = new SnapClientAdapter(mockLogger);

  Object.defineProperty(globalThis, 'snap', {
    configurable: true,
    value: { request: mockRequest },
    writable: true,
  });

  return {
    snapClient,
    mockLogger,
    mockRequest,
    mockTrackingLogger: vi.mocked(logger),
  };
};

describe('SnapClientAdapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('emitTrackingEvent', () => {
    it("doesn't throw and logs when event tracking fails", async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const trackingError = new Error('event tracking failed');
      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });
      mockRequest.mockRejectedValue(trackingError);

      expect(
        await snapClient.emitTrackingEvent(
          TrackingSnapEvent.TransactionReceived,
          account,
          tx,
          'metamask',
          TransactionType.Receive,
        ),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.TransactionReceived,
            properties: {
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              message: 'Snap transaction received',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              account_type: SNAP_ACCOUNT_TYPE,
              transaction_type: 'receive',
              tx_id: 'txid-123',
            },
          },
        },
      });

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Transaction Received',
        trackingError,
      );
    });

    it('emits transaction_hash for MissedTransactionsDiscovered', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });
      mockRequest.mockResolvedValue(undefined);

      expect(
        await snapClient.emitTrackingEvent(
          TrackingSnapEvent.MissedTransactionsDiscovered,
          account,
          tx,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.MissedTransactionsDiscovered,
            properties: {
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              message: 'Snap discovered missed transaction',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              account_type: SNAP_ACCOUNT_TYPE,
              transaction_type: 'simpleSend',
              transaction_hash: 'txid-123',
            },
          },
        },
      });

      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('includes status when provided', async () => {
      const { snapClient, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });
      mockRequest.mockResolvedValue(undefined);

      await snapClient.emitTrackingEvent(
        TrackingSnapEvent.TransactionFinalized,
        account,
        tx,
        'metamask',
        TransactionType.Send,
        TransactionStatus.Confirmed,
      );

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.TransactionFinalized,
            properties: {
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              message: 'Snap transaction finalized',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              account_type: SNAP_ACCOUNT_TYPE,
              transaction_type: 'simpleSend',
              status: 'confirmed',
              tx_id: 'txid-123',
            },
          },
        },
      });
    });

    it('reports the status the event implies when no status is provided', async () => {
      const { snapClient, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });
      mockRequest.mockResolvedValue(undefined);

      await snapClient.emitTrackingEvent(
        TrackingSnapEvent.TransactionSubmitted,
        account,
        tx,
        'metamask',
        TransactionType.Send,
      );

      const { properties } = mockRequest.mock.calls[0]?.[0]?.params.event ?? {};
      expect(properties).toHaveProperty('status', 'submitted');
    });

    it("doesn't throw and logs when building properties fails", async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const propertyError = new Error('failed to serialize txid');
      const tx = mock<WalletTx>({
        txid: {
          toString: () => {
            throw propertyError;
          },
        },
      });

      expect(
        await snapClient.emitTrackingEvent(
          TrackingSnapEvent.TransactionReceived,
          account,
          tx,
          'metamask',
          TransactionType.Receive,
        ),
      ).toBeUndefined();

      expect(mockRequest).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Transaction Received',
        propertyError,
      );
    });

    it('rejects pre-broadcast confirmation events at compile time', async () => {
      const { snapClient } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });

      expect(
        await snapClient.emitTrackingEvent(
          // @ts-expect-error - Transaction Added carries no tx_id, so it must
          // not be routable through the post-broadcast payload path.
          TrackingSnapEvent.TransactionAdded,
          account,
          tx,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();
    });
  });

  describe('trackTransactionAdded', () => {
    it('emits a Transaction Added event without a transaction id', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      mockRequest.mockResolvedValue(undefined);

      expect(
        await snapClient.trackTransactionAdded(
          account,
          'https://dapp.test',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.TransactionAdded,
            properties: {
              origin: 'https://dapp.test',
              referrer: 'https://dapp.test',
              source: 'dapp',
              message: 'Snap transaction added',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              account_type: SNAP_ACCOUNT_TYPE,
              status: 'unapproved',
              transaction_type: 'simpleSend',
            },
          },
        },
      });
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it("doesn't throw and logs when tracking fails", async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const trackingError = new Error('event tracking failed');
      mockRequest.mockRejectedValue(trackingError);

      expect(
        await snapClient.trackTransactionAdded(
          account,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Transaction Added',
        trackingError,
      );
    });
  });

  describe('trackTransactionApproved', () => {
    it('emits a Transaction Approved event without a transaction id', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'testnet',
        addressType: 'p2tr',
      });
      mockRequest.mockResolvedValue(undefined);

      expect(
        await snapClient.trackTransactionApproved(
          account,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.TransactionApproved,
            properties: {
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              message: 'Snap transaction approved',
              chain_id_caip: 'bip122:000000000933ea01ad0ee984209779ba',
              account_type: SNAP_ACCOUNT_TYPE,
              status: 'submitted',
              transaction_type: 'simpleSend',
            },
          },
        },
      });
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it("doesn't throw and logs when tracking fails", async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const trackingError = new Error('event tracking failed');
      mockRequest.mockRejectedValue(trackingError);

      expect(
        await snapClient.trackTransactionApproved(
          account,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Transaction Approved',
        trackingError,
      );
    });
  });

  describe('trackTransactionRejected', () => {
    it('emits a Transaction Rejected event without a transaction id', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      mockRequest.mockResolvedValue(undefined);

      expect(
        await snapClient.trackTransactionRejected(
          account,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event: TrackingSnapEvent.TransactionRejected,
            properties: {
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              message: 'Snap transaction rejected',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              account_type: SNAP_ACCOUNT_TYPE,
              status: 'rejected',
              transaction_type: 'simpleSend',
            },
          },
        },
      });
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it("doesn't throw and logs when tracking fails", async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const trackingError = new Error('event tracking failed');
      mockRequest.mockRejectedValue(trackingError);

      expect(
        await snapClient.trackTransactionRejected(
          account,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Transaction Rejected',
        trackingError,
      );
    });
  });

  describe('emitTrackingError', () => {
    it('sends the tracking error payload to the snap client', async () => {
      const { snapClient, mockRequest, mockTrackingLogger } = setupTest();

      const error = new Error('boom');
      mockRequest.mockResolvedValue(undefined);

      expect(await snapClient.emitTrackingError(error)).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: { error: getJsonError(error) },
      });
      expect(mockTrackingLogger.error).not.toHaveBeenCalled();
    });

    it("doesn't break execution when error tracking fails", async () => {
      const { snapClient, mockRequest, mockTrackingLogger } = setupTest();

      const error = new Error('boom');
      const trackingError = new Error('track failed');
      mockRequest.mockRejectedValue(trackingError);

      expect(await snapClient.emitTrackingError(error)).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: { error: getJsonError(error) },
      });
      expect(mockTrackingLogger.error).toHaveBeenCalledWith(
        { error: trackingError },
        'Failed to track error',
      );
    });
  });

  describe('startTrace', () => {
    it('returns false and logs when starting a trace fails', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const traceError = new Error('trace failed');
      mockRequest.mockRejectedValue(traceError);

      expect(await snapClient.startTrace('Create Bitcoin Account')).toBe(false);

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_startTrace',
        params: {
          name: 'Create Bitcoin Account',
        },
      });
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to start trace',
        traceError,
      );
    });
  });

  describe('endTrace', () => {
    it('does not throw and logs when ending a trace fails', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();

      const traceError = new Error('trace end failed');
      mockRequest.mockRejectedValue(traceError);

      expect(
        await snapClient.endTrace('Create Bitcoin Account'),
      ).toBeUndefined();

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_endTrace',
        params: {
          name: 'Create Bitcoin Account',
        },
      });
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to end trace',
        traceError,
      );
    });
  });

  describe('emitAccountBalancesUpdatedEvent', () => {
    it.each([
      [1n, '0.00000001'],
      [77n, '0.00000077'],
    ])('emits a decimal balance for %s satoshis', async (satoshis, amount) => {
      const { snapClient, mockRequest } = setupTest();
      const account = mock<BitcoinAccount>({
        id: 'small-balance',
        network: 'bitcoin',
        balance: {
          trusted_spendable: { to_sat: vi.fn().mockReturnValue(satoshis) },
        },
        listUnspent: () => [],
      });

      await snapClient.emitAccountBalancesUpdatedEvent([account]);

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_manageAccounts',
        params: {
          method: KeyringEvent.AccountBalancesUpdated,
          params: {
            balances: {
              [account.id]: {
                'bip122:000000000019d6689c085ae165831e93/slip44:0': {
                  amount,
                  unit: 'BTC',
                },
              },
            },
          },
        },
      });
    });
  });

  describe('emitAccountTransactionsUpdatedEvent', () => {
    const createWalletTx = (txid: string): WalletTx =>
      mock<WalletTx>({
        txid: { toString: () => txid },
        tx: { output: [] },
        chain_position: { is_confirmed: false },
      });

    /**
     * Creates an account whose transactions are treated as receives, so the
     * mapper takes the counterparty path under test.
     *
     * @returns A mocked Bitcoin account receiving funds.
     */
    const createReceiveAccount = (): BitcoinAccount => {
      const account = mock<BitcoinAccount>({
        id: 'account-1',
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const receivedAmount = mock<Amount>();
      receivedAmount.to_btc.mockReturnValue(0);
      account.sentAndReceived.mockReturnValue([receivedAmount, mock<Amount>()]);
      account.isMine.mockReturnValue(true);
      return account;
    };

    it('maps senders onto the emitted transactions', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(undefined);

      await snapClient.emitAccountTransactionsUpdatedEvent(
        createReceiveAccount(),
        [createWalletTx('txid-receive')],
        new Map([['txid-receive', ['bc1qsender']]]),
      );

      const emitted = mockRequest.mock.calls[0]?.[0] as {
        params: {
          params: {
            transactions: Record<string, { from: { address: string }[] }[]>;
          };
        };
      };
      expect(
        emitted.params.params.transactions['account-1']?.[0]?.from,
      ).toStrictEqual([
        {
          address: 'bc1qsender',
          asset: {
            amount: '0',
            fungible: true,
            unit: 'BTC',
            type: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          },
        },
      ]);
    });

    it('emits transactions without a counterparty when no senders are given', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(undefined);

      await snapClient.emitAccountTransactionsUpdatedEvent(
        createReceiveAccount(),
        [createWalletTx('txid-receive')],
      );

      const emitted = mockRequest.mock.calls[0]?.[0] as {
        params: {
          params: {
            transactions: Record<string, { from: unknown[] }[]>;
          };
        };
      };
      expect(
        emitted.params.params.transactions['account-1']?.[0]?.from,
      ).toStrictEqual([]);
    });
  });

  describe('getPrivateEntropy', () => {
    it('requests entropy from the root path when the path starts with m', async () => {
      const { snapClient, mockRequest } = setupTest();
      const slip10 = { privateKey: 'key' };
      mockRequest.mockResolvedValue(slip10);

      expect(await snapClient.getPrivateEntropy(['m', "84'", "0'", "0'"])).toBe(
        slip10,
      );
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getBip32Entropy',
        params: {
          path: ['m', "84'", "0'", "0'"],
          curve: 'secp256k1',
          source: undefined,
        },
      });
    });

    it('uses the first path segment as the entropy source', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue({ privateKey: 'key' });

      await snapClient.getPrivateEntropy(['entropy-source', "84'"]);

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getBip32Entropy',
        params: {
          path: ['m', "84'"],
          curve: 'secp256k1',
          source: 'entropy-source',
        },
      });
    });
  });

  describe('getPublicEntropy', () => {
    it('neuters the private entropy node', async () => {
      const { snapClient } = setupTest();
      const privateEntropy = mock<JsonSLIP10Node>();
      const publicEntropy = mock<SLIP10Node>();
      const slip10 = mock<SLIP10Node>();
      slip10.neuter.mockReturnValue(publicEntropy);
      vi.spyOn(snapClient, 'getPrivateEntropy').mockResolvedValue(
        privateEntropy,
      );
      vi.spyOn(SLIP10Node, 'fromJSON').mockResolvedValue(slip10);

      expect(await snapClient.getPublicEntropy(['m', "84'"])).toBe(
        publicEntropy,
      );
      expect(snapClient.getPrivateEntropy).toHaveBeenCalledWith(['m', "84'"]);
      expect(SLIP10Node.fromJSON).toHaveBeenCalledWith(privateEntropy);
      expect(slip10.neuter).toHaveBeenCalledTimes(1);
    });
  });

  describe('interface methods', () => {
    it('creates an interface', async () => {
      const { snapClient, mockRequest } = setupTest();
      const ui = mock<ComponentOrElement>();
      const context = { key: 'value' };
      mockRequest.mockResolvedValue('interface-id');

      expect(await snapClient.createInterface(ui, context)).toBe(
        'interface-id',
      );
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_createInterface',
        params: { ui, context },
      });
    });

    it('updates an interface', async () => {
      const { snapClient, mockRequest } = setupTest();
      const ui = mock<ComponentOrElement>();
      const context = { key: 'value' };
      mockRequest.mockResolvedValue(undefined);

      await snapClient.updateInterface('interface-id', ui, context);

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_updateInterface',
        params: { id: 'interface-id', ui, context },
      });
    });

    it('displays an interface', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue({ approved: true });

      expect(await snapClient.displayInterface('interface-id')).toStrictEqual({
        approved: true,
      });
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_dialog',
        params: { id: 'interface-id' },
      });
    });

    it('displays a confirmation', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(true);

      expect(await snapClient.displayConfirmation('interface-id')).toBe(true);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_dialog',
        params: { type: DialogType.Confirmation, id: 'interface-id' },
      });
    });

    it('displays a user prompt', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue('answer');

      expect(await snapClient.displayUserPrompt('interface-id')).toBe('answer');
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_dialog',
        params: { id: 'interface-id' },
      });
    });

    it('gets the interface state', async () => {
      const { snapClient, mockRequest } = setupTest();
      const state = { key: 'value' };
      mockRequest.mockResolvedValue(state);

      expect(await snapClient.getInterfaceState('interface-id')).toBe(state);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getInterfaceState',
        params: { id: 'interface-id' },
      });
    });

    it('gets the interface context', async () => {
      const { snapClient, mockRequest } = setupTest();
      const context = { key: 'value' };
      mockRequest.mockResolvedValue(context);

      expect(await snapClient.getInterfaceContext('interface-id')).toBe(
        context,
      );
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getInterfaceContext',
        params: { id: 'interface-id' },
      });
    });

    it('resolves an interface', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(undefined);

      await snapClient.resolveInterface('interface-id', { approved: true });

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_resolveInterface',
        params: { id: 'interface-id', value: { approved: true } },
      });
    });
  });

  describe('background events', () => {
    it('schedules a background event with default params', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue('event-id');

      expect(
        await snapClient.scheduleBackgroundEvent({
          method: 'someMethod',
          duration: '1 hour',
        }),
      ).toBe('event-id');
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_scheduleBackgroundEvent',
        params: {
          duration: '1 hour',
          request: { method: 'someMethod', params: {} },
        },
      });
    });

    it('schedules a background event with params', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue('event-id');

      await snapClient.scheduleBackgroundEvent({
        method: 'someMethod',
        params: { key: 'value' },
        duration: '5 minutes',
      });

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_scheduleBackgroundEvent',
        params: {
          duration: '5 minutes',
          request: { method: 'someMethod', params: { key: 'value' } },
        },
      });
    });

    it('cancels a background event', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(undefined);

      await snapClient.cancelBackgroundEvent('event-id');

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_cancelBackgroundEvent',
        params: { id: 'event-id' },
      });
    });
  });

  describe('preferences and client status', () => {
    it('gets the preferences', async () => {
      const { snapClient, mockRequest } = setupTest();
      const preferences = { locale: 'en' };
      mockRequest.mockResolvedValue(preferences);

      expect(await snapClient.getPreferences()).toBe(preferences);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getPreferences',
      });
    });

    it('gets the client status', async () => {
      const { snapClient, mockRequest } = setupTest();
      const clientStatus = { locked: false };
      mockRequest.mockResolvedValue(clientStatus);

      expect(await snapClient.getClientStatus()).toBe(clientStatus);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_getClientStatus',
      });
    });
  });

  describe('startTrace success', () => {
    it('returns true when the trace starts', async () => {
      const { snapClient, mockRequest } = setupTest();
      mockRequest.mockResolvedValue(undefined);

      expect(await snapClient.startTrace('Create Bitcoin Account')).toBe(true);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'snap_startTrace',
        params: { name: 'Create Bitcoin Account' },
      });
    });
  });

  describe('tracking messages', () => {
    it('emits the reorged transaction message', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();
      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });
      mockRequest.mockResolvedValue(undefined);

      await snapClient.emitTrackingEvent(
        TrackingSnapEvent.TransactionReorged,
        account,
        tx,
        'metamask',
        TransactionType.Send,
      );

      expect(mockLogger.error).not.toHaveBeenCalled();
      expect(mockRequest).toHaveBeenCalledTimes(1);
      const [request] = mockRequest.mock.calls[0] as unknown as [
        { params: { event: { properties: { message: string } } } },
      ];
      expect(request.params.event.properties.message).toBe(
        'Snap transaction reorged',
      );
    });

    it('logs and does not throw for an unhandled event type', async () => {
      const { snapClient, mockLogger, mockRequest } = setupTest();
      const account = mock<BitcoinAccount>({
        network: 'bitcoin',
        addressType: 'p2wpkh',
      });
      const tx = mock<WalletTx>({
        txid: { toString: () => 'txid-123' },
      });

      expect(
        await snapClient.emitTrackingEvent(
          'Unhandled Event' as TransactionBroadcastEventType,
          account,
          tx,
          'metamask',
          TransactionType.Send,
        ),
      ).toBeUndefined();

      expect(mockRequest).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to track event: Unhandled Event',
        expect.any(AssertionError),
      );
    });
  });
});
