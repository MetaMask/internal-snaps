import { InvalidParamsError } from '@metamask/snaps-sdk';
import type { JsonRpcRequest } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import {
  NATIVE,
  USDC_IOU,
} from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { AccountNotActivatedException } from '../../services/network/exceptions';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  RequiresDestinationTagException,
  TrustlineExceedLimitException,
} from '../../services/transaction/exceptions';
import { TransactionAutofillerFillItems } from '../../services/transaction/TransactionAutofiller';
import { ClientRequestMethod } from './api';
import type { GetMaxSendableAmountJsonRpcRequest } from './api';
import { GetMaxSendableAmountHandler } from './getMaxSendableAmount';

const destinationAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const scope = KnownCaip2ChainId.Mainnet;

describe('GetMaxSendableAmountHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fundedAccount({
    rawNativeBalance = '20000000',
    iouBalance,
    freezePeer,
  }: {
    rawNativeBalance?: string;
    iouBalance?: string;
    freezePeer?: boolean;
  } = {}): OnChainAccount {
    return OnChainAccount.fromSerializable({
      accountId: address,
      sequenceNumber: '1',
      scope,
      meta: {
        ownerCount: iouBalance === undefined ? 0 : 1,
        sponsoringAccountCount: 0,
        sponsoringOwnerCount: 0,
        sponsoredOwnerCount: 0,
        paysOwnBaseReserve: true,
        flags: {},
      },
      balances: [
        ...(iouBalance === undefined
          ? []
          : [
              {
                type: 'iou' as const,
                assetId: USDC_IOU,
                balance: iouBalance,
                decimals: 15 as const,
                limit: '1000000',
                qualityIn: 0,
                qualityOut: 0,
                ...(freezePeer === undefined ? {} : { freezePeer }),
              },
            ]),
      ],
      rawNativeBalance,
    });
  }

  type BuildHandlerResult = {
    handler: GetMaxSendableAmountHandler;
    onChainAccount: OnChainAccount | null;
    createValidatedSendTransaction: ReturnType<typeof vi.fn>;
    accountResolver: {
      resolveAccount: ReturnType<typeof vi.fn>;
    };
  };

  function buildHandler(overrides?: {
    onChainAccount?: OnChainAccount | null;
    createValidatedSendTransaction?: ReturnType<typeof vi.fn>;
  }): BuildHandlerResult {
    const onChainAccount =
      overrides?.onChainAccount === null
        ? null
        : (overrides?.onChainAccount ?? fundedAccount());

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
      resolveAccount: vi.fn().mockImplementation(async () => {
        if (onChainAccount === null) {
          throw new AccountNotActivatedException(address, scope);
        }
        return {
          account: { id: accountId, address, type: 'eip155:eoa' },
          onChainAccount,
          wallet: {},
        };
      }),
    };

    const assetMetadataService = {
      resolve: vi.fn().mockImplementation(async (assetId: string) => ({
        assetId,
        symbol: assetId === NATIVE ? 'XRP' : 'USDC',
        units: [{ decimals: assetId === NATIVE ? 6 : 15 }],
      })),
    };

    const createValidatedSendTransaction =
      overrides?.createValidatedSendTransaction ??
      vi.fn().mockResolvedValue({});

    const transactionService = {
      createValidatedSendTransaction,
    };

    const handler = new GetMaxSendableAmountHandler({
      logger: logger as never,
      accountResolver: accountResolver as never,
      assetMetadataService: assetMetadataService as never,
      transactionService: transactionService as never,
    });

    return {
      handler,
      onChainAccount,
      createValidatedSendTransaction,
      accountResolver,
    };
  }

  function baseRequest(
    overrides: Partial<
      Pick<
        GetMaxSendableAmountJsonRpcRequest['params'],
        'accountId' | 'assetId' | 'toAddress'
      >
    > = {},
  ): JsonRpcRequest {
    return {
      jsonrpc: '2.0' as const,
      id: 1,
      method: ClientRequestMethod.GetMaxSendableAmount,
      params: {
        accountId,
        assetId: NATIVE,
        ...overrides,
      },
    };
  }

  it('returns the maximum XRP leaving the fee and reserve', async () => {
    const { handler, onChainAccount, createValidatedSendTransaction } =
      buildHandler();
    // 20 XRP raw; spendable after reserve/fee is 8.999988 XRP (8999988 drops).
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('8999988', '20000000', NATIVE),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '8.999988',
    });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: NATIVE,
      amount: new BigNumber('20000000'),
      destination: address,
      skipExceptions: [
        TrustlineExceedLimitException,
        RequiresDestinationTagException,
      ],
      useCache: true,
      autoFill: {
        fillItems: new Set([TransactionAutofillerFillItems.fee]),
      },
    });
  });

  it('accepts an optional toAddress for XRP', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('8999988', '20000000', NATIVE),
    );

    expect(
      await handler.handle(baseRequest({ toAddress: destinationAddress })),
    ).toStrictEqual({ amount: '8.999988' });
  });

  it('returns 0 when XRP balance is zero', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({ rawNativeBalance: '0' }),
    });

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '0',
    });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('returns 0 when XRP cannot cover the fee', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '0',
    });
  });

  it('returns the full USDC trustline balance', async () => {
    const onChainAccount = fundedAccount({
      rawNativeBalance: '20000000',
      iouBalance: '5',
    });
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount,
    });

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '5' });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_IOU,
      amount: new BigNumber('5'),
      destination: address,
      skipExceptions: [
        TrustlineExceedLimitException,
        RequiresDestinationTagException,
      ],
      useCache: true,
      autoFill: {
        fillItems: new Set([TransactionAutofillerFillItems.fee]),
      },
    });
  });

  it('accepts an optional toAddress for USDC', async () => {
    const { handler } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5.0000001' }),
    });

    expect(
      await handler.handle(
        baseRequest({
          assetId: USDC_IOU,
          toAddress: destinationAddress,
        }),
      ),
    ).toStrictEqual({ amount: '5.0000001' });
  });

  it('returns 0 when XRP cannot cover the fee for a USDC send', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({
        rawNativeBalance: '1000000',
        iouBalance: '5',
      }),
    });
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
  });

  it('returns 0 when the asset balance cannot cover the transfer', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5' }),
    });
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('5', '5', USDC_IOU),
    );

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
  });

  it('returns 0 when the trustline balance is zero', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '0' }),
    });

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('returns 0 when the USDC trustline is issuer-frozen', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5', freezePeer: true }),
    });

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('returns 0 when the asset is not held', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('rethrows unexpected preflight failures', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5' }),
    });
    createValidatedSendTransaction.mockRejectedValueOnce(new Error('boom'));

    await expect(
      handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).rejects.toThrow('boom');
  });

  it('returns 0 when the keyring state has no on-chain snapshot', async () => {
    const { handler } = buildHandler({ onChainAccount: null });

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '0',
    });
  });

  it('throws InvalidParamsError when the request fails struct validation', async () => {
    const { handler } = buildHandler();

    await expect(
      handler.handle({
        ...baseRequest(),
        params: { accountId, assetId: 'not-an-asset' },
      }),
    ).rejects.toThrow(InvalidParamsError);
  });
});
