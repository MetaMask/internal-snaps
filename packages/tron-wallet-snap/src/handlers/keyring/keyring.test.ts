import type { Asset } from '@metamask/assets-controller';
import { AccountCreationType } from '@metamask/keyring-api';
import type {
  CreateAccountOptions as KeyringBatchCreateAccountOptions,
  KeyringRequest,
} from '@metamask/keyring-api';
import type { ExportAccountOptions } from '@metamask/keyring-api/v2';
import { KeyringSnapRpcMethod } from '@metamask/keyring-api/v2';
import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
import {
  InvalidParamsError,
  SnapError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import type { Mocked } from 'vitest';

import type { SnapClient } from '../../clients/snap/SnapClient';
import { KnownCaip19Id, Network } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import type { AccountsService } from '../../services/accounts/AccountsService';
import type { AssetsService } from '../../services/assets/AssetsService';
import type { ConfirmationHandler } from '../../services/confirmation/ConfirmationHandler';
import type { TransactionsService } from '../../services/transactions/TransactionsService';
import type { WalletService } from '../../services/wallet/WalletService';
import { mockLogger } from '../../utils/mockLogger';
import { KeyringHandler } from './keyring';
import { TronMultichainMethod } from './keyring-types';

/**
 * Helper function to convert string to base64.
 *
 * @param str - The string to convert.
 * @returns Base64 encoded string.
 */
function toBase64(str: string): string {
  return Buffer.from(str).toString('base64');
}

/**
 * Helper function to convert string to hex.
 *
 * @param str - The string to convert.
 * @returns Hex encoded string (without 0x prefix).
 */
function toHex(str: string): string {
  return Buffer.from(str).toString('hex');
}

/**
 * Awaits a promise that is expected to reject, and returns the rejection
 * reason so tests can inspect the error's code and data.
 *
 * @param promise - The promise expected to reject.
 * @returns The rejection reason.
 */
async function getRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject.');
}

