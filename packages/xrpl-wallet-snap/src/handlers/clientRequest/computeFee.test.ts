import { FeeType } from '@metamask/keyring-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode } from 'xrpl';

import { KnownCaip19Slip44IdMap, KnownCaip2ChainId } from '../../api';
import { NATIVE_ASSET_SYMBOL } from '../../constants';
import { NATIVE } from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { Transaction } from '../../services/transaction';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
} from '../../services/transaction/exceptions';
import { ClientRequestMethod } from './api';
import type { ComputeFeeJsonRpcRequest } from './api';
import { ComputeFeeHandler } from './computeFee';

describe('ComputeFeeHandler', () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const scope = KnownCaip2ChainId.Mainnet;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fundedAccount(rawNativeBalance = '20000000'): OnChainAccount {
    return OnChainAccount.fromSerializable({
      accountId: address,
      sequenceNumber: '1',
      scope,
      meta: {
        ownerCount: 0,
        sponsoringAccountCount: 0,
        sponsoringOwnerCount: 0,
        sponsoredOwnerCount: 0,
        paysOwnBaseReserve: true,
        flags: {},
      },
      balances: [],
      rawNativeBalance,
    });
  }

  type BuildHandlerResult = {
    handler: ComputeFeeHandler;
    onChainAccount: OnChainAccount;
    request: ComputeFeeJsonRpcRequest;
    createValidatedSwapTransaction: ReturnType<typeof vi.fn>;
    transactionService: {
      createValidatedSwapTransaction: ReturnType<typeof vi.fn>;
      sendTransaction: ReturnType<typeof vi.fn>;
    };
    encodedTransaction: string;
  };

  function buildHandler(overrides?: {
    onChainAccount?: OnChainAccount;
    createValidatedSwapTransaction?: ReturnType<typeof vi.fn>;
  }): BuildHandlerResult {
    const onChainAccount = overrides?.onChainAccount ?? fundedAccount();
    const feeTransaction = new Transaction(
      {
        TransactionType: 'Payment',
        Account: address,
        Destination: address,
        Amount: '1',
        Fee: '789',
        Sequence: 1,
      },
      scope,
    );
    const encodedTransaction = encode(feeTransaction.getRaw());

    type TestLogger = {
      withPrefix: () => TestLogger;
      debug: ReturnType<typeof vi.fn>;
      info: ReturnType<typeof vi.fn>;
      warn: ReturnType<typeof vi.fn>;
      error: ReturnType<typeof vi.fn>;
    };
    const logger: TestLogger = {
      withPrefix: () => logger,
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const accountResolver = {
      resolveAccount: vi.fn().mockResolvedValue({
        account: { id: accountId, address, type: 'eip155:eoa' },
        onChainAccount,
        wallet: { signTransaction: vi.fn() },
      }),
    };

    const createValidatedSwapTransaction =
      overrides?.createValidatedSwapTransaction ??
      vi.fn().mockResolvedValue({ transaction: feeTransaction });

    const transactionService = {
      createValidatedSwapTransaction,
      sendTransaction: vi
        .fn()
        .mockRejectedValue(new Error('sendTransaction must not be called')),
    };

    const handler = new ComputeFeeHandler({
      logger: logger as never,
      accountResolver: accountResolver as never,
      transactionService: transactionService as never,
    });

    const request: ComputeFeeJsonRpcRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.ComputeFee,
      params: {
        accountId,
        scope,
        transaction: encodedTransaction,
      },
    };

    return {
      handler,
      onChainAccount,
      request,
      createValidatedSwapTransaction,
      transactionService,
      encodedTransaction,
    };
  }

  it('returns the native display base fee for a validated swap transaction', async () => {
    const {
      handler,
      onChainAccount,
      request,
      createValidatedSwapTransaction,
      transactionService,
      encodedTransaction,
    } = buildHandler();

    expect(await handler.handle(request)).toStrictEqual([
      {
        type: FeeType.Base,
        asset: {
          unit: NATIVE_ASSET_SYMBOL,
          type: KnownCaip19Slip44IdMap[scope],
          amount: '0.000789',
          fungible: true,
        },
      },
    ]);
    expect(createValidatedSwapTransaction).toHaveBeenCalledWith({
      transaction: encodedTransaction,
      scope,
      onChainAccount,
    });
    expect(transactionService.sendTransaction).not.toHaveBeenCalled();
  });

  it('throws when the swap transaction cannot be validated', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler();
    createValidatedSwapTransaction.mockRejectedValueOnce(new Error('boom'));

    await expect(handler.handle(request)).rejects.toThrow('boom');
  });

  it('returns nativeRawBalance plus the shortfall when balance is insufficient to cover fees', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler({
      onChainAccount: fundedAccount('1000000'),
    });
    createValidatedSwapTransaction.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(await handler.handle(request)).toStrictEqual([
      {
        type: FeeType.Base,
        asset: {
          unit: NATIVE_ASSET_SYMBOL,
          type: KnownCaip19Slip44IdMap[scope],
          amount: '1.000012',
          fungible: true,
        },
      },
    ]);
  });

  it('returns nativeRawBalance plus the shortfall for InsufficientBalanceToCoverBaseReserveException', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler({
      onChainAccount: fundedAccount('1000000'),
    });
    createValidatedSwapTransaction.mockRejectedValueOnce(
      new InsufficientBalanceToCoverBaseReserveException('0', '200000'),
    );

    expect(await handler.handle(request)).toStrictEqual([
      {
        type: FeeType.Base,
        asset: {
          unit: NATIVE_ASSET_SYMBOL,
          type: KnownCaip19Slip44IdMap[scope],
          amount: '1.2',
          fungible: true,
        },
      },
    ]);
  });

  it('reports nativeRawBalance plus required minus balance for a native InsufficientBalanceException', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler({
      onChainAccount: fundedAccount('5000000'),
    });
    createValidatedSwapTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('100', '300', NATIVE),
    );

    expect(await handler.handle(request)).toStrictEqual([
      {
        type: FeeType.Base,
        asset: {
          unit: NATIVE_ASSET_SYMBOL,
          type: KnownCaip19Slip44IdMap[scope],
          amount: '5.0002',
          fungible: true,
        },
      },
    ]);
  });

  it('rethrows when balance is insufficient for a non-native asset', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler();
    createValidatedSwapTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('0', '1', 'xrpl:0/token:USDC.issuer'),
    );

    await expect(handler.handle(request)).rejects.toThrow(
      InsufficientBalanceException,
    );
  });

  it('rethrows when InsufficientBalanceException has no assetId', async () => {
    const { handler, request, createValidatedSwapTransaction } = buildHandler();
    createValidatedSwapTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('0', '1'),
    );

    await expect(handler.handle(request)).rejects.toThrow(
      InsufficientBalanceException,
    );
  });
});
