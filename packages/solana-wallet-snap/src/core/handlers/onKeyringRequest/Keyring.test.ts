import type { Asset } from '@metamask/assets-controller';
import type { KeyringRequest } from '@metamask/keyring-api';
import { AccountCreationType, SolMethod } from '@metamask/keyring-api';
import * as KeyringSnapSdk from '@metamask/keyring-snap-sdk';
import {
  FailurePhase,
  InMemoryState,
  asStrictKeyringAccount,
  withFailurePhase,
} from '@metamask/snap-networks-utils';
import type { IStateManager } from '@metamask/snap-networks-utils';
import { InvalidParamsError, SnapError } from '@metamask/snaps-sdk';
import type { CaipAssetType, JsonRpcRequest } from '@metamask/snaps-sdk';
import { assert, object, string } from '@metamask/superstruct';
import { signature } from '@solana/kit';
import bs58 from 'bs58';
import type { Mocked } from 'vitest';

import type { Caip10Address } from '../../constants/solana';
import { KnownCaip19Id, Network } from '../../constants/solana';
import type {
  AccountsSynchronizer,
  AssetsService,
  TransactionsService,
} from '../../services';
import type { ConfirmationHandler } from '../../services/confirmation/ConfirmationHandler';
import { DEFAULT_UNENCRYPTED_STATE } from '../../services/state/stateTypes';
import type { UnencryptedStateValue } from '../../services/state/stateTypes';
import { MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST } from '../../services/wallet/mocks';
import type { WalletService } from '../../services/wallet/WalletService';
import {
  MOCK_ASSET_0,
  MOCK_ASSET_1,
  MOCK_ASSET_2,
  MOCK_ASSETS,
} from '../../test/mocks/assets';
import {
  MOCK_SEED_PHRASE_2_ENTROPY_SOURCE,
  MOCK_SEED_PHRASE_ENTROPY_SOURCE,
  MOCK_SOLANA_KEYRING_ACCOUNT_0,
  MOCK_SOLANA_KEYRING_ACCOUNT_0_PRIVATE_KEY_BYTES,
  MOCK_SOLANA_KEYRING_ACCOUNT_1,
  MOCK_SOLANA_KEYRING_ACCOUNT_3,
  MOCK_SOLANA_KEYRING_ACCOUNTS,
} from '../../test/mocks/solana-keyring-accounts';
import {
  getBip32EntropyMock,
  getSolanaCoinTypeNodeMock,
} from '../../test/mocks/utils/getBip32Entropy';
/* eslint-disable no-restricted-globals */
import * as Errors from '../../utils/errors';
import { trackError } from '../../utils/errors';
import { getBip32Entropy } from '../../utils/getBip32Entropy';
import * as Bip32Entropy from '../../utils/getBip32Entropy';
import logger from '../../utils/logger';
import { SolanaKeyring } from './Keyring';

const NON_EXISTENT_ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174009';

(globalThis as any).snap = {
  request: vi.fn(async ({ method }) => {
    if (method === 'snap_listEntropySources') {
      return Promise.resolve([
        { id: MOCK_SEED_PHRASE_ENTROPY_SOURCE, primary: true },
        { id: MOCK_SEED_PHRASE_2_ENTROPY_SOURCE, primary: false },
      ]);
    }

    return Promise.resolve({});
  }),
};

