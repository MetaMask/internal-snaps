import { Psbt, Address, Amount } from '@metamask/bitcoindevkit';
import type { Transaction, Txid } from '@metamask/bitcoindevkit';
import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import { BtcScope, FeeType, TransactionType } from '@metamask/keyring-api';
import type { JsonRpcRequest } from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { Logger, BitcoinAccount } from '../entities';
import { ValidationError } from '../entities';
import type { AccountUseCases, SendFlowUseCases } from '../use-cases';
import { Caip19Asset } from './caip';
import * as Mappings from './mappings';
import { mapPsbtToTransaction } from './mappings';
import { RpcHandler } from './RpcHandler';
import { RpcMethod, SendErrorCodes } from './validation';

const mockPsbt = mock<Psbt>();

// TODO: enable when this is merged: https://github.com/rustwasm/wasm-bindgen/issues/1818
/* eslint-disable @typescript-eslint/naming-convention */
describe('RpcHandler', () => {
  const mockSendFlowUseCases = mock<SendFlowUseCases>();
  const mockAccountsUseCases = mock<AccountUseCases>();
  const mockLogger = mock<Logger>();
  const origin = 'metamask';
  const validAccountId = '724ac464-6572-4d9c-a8e2-4075c8846d65';

  const handler = new RpcHandler(
    mockSendFlowUseCases,
    mockAccountsUseCases,
    mockLogger,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Psbt, 'from_string');
    vi.spyOn(Address, 'from_string');
    vi.spyOn(Amount, 'from_btc');
    vi.spyOn(Mappings, 'mapPsbtToTransaction');

    vi.mocked(Psbt.from_string).mockReturnValue(mockPsbt);

    // setup Address mock with validation logic
    const validAddresses = [
      'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8', // bech32 mainnet
      'bc1qtest123address', // test address
      '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', // P2PKH mainnet
      '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', // P2SH mainnet
    ];

    vi.mocked(Address.from_string).mockImplementation(
      (address: string, _: string) => {
        if (validAddresses.includes(address)) {
          return { toString: () => address } as any;
        }
        throw new Error(`Invalid address: ${address}`);
      },
    );
  });

  describe('parameter validation', () => {
    describe('onAddressInput validation', () => {
      beforeEach(() => {
        const mockAccount = mock<BitcoinAccount>({ network: 'bitcoin' });
        mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      });

      it('rejects invalid address format', async () => {
        const invalidAddressRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAddressInput,
          params: {
            value: 'not-a-valid-address',
            accountId: validAccountId,
          },
        };

        const result = await handler.route(origin, invalidAddressRequest);

        expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
        expect(mockLogger.error).toHaveBeenCalledWith(
          'Invalid address for network %s. Error: %s',
          'bitcoin',
          'Invalid address: not-a-valid-address',
        );
        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.Invalid }],
        });
      });

      it('rejects invalid UUID accountId', async () => {
        const invalidRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAddressInput,
          params: {
            value: 'bcrt1qjtgffm20l9vu6a7gacxvpu2ej4kdcsgcgnly6t',
            accountId: 'not-a-uuid',
          },
        };

        await expect(handler.route(origin, invalidRequest)).rejects.toThrow(
          'Expected a string matching',
        );
      });

      it('rejects missing value parameter', async () => {
        const missingValueRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAddressInput,
          params: {
            accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
            // Missing 'value' field
          } as any,
        };

        await expect(
          handler.route(origin, missingValueRequest),
        ).rejects.toThrow('At path: value -- Expected a string');
      });

      it('rejects missing accountId parameter', async () => {
        const missingAccountRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAddressInput,
          params: {
            value: 'bcrt1qjtgffm20l9vu6a7gacxvpu2ej4kdcsgcgnly6t',
            // Missing 'accountId' field
          } as any,
        };

        await expect(
          handler.route(origin, missingAccountRequest),
        ).rejects.toThrow('At path: accountId -- Expected a string');
      });
    });

    describe('onAmountInput validation', () => {
      it('rejects invalid UUID accountId', async () => {
        const invalidRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAmountInput,
          params: {
            value: '1.5',
            accountId: 'not-a-uuid',
            assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          },
        };

        await expect(handler.route(origin, invalidRequest)).rejects.toThrow(
          'Expected a string matching',
        );
      });

      it('rejects negative amounts', async () => {
        const negativeAmountRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAmountInput,
          params: {
            value: '-0.5',
            accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
            assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          },
        };

        const result = await handler.route(origin, negativeAmountRequest);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.Invalid }],
        });
      });

      it('rejects zero amount', async () => {
        const zeroAmountRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAmountInput,
          params: {
            value: '0',
            accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
            assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          },
        };

        const result = await handler.route(origin, zeroAmountRequest);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.Invalid }],
        });
      });

      it('rejects invalid number formats', async () => {
        const testCases = ['abc', '1.2.3', 'not-a-number', 'NaN', 'Infinity'];

        for (const invalidValue of testCases) {
          const invalidAmountRequest: JsonRpcRequest = {
            id: 1,
            jsonrpc: '2.0',
            method: RpcMethod.OnAmountInput,
            params: {
              value: invalidValue,
              accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
              assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
            },
          };

          const result = await handler.route(origin, invalidAmountRequest);

          expect(result).toStrictEqual({
            valid: false,
            errors: [{ code: SendErrorCodes.Invalid }],
          });
        }
      });

      it('rejects missing assetId parameter', async () => {
        const missingAssetRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAmountInput,
          params: {
            value: '1.5',
            accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
            // Missing 'assetId' field
          } as any,
        };

        await expect(
          handler.route(origin, missingAssetRequest),
        ).rejects.toThrow(
          'At path: assetId -- Expected a value of type `CaipAssetType`',
        );
      });

      it('rejects invalid assetId format', async () => {
        const invalidAssetRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.OnAmountInput,
          params: {
            value: '1.5',
            accountId: 'e36749ce-7c63-41df-b23c-6446c69b8e96',
            assetId: 'invalid-asset-id',
          },
        };

        await expect(
          handler.route(origin, invalidAssetRequest),
        ).rejects.toThrow(
          'At path: assetId -- Expected a value of type `CaipAssetType`',
        );
      });
    });

    describe('verifyMessage validation', () => {
      it('rejects missing parameters', async () => {
        const missingParamsRequest: JsonRpcRequest = {
          id: 1,
          jsonrpc: '2.0',
          method: RpcMethod.VerifyMessage,
          params: {
            address: 'bcrt1qjtgffm20l9vu6a7gacxvpu2ej4kdcsgcgnly6t',
            // Missing 'message' and 'signature'
          } as any,
        };

        await expect(
          handler.route(origin, missingParamsRequest),
        ).rejects.toThrow('At path: message -- Expected a string');
      });
    });
  });

  describe('route', () => {
    const request: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.StartSendTransactionFlow,
      params: {
        account: validAccountId,
      },
    };

    it('throws error if missing params', async () => {
      await expect(
        handler.route(origin, { ...request, params: undefined }),
      ).rejects.toThrow('Missing params');
    });

    it('throws error if unrecognized method', async () => {
      await expect(
        handler.route(origin, { ...request, method: 'randomMethod' }),
      ).rejects.toThrow('Method not found: randomMethod');
    });
  });

  describe('executeSendFlow', () => {
    const request: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.StartSendTransactionFlow,
      params: {
        account: validAccountId,
      },
    };

    it('executes startSendTransactionFlow', async () => {
      mockSendFlowUseCases.display.mockResolvedValue(mockPsbt);
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        canBeMalleable: false,
      });

      const result = await handler.route(origin, request);

      expect(mockSendFlowUseCases.display).toHaveBeenCalledWith(validAccountId);
      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        validAccountId,
        mockPsbt,
        'metamask',
        { broadcast: true, fill: false },
      );
      expect(result).toStrictEqual({
        transactionId: 'txId',
        canBeMalleable: false,
      });
    });

    it('propagates canBeMalleable=true from legacy P2PKH accounts', async () => {
      mockSendFlowUseCases.display.mockResolvedValue(mockPsbt);
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        canBeMalleable: true,
      });

      const result = await handler.route(origin, request);

      expect(result).toStrictEqual({
        transactionId: 'txId',
        canBeMalleable: true,
      });
    });

    it('throws when canBeMalleable is missing (signPsbt did not broadcast)', async () => {
      mockSendFlowUseCases.display.mockResolvedValue(mockPsbt);
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        // canBeMalleable intentionally omitted
      });

      await expect(handler.route(origin, request)).rejects.toThrow(
        'signPsbt returned txid without canBeMalleable flag',
      );
    });

    it('propagates errors from display', async () => {
      const error = new Error();
      mockSendFlowUseCases.display.mockRejectedValue(error);

      await expect(handler.route(origin, request)).rejects.toThrow(error);

      expect(mockSendFlowUseCases.display).toHaveBeenCalled();
      expect(mockAccountsUseCases.signPsbt).not.toHaveBeenCalled();
    });

    it('propagates errors from send', async () => {
      const error = new Error();
      mockSendFlowUseCases.display.mockResolvedValue(mockPsbt);
      mockAccountsUseCases.signPsbt.mockRejectedValue(error);

      await expect(handler.route(origin, request)).rejects.toThrow(error);

      expect(mockSendFlowUseCases.display).toHaveBeenCalled();
      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalled();
    });
  });

  describe('signAndSendTransaction', () => {
    const psbt =
      'cHNidP8BAI4CAAAAAAM1gwEAAAAAACJRIORP1Ndiq325lSC/jMG0RlhATHYmuuULfXgEHUM3u5i4AAAAAAAAAAAxai8AAUSx+i9Igg4HWdcpyagCs8mzuRCklgA7nRMkm69rAAAAAAAAAAAAAQACAAAAACp2AAAAAAAAFgAUgu3FEiFNy9ZR/zSpTo9nHREjrSoAAAAAAAAAAAA=';
    const request: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.SignAndSendTransaction,
      params: {
        accountId: validAccountId,
        transaction: psbt,
      },
    };

    it('executes signAndSendTransaction', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        canBeMalleable: false,
      });

      const result = await handler.route(origin, request);

      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        validAccountId,
        mockPsbt,
        'metamask',
        { broadcast: true, fill: true },
        undefined,
        undefined,
      );
      expect(result).toStrictEqual({
        transactionId: 'txId',
        canBeMalleable: false,
      });
    });

    it('classifies a same-chain swap from the swap asset ids', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        canBeMalleable: false,
      });

      await handler.route(origin, {
        ...request,
        params: {
          ...request.params,
          options: {
            sourceAssetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
            destAssetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          },
        },
      } as JsonRpcRequest);

      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        validAccountId,
        mockPsbt,
        'metamask',
        { broadcast: true, fill: true },
        undefined,
        TransactionType.Swap,
      );
    });

    it('classifies a cross-chain bridge from the swap asset ids', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txId'),
        }),
        canBeMalleable: false,
      });

      await handler.route(origin, {
        ...request,
        params: {
          ...request.params,
          options: {
            sourceAssetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
            destAssetId:
              'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
          },
        },
      } as JsonRpcRequest);

      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        validAccountId,
        mockPsbt,
        'metamask',
        { broadcast: true, fill: true },
        undefined,
        TransactionType.BridgeSend,
      );
    });

    it('propagates errors from signAndSendTransaction', async () => {
      const error = new Error();
      mockAccountsUseCases.signPsbt.mockRejectedValue(error);

      await expect(handler.route(origin, request)).rejects.toThrow(error);

      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalled();
    });
  });

  describe('computeFee', () => {
    const psbt = 'someEncodedPsbt';
    const request: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.ComputeFee,
      params: {
        accountId: validAccountId,
        transaction: psbt,
        scope: BtcScope.Mainnet,
      },
    };

    it('executes computeFee', async () => {
      const mockAmount = mock<Amount>({
        to_sat: () => 1000n,
        to_btc: vi.fn().mockReturnValue('0.00001'),
      });
      mockAccountsUseCases.computeFee.mockResolvedValue(mockAmount);

      const result = await handler.route(origin, request);

      expect(Psbt.from_string).toHaveBeenCalledWith(psbt);
      expect(mockAccountsUseCases.computeFee).toHaveBeenCalledWith(
        validAccountId,
        mockPsbt,
      );
      expect(result).toStrictEqual([
        {
          type: FeeType.Priority,
          asset: {
            unit: 'BTC',
            type: Caip19Asset.Bitcoin,
            amount: '0.00001',
            fungible: true,
          },
        },
      ]);
    });

    it('propagates errors from computeFee', async () => {
      const error = new Error('Insufficient funds');
      mockAccountsUseCases.computeFee.mockRejectedValue(error);

      await expect(handler.route(origin, request)).rejects.toThrow(error);

      expect(mockAccountsUseCases.computeFee).toHaveBeenCalled();
    });

    it('throws FormatError for invalid PSBT', async () => {
      const invalidRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ComputeFee,
        params: {
          accountId: validAccountId,
          transaction: 'invalid-psbt-base64',
          scope: BtcScope.Mainnet,
        },
      };

      vi.mocked(Psbt.from_string).mockImplementationOnce(() => {
        throw new Error('Invalid PSBT');
      });

      await expect(handler.route(origin, invalidRequest)).rejects.toThrow(
        'Invalid PSBT',
      );

      expect(mockAccountsUseCases.computeFee).not.toHaveBeenCalled();
    });
  });

  describe('onAddressInput', () => {
    const mockBitcoinAccount = {
      network: 'bitcoin',
    };

    const validAddressRequest: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.OnAddressInput,
      params: {
        value: 'bc1qtest123address',
        accountId: validAccountId,
      },
    };

    beforeEach(() => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount as any);
    });

    it('validates a correct address', async () => {
      const result = await handler.route(origin, validAddressRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(result).toStrictEqual({
        valid: true,
        errors: [],
      });
    });

    it('handles account not found error', async () => {
      const accountError = new Error('Account not found');
      mockAccountsUseCases.get.mockRejectedValue(accountError);

      const result = await handler.route(origin, validAddressRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Invalid account. Error: %s',
        'Account not found',
      );
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });
  });

  describe('onAmountInput', () => {
    const validAmountRequest: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.OnAmountInput,
      params: {
        value: '0.5',
        accountId: validAccountId,
        assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
      },
    };

    beforeEach(() => {
      const mockTrustedSpendable = mock<Amount>();
      mockTrustedSpendable.to_sat.mockReturnValue(BigInt(150_000_000));
      mockTrustedSpendable.to_btc.mockReturnValue(1.5);

      const mockAmountAccount = {
        network: 'bitcoin',
        addressType: 'p2wpkh',
        balance: {
          trusted_spendable: mockTrustedSpendable,
        },
      };
      mockAccountsUseCases.get.mockResolvedValue(mockAmountAccount as any);
      mockSendFlowUseCases.buildProbePsbt.mockResolvedValue(mockPsbt);

      (Amount.from_btc as Mock).mockImplementation((btc) => ({
        to_sat: () => BigInt(Math.round(btc * 100_000_000)),
      }));
    });

    it('validates a correct amount within balance', async () => {
      const result = await handler.route(origin, validAmountRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        '0.5',
        undefined,
      );
      expect(result).toStrictEqual({
        valid: true,
        errors: [],
      });
    });

    it('rejects amounts whose fee cannot be covered by the balance', async () => {
      mockSendFlowUseCases.buildProbePsbt.mockRejectedValue(
        new Error(
          'Insufficient funds: 149990000 sat available of 150000100 sat needed',
        ),
      );

      const result = await handler.route(origin, validAmountRequest);

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalled();
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
      });
    });

    it('rejects the full balance because the fee cannot be covered', async () => {
      mockSendFlowUseCases.buildProbePsbt.mockRejectedValue(
        new Error('Insufficient funds: 150000000 sat available'),
      );

      const drainRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '1.5',
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
        },
      };

      const result = await handler.route(origin, drainRequest);

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        '1.5',
        undefined,
      );
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
      });
    });

    it('passes a provided toAddress to the fee check', async () => {
      const withAddressRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '0.5',
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
        },
      };

      const result = await handler.route(origin, withAddressRequest);

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        '0.5',
        'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
      );
      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('returns an invalid response for an invalid toAddress', async () => {
      const invalidAddressRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '0.5',
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
          toAddress: 'invalid-address',
        },
      };

      const result = await handler.route(origin, invalidAddressRequest);

      expect(mockSendFlowUseCases.buildProbePsbt).not.toHaveBeenCalled();
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });

    it('rejects amount exceeding balance before checking the fee', async () => {
      const excessiveAmountRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '2.0', // more than account's balance
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
        },
      };

      const result = await handler.route(origin, excessiveAmountRequest);

      expect(mockSendFlowUseCases.buildProbePsbt).not.toHaveBeenCalled();
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('handles account not found error', async () => {
      const accountError = new Error('Account not found');
      mockAccountsUseCases.get.mockRejectedValue(accountError);

      const result = await handler.route(origin, validAmountRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(mockLogger.error).toHaveBeenCalledWith(
        'An error occurred: %s',
        'Account not found',
      );
      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });

    it('accepts amount equal to segwit dust limit for p2wpkh', async () => {
      const segwitDustOkRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '0.00000294',
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
        },
      };

      const result = await handler.route(origin, segwitDustOkRequest);

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('rejects amount below segwit dust limit for p2wpkh', async () => {
      const segwitDustTooLowRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: {
          value: '0.00000293',
          accountId: validAccountId,
          assetId: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
        },
      };

      const result = await handler.route(origin, segwitDustTooLowRequest);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });
  });

  describe('getMaxSendableAmount', () => {
    const spendableSats = 150_000_000n;
    const feeSats = 10_000n;
    const assetId = 'bip122:000000000019d6689c085ae165831e93/slip44:0';

    const createRequest = (toAddress?: string): JsonRpcRequest => ({
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.GetMaxSendableAmount,
      params: {
        accountId: validAccountId,
        assetId,
        ...(toAddress === undefined ? {} : { toAddress }),
      },
    });

    const parseSats = (amount: string): bigint => {
      const [whole = '0', fraction = ''] = amount.split('.');
      return BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, '0'));
    };

    const mockFundableUpTo = (maxFundableSats: bigint): void => {
      mockSendFlowUseCases.buildProbePsbt.mockImplementation(
        async (_account, amount) => {
          if (parseSats(amount) <= maxFundableSats) {
            return mockPsbt;
          }
          throw new Error('Insufficient funds: 149990000 sat available');
        },
      );
    };

    const mockAccount = (
      addressType: 'p2wpkh' | 'p2tr',
      sats: bigint,
    ): void => {
      const trustedSpendable = mock<Amount>();
      trustedSpendable.to_sat.mockReturnValue(sats);
      mockAccountsUseCases.get.mockResolvedValue({
        network: 'bitcoin',
        addressType,
        balance: { trusted_spendable: trustedSpendable },
      } as unknown as BitcoinAccount);
    };

    beforeEach(() => {
      const trustedSpendable = mock<Amount>();
      trustedSpendable.to_sat.mockReturnValue(spendableSats);

      mockAccountsUseCases.get.mockResolvedValue({
        network: 'bitcoin',
        addressType: 'p2wpkh',
        balance: { trusted_spendable: trustedSpendable },
      } as unknown as BitcoinAccount);

      (Amount.from_btc as Mock).mockImplementation(
        (btc): { to_sat: () => bigint } => ({
          to_sat: (): bigint => BigInt(Math.round(btc * 100_000_000)),
        }),
      );
    });

    it('binary searches the max amount fundable with the fee for a known toAddress', async () => {
      mockFundableUpTo(spendableSats - feeSats);
      const toAddress = 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8';

      const result = await handler.route(origin, createRequest(toAddress));

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        expect.any(String),
        toAddress,
      );
      expect(
        mockSendFlowUseCases.buildProbePsbt.mock.calls.length,
      ).toBeGreaterThan(1);
      expect(result).toStrictEqual({ amount: '1.4999' });
    });

    it('binary searches the max amount fundable with the fee when toAddress is omitted', async () => {
      mockFundableUpTo(spendableSats - feeSats);

      const result = await handler.route(origin, createRequest());

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        expect.any(String),
        undefined,
      );
      expect(result).toStrictEqual({ amount: '1.4999' });
    });

    it('returns an amount that onAmountInput accepts', async () => {
      mockFundableUpTo(spendableSats - feeSats);
      const createAmountRequest = (value: string): JsonRpcRequest => ({
        id: 2,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: { value, accountId: validAccountId, assetId },
      });

      const { amount } = (await handler.route(origin, createRequest())) as {
        amount: string;
      };
      const accepted = await handler.route(origin, createAmountRequest(amount));
      const rejected = await handler.route(
        origin,
        createAmountRequest('1.49990001'),
      );

      expect(accepted).toStrictEqual({ valid: true, errors: [] });
      expect(rejected).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
      });
    });

    it('returns the full spendable balance when no amount covers the fee', async () => {
      mockFundableUpTo(-1n);

      const result = await handler.route(origin, createRequest());

      expect(result).toStrictEqual({ amount: '1.5' });
    });

    it('returns the full spendable balance when no amount covers the fee for a known toAddress', async () => {
      mockFundableUpTo(-1n);
      const toAddress = 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8';

      const result = await handler.route(origin, createRequest(toAddress));

      expect(mockSendFlowUseCases.buildProbePsbt).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'bitcoin' }),
        '1.5',
        toAddress,
      );
      expect(result).toStrictEqual({ amount: '1.5' });
    });

    it('returns 0 when no amount covers the fee and the balance is below the dust limit', async () => {
      // The probe's dust error follows the recipient's script type (294 sats
      // for this p2wpeh address), but `onAmountInput` checks the account's
      // (330 sats for p2tr), so this balance would be rejected as invalid
      // rather than blamed on the fee.
      mockAccount('p2tr', 300n);
      mockFundableUpTo(-1n);
      const toAddress = 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8';

      const result = await handler.route(origin, createRequest(toAddress));

      expect(result).toStrictEqual({ amount: '0' });
    });

    it('returns an amount that onAmountInput blames on the fee when no amount covers it', async () => {
      mockAccount('p2tr', 400n);
      mockFundableUpTo(-1n);
      const createAmountRequest = (value: string): JsonRpcRequest => ({
        id: 2,
        jsonrpc: '2.0',
        method: RpcMethod.OnAmountInput,
        params: { value, accountId: validAccountId, assetId },
      });

      const { amount } = (await handler.route(origin, createRequest())) as {
        amount: string;
      };
      const validation = await handler.route(
        origin,
        createAmountRequest(amount),
      );

      expect(amount).toBe('0.000004');
      expect(validation).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
      });
    });

    it('returns 0 when the fundable amount is below the dust limit', async () => {
      mockFundableUpTo(100n);

      const result = await handler.route(origin, createRequest());

      expect(result).toStrictEqual({ amount: '0' });
    });

    it('returns 0 without probing when the spendable balance is zero', async () => {
      const trustedSpendable = mock<Amount>();
      trustedSpendable.to_sat.mockReturnValue(0n);
      mockAccountsUseCases.get.mockResolvedValue({
        network: 'bitcoin',
        addressType: 'p2wpkh',
        balance: { trusted_spendable: trustedSpendable },
      } as unknown as BitcoinAccount);

      const result = await handler.route(origin, createRequest());

      expect(mockSendFlowUseCases.buildProbePsbt).not.toHaveBeenCalled();
      expect(result).toStrictEqual({ amount: '0' });
    });

    it('returns 0 when every probe reports a dust limit error', async () => {
      mockSendFlowUseCases.buildProbePsbt.mockRejectedValue(
        new Error('Output below the dust limit'),
      );

      const result = await handler.route(origin, createRequest());

      expect(result).toStrictEqual({ amount: '0' });
    });

    it('rejects an invalid toAddress', async () => {
      await expect(
        handler.route(origin, createRequest('invalid-address')),
      ).rejects.toThrow(ValidationError);
      expect(mockSendFlowUseCases.buildProbePsbt).not.toHaveBeenCalled();
    });
  });

  describe('verifyMessage', () => {
    const request: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.VerifyMessage,
      params: {
        address: 'bcrt1qs2fj7czz0amfm74j73yujx6dn6223md56gkkuy',
        message: 'Hello, world!',
        signature:
          'AkcwRAIgZxodJQ60t9Rr/hABEHZ1zPUJ4m5hdM5QLpysH8fDSzgCIENOEuZtYf9/Nn/ZW15PcImkknol403dmZrgoOQ+6K+TASECwDKypXm/ElmVTxTLJ7nao6X5mB/iGbU2Q2qtot0QRL4=',
      },
    };

    it('executes verifyMessage successfully with valid signature', async () => {
      const result = await handler.route(origin, request);

      expect(result).toStrictEqual({ valid: true });
    });

    it('executes verifyMessage successfully with invalid signature', async () => {
      const result = await handler.route(origin, {
        ...request,
        params: {
          ...request.params,
          address: 'bcrt1qstku2y3pfh9av50lxj55arm8r5gj8tf2yv5nxz', // wrong address for given signature
        },
      } as JsonRpcRequest);

      expect(result).toStrictEqual({ valid: false });
    });

    it('throws ValidationError for invalid signature', async () => {
      await expect(
        handler.route(origin, {
          ...request,
          params: { ...request.params, signature: 'invalidaSignature' },
        } as JsonRpcRequest),
      ).rejects.toThrow('Failed to verify signature');
    });
  });

  describe('confirmSend', () => {
    const mockAccount = mock<BitcoinAccount>();
    const mockTransaction = mock<Transaction>();

    const validRequest: JsonRpcRequest = {
      id: 1,
      jsonrpc: '2.0',
      method: RpcMethod.ConfirmSend,
      params: {
        fromAccountId: validAccountId,
        toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
        amount: '0.0001',
        assetId: Caip19Asset.Bitcoin,
      },
    };

    beforeEach(() => {
      mockAccount.id = validAccountId;
      mockAccount.network = 'bitcoin';

      const mockBalanceAmount = mock<Amount>();
      mockBalanceAmount.to_sat.mockReturnValue(BigInt(100_000_000)); // 1 BTC in satoshis
      mockBalanceAmount.to_btc.mockReturnValue(1);
      mockAccount.balance = {
        trusted_spendable: mockBalanceAmount,
      } as any;

      mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      mockSendFlowUseCases.confirmSendFlow.mockResolvedValue(mockTransaction);

      // mock Amount.from_btc to return an object with to_sat method
      (Amount.from_btc as Mock).mockImplementation((btc) => ({
        to_sat: () => BigInt(Math.round(btc * 100_000_000)),
      }));

      // we mock the mapping function since we don't care about the result structure here
      // it is tested in mappings.test.ts
      vi.mocked(mapPsbtToTransaction).mockReturnValue({
        canBeMalleable: false,
      } as KeyringTransaction & {
        canBeMalleable: boolean;
      });
    });

    it('creates and signs a transaction successfully', async () => {
      const result = await handler.route(origin, validRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(mockSendFlowUseCases.confirmSendFlow).toHaveBeenCalledWith(
        mockAccount,
        '0.0001',
        'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
      );
      expect(mapPsbtToTransaction).toHaveBeenCalledWith(
        mockAccount,
        mockTransaction,
      );

      expect(result).toBeDefined();
    });

    it('passes the canBeMalleable flag through from mapPsbtToTransaction', async () => {
      vi.mocked(mapPsbtToTransaction).mockReturnValueOnce({
        id: 'tx-id',
        canBeMalleable: true,
      } as unknown as KeyringTransaction & { canBeMalleable: boolean });

      const result = await handler.route(origin, validRequest);

      expect((result as any).canBeMalleable).toBe(true);
    });

    it('handles different amounts and addresses', async () => {
      const customRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: validAccountId,
          toAddress: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
          amount: '0.0005',
          assetId: Caip19Asset.Bitcoin,
        },
      };

      await handler.route(origin, customRequest);

      expect(mockSendFlowUseCases.confirmSendFlow).toHaveBeenCalledWith(
        mockAccount,
        '0.0005',
        '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
      );
    });

    it('throws error when account is not found', async () => {
      mockAccountsUseCases.get.mockRejectedValue(
        new Error('Account not found'),
      );

      await expect(handler.route(origin, validRequest)).rejects.toThrow(
        'Account not found',
      );

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(mockLogger.error).toHaveBeenCalledWith(
        'An error occurred: %s',
        'Account not found',
      );
    });

    it('throws error when confirmSendFlow fails', async () => {
      const sendError = new Error('Failed to build transaction');
      mockSendFlowUseCases.confirmSendFlow.mockRejectedValue(sendError);

      await expect(handler.route(origin, validRequest)).rejects.toThrow(
        sendError.message,
      );

      expect(mockLogger.error).toHaveBeenCalledWith(
        'An error occurred: %s',
        sendError.message,
      );
    });

    it('validates request parameters', async () => {
      const missingFieldRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          // missing fromAccountId
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
          amount: '0.0001',
          assetId: Caip19Asset.Bitcoin,
        } as any,
      };

      await expect(handler.route(origin, missingFieldRequest)).rejects.toThrow(
        'At path:',
      );

      // invalid UUID format
      const invalidUuidRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: 'not-a-uuid',
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
          amount: '0.0001',
          assetId: Caip19Asset.Bitcoin,
        },
      };

      await expect(handler.route(origin, invalidUuidRequest)).rejects.toThrow(
        'Expected a string matching',
      );
    });

    it('returns validation error for invalid amount', async () => {
      const invalidAmountRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: validAccountId,
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
          amount: '-0.0001',
          assetId: Caip19Asset.Bitcoin,
        },
      };

      const result = await handler.route(origin, invalidAmountRequest);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });

    it('returns validation error for invalid address', async () => {
      const invalidAddressRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: validAccountId,
          toAddress: 'invalid-address',
          amount: '0.0001',
          assetId: Caip19Asset.Bitcoin,
        },
      };

      const result = await handler.route(origin, invalidAddressRequest);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });

    it('returns error when PSBT construction fails due to insufficient funds for fees', async () => {
      // small balance that won't cover amount + fees
      const smallBalanceAmount = mock<Amount>();
      smallBalanceAmount.to_sat.mockReturnValue(BigInt(5000)); // 0.00005 BTC in satoshis
      smallBalanceAmount.to_btc.mockReturnValue(0.00005);

      const mockBalance = {
        trusted_spendable: smallBalanceAmount,
        free: mock<Amount>(),
        immature: mock<Amount>(),
        trusted_pending: mock<Amount>(),
        untrusted_pending: mock<Amount>(),
        coin_count: 1,
        coin_value: mock<Amount>(),
      };

      const smallBalanceAccount = mock<BitcoinAccount>();
      smallBalanceAccount.id = validAccountId;
      smallBalanceAccount.network = 'bitcoin';
      smallBalanceAccount.balance = mockBalance as any;

      mockAccountsUseCases.get.mockResolvedValue(smallBalanceAccount);

      // mock confirmSendFlow to throw an insufficient funds error
      mockSendFlowUseCases.confirmSendFlow.mockRejectedValue(
        new Error(
          'Insufficient funds: 0.00005 BTC available of 0.00006 BTC needed',
        ),
      );

      const insufficientBalanceRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: validAccountId,
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
          amount: '0.00005', // 0.00005 BTC (5000 sats) + 0.00001 BTC fee (1000 sats) > 0.00005 BTC balance (5000 sats)
          assetId: Caip19Asset.Bitcoin,
        },
      };

      const result = await handler.route(origin, insufficientBalanceRequest);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
      });
    });

    it('returns validation error for insufficient balance', async () => {
      const smallBalanceAmount = mock<Amount>();
      smallBalanceAmount.to_sat.mockReturnValue(BigInt(5000)); // 0.00005 BTC in satoshis
      smallBalanceAmount.to_btc.mockReturnValue(0.00005);

      const mockBalance = {
        trusted_spendable: smallBalanceAmount,
        free: mock<Amount>(),
        immature: mock<Amount>(),
        trusted_pending: mock<Amount>(),
        untrusted_pending: mock<Amount>(),
        coin_count: 1,
        coin_value: mock<Amount>(),
      };

      const smallBalanceAccount = mock<BitcoinAccount>();
      smallBalanceAccount.id = validAccountId;
      smallBalanceAccount.network = 'bitcoin';
      smallBalanceAccount.balance = mockBalance as any;

      mockAccountsUseCases.get.mockResolvedValue(smallBalanceAccount);

      const mockSignedPsbtWithFee = mock<Psbt>();
      const mockFeeAmount = mock<Amount>();
      mockFeeAmount.to_sat.mockReturnValue(BigInt(1000)); // 0.00001 BTC fee in satoshis
      mockSignedPsbtWithFee.fee.mockReturnValue(mockFeeAmount);
      vi.mocked(Psbt.from_string).mockReturnValue(mockSignedPsbtWithFee);

      const insufficientBalanceRequest: JsonRpcRequest = {
        id: 1,
        jsonrpc: '2.0',
        method: RpcMethod.ConfirmSend,
        params: {
          fromAccountId: validAccountId,
          toAddress: 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8',
          amount: '0.00006', // 0.00006 BTC (6000 sats) + 0.00001 BTC fee (1000 sats) > 0.00005 BTC balance (5000 sats)
          assetId: Caip19Asset.Bitcoin,
        },
      };

      const result = await handler.route(origin, insufficientBalanceRequest);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });
  });

  describe('signRewardsMessage', () => {
    const mockBitcoinAccount = mock<BitcoinAccount>({
      id: validAccountId,
      publicAddress: {
        toString: () => 'bc1qwl8399fz829uqvqly9tcatgrgtwp3udnhxfq4k',
      },
      network: 'bitcoin',
    });

    it('successfully signs a valid rewards message', async () => {
      const address = 'bc1qwl8399fz829uqvqly9tcatgrgtwp3udnhxfq4k';
      const timestamp = 1736660000;
      const message = btoa(`rewards,${address},${timestamp}`);

      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      vi.mocked(Address.from_string).mockReturnValue(
        mockBitcoinAccount.publicAddress,
      );

      const signMessageSpy = mockAccountsUseCases.signMessage.mockResolvedValue(
        'mock-signature-base64' as never,
      );

      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: '1',
        method: RpcMethod.SignRewardsMessage,
        params: {
          accountId: validAccountId,
          message,
        },
      };

      const result = await handler.route(origin, request);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(Address.from_string).toHaveBeenCalledWith(address, 'bitcoin');
      expect(signMessageSpy).toHaveBeenCalledWith(
        validAccountId,
        `rewards,${address},${timestamp}`,
        'metamask',
        { skipConfirmation: true },
      );
      expect(result).toStrictEqual({ signature: 'mock-signature-base64' });
    });

    it('throws error when address in message does not match account', async () => {
      const differentAddress = 'bc1qdifferentaddress123456789abcdefgh';
      const timestamp = 1736660000;
      const message = btoa(`rewards,${differentAddress},${timestamp}`);

      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      vi.mocked(Address.from_string).mockReturnValue(
        mockBitcoinAccount.publicAddress,
      );

      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: '1',
        method: RpcMethod.SignRewardsMessage,
        params: {
          accountId: validAccountId,
          message,
        },
      };

      await expect(handler.route(origin, request)).rejects.toThrow(
        'does not match signing account address',
      );
    });

    it('throws error when account is not found', async () => {
      const address = 'bc1qwl8399fz829uqvqly9tcatgrgtwp3udnhxfq4k';
      const timestamp = 1736660000;
      const message = btoa(`rewards,${address},${timestamp}`);

      mockAccountsUseCases.get.mockResolvedValue(
        null as unknown as BitcoinAccount,
      );

      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: '1',
        method: RpcMethod.SignRewardsMessage,
        params: {
          accountId: 'non-existent-account',
          message,
        },
      };

      await expect(handler.route(origin, request)).rejects.toThrow(
        'Account not found',
      );
    });
  });

  describe('signProofOfOwnership', () => {
    const accountAddress = 'bc1qwl8399fz829uqvqly9tcatgrgtwp3udnhxfq4k';
    const nonce = 'a1b2c3d4e5f6789012345678';

    const mockBitcoinAccount = mock<BitcoinAccount>({
      id: validAccountId,
      publicAddress: {
        toString: () => accountAddress,
      },
      network: 'bitcoin',
    });

    const buildRequest = (
      message: string,
      accountId: string = validAccountId,
    ): JsonRpcRequest => ({
      jsonrpc: '2.0',
      id: '1',
      method: RpcMethod.SignProofOfOwnership,
      params: { accountId, message },
    });

    beforeEach(() => {
      vi.mocked(Address.from_string).mockReturnValue(
        mockBitcoinAccount.publicAddress,
      );
    });

    it('signs the proof message and returns the BIP-322 signature', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      const signMessageSpy = mockAccountsUseCases.signMessage.mockResolvedValue(
        'mock-bip322-signature' as never,
      );

      const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
      const result = await handler.route(origin, buildRequest(message));

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith(validAccountId);
      expect(Address.from_string).toHaveBeenCalledWith(
        accountAddress,
        'bitcoin',
      );
      expect(signMessageSpy).toHaveBeenCalledWith(
        validAccountId,
        message,
        'metamask',
        { skipConfirmation: true },
      );
      expect(result).toStrictEqual({ signature: 'mock-bip322-signature' });
    });

    it('canonicalizes mixed-case bech32 addresses before validating and comparing', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      mockAccountsUseCases.signMessage.mockResolvedValue(
        'mock-bip322-signature' as never,
      );

      const uppercased = accountAddress.toUpperCase();
      const message = `metamask:proof-of-ownership:${nonce}:${uppercased}`;

      const result = await handler.route(origin, buildRequest(message));

      // BDK's `Address.from_string` rejects mixed-case bech32 per BIP-173.
      // Asserting it was called with the lowercase form (and never the
      // uppercase input) is what guards against the canonicalization step
      // being moved back after `validateAddress`.
      expect(Address.from_string).toHaveBeenCalledWith(
        accountAddress,
        'bitcoin',
      );
      expect(Address.from_string).not.toHaveBeenCalledWith(
        uppercased,
        'bitcoin',
      );
      expect(result).toStrictEqual({ signature: 'mock-bip322-signature' });
    });

    it('throws when the message does not start with the proof prefix', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);

      await expect(
        handler.route(
          origin,
          buildRequest(`rewards,${accountAddress},1736660000`),
        ),
      ).rejects.toThrow('Message must start with');
    });

    it('throws when the account is not found', async () => {
      mockAccountsUseCases.get.mockResolvedValue(
        null as unknown as BitcoinAccount,
      );

      const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
      await expect(
        handler.route(origin, buildRequest(message, 'missing')),
      ).rejects.toThrow('Account not found');
    });

    it('throws when the embedded address is invalid for the account network', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      vi.mocked(Address.from_string).mockImplementationOnce(() => {
        throw new Error('invalid address');
      });

      const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
      await expect(
        handler.route(origin, buildRequest(message)),
      ).rejects.toThrow(
        'Invalid Bitcoin address in proof-of-ownership message',
      );
    });

    it('throws when the embedded address does not match the signing account', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      const otherAddress = 'bc1qdifferentaddress123456789abcdefgh';
      const message = `metamask:proof-of-ownership:${nonce}:${otherAddress}`;

      await expect(
        handler.route(origin, buildRequest(message)),
      ).rejects.toThrow('does not match signing account address');
    });

    it('propagates errors from the signer', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockBitcoinAccount);
      mockAccountsUseCases.signMessage.mockRejectedValue(
        new Error('signer unavailable') as never,
      );

      const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
      await expect(
        handler.route(origin, buildRequest(message)),
      ).rejects.toThrow('signer unavailable');
    });

    describe('signProofOfOwnershipBatch', () => {
      const secondAccountId = '8eb1f949-c0cc-4f7d-b0ca-880b17f442b3';
      const secondAccountAddress = 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8';
      const secondBitcoinAccount = mock<BitcoinAccount>({
        id: secondAccountId,
        publicAddress: {
          toString: () => secondAccountAddress,
        } as never,
        network: 'bitcoin',
      });

      const buildBatchRequest = (
        items: { accountId: string; message: string }[],
      ): JsonRpcRequest => ({
        jsonrpc: '2.0',
        id: '1',
        method: RpcMethod.SignProofOfOwnershipBatch,
        params: { items },
      });

      it('signs a batch and returns signatures in input order', async () => {
        const message1 = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
        const message2 = `metamask:proof-of-ownership:${nonce}:${secondAccountAddress}`;
        mockAccountsUseCases.getByIds.mockResolvedValue([
          mockBitcoinAccount,
          secondBitcoinAccount,
        ]);
        mockAccountsUseCases.signProofOfOwnershipMessages.mockResolvedValue([
          { signature: 'mock-bip322-signature-1' },
          { signature: 'mock-bip322-signature-2' },
        ]);

        const result = await handler.route(
          origin,
          buildBatchRequest([
            { accountId: validAccountId, message: message1 },
            { accountId: secondAccountId, message: message2 },
          ]),
        );

        expect(mockAccountsUseCases.getByIds).toHaveBeenCalledWith([
          validAccountId,
          secondAccountId,
        ]);
        expect(
          mockAccountsUseCases.signProofOfOwnershipMessages,
        ).toHaveBeenCalledWith([
          { account: mockBitcoinAccount, message: message1 },
          { account: secondBitcoinAccount, message: message2 },
        ]);
        expect(result).toStrictEqual({
          results: [
            {
              accountId: validAccountId,
              signature: 'mock-bip322-signature-1',
            },
            {
              accountId: secondAccountId,
              signature: 'mock-bip322-signature-2',
            },
          ],
        });
      });

      it('matches account IDs case-insensitively while preserving the requested account ID in the response', async () => {
        const uppercaseAccountId = validAccountId.toUpperCase();
        const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
        mockAccountsUseCases.getByIds.mockResolvedValue([mockBitcoinAccount]);
        mockAccountsUseCases.signProofOfOwnershipMessages.mockResolvedValue([
          { signature: 'mock-bip322-signature' },
        ]);

        const result = await handler.route(
          origin,
          buildBatchRequest([{ accountId: uppercaseAccountId, message }]),
        );

        expect(mockAccountsUseCases.getByIds).toHaveBeenCalledWith([
          uppercaseAccountId,
        ]);
        expect(
          mockAccountsUseCases.signProofOfOwnershipMessages,
        ).toHaveBeenCalledWith([{ account: mockBitcoinAccount, message }]);
        expect(result).toStrictEqual({
          results: [
            {
              accountId: uppercaseAccountId,
              signature: 'mock-bip322-signature',
            },
          ],
        });
      });

      it('returns item-level errors for missing accounts and address mismatches', async () => {
        const missingAccountId = '6b3df9d2-07fc-4e08-baf9-769254ab3fc8';
        const validMessage = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
        const mismatchedMessage = `metamask:proof-of-ownership:${nonce}:${secondAccountAddress}`;
        mockAccountsUseCases.getByIds.mockResolvedValue([mockBitcoinAccount]);
        mockAccountsUseCases.signProofOfOwnershipMessages.mockResolvedValue([
          { signature: 'mock-bip322-signature' },
        ]);

        const result = await handler.route(
          origin,
          buildBatchRequest([
            { accountId: validAccountId, message: validMessage },
            { accountId: missingAccountId, message: validMessage },
            { accountId: validAccountId, message: mismatchedMessage },
          ]),
        );

        expect(
          mockAccountsUseCases.signProofOfOwnershipMessages,
        ).toHaveBeenCalledTimes(1);
        expect(result).toStrictEqual({
          results: [
            {
              accountId: validAccountId,
              signature: 'mock-bip322-signature',
            },
            {
              accountId: missingAccountId,
              error: `Account not found: ${missingAccountId}`,
            },
            {
              accountId: validAccountId,
              error: `Address in proof-of-ownership message (${secondAccountAddress}) does not match signing account address (${accountAddress})`,
            },
          ],
        });
      });

      it('returns item-level errors from batch signing', async () => {
        const message = `metamask:proof-of-ownership:${nonce}:${accountAddress}`;
        mockAccountsUseCases.getByIds.mockResolvedValue([mockBitcoinAccount]);
        mockAccountsUseCases.signProofOfOwnershipMessages.mockResolvedValue([
          { error: 'Failed to get private entropy' },
        ]);

        const result = await handler.route(
          origin,
          buildBatchRequest([{ accountId: validAccountId, message }]),
        );

        expect(result).toStrictEqual({
          results: [
            {
              accountId: validAccountId,
              error: 'Failed to get private entropy',
            },
          ],
        });
      });
    });
  });
});
