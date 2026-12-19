import { SnapError } from '@metamask/snaps-sdk';
import {
  assert,
  bytesToBase64,
  bytesToHex,
  stringToBytes,
} from '@metamask/utils';
import { TronWeb, Types as TronwebTypes } from 'tronweb';
import type { Mock } from 'vitest';

import { TronWebFactory } from '../../clients/tronweb/TronWebFactory';
import { Network } from '../../constants';
import snapContext from '../../context';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import {
  TronMultichainErrors,
  TronMultichainMethod,
} from '../../handlers/keyring/keyring-types';
import { mockLogger } from '../../utils/mockLogger';
import type { AccountsService } from '../accounts/AccountsService';
import { configProvider } from '../config';
import { WalletService } from './WalletService';

const MOCK_BLOCK_TIMESTAMP = 1_700_000_000_000;

const getRefBlockBytes = (number: number): string =>
  number.toString(16).slice(-4).padStart(4, '0');

/**
 * Builds a signed transaction as returned by `tronWeb.trx.sign`.
 *
 * @param signature - The transaction signatures.
 * @returns A signed transaction.
 */
function createSignedTransaction(
  signature: string[],
): TronwebTypes.SignedTransaction {
  return {
    visible: false,
    txID: '',
    raw_data: {
      contract: [],
      ref_block_bytes: '',
      ref_block_hash: '',
      expiration: 0,
      timestamp: 0,
    },
    raw_data_hex: '',
    signature,
  };
}

/**
 * Helper function to convert string to base64.
 *
 * @param str - The string to convert.
 * @returns Base64 encoded string.
 */
function toBase64(str: string): string {
  return bytesToBase64(stringToBytes(str));
}

/**
 * Helper function to convert string to hex.
 *
 * @param str - The string to convert.
 * @returns Hex encoded string (without 0x prefix).
 */