describe('SolanaKeyring', () => {
  let keyring: SolanaKeyring;
  let mockState: IStateManager<UnencryptedStateValue>;
  let mockWalletService: WalletService;
  let mockAssetsService: AssetsService;
  let mockConfirmationHandler: ConfirmationHandler;
  let mockTransactionsService: Mocked<TransactionsService>;
  let mockAccountsSynchronizer: Mocked<AccountsSynchronizer>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(KeyringSnapSdk, 'emitSnapKeyringEvent').mockResolvedValue(
      undefined,
    );
    vi.spyOn(Errors, 'trackError').mockResolvedValue('tracked-error-id');
    vi.spyOn(Bip32Entropy, 'getBip32Entropy').mockImplementation((params) =>
      getBip32EntropyMock(params),
    );
    vi.spyOn(Bip32Entropy, 'getSolanaCoinTypeNode').mockImplementation(
      (entropySource) => getSolanaCoinTypeNodeMock(entropySource),
    );

    // To simplify the mocking of individual tests, we initialize the state in happy path with all mock accounts
    mockState = new InMemoryState({
      ...DEFAULT_UNENCRYPTED_STATE,
      keyringAccounts: MOCK_SOLANA_KEYRING_ACCOUNTS.reduce(
        (acc, account) => ({
          ...acc,
          [account.id]: account,
        }),
        {},
      ),
    });

    mockAssetsService = {
      fetchAccountAssetsFromRpc: vi.fn().mockResolvedValue(MOCK_ASSETS),
      getAccountAssetsByIDs: vi.fn(),
      getAccountAssetByID: vi.fn(),
      getAssetsMetadata: vi.fn(),
    } as unknown as AssetsService;

    mockWalletService = {
      resolveAccountAddress: vi.fn(),
      signIn: vi.fn(),
      signTransaction: vi.fn(),
      signMessage: vi.fn(),
      signAndSendTransaction: vi.fn(),
    } as unknown as WalletService;

    mockConfirmationHandler = {
      handleKeyringRequest: vi.fn(),
    } as unknown as ConfirmationHandler;

    mockTransactionsService = {
      fetchLatestSignatures: vi.fn(),
    } as unknown as Mocked<TransactionsService>;

    mockAccountsSynchronizer = {
      synchronize: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<AccountsSynchronizer>;

    keyring = new SolanaKeyring({
      state: mockState,
      logger,
      transactionsService: mockTransactionsService,
      assetsService: mockAssetsService,
      walletService: mockWalletService,
      confirmationHandler: mockConfirmationHandler,
      accountsSynchronizer: mockAccountsSynchronizer,
    });
  });

  describe('getAccountAssets', () => {
    it('fetches live assets for the account and returns their asset types', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue(MOCK_ASSETS);

      const result = await keyring.getAccountAssets(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
      );

      expect(mockAssetsService.fetchAccountAssetsFromRpc).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      expect(result).toStrictEqual([
        MOCK_ASSET_0.id,
        MOCK_ASSET_1.id,
        MOCK_ASSET_2.id,
      ]);
    });

    it('propagates fetch failures', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockRejectedValue(new Error('network error'));

      await expect(
        keyring.getAccountAssets(MOCK_SOLANA_KEYRING_ACCOUNT_0.id),
      ).rejects.toThrow('network error');
    });

    it('removes token assets with zero balance', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue([
        MOCK_ASSET_1, // Token asset with non-zero balance
        { ...MOCK_ASSET_2, balance: { amount: '0' } }, // Token asset with zero balance
      ]);

      const result = await keyring.getAccountAssets(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
      );

      expect(result).toStrictEqual([MOCK_ASSET_1.id]);
    });

    it('keeps the native asset even if it has zero balance', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue([
        { ...MOCK_ASSET_0, balance: { amount: '0' } }, // Native asset with zero balance
        { ...MOCK_ASSET_1, balance: { amount: '0' } }, // Token asset with zero balance
      ]);

      const result = await keyring.getAccountAssets(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
      );

      expect(result).toStrictEqual([MOCK_ASSET_0.id]);
    });

    it('throws and error if the account provided is not a uuid', async () => {
      await expect(keyring.getAccountAssets('non-existent-id')).rejects.toThrow(
        /Expected a string matching/u,
      );
    });

    it('throws an error if account is not found', async () => {
      await expect(
        keyring.getAccountAssets(NON_EXISTENT_ACCOUNT_ID),
      ).rejects.toThrow(`Account "${NON_EXISTENT_ACCOUNT_ID}" not found`);
    });
  });

  describe('getAccount', () => {
    it('gets account by id', async () => {
      const account = await keyring.getAccount(
        MOCK_SOLANA_KEYRING_ACCOUNT_1.id,
      );
      expect(account).toStrictEqual(
        asStrictKeyringAccount(MOCK_SOLANA_KEYRING_ACCOUNT_1),
      );
    });

    it('throws and error if the account provided is not a uuid', async () => {
      await expect(keyring.getAccount('non-existent-id')).rejects.toThrow(
        /Expected a string matching/u,
      );
    });

    it('throws if account is not found', async () => {
      await expect(keyring.getAccount(NON_EXISTENT_ACCOUNT_ID)).rejects.toThrow(
        `Account "${NON_EXISTENT_ACCOUNT_ID}" not found`,
      );
    });

    it('throws an error if state fails to be retrieved', async () => {
      vi.spyOn(mockState, 'getKey').mockRejectedValueOnce(
        new Error('State error'),
      );

      await expect(
        keyring.getAccount(MOCK_SOLANA_KEYRING_ACCOUNT_1.id),
      ).rejects.toThrow('State error');
    });

    it('wraps state errors in a single SnapError (no double-wrap)', async () => {
      vi.spyOn(mockState, 'getKey').mockRejectedValueOnce(
        new Error('State error'),
      );
      // SnapError's constructor copies the wrapped error's message verbatim,
      // so a single SnapError and a SnapError-of-SnapError look identical at
      // the message level. We instead detect double-wrapping via the log
      // pattern: each wrap site logs 'Error getting account'.
      const errorLogSpy = vi.spyOn(logger, 'error');

      const caught = await keyring
        .getAccount(MOCK_SOLANA_KEYRING_ACCOUNT_1.id)
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(SnapError);
      // Spying on the shared logger's prototype captures the derived prefixed
      // logger. The message is the second argument to `error`.
      const errorLogCalls = errorLogSpy.mock.calls.filter(
        (call) => call[1] === 'Error getting account',
      );
      expect(errorLogCalls).toHaveLength(1);
    });
  });

  describe('getAccounts', () => {
    it('returns all accounts from the state', async () => {
      const accounts = await keyring.getAccounts();
      expect(accounts).toHaveLength(MOCK_SOLANA_KEYRING_ACCOUNTS.length);
      expect(accounts).toContainEqual(
        asStrictKeyringAccount(MOCK_SOLANA_KEYRING_ACCOUNT_0),
      );
      expect(accounts).toContainEqual(
        asStrictKeyringAccount(MOCK_SOLANA_KEYRING_ACCOUNT_1),
      );
    });

    it('returns an empty array if no accounts are found', async () => {
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce({});

      const accounts = await keyring.getAccounts();
      expect(accounts).toStrictEqual([]);
    });

    it('throws a SnapError if state fails to be retrieved', async () => {
      vi.spyOn(mockState, 'getKey').mockRejectedValueOnce(
        new Error('State error'),
      );

      const caught = await keyring
        .getAccounts()
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(SnapError);
      expect((caught as SnapError).message).toBe('Error listing accounts');
    });
  });

  describe('getAccountOrThrow', () => {
    it('throws an error if account is not found', async () => {
      await expect(
        keyring.getAccountOrThrow(NON_EXISTENT_ACCOUNT_ID),
      ).rejects.toThrow(`Account "${NON_EXISTENT_ACCOUNT_ID}" not found`);
    });
  });

  describe('deleteAccount', () => {
    it('deletes an account', async () => {
      const accountId = MOCK_SOLANA_KEYRING_ACCOUNT_1.id;
      await mockState.setKey(`transactions.${accountId}`, []);

      const accountBeforeDeletion = await keyring.getAccount(accountId);
      expect(accountBeforeDeletion).toBeDefined();

      await keyring.deleteAccount(accountId);

      await expect(keyring.getAccount(accountId)).rejects.toThrow(
        `Account "${accountId}" not found`,
      );
      expect(
        await mockState.getKey(`transactions.${accountId}`),
      ).toBeUndefined();
    });

    it('throws an error if account provided is not a uuid', async () => {
      await expect(keyring.deleteAccount('non-existent-id')).rejects.toThrow(
        /Expected a string matching/u,
      );
    });
  });

  describe('getAccountBalances', () => {
    it('rejects invalid params', async () => {
      await expect(
        keyring.getAccountBalances(MOCK_SOLANA_KEYRING_ACCOUNT_1.id, [
          KnownCaip19Id.SolMainnet,
          'Bob' as unknown as CaipAssetType,
        ]),
      ).rejects.toThrow(
        'At path: assets.1 -- Expected a value of type `CaipAssetType`, but received: `"Bob"`',
      );
    });

    it('throws an error if account is not found', async () => {
      await expect(
        keyring.getAccountBalances(NON_EXISTENT_ACCOUNT_ID, [
          KnownCaip19Id.SolMainnet,
        ]),
      ).rejects.toThrow(`Account "${NON_EXISTENT_ACCOUNT_ID}" not found`);
    });

    it('rejects invalid responses', async () => {
      const invalidAsset = {
        ...MOCK_ASSET_0,
        metadata: { ...MOCK_ASSET_0.metadata, symbol: 4 },
      } as unknown as Asset;

      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue([invalidAsset]);

      await expect(
        keyring.getAccountBalances(MOCK_SOLANA_KEYRING_ACCOUNT_1.id, [
          KnownCaip19Id.SolMainnet,
        ]),
      ).rejects.toThrow('Invalid Response');
    });

    it('fetches live balances for the account and returns only the requested assets', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue(MOCK_ASSETS);

      const result = await keyring.getAccountBalances(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        [MOCK_ASSET_1.id],
      );

      expect(mockAssetsService.fetchAccountAssetsFromRpc).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      expect(result).toStrictEqual({
        [MOCK_ASSET_1.id]: {
          amount: MOCK_ASSET_1.balance.amount,
          unit: MOCK_ASSET_1.metadata.symbol,
        },
      });
    });

    it('propagates fetch failures', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockRejectedValue(new Error('network error'));

      await expect(
        keyring.getAccountBalances(MOCK_SOLANA_KEYRING_ACCOUNT_1.id, [
          KnownCaip19Id.SolMainnet,
        ]),
      ).rejects.toThrow('network error');
    });

    it('removes token assets with zero balance', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue([
        MOCK_ASSET_1, // Token asset with non-zero balance
        { ...MOCK_ASSET_2, balance: { amount: '0' } }, // Token asset with zero balance
      ]);

      const result = await keyring.getAccountBalances(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        [MOCK_ASSET_1.id, MOCK_ASSET_2.id],
      );

      expect(result).toStrictEqual({
        [MOCK_ASSET_1.id]: {
          amount: MOCK_ASSET_1.balance.amount,
          unit: MOCK_ASSET_1.metadata.symbol,
        },
      });
    });

    it('keeps the native asset even if it has zero balance', async () => {
      vi.spyOn(
        mockAssetsService,
        'fetchAccountAssetsFromRpc',
      ).mockResolvedValue([
        { ...MOCK_ASSET_0, balance: { amount: '0' } }, // Native asset with zero balance
        { ...MOCK_ASSET_1, balance: { amount: '0' } }, // Token asset with zero balance
      ]);

      const result = await keyring.getAccountBalances(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        [MOCK_ASSET_0.id, MOCK_ASSET_1.id],
      );

      expect(result).toStrictEqual({
        [MOCK_ASSET_0.id]: {
          amount: '0',
          unit: MOCK_ASSET_0.metadata.symbol,
        },
      });
    });
  });

  describe('resolveAccountAddress', () => {
    it('returns resolved address when wallet standard service resolves successfully', async () => {
      const mockScope = Network.Localnet;
      const mockRequest = {
        id: 1,
        jsonrpc: '2.0',
        ...MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
      } as unknown as JsonRpcRequest;
      const mockResolvedAddress: Caip10Address = `${mockScope}:resolved-address`;

      vi.spyOn(mockWalletService, 'resolveAccountAddress').mockResolvedValue(
        mockResolvedAddress,
      );

      const result = await keyring.resolveAccountAddress(
        mockScope,
        mockRequest,
      );

      expect(result).toStrictEqual({ address: mockResolvedAddress });
      expect(mockWalletService.resolveAccountAddress).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNTS,
        mockScope,
        MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
      );
    });

    it('returns null when an error occurs', async () => {
      const mockScope = Network.Localnet;
      const mockRequest = {
        id: 1,
        jsonrpc: '2.0',
        ...MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
      } as unknown as JsonRpcRequest;
      const error = new Error('Something went wrong');

      vi.spyOn(mockWalletService, 'resolveAccountAddress').mockRejectedValue(
        error,
      );

      const result = await keyring.resolveAccountAddress(
        mockScope,
        mockRequest,
      );

      expect(result).toBeNull();
      expect(trackError).toHaveBeenCalledWith(error);
    });
  });

  describe('submitRequest', () => {
    it('throws an error if the account does not have the method', async () => {
      const mockAccount = {
        ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
        methods: [],
        scopes: [Network.Localnet],
      };

      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(mockAccount);

      await expect(
        keyring.submitRequest({
          account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
          id: crypto.randomUUID(),
          request: {
            method: SolMethod.SignAndSendTransaction,
            params: {
              account: {
                address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
              },
              transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
              scope: Network.Localnet,
            },
          },
          scope: Network.Localnet,
          origin: 'https://metamask.io',
        }),
      ).rejects.toMatchObject({
        message: `Method "${SolMethod.SignAndSendTransaction}" is not allowed for this account`,
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('throws an error if the account does not have the scope', async () => {
      const mockAccount = {
        ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
        scopes: [],
      };

      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(mockAccount);

      await expect(
        keyring.submitRequest({
          account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
          id: crypto.randomUUID(),
          request: {
            method: SolMethod.SignAndSendTransaction,
            params: {
              account: {
                address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
              },
              transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
              scope: Network.Devnet,
            },
          },
          scope: Network.Devnet,
          origin: 'https://metamask.io',
        }),
      ).rejects.toMatchObject({
        message: `Scope "${Network.Devnet}" is not allowed for this account`,
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('throws an error if the scope does not match the request', async () => {
      await expect(
        keyring.submitRequest({
          account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
          id: crypto.randomUUID(),
          request: {
            method: SolMethod.SignAndSendTransaction,
            params: {
              account: {
                address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
              },
              transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
              scope: Network.Devnet,
            },
          },
          scope: Network.Mainnet,
          origin: 'https://metamask.io',
        }),
      ).rejects.toMatchObject({
        message: `Scope "${Network.Mainnet}" does not match "${Network.Devnet}" in request.params`,
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('rejects when account address in request does not match signing account', async () => {
      const account = MOCK_SOLANA_KEYRING_ACCOUNT_0;
      const request = {
        account: account.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: {
              address: MOCK_SOLANA_KEYRING_ACCOUNT_3.address,
            },
            message: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          },
        },
        scope: Network.Mainnet,
        origin: 'https://metamask.io',
      };
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true });

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message:
          'The requested account and/or method has not been authorized by the user.',
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('calls the confirmation handler, and calls the wallet service if confirmed', async () => {
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );

      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true });

      const message = 'SGVsbG8sIHdvcmxkIQ=='; // "Hello, world!" in base64

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: {
              address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
            },
            message,
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await keyring.submitRequest(request);

      expect(mockConfirmationHandler.handleKeyringRequest).toHaveBeenCalledWith(
        request,
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );

      expect(mockWalletService.signMessage).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
        message,
      );
    });

    it('throws a UserRejectedRequestError if the confirmation handler returns false', async () => {
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: false });

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: {
              address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
            },
            message: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: 'User rejected the request.',
        code: 4001,
        data: { failurePhase: FailurePhase.Confirmation },
      });
    });

    it('tags malformed requests as validation failures', async () => {
      const caught = await keyring
        .submitRequest({
          id: 'not-a-keyring-request',
        } as unknown as KeyringRequest)
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(SnapError);
      expect(caught).toMatchObject({
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('tags unknown accounts as validation failures', async () => {
      const request: KeyringRequest = {
        account: NON_EXISTENT_ACCOUNT_ID,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: { address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address },
            message: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: `Account "${NON_EXISTENT_ACCOUNT_ID}" not found`,
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('tags confirmation failures with the confirmation phase', async () => {
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockRejectedValue(new Error('Confirmation failed'));

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: { address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address },
            message: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: 'Confirmation failed',
        data: { failurePhase: FailurePhase.Confirmation },
      });
    });

    it('tags malformed payloads reaching the confirmation stage as validation failures', async () => {
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockImplementation(async () => {
        // The confirmation handlers validate the payload once more before
        // showing the dialog; simulate that validation failing.
        assert({}, object({ transaction: string() }));
        throw new Error('Expected the payload validation to fail');
      });

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignMessage,
          params: {
            account: { address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address },
            message: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: expect.stringContaining('transaction'),
        data: { failurePhase: FailurePhase.Validation },
      });
    });

    it('keeps the failure phase already tagged by the wallet service', async () => {
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true });
      vi.spyOn(mockWalletService, 'signAndSendTransaction').mockRejectedValue(
        withFailurePhase(new Error('Broadcast failed'), FailurePhase.Broadcast),
      );

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignAndSendTransaction,
          params: {
            account: { address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address },
            transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
            scope: Network.Devnet,
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: 'Broadcast failed',
        data: { failurePhase: FailurePhase.Broadcast },
      });
    });

    it('tags untagged wallet service failures with the snap RPC phase', async () => {
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true });
      vi.spyOn(mockWalletService, 'signAndSendTransaction').mockRejectedValue(
        Object.assign(new Error('Unexpected dispatch failure'), {
          code: -32000,
        }),
      );

      const request: KeyringRequest = {
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        id: crypto.randomUUID(),
        request: {
          method: SolMethod.SignAndSendTransaction,
          params: {
            account: { address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address },
            transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
            scope: Network.Devnet,
          },
        },
        scope: Network.Devnet,
        origin: 'https://metamask.io',
      };

      await expect(keyring.submitRequest(request)).rejects.toMatchObject({
        message: 'Unexpected dispatch failure',
        code: -32000,
        data: { failurePhase: FailurePhase.SnapRpc },
      });
    });
  });

  describe('submitRequest security telemetry', () => {
    const signAndSendRequest = {
      account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
      id: crypto.randomUUID(),
      request: {
        method: SolMethod.SignAndSendTransaction,
        params: {
          account: {
            address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
          },
          transaction: 'SGVsbG8sIHdvcmxkIQ==', // "Hello, world!" in base64
          scope: Network.Devnet,
        },
      },
      scope: Network.Devnet,
      origin: 'https://metamask.io',
    };

    it('passes the verdict from the confirmation to the wallet service when a transaction is sent', async () => {
      const securityProperties = {
        securityAlertResponse: 'Benign' as const,
      };
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true, context: { securityProperties } });

      await keyring.submitRequest(signAndSendRequest);

      expect(mockWalletService.signAndSendTransaction).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
        'SGVsbG8sIHdvcmxkIQ==',
        Network.Devnet,
        'https://metamask.io',
        undefined,
        undefined,
        securityProperties,
      );
    });

    it('does not pass a verdict when the confirmation reports none', async () => {
      vi.spyOn(mockState, 'getKey').mockResolvedValueOnce(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
      vi.spyOn(
        mockConfirmationHandler,
        'handleKeyringRequest',
      ).mockResolvedValue({ confirmed: true });

      await keyring.submitRequest(signAndSendRequest);

      expect(mockWalletService.signAndSendTransaction).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
        'SGVsbG8sIHdvcmxkIQ==',
        Network.Devnet,
        'https://metamask.io',
        undefined,
        undefined,
        undefined,
      );
    });
  });

  describe('createAccounts (bip44:discover)', () => {
    it('returns an empty array and creates nothing when there is no on-chain activity', async () => {
      mockTransactionsService.fetchLatestSignatures.mockResolvedValueOnce([]);

      const result = await keyring.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        groupIndex: 10,
      });

      expect(result).toStrictEqual([]);
      // SUPPORTED_SCOPES currently declares a single scope (Mainnet).
      expect(
        mockTransactionsService.fetchLatestSignatures,
      ).toHaveBeenCalledTimes(1);
    });

    it('creates and returns the account when there is on-chain activity', async () => {
      mockTransactionsService.fetchLatestSignatures.mockResolvedValueOnce([
        signature(
          '2qfNzGs15dt999rt1AUJ7D1oPQaukMPPmHR2u5ZmDo4cVtr1Pr2Dax4Jo7ryTpM8jxjtXLi5NHy4uyr68MVh5my6',
        ),
      ]);

      const result = await keyring.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        groupIndex: 10,
      });

      expect(result).toHaveLength(1);
    });

    it('throws an error if there is an error fetching transactions', async () => {
      mockTransactionsService.fetchLatestSignatures.mockRejectedValue(
        new Error('Network error'),
      );

      await expect(
        keyring.createAccounts({
          type: AccountCreationType.Bip44Discover,
          entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
          groupIndex: 10,
        }),
      ).rejects.toThrow('Network error');
    });

    it('fetches entropy once via the coin-type path regardless of on-chain activity', async () => {
      // No activity — early return path.
      mockTransactionsService.fetchLatestSignatures.mockResolvedValueOnce([]);
      await keyring.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        groupIndex: 10,
      });
      expect(getBip32Entropy).toHaveBeenCalledTimes(1);
      expect(getBip32Entropy).toHaveBeenCalledWith({
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        path: ['m', "44'", "501'"],
        curve: 'ed25519',
      });

      vi.clearAllMocks();

      // With activity — account creation path.
      mockTransactionsService.fetchLatestSignatures.mockResolvedValueOnce([
        signature(
          '2qfNzGs15dt999rt1AUJ7D1oPQaukMPPmHR2u5ZmDo4cVtr1Pr2Dax4Jo7ryTpM8jxjtXLi5NHy4uyr68MVh5my6',
        ),
      ]);
      await keyring.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        groupIndex: 10,
      });
      expect(getBip32Entropy).toHaveBeenCalledTimes(1);
      expect(getBip32Entropy).toHaveBeenCalledWith({
        entropySource: MOCK_SEED_PHRASE_ENTROPY_SOURCE,
        path: ['m', "44'", "501'"],
        curve: 'ed25519',
      });
    });
  });

  describe('setSelectedAccounts', () => {
    it('synchronizes the selected accounts', async () => {
      const accountIds = MOCK_SOLANA_KEYRING_ACCOUNTS.map(
        (account) => account.id,
      );
      await keyring.setSelectedAccounts(accountIds);

      expect(mockAccountsSynchronizer.synchronize).toHaveBeenCalledWith(
        MOCK_SOLANA_KEYRING_ACCOUNTS,
      );
    });

    it('does not fail when the background synchronization fails', async () => {
      mockAccountsSynchronizer.synchronize.mockRejectedValueOnce(
        new Error('network error'),
      );

      const result = await keyring.setSelectedAccounts([
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
      ]);

      expect(result).toBeUndefined();
    });

    it('rejects if an account id is not valid', async () => {
      await expect(
        keyring.setSelectedAccounts([
          MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
          'not-a-uuid',
        ]),
      ).rejects.toThrow(InvalidParamsError);
    });

    it('rejects if an account id is not part of existing accounts', async () => {
      await expect(
        keyring.setSelectedAccounts([
          MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
          NON_EXISTENT_ACCOUNT_ID,
        ]),
      ).rejects.toThrow(InvalidParamsError);

      expect(mockAccountsSynchronizer.synchronize).not.toHaveBeenCalled();
    });
  });

  describe('exportAccount', () => {
    /**
     * Solana wallets accept the 64-byte secret key (seed[32] || publicKey[32]).
     * The publicKey is the base58-decoded account address.
     */
    const expectedSecretKey = new Uint8Array(64);
    expectedSecretKey.set(MOCK_SOLANA_KEYRING_ACCOUNT_0_PRIVATE_KEY_BYTES, 0);
    expectedSecretKey.set(
      bs58.decode(MOCK_SOLANA_KEYRING_ACCOUNT_0.address),
      32,
    );

    it('exports the account private key as base58', async () => {
      const result = await keyring.exportAccount(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        { type: 'private-key', encoding: 'base58' },
      );

      expect(result).toStrictEqual({
        type: 'private-key',
        encoding: 'base58',
        privateKey: bs58.encode(expectedSecretKey),
      });
    });

    it('encodes the 64-byte secret key (seed || publicKey)', async () => {
      const result = await keyring.exportAccount(
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        { type: 'private-key', encoding: 'base58' },
      );

      const decoded = bs58.decode(result.privateKey);
      expect(decoded).toHaveLength(64);
      expect(decoded.slice(0, 32)).toStrictEqual(
        MOCK_SOLANA_KEYRING_ACCOUNT_0_PRIVATE_KEY_BYTES,
      );
      expect(decoded.slice(32)).toStrictEqual(
        bs58.decode(MOCK_SOLANA_KEYRING_ACCOUNT_0.address),
      );
    });

    it('throws if the account id is not a uuid', async () => {
      await expect(
        keyring.exportAccount('not-a-uuid', {
          type: 'private-key',
          encoding: 'base58',
        }),
      ).rejects.toThrow(/Expected a string matching/u);
    });

    it('throws if the account is not found', async () => {
      await expect(
        keyring.exportAccount(NON_EXISTENT_ACCOUNT_ID, {
          type: 'private-key',
          encoding: 'base58',
        }),
      ).rejects.toThrow(`Account "${NON_EXISTENT_ACCOUNT_ID}" not found`);
    });

    it('rejects an unsupported encoding', async () => {
      await expect(
        keyring.exportAccount(MOCK_SOLANA_KEYRING_ACCOUNT_0.id, {
          type: 'private-key',
          encoding: 'utf-8' as unknown as 'base58',
        }),
      ).rejects.toThrow(/Expected/u);
    });

    it('rejects hexadecimal export encoding', async () => {
      await expect(
        keyring.exportAccount(MOCK_SOLANA_KEYRING_ACCOUNT_0.id, {
          type: 'private-key',
          encoding: 'hexadecimal',
        }),
      ).rejects.toThrow('Only base58 private key export is supported');
    });

    it('rejects an unsupported export type', async () => {
      await expect(
        keyring.exportAccount(MOCK_SOLANA_KEYRING_ACCOUNT_0.id, {
          type: 'mnemonic' as unknown as 'private-key',
          encoding: 'base58',
        }),
      ).rejects.toThrow(/Expected/u);
    });
  });
});