describe('KeyringHandler', () => {
  const mockAccount: TronKeyringAccount = {
    id: '123e4567-e89b-42d3-a456-426614174000',
    address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
    options: {},
    methods: [
      TronMultichainMethod.SignMessage,
      TronMultichainMethod.SignTransaction,
    ],
    type: 'tron:eoa',
    scopes: [Network.Mainnet, Network.Shasta],
    entropySource: 'entropy-source-1',
    derivationPath: "m/44'/195'/0'/0/0",
    index: 0,
  };

  let keyringHandler: KeyringHandler;
  let mockSnapClient: Mocked<SnapClient>;
  let mockAccountsService: Mocked<AccountsService>;
  let mockAssetsService: Mocked<AssetsService>;
  let mockTransactionsService: Mocked<TransactionsService>;
  let mockWalletService: Mocked<WalletService>;
  let mockConfirmationHandler: Mocked<ConfirmationHandler>;

  const mockLiveAsset: Asset = {
    id: KnownCaip19Id.TrxMainnet,
    chainId: Network.Mainnet,
    balance: { amount: '1' },
    metadata: {
      type: 'native',
      symbol: 'TRX',
      name: 'Tron',
      decimals: 6,
    },
    price: {
      assetPriceType: 'fungible',
      price: 0,
      lastUpdated: 0,
      usdPrice: 0,
    },
    fiatValue: 0,
  };

  const mockShastaAsset: Asset = {
    ...mockLiveAsset,
    id: KnownCaip19Id.TrxShasta,
    chainId: Network.Shasta,
  };

  beforeEach(() => {
    mockSnapClient = {
      scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
      trackError: vi.fn(),
    } as unknown as Mocked<SnapClient>;
    mockAccountsService = {
      findById: vi.fn().mockResolvedValue(mockAccount),
      findByIdOrThrow: vi.fn().mockResolvedValue(mockAccount),
      createAccounts: vi.fn(),
      delete: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn().mockResolvedValue([mockAccount]),
      deriveTronKeypair: vi.fn().mockResolvedValue({
        privateKeyHex: 'a'.repeat(64),
        privateKeyBytes: new Uint8Array(32),
        publicKeyBytes: new Uint8Array(33),
        address: mockAccount.address,
      }),
    } as unknown as Mocked<AccountsService>;
    mockAssetsService = {
      fetchAccountAssetsFromTrongrid: vi
        .fn()
        .mockResolvedValue([mockLiveAsset, mockShastaAsset]),
    } as unknown as Mocked<AssetsService>;
    mockTransactionsService = {
      checkAddressActivity: vi.fn(),
      findByAccounts: vi.fn().mockResolvedValue([]),
    } as unknown as Mocked<TransactionsService>;
    mockWalletService = {
      handleKeyringRequest: vi
        .fn()
        .mockResolvedValue({ signature: '0xsignature123' }),
      resolveAccountAddress: vi.fn(),
    } as unknown as Mocked<WalletService>;
    mockConfirmationHandler = {
      handleKeyringRequest: vi.fn().mockResolvedValue(true),
    } as unknown as Mocked<ConfirmationHandler>;

    keyringHandler = new KeyringHandler({
      logger: mockLogger,
      snapClient: mockSnapClient,
      accountsService: mockAccountsService,
      assetsService: mockAssetsService,
      transactionsService: mockTransactionsService,
      walletService: mockWalletService,
      confirmationHandler: mockConfirmationHandler,
    });
  });

  describe('handle', () => {
    it('validates the origin and dispatches the keyring request', async () => {
      const result = await keyringHandler.handle('metamask', {
        jsonrpc: '2.0',
        id: 1,
        method: KeyringSnapRpcMethod.GetAccounts,
      });

      expect(result).toStrictEqual([
        expect.objectContaining({ id: mockAccount.id }),
      ]);
    });

    it('returns null when the dispatched method has no result', async () => {
      const result = await keyringHandler.handle('metamask', {
        jsonrpc: '2.0',
        id: 2,
        method: KeyringSnapRpcMethod.SetSelectedAccounts,
        params: { accounts: [mockAccount.id] },
      });

      expect(result).toBeNull();
    });
  });

  describe('submitRequest', () => {
    describe('signMessage', () => {
      it('successfully signs a message', async () => {
        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000001',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello World'),
            },
          },
        };

        const result = await keyringHandler.submitRequest(request);

        expect(result).toStrictEqual({ signature: '0xsignature123' });
        expect(mockAccountsService.findById).toHaveBeenCalledWith(
          mockAccount.id,
        );
        expect(
          mockConfirmationHandler.handleKeyringRequest,
        ).toHaveBeenCalledWith({
          request,
          account: mockAccount,
        });
        expect(mockWalletService.handleKeyringRequest).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignMessage,
          params: request.request.params,
        });
      });

      it('throws error if user rejects the request', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockResolvedValue(false);

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000002',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello'),
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          UserRejectedRequestError,
        );
        expect(mockWalletService.handleKeyringRequest).not.toHaveBeenCalled();
      });

      it('throws error if account not found', async () => {
        mockAccountsService.findById.mockResolvedValue(null);

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000003',
          origin: 'https://test-origin.com',
          account: '123e4567-e89b-42d3-a456-426614174999',
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello'),
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'not found',
        );
      });
    });

    describe('signTransaction', () => {
      it('confirms and signs the transaction without modifying its payload', async () => {
        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000004',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };
        const transactionParams = request.request.params as {
          transaction: {
            rawDataHex: string;
            type: string;
          };
        };

        const result = await keyringHandler.submitRequest(request);

        expect(result).toStrictEqual({ signature: '0xsignature123' });
        // The request reaching confirmation keeps the dApp's original payload.
        expect(
          mockConfirmationHandler.handleKeyringRequest,
        ).toHaveBeenCalledWith({
          request: expect.objectContaining({
            request: expect.objectContaining({
              params: expect.objectContaining({
                transaction: expect.objectContaining({
                  rawDataHex: transactionParams.transaction.rawDataHex,
                }),
              }),
            }),
          }),
          account: mockAccount,
        });
        expect(mockWalletService.handleKeyringRequest).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: expect.objectContaining({
            transaction: expect.objectContaining({
              rawDataHex: transactionParams.transaction.rawDataHex,
            }),
          }),
        });
      });

      it('throws error if user rejects transaction signing', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockResolvedValue(false);

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000005',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          UserRejectedRequestError,
        );

        // The rejection keeps its `4001` code and carries no failure phase:
        // the client classifies it as a confirmation-phase user rejection
        // from the code alone.
        const error = await getRejection(keyringHandler.submitRequest(request));
        expect(error).toBeInstanceOf(UserRejectedRequestError);
        expect((error as SnapError).code).toBe(4001);
        expect((error as SnapError).data).toBeUndefined();
      });

      it('tags malformed transaction parameters with the validation phase', async () => {
        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000016',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              // Missing the transaction payload.
            },
          },
        };

        const error = await getRejection(keyringHandler.submitRequest(request));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
        expect(
          mockConfirmationHandler.handleKeyringRequest,
        ).not.toHaveBeenCalled();
      });

      it('tags confirmation failures with the confirmation phase', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockRejectedValue(
          new Error('Confirmation failed'),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000017',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        const error = await getRejection(keyringHandler.submitRequest(request));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'confirmation',
        });
        expect(mockWalletService.handleKeyringRequest).not.toHaveBeenCalled();
      });

      it('surfaces malformed serialized payloads from the confirmation stage as validation', async () => {
        // The confirmation stage decodes and structure-checks the serialized
        // payload before rendering the dialog, so a malformed payload reaches
        // this wrapper already tagged with the validation phase, which must
        // not be overridden with the confirmation phase.
        mockConfirmationHandler.handleKeyringRequest.mockRejectedValue(
          withFailurePhase(
            new Error('Failed to deserialize transaction'),
            FailurePhase.Validation,
          ),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000018',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('malformed-transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        const error = await getRejection(keyringHandler.submitRequest(request));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).message).toBe(
          'Failed to deserialize transaction',
        );
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
        expect(mockWalletService.handleKeyringRequest).not.toHaveBeenCalled();
      });

      it('defaults to the stage phase for an error carrying unrelated data', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockRejectedValue(
          Object.assign(new Error('Confirmation failed'), {
            data: { unrelated: 'value' },
          }),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000019',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        const error = await getRejection(keyringHandler.submitRequest(request));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          unrelated: 'value',
          failurePhase: 'confirmation',
        });
      });

      it('defaults to the stage phase for an unrecognized failure phase tag', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockRejectedValue(
          Object.assign(new Error('Confirmation failed'), {
            data: { failurePhase: 'not-a-real-phase' },
          }),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000021',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        const error = await getRejection(keyringHandler.submitRequest(request));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'confirmation',
        });
      });
    });

    describe('validation', () => {
      it('throws error for invalid scope', async () => {
        const invalidAccount = {
          ...mockAccount,
          scopes: [Network.Mainnet],
        };
        mockAccountsService.findById.mockResolvedValue(invalidAccount);

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000006',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Shasta,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello'),
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'is not allowed for this account',
        );

        const error = await getRejection(keyringHandler.submitRequest(request));
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('throws error for unsupported method', async () => {
        const invalidAccount = {
          ...mockAccount,
          methods: [TronMultichainMethod.SignMessage],
        };
        mockAccountsService.findById.mockResolvedValue(invalidAccount);

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000007',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              transaction: {
                rawDataHex: toHex('transaction-data'),
                type: 'TransferContract',
              },
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'is not allowed for this account',
        );

        const error = await getRejection(keyringHandler.submitRequest(request));
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('throws error for malformed request structure', async () => {
        const invalidRequest = {
          id: '00000000-0000-4000-8000-000000000008',
          origin: 'https://test-origin.com',
          account: 'invalid-uuid',
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {},
          },
        } as unknown as KeyringRequest;

        await expect(
          keyringHandler.submitRequest(invalidRequest),
        ).rejects.toThrow('UuidV4');
      });

      it('tags a malformed request with a missing nested request as validation', async () => {
        const malformedRequest = {
          id: '00000000-0000-4000-8000-000000000022',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          // Missing the nested `request` object.
        } as unknown as KeyringRequest;

        const error = await getRejection(
          keyringHandler.submitRequest(malformedRequest),
        );

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('throws error for missing params', async () => {
        const request = {
          id: '00000000-0000-4000-8000-000000000009',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            // Missing params
          },
        } as unknown as KeyringRequest;

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'satisfy a union',
        );
      });
    });

    describe('error handling', () => {
      it('propagates wallet service errors', async () => {
        mockWalletService.handleKeyringRequest.mockRejectedValue(
          new Error('Signing failed'),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000010',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello'),
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'Signing failed',
        );
      });

      it('propagates confirmation handler errors', async () => {
        mockConfirmationHandler.handleKeyringRequest.mockRejectedValue(
          new Error('Confirmation failed'),
        );

        const request: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000011',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Hello'),
            },
          },
        };

        await expect(keyringHandler.submitRequest(request)).rejects.toThrow(
          'Confirmation failed',
        );
      });
    });

    describe('multiple accounts', () => {
      it('handles different accounts correctly', async () => {
        const account2: TronKeyringAccount = {
          ...mockAccount,
          id: '987e6543-e89b-42d3-a456-426614174999',
          address: 'TGehVcNhud84JDCGrNHKVz9jEAVKUpbuiv',
        };

        mockAccountsService.findById
          .mockResolvedValueOnce(mockAccount)
          .mockResolvedValueOnce(account2);

        const request1: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000012',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: mockAccount.address,
              message: toBase64('Message 1'),
            },
          },
        };

        const request2: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000013',
          origin: 'https://test-origin.com',
          account: account2.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: account2.address,
              message: toBase64('Message 2'),
            },
          },
        };

        await keyringHandler.submitRequest(request1);
        await keyringHandler.submitRequest(request2);

        expect(mockAccountsService.findById).toHaveBeenCalledTimes(2);
        expect(mockWalletService.handleKeyringRequest).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ account: mockAccount }),
        );
        expect(mockWalletService.handleKeyringRequest).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ account: account2 }),
        );
      });
    });

    describe('multiple networks', () => {
      it('handles different networks correctly', async () => {
        const mainnetRequest: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000014',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Mainnet'),
            },
          },
        };

        const shastaRequest: KeyringRequest = {
          id: '00000000-0000-4000-8000-000000000015',
          origin: 'https://test-origin.com',
          account: mockAccount.id,
          scope: Network.Shasta,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              message: toBase64('Shasta'),
            },
          },
        };

        await keyringHandler.submitRequest(mainnetRequest);
        await keyringHandler.submitRequest(shastaRequest);

        expect(mockWalletService.handleKeyringRequest).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ scope: Network.Mainnet }),
        );
        expect(mockWalletService.handleKeyringRequest).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ scope: Network.Shasta }),
        );
      });
    });
  });

  describe('setSelectedAccounts', () => {
    const NON_EXISTENT_ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174999';

    it('schedules a background sync for known accounts', async () => {
      await keyringHandler.setSelectedAccounts([mockAccount.id]);

      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
        method: 'onSynchronizeSelectedAccounts',
        params: { accountIds: [mockAccount.id] },
        duration: 'PT1S',
      });
    });

    it('rejects if an account id is not a valid UUID', async () => {
      await expect(
        keyringHandler.setSelectedAccounts([mockAccount.id, 'not-a-uuid']),
      ).rejects.toThrow(InvalidParamsError);

      expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
    });

    it('rejects if an account id is not part of existing accounts', async () => {
      await expect(
        keyringHandler.setSelectedAccounts([
          mockAccount.id,
          NON_EXISTENT_ACCOUNT_ID,
        ]),
      ).rejects.toThrow(InvalidParamsError);

      expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
    });
  });

  describe('getAccounts', () => {
    it('fails with cause', async () => {
      const causeError = new Error('Account error');

      mockAccountsService.getAll.mockRejectedValue(causeError);

      await expect(keyringHandler.getAccounts()).rejects.toThrow(
        'Error listing accounts',
      );
    });
  });

  describe('getAccount', () => {
    it('returns the strict keyring account', async () => {
      const result = await keyringHandler.getAccount(mockAccount.id);

      expect(mockAccountsService.findById).toHaveBeenCalledWith(mockAccount.id);
      expect(result).toStrictEqual(
        expect.objectContaining({
          id: mockAccount.id,
          address: mockAccount.address,
        }),
      );
    });

    it('wraps lookup failures in a SnapError', async () => {
      mockAccountsService.findById.mockRejectedValue(
        new Error('lookup failed'),
      );

      await expect(keyringHandler.getAccount(mockAccount.id)).rejects.toThrow(
        'lookup failed',
      );
    });
  });

  describe('deleteAccount', () => {
    it('deletes the account without emitting keyring events', async () => {
      await keyringHandler.deleteAccount(mockAccount.id);

      expect(mockAccountsService.delete).toHaveBeenCalledWith(mockAccount.id);
    });

    it('throws for an invalid account id', async () => {
      await expect(keyringHandler.deleteAccount('not-a-uuid')).rejects.toThrow(
        expect.anything(),
      );

      expect(mockAccountsService.delete).not.toHaveBeenCalled();
    });

    it('throws when the account does not exist', async () => {
      mockAccountsService.findById.mockResolvedValue(null);

      await expect(
        keyringHandler.deleteAccount(mockAccount.id),
      ).rejects.toThrow(`Account "${mockAccount.id}" not found`);

      expect(mockAccountsService.delete).not.toHaveBeenCalled();
    });
  });

  describe('createAccounts', () => {
    it('delegates to accountsService.createAccounts and returns the result', async () => {
      const createdAccounts = [
        {
          id: mockAccount.id,
          address: mockAccount.address,
          type: mockAccount.type,
          options: mockAccount.options,
          methods: mockAccount.methods,
          scopes: mockAccount.scopes,
        },
      ];
      const options: KeyringBatchCreateAccountOptions = {
        type: AccountCreationType.Bip44DeriveIndex,
        entropySource: 'entropy-source-1',
        groupIndex: 0,
      };

      mockAccountsService.createAccounts.mockResolvedValue(createdAccounts);

      const result = await keyringHandler.createAccounts(options);

      expect(mockAccountsService.createAccounts).toHaveBeenCalledWith(options);
      expect(result).toStrictEqual(createdAccounts);
    });

    it('sanitizes errors before rethrowing from accountsService.createAccounts', async () => {
      mockAccountsService.createAccounts.mockRejectedValue(
        new Error('batch create failed'),
      );

      await expect(
        keyringHandler.createAccounts({
          type: AccountCreationType.Bip44DeriveIndex,
          entropySource: 'entropy-source-1',
          groupIndex: 0,
        } satisfies KeyringBatchCreateAccountOptions),
      ).rejects.toThrow(
        'Key derivation failed. Please check your connection and try again.',
      );
    });

    it('delegates bip44:discover to accountsService.createAccounts and returns the account', async () => {
      const createdAccounts = [
        {
          id: mockAccount.id,
          address: mockAccount.address,
          type: mockAccount.type,
          options: mockAccount.options,
          methods: mockAccount.methods,
          scopes: mockAccount.scopes,
        },
      ];
      const options: KeyringBatchCreateAccountOptions = {
        type: AccountCreationType.Bip44Discover,
        entropySource: 'entropy-source-1',
        groupIndex: 0,
      };

      mockAccountsService.createAccounts.mockResolvedValue(createdAccounts);

      const result = await keyringHandler.createAccounts(options);

      expect(mockAccountsService.createAccounts).toHaveBeenCalledWith(options);
      expect(result).toStrictEqual(createdAccounts);
    });

    it('delegates bip44:discover to accountsService.createAccounts and returns empty array when no activity', async () => {
      const options: KeyringBatchCreateAccountOptions = {
        type: AccountCreationType.Bip44Discover,
        entropySource: 'entropy-source-1',
        groupIndex: 5,
      };

      mockAccountsService.createAccounts.mockResolvedValue([]);

      const result = await keyringHandler.createAccounts(options);

      expect(mockAccountsService.createAccounts).toHaveBeenCalledWith(options);
      expect(result).toStrictEqual([]);
    });
  });

  describe('getAccountAssets', () => {
    it('fetches live assets for all account scopes and returns their asset types', async () => {
      const result = await keyringHandler.getAccountAssets(mockAccount.id);

      expect(result).toStrictEqual([
        KnownCaip19Id.TrxMainnet,
        KnownCaip19Id.TrxShasta,
      ]);
      expect(
        mockAssetsService.fetchAccountAssetsFromTrongrid,
      ).toHaveBeenCalledWith(mockAccount);
    });

    it('propagates fetch failures', async () => {
      mockAssetsService.fetchAccountAssetsFromTrongrid.mockRejectedValue(
        new Error('network error'),
      );

      await expect(
        keyringHandler.getAccountAssets(mockAccount.id),
      ).rejects.toThrow('network error');
    });

    it('throws when the account is not found', async () => {
      mockAccountsService.findById.mockResolvedValue(null);

      await expect(
        keyringHandler.getAccountAssets(mockAccount.id),
      ).rejects.toThrow('not found');
    });
  });

  describe('getAccountBalances', () => {
    it('fetches live balances for the account and returns the balance record', async () => {
      const result = await keyringHandler.getAccountBalances(mockAccount.id, [
        KnownCaip19Id.TrxMainnet,
      ]);

      expect(result).toStrictEqual({
        [KnownCaip19Id.TrxMainnet]: {
          amount: '1',
          unit: 'TRX',
        },
      });
      expect(
        mockAssetsService.fetchAccountAssetsFromTrongrid,
      ).toHaveBeenCalledWith(mockAccount);
    });

    it('forwards the native balance metadata', async () => {
      const metadata = {
        energy: { available: '400', limit: '500' },
        bandwidth: { available: '925', limit: '1000' },
        staking: {
          energy: '305',
          bandwidth: '206',
          rewards: '7',
          inLockPeriod: '11',
          readyForWithdrawal: '12',
        },
      };
      mockAssetsService.fetchAccountAssetsFromTrongrid.mockResolvedValue([
        { ...mockLiveAsset, balance: { ...mockLiveAsset.balance, metadata } },
      ]);

      const result = await keyringHandler.getAccountBalances(mockAccount.id, [
        KnownCaip19Id.TrxMainnet,
      ]);

      expect(result).toStrictEqual({
        [KnownCaip19Id.TrxMainnet]: {
          amount: '1',
          unit: 'TRX',
          metadata,
        },
      });
    });

    it('excludes token assets with zero balance', async () => {
      const zeroBalanceToken: Asset = {
        ...mockLiveAsset,
        id: KnownCaip19Id.UsdtMainnet,
        balance: { amount: '0' },
      };

      mockAssetsService.fetchAccountAssetsFromTrongrid.mockResolvedValue([
        mockLiveAsset,
        zeroBalanceToken,
      ]);

      const result = await keyringHandler.getAccountBalances(mockAccount.id, [
        KnownCaip19Id.TrxMainnet,
        KnownCaip19Id.UsdtMainnet,
      ]);

      expect(result).toStrictEqual({
        [KnownCaip19Id.TrxMainnet]: {
          amount: '1',
          unit: 'TRX',
        },
      });
    });

    it('propagates fetch failures', async () => {
      mockAssetsService.fetchAccountAssetsFromTrongrid.mockRejectedValue(
        new Error('network error'),
      );

      await expect(
        keyringHandler.getAccountBalances(mockAccount.id, [
          KnownCaip19Id.TrxMainnet,
        ]),
      ).rejects.toThrow('network error');
    });

    it('throws when the account is not found', async () => {
      mockAccountsService.findById.mockResolvedValue(null);

      await expect(
        keyringHandler.getAccountBalances(mockAccount.id, [
          KnownCaip19Id.TrxMainnet,
        ]),
      ).rejects.toThrow('not found');
    });
  });

  describe('getAccountTransactions', () => {
    it('returns paginated transactions for an account', async () => {
      const result = await keyringHandler.getAccountTransactions(
        mockAccount.id,
        { limit: 10, next: null },
      );

      expect(result).toStrictEqual({ data: [], next: null });
      expect(mockTransactionsService.findByAccounts).toHaveBeenCalledWith([
        mockAccount,
      ]);
    });

    it('starts from the transaction matching the next cursor', async () => {
      mockTransactionsService.findByAccounts.mockResolvedValue([
        { id: 'tx-0' },
        { id: 'tx-1' },
        { id: 'tx-2' },
      ] as never);

      const result = await keyringHandler.getAccountTransactions(
        mockAccount.id,
        { limit: 1, next: 'tx-1' },
      );

      expect(result).toStrictEqual({ data: [{ id: 'tx-1' }], next: 'tx-2' });
    });

    it('throws when the account does not exist', async () => {
      mockAccountsService.findById.mockResolvedValueOnce(null);

      await expect(
        keyringHandler.getAccountTransactions(mockAccount.id, {
          limit: 10,
          next: null,
        }),
      ).rejects.toThrow('Account not found');
    });

    it('wraps account lookup failures in a SnapError', async () => {
      mockAccountsService.findById.mockRejectedValue(
        new Error('lookup failed'),
      );

      await expect(
        keyringHandler.getAccountTransactions(mockAccount.id, {
          limit: 10,
          next: null,
        }),
      ).rejects.toThrow('lookup failed');
    });

    it('propagates transaction lookup failures', async () => {
      const error = new Error('transactions unavailable');
      mockTransactionsService.findByAccounts.mockRejectedValue(error);

      await expect(
        keyringHandler.getAccountTransactions(mockAccount.id, {
          limit: 10,
          next: null,
        }),
      ).rejects.toBe(error);
      expect(mockLogger.error).toHaveBeenCalledWith(
        '[🔑 KeyringHandler]',
        { error },
        'Error listing account transactions',
      );
    });
  });

  describe('resolveAccountAddress', () => {
    it('resolves the address from the sorted accounts', async () => {
      mockWalletService.resolveAccountAddress.mockResolvedValue({
        address: 'tron:728126428:TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      });
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'eth_requestAccounts',
      };

      const result = await keyringHandler.resolveAccountAddress(
        Network.Mainnet,
        request,
      );

      expect(mockWalletService.resolveAccountAddress).toHaveBeenCalledWith(
        [mockAccount],
        Network.Mainnet,
        request,
      );
      expect(result).toStrictEqual({
        address: 'tron:728126428:TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      });
    });
  });

  describe('exportAccount', () => {
    const validPrivateKeyHex = 'a'.repeat(64);

    it('returns the private key with default hexadecimal encoding', async () => {
      const result = await keyringHandler.exportAccount(mockAccount.id);

      expect(result).toStrictEqual({
        type: 'private-key',
        encoding: 'hexadecimal',
        privateKey: validPrivateKeyHex,
      });
      expect(mockAccountsService.deriveTronKeypair).toHaveBeenCalledWith({
        entropySource: mockAccount.entropySource,
        derivationPath: mockAccount.derivationPath,
      });
    });

    it('returns the private key with explicit hexadecimal encoding', async () => {
      const options: ExportAccountOptions = {
        type: 'private-key',
        encoding: 'hexadecimal',
      };

      const result = await keyringHandler.exportAccount(
        mockAccount.id,
        options,
      );

      expect(result).toStrictEqual({
        type: 'private-key',
        encoding: 'hexadecimal',
        privateKey: validPrivateKeyHex,
      });
    });

    it('throws when the account is not found', async () => {
      mockAccountsService.findById.mockResolvedValue(null);

      await expect(
        keyringHandler.exportAccount(mockAccount.id),
      ).rejects.toThrow('not found');
    });

    it('throws when a non-hexadecimal encoding is requested', async () => {
      const options = {
        type: 'private-key',
        encoding: 'base58',
      } as unknown as ExportAccountOptions;

      await expect(
        keyringHandler.exportAccount(mockAccount.id, options),
      ).rejects.toThrow('Only hexadecimal private key export is supported');
    });

    it('throws SnapError when key derivation fails', async () => {
      mockAccountsService.deriveTronKeypair.mockRejectedValue(
        new Error('derivation failed'),
      );

      await expect(
        keyringHandler.exportAccount(mockAccount.id),
      ).rejects.toThrow('Error exporting account');
    });

    it('throws SnapError when the derived private key fails hex validation', async () => {
      mockAccountsService.deriveTronKeypair.mockResolvedValue({
        privateKeyHex: 'not-valid-hex',
        privateKeyBytes: new Uint8Array(32),
        publicKeyBytes: new Uint8Array(33),
        address: mockAccount.address,
      });

      await expect(
        keyringHandler.exportAccount(mockAccount.id),
      ).rejects.toThrow('Error exporting account');
    });
  });
});