function toHex(str: string): string {
  return bytesToHex(stringToBytes(str)).slice(2);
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

describe('WalletService', () => {
  const TEST_ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
  const ALT_OWNER_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const ALT_ADDRESS = TronWeb.address.fromHex(ALT_OWNER_HEX);
  const mockTronKeypair = {
    privateKeyBytes: new Uint8Array(32),
    publicKeyBytes: new Uint8Array(33),
    privateKeyHex: 'abcd1234privatekey',
    address: TEST_ADDRESS,
  };

  const mockAccount: TronKeyringAccount = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    address: TEST_ADDRESS,
    options: {},
    methods: ['signMessage', 'signTransaction'],
    type: 'tron:eoa',
    scopes: [Network.Mainnet, Network.Shasta],
    entropySource: 'entropy-source-1',
    derivationPath: "m/44'/195'/0'/0/0",
    index: 0,
  };

  let walletService: WalletService;
  let mockAccountsService: AccountsService;
  let mockTronWebFactory: TronWebFactory;
  let mockTronWeb: TronWeb;
  let mockDeserializeTransaction: Mock<
    (type: string, rawDataHex: string) => TronwebTypes.Transaction['raw_data']
  >;

  beforeEach(() => {
    mockTronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' });
    vi.spyOn(mockTronWeb.trx, 'signMessageV2').mockReturnValue(
      '0xsignature123',
    );
    vi.spyOn(mockTronWeb.trx, 'getCurrentBlock');
    vi.spyOn(mockTronWeb.trx, 'sign').mockResolvedValue(
      createSignedTransaction(['abcd1234signature']),
    );
    vi.spyOn(mockTronWeb, 'isAddress').mockReturnValue(true);

    mockDeserializeTransaction = vi
      .fn<
        (
          type: string,
          rawDataHex: string,
        ) => TronwebTypes.Transaction['raw_data']
      >()
      .mockReturnValue({
        contract: [
          {
            type: TronwebTypes.ContractType.TransferContract,
            parameter: {
              type_url: 'type.googleapis.com/protocol.TransferContract',
              value: {
                owner_address: TronWeb.address.toHex(TEST_ADDRESS),

                to_address: '41123456',
                amount: 1000000,
              },
            },
          },
        ],
        ref_block_bytes: getRefBlockBytes(200_000),
        ref_block_hash: '1122334455667788',
        expiration: MOCK_BLOCK_TIMESTAMP + 45_000,
        timestamp: MOCK_BLOCK_TIMESTAMP,
      });
    mockTronWeb.utils = {
      ...mockTronWeb.utils,
      deserializeTx: { deserializeTransaction: mockDeserializeTransaction },
      transaction: {
        ...mockTronWeb.utils.transaction,
        txPbToRawDataHex: vi.fn().mockReturnValue('refreshed-raw-data-hex'),
      },
    };

    mockAccountsService = snapContext.accountsService;
    vi.spyOn(mockAccountsService, 'deriveTronKeypair').mockResolvedValue(
      mockTronKeypair,
    );

    mockTronWebFactory = new TronWebFactory({ configProvider });
    vi.spyOn(mockTronWebFactory, 'createClient').mockReturnValue(mockTronWeb);

    walletService = new WalletService({
      logger: mockLogger,
      accountsService: mockAccountsService,
      tronWebFactory: mockTronWebFactory,
    });
  });

  describe('handleKeyringRequest', () => {
    it('routes signMessage requests correctly', async () => {
      const params = {
        address: TEST_ADDRESS,
        message: toBase64('Hello World'),
      };

      const result = await walletService.handleKeyringRequest({
        account: mockAccount,
        scope: Network.Mainnet,
        method: TronMultichainMethod.SignMessage,
        params,
      });

      expect(result).toStrictEqual({ signature: '0xsignature123' });
      expect(mockAccountsService.deriveTronKeypair).toHaveBeenCalledWith({
        entropySource: mockAccount.entropySource,
        derivationPath: mockAccount.derivationPath,
      });
    });

    it('routes signTransaction requests correctly', async () => {
      const params = {
        address: TEST_ADDRESS,
        transaction: {
          rawDataHex: toHex('transaction-data'),
          type: 'TransferContract',
        },
      };

      const result = await walletService.handleKeyringRequest({
        account: mockAccount,
        scope: Network.Mainnet,
        method: TronMultichainMethod.SignTransaction,
        params,
      });

      expect(result).toStrictEqual({ signature: '0xabcd1234signature' });
    });

    it('throws SnapError for unsupported methods', async () => {
      await expect(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          // @ts-expect-error - an unsupported method exercises the default branch
          method: 'unsupportedMethod',
          params: {},
        }),
      ).rejects.toThrow(SnapError);
    });

    it('handles user rejection errors', async () => {
      vi.mocked(mockTronWeb.trx.signMessageV2).mockImplementation(() => {
        throw Object.assign(new Error('User rejected'), { code: 4100 });
      });

      await expect(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignMessage,
          params: {
            address: TEST_ADDRESS,
            message: toBase64('Hello'),
          },
        }),
      ).rejects.toThrow(TronMultichainErrors.UserRejected.message);

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignMessage,
          params: {
            address: TEST_ADDRESS,
            message: toBase64('Hello'),
          },
        }),
      );

      expect((error as SnapError).code).toBe(4001);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UserRejected.code,
        message: TronMultichainErrors.UserRejected.message,
        failurePhase: 'confirmation',
      });
    });

    it('treats an inner 4001 error as a user rejection', async () => {
      // The message must not mention "rejected", so only the EIP-1193 code
      // can route this error into the user-rejection branch.
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('The request was denied'), { code: 4001 }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      expect(error).toBeInstanceOf(SnapError);
      expect((error as SnapError).message).toBe(
        TronMultichainErrors.UserRejected.message,
      );
      // The surfaced rejection carries the canonical EIP-1193 code.
      expect((error as SnapError).code).toBe(4001);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UserRejected.code,
        message: TronMultichainErrors.UserRejected.message,
        failurePhase: 'confirmation',
      });
    });

    it('treats an inner -32602 error as invalid parameters', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('Expected a value of type string'), {
          code: -32602,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      expect(error).toBeInstanceOf(SnapError);
      expect((error as SnapError).message).toBe(
        'Expected a value of type string',
      );
      expect((error as SnapError).code).toBe(
        TronMultichainErrors.InvalidParams.code,
      );
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.InvalidParams.code,
        message: TronMultichainErrors.InvalidParams.message,
        failurePhase: 'validation',
      });
    });

    it('classifies an explicit -32602 error as invalid parameters even when its message mentions rejection', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('the request was rejected by the node'), {
          code: -32602,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // The explicit code wins over the message: this is not a user
      // rejection, so it must not surface as 4001 with the confirmation
      // phase.
      expect((error as SnapError).code).toBe(
        TronMultichainErrors.InvalidParams.code,
      );
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.InvalidParams.code,
        message: TronMultichainErrors.InvalidParams.message,
        failurePhase: 'validation',
      });
    });

    it('does not surface an unrelated rejected message as a user rejection', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('the network rejected the transaction'), {
          code: -32000,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // A message that merely mentions "rejected" is not a user rejection:
      // it stays an unknown signing failure instead of surfacing as 4001.
      // The top-level code is the generic JSON-RPC internal-error code:
      // some clients treat a top-level 5000 as a user rejection, while the
      // UnknownError descriptor's 5000 stays in `data`.
      expect((error as SnapError).code).toBe(-32603);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UnknownError.code,
        message: TronMultichainErrors.UnknownError.message,
        failurePhase: 'snap_rpc',
      });
    });

    it('keeps an explicit non-parameter code even when its message contains Invalid', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('Invalid response from node'), {
          code: -32000,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // The explicit code rules out the "Invalid" message heuristic: this
      // stays an unknown signing failure.
      // The top-level code is the generic JSON-RPC internal-error code:
      // some clients treat a top-level 5000 as a user rejection, while the
      // UnknownError descriptor's 5000 stays in `data`.
      expect((error as SnapError).code).toBe(-32603);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UnknownError.code,
        message: TronMultichainErrors.UnknownError.message,
        failurePhase: 'snap_rpc',
      });
    });

    it('classifies an uncoded invalid error as invalid parameters', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        new Error('Invalid signature payload'),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // Without an explicit code, the "Invalid" message heuristic still
      // applies.
      expect((error as SnapError).code).toBe(
        TronMultichainErrors.InvalidParams.code,
      );
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.InvalidParams.code,
        message: TronMultichainErrors.InvalidParams.message,
        failurePhase: 'validation',
      });
    });

    it('rethrows a coded error mentioning lowercase invalid without wrapping it', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('invalid node response'), {
          code: -32000,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // The explicit code rules out the format-message heuristic inside
      // signTransaction, so the error reaches the boundary untouched and
      // stays an unknown signing failure.
      // The top-level code is the generic JSON-RPC internal-error code:
      // some clients treat a top-level 5000 as a user rejection, while the
      // UnknownError descriptor's 5000 stays in `data`.
      expect((error as SnapError).code).toBe(-32603);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UnknownError.code,
        message: TronMultichainErrors.UnknownError.message,
        failurePhase: 'snap_rpc',
      });
    });

    it('keeps a 4001 error mentioning invalid a user rejection', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        Object.assign(new Error('invalid request: user declined'), {
          code: 4001,
        }),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // The rejection code outranks the message: the error is not wrapped
      // as a transaction-format failure and stays a user rejection.
      expect((error as SnapError).code).toBe(4001);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UserRejected.code,
        message: TronMultichainErrors.UserRejected.message,
        failurePhase: 'confirmation',
      });
    });

    it('tags invalid transaction payloads with the validation phase', async () => {
      mockDeserializeTransaction.mockImplementation(() => {
        throw new Error('Failed to deserialize transaction');
      });

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('unparseable-transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      expect(error).toBeInstanceOf(SnapError);
      expect((error as SnapError).message).toContain(
        'Invalid transaction format',
      );
      expect((error as SnapError).code).toBe(
        TronMultichainErrors.InvalidParams.code,
      );
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.InvalidParams.code,
        message: TronMultichainErrors.InvalidParams.message,
        failurePhase: 'validation',
      });
    });

    it('tags signing failures with the snap_rpc phase', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockRejectedValue(
        new Error('Sign failed'),
      );

      const error = await getRejection(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignTransaction,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      expect(error).toBeInstanceOf(SnapError);
      expect((error as SnapError).message).toBe('Sign failed');
      // The top-level code is the generic JSON-RPC internal-error code:
      // some clients treat a top-level 5000 as a user rejection, while the
      // UnknownError descriptor's 5000 stays in `data`.
      expect((error as SnapError).code).toBe(-32603);
      expect((error as SnapError).data).toStrictEqual({
        code: TronMultichainErrors.UnknownError.code,
        message: TronMultichainErrors.UnknownError.message,
        failurePhase: 'snap_rpc',
      });
    });

    it('handles invalid parameter errors', async () => {
      await expect(
        walletService.handleKeyringRequest({
          account: mockAccount,
          scope: Network.Mainnet,
          method: TronMultichainMethod.SignMessage,
          params: {
            // Missing required fields
          },
        }),
      ).rejects.toThrow('Expected a');
    });
  });

  describe('signMessage', () => {
    it('signs a message successfully', async () => {
      const params = {
        address: TEST_ADDRESS,
        message: toBase64('Hello World'),
      };

      const result = await walletService.signMessage({
        account: mockAccount,
        scope: Network.Mainnet,
        params,
      });

      expect(result).toStrictEqual({ signature: '0xsignature123' });
      expect(mockAccountsService.deriveTronKeypair).toHaveBeenCalledWith({
        entropySource: mockAccount.entropySource,
        derivationPath: mockAccount.derivationPath,
      });
      expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(
        Network.Mainnet,
        mockTronKeypair.privateKeyHex,
      );
      expect(mockTronWeb.trx.signMessageV2).toHaveBeenCalledWith(
        'Hello World',
        mockTronKeypair.privateKeyHex,
      );
    });

    it('decodes base64 message before signing', async () => {
      const originalMessage = 'Test Message 123';
      const params = {
        address: TEST_ADDRESS,
        message: toBase64(originalMessage),
      };

      await walletService.signMessage({
        account: mockAccount,
        scope: Network.Mainnet,
        params,
      });

      expect(mockTronWeb.trx.signMessageV2).toHaveBeenCalledWith(
        originalMessage,
        expect.any(String),
      );
    });

    it('throws error for invalid params', async () => {
      await expect(
        walletService.signMessage({
          account: mockAccount,
          scope: Network.Mainnet,
          params: {
            // Missing required fields
          },
        }),
      ).rejects.toThrow('Expected a');
    });
  });

  describe('signTransaction', () => {
    it('signs a transaction successfully', async () => {
      const transactionData = 'transaction-data-bytes';
      const params = {
        address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
        transaction: {
          rawDataHex: toHex(transactionData),
          type: 'TransferContract',
        },
      };

      const result = await walletService.signTransaction({
        account: mockAccount,
        scope: Network.Mainnet,
        params,
      });

      expect(result).toStrictEqual({ signature: '0xabcd1234signature' });
      expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(
        Network.Mainnet,
        mockTronKeypair.privateKeyHex,
      );
    });

    it('deserializes transaction from hex', async () => {
      const params = {
        address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
        transaction: {
          rawDataHex: toHex('tx-data'),
          type: 'TransferContract',
        },
      };

      await walletService.signTransaction({
        account: mockAccount,
        scope: Network.Mainnet,
        params,
      });

      expect(mockDeserializeTransaction).toHaveBeenCalled();
      expect(mockTronWeb.trx.sign).toHaveBeenCalled();
    });

    it('signs the original dApp payload without modifying it', async () => {
      const rawDataHex = toHex('transaction-data');
      const deserializedRawData: TronwebTypes.Transaction['raw_data'] = {
        contract: [
          {
            type: TronwebTypes.ContractType.TransferContract,
            parameter: {
              type_url: 'type.googleapis.com/protocol.TransferContract',
              value: {
                owner_address: TronWeb.address.toHex(TEST_ADDRESS),
                to_address: '41123456',
                amount: 1000000,
              },
            },
          },
        ],
        ref_block_bytes: '0001',
        ref_block_hash: 'outdatedhash',
        // A stale expiration must NOT be refreshed: the dApp broadcasts using
        // its original TxID, so the snap signs exactly what it received.
        expiration: MOCK_BLOCK_TIMESTAMP - 1,
        timestamp: MOCK_BLOCK_TIMESTAMP - 60_000,
      };
      mockDeserializeTransaction.mockReturnValue(deserializedRawData);

      await walletService.signTransaction({
        account: mockAccount,
        scope: Network.Mainnet,
        params: {
          address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
          transaction: {
            rawDataHex,
            type: 'TransferContract',
          },
        },
      });

      const signedTransaction = vi.mocked(mockTronWeb.trx.sign).mock
        .calls[0]?.[0];
      assert(typeof signedTransaction === 'object');

      // The payload signed is exactly the one submitted by the dApp.
      expect(signedTransaction.raw_data).toStrictEqual(deserializedRawData);
      expect(signedTransaction.raw_data_hex).toBe(rawDataHex);
      // Native SHA-256 must hash the serialized raw data byte-for-byte.
      expect(signedTransaction.txID).toBe(
        '0fbaa39ed260d6545e0061c4d5199e24e436978b6d60b732753c0ccffc49ef9b',
      );
      // No refresh helpers are invoked on the dApp sign path.
      expect(mockTronWeb.trx.getCurrentBlock).not.toHaveBeenCalled();
      expect(
        mockTronWeb.utils.transaction.txPbToRawDataHex,
      ).not.toHaveBeenCalled();
    });

    it('handles transaction format errors', async () => {
      mockDeserializeTransaction.mockImplementation(() => {
        throw new Error('Failed to deserialize transaction');
      });

      const error = await getRejection(
        walletService.signTransaction({
          account: mockAccount,
          scope: Network.Mainnet,
          params: {
            address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
            transaction: {
              rawDataHex: toHex('valid-but-unparseable-transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      );

      // The format error carries the standard invalid-parameters code
      // instead of SnapError's generic default.
      expect(error).toBeInstanceOf(SnapError);
      expect((error as SnapError).message).toContain(
        'Invalid transaction format',
      );
      expect((error as SnapError).code).toBe(
        TronMultichainErrors.InvalidParams.code,
      );
    });

    it('throws error for invalid params', async () => {
      await expect(
        walletService.signTransaction({
          account: mockAccount,
          scope: Network.Mainnet,
          params: {
            // Missing required fields
          },
        }),
      ).rejects.toThrow('Expected');
    });

    it('prefixes signature with 0x', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockResolvedValue(
        createSignedTransaction(['abcdef123456']),
      );

      const result = await walletService.signTransaction({
        account: mockAccount,
        scope: Network.Mainnet,
        params: {
          address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
          transaction: {
            rawDataHex: toHex('transaction-data'),
            type: 'TransferContract',
          },
        },
      });

      expect(result.signature).toMatch(/^0x/u);
      expect(result.signature).toBe('0xabcdef123456');
    });

    it('handles empty signature array', async () => {
      vi.mocked(mockTronWeb.trx.sign).mockResolvedValue(
        createSignedTransaction([]),
      );

      const result = await walletService.signTransaction({
        account: mockAccount,
        scope: Network.Mainnet,
        params: {
          address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
          transaction: {
            rawDataHex: toHex('transaction-data'),
            type: 'TransferContract',
          },
        },
      });

      expect(result.signature).toBe('0x');
    });

    it('rejects transactions whose owner_address does not match the signer', async () => {
      mockDeserializeTransaction.mockReturnValue({
        contract: [
          {
            type: TronwebTypes.ContractType.TransferContract,
            parameter: {
              type_url: 'type.googleapis.com/protocol.TransferContract',
              value: {
                owner_address: ALT_OWNER_HEX,

                to_address: '41123456',
                amount: 1000000,
              },
            },
          },
        ],
        ref_block_bytes: getRefBlockBytes(200_000),
        ref_block_hash: '1122334455667788',
        expiration: MOCK_BLOCK_TIMESTAMP + 45_000,
        timestamp: MOCK_BLOCK_TIMESTAMP,
      });

      await expect(
        walletService.signTransaction({
          account: mockAccount,
          scope: Network.Mainnet,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      ).rejects.toThrow(
        `Transaction owner_address (${ALT_ADDRESS}) does not match derived signer address (${TEST_ADDRESS})`,
      );
    });

    it('rejects when the resolved account address does not match the derived signer', async () => {
      vi.mocked(mockAccountsService.deriveTronKeypair).mockResolvedValue({
        ...mockTronKeypair,
        address: ALT_ADDRESS,
      });

      await expect(
        walletService.signTransaction({
          account: mockAccount,
          scope: Network.Mainnet,
          params: {
            address: TEST_ADDRESS,
            transaction: {
              rawDataHex: toHex('transaction-data'),
              type: 'TransferContract',
            },
          },
        }),
      ).rejects.toThrow(
        `Transaction owner_address (${TEST_ADDRESS}) does not match derived signer address (${ALT_ADDRESS})`,
      );
    });
  });

  describe('resolveAccountAddress', () => {
    const keyringAccounts = [
      {
        ...mockAccount,
        address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
        scopes: [Network.Mainnet, Network.Shasta],
      },
      {
        ...mockAccount,
        id: '987e6543-e89b-42d3-a456-426614174999',
        address: 'TGehVcNhud84JDCGrNHKVz9jEAVKUpbuiv',
        scopes: [Network.Mainnet],
      },
    ];

    it('resolves valid Tron address for signMessage', async () => {
      const scope = Network.Mainnet;
      const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { address, message: toBase64('test') },
      };

      vi.mocked(mockTronWeb.isAddress).mockReturnValue(true);

      const result = await walletService.resolveAccountAddress(
        keyringAccounts,
        scope,
        request,
      );

      expect(result).toStrictEqual({ address: `${scope}:${address}` });
      expect(mockTronWeb.isAddress).toHaveBeenCalledWith(address);
    });

    it('resolves valid Tron address for signTransaction', async () => {
      const scope = Network.Mainnet;
      const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signTransaction',
        params: {
          scope,
          address,
          transaction: {
            rawDataHex: toHex('transaction-data'),
            type: 'TransferContract',
          },
        },
      };

      vi.mocked(mockTronWeb.isAddress).mockReturnValue(true);

      const result = await walletService.resolveAccountAddress(
        keyringAccounts,
        scope,
        request,
      );

      expect(result).toStrictEqual({ address: `${scope}:${address}` });
      expect(mockTronWeb.isAddress).toHaveBeenCalledWith(address);
    });

    it('throws error for invalid address', async () => {
      const scope = Network.Mainnet;
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { address: 'invalid-address', message: toBase64('test') },
      };

      vi.mocked(mockTronWeb.isAddress).mockReturnValue(false);

      await expect(
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('Invalid Tron address');
    });

    it('throws error for missing address parameter', async () => {
      const scope = Network.Mainnet;
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { message: toBase64('test') },
      };

      await expect(
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('Address parameter is required');
    });

    it('throws error for account not in keyring', async () => {
      const scope = Network.Mainnet;
      const address = 'TUnknownAddressNotInKeyring1234567890';
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { address, message: toBase64('test') },
      };

      vi.mocked(mockTronWeb.isAddress).mockReturnValue(true);

      await expect(
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('Account not found in keyring');
    });

    it('throws error for no accounts with scope', async () => {
      const scope = Network.Nile;
      const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { address, message: toBase64('test') },
      };

      await expect(
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('No accounts with scope');
    });

    it('throws error for unsupported method', async () => {
      const scope = Network.Mainnet;
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'unsupportedMethod',
        params: { address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' },
      };

      await expect(
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('Expected one of');
    });

    it('resolves address for different networks', async () => {
      const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        method: 'signMessage',
        params: { address, message: toBase64('test') },
      };

      vi.mocked(mockTronWeb.isAddress).mockReturnValue(true);

      const shastaResult = await walletService.resolveAccountAddress(
        keyringAccounts,
        Network.Shasta,
        request,
      );

      expect(shastaResult).toStrictEqual({
        address: `${Network.Shasta}:${address}`,
      });
      expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(
        Network.Shasta,
      );
    });

    it('throws error for missing method', async () => {
      const scope = Network.Mainnet;
      const request = {
        jsonrpc: '2.0' as const,
        id: 1,
        params: { address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' },
      };

      await expect(
        // @ts-expect-error - a request without a method exercises validation
        walletService.resolveAccountAddress(keyringAccounts, scope, request),
      ).rejects.toThrow('Expected one of');
    });
  });
});
