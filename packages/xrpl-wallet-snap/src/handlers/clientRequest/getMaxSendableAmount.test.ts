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
} from '../../services/transaction/exceptions';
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
  }: {
    rawNativeBalance?: string;
    iouBalance?: string;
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
              },
            ]),
      ],
      rawNativeBalance,
    });
  }

  type BuildHandlerResult = {
    handler: GetMaxSendableAmountHandler;
    onChainAccount: OnChainAccount | null;
    assertSenderCanCoverSendAmount: ReturnType<typeof vi.fn>;
    accountResolver: {
      resolveAccount: ReturnType<typeof vi.fn>;
    };
  };

  function buildHandler(overrides?: {
    onChainAccount?: OnChainAccount | null;
    assertSenderCanCoverSendAmount?: ReturnType<typeof vi.fn>;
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

    const assertSenderCanCoverSendAmount =
      overrides?.assertSenderCanCoverSendAmount ??
      vi.fn().mockResolvedValue(undefined);

    const handler = new GetMaxSendableAmountHandler({
      logger: logger as never,
      accountResolver: accountResolver as never,
      assetMetadataService: assetMetadataService as never,
      transactionService: {
        assertSenderCanCoverSendAmount,
      } as never,
    });

    return {
      handler,
      onChainAccount,
      assertSenderCanCoverSendAmount,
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
    const { handler, onChainAccount, assertSenderCanCoverSendAmount } =
      buildHandler();
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(
      new InsufficientBalanceException('8999988', '20000000', NATIVE),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '8.999988',
    });
    expect(assertSenderCanCoverSendAmount).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: NATIVE,
      amount: new BigNumber('20000000'),
      useCache: true,
    });
  });

  it('accepts an optional toAddress for XRP', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler();
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(
      new InsufficientBalanceException('8999988', '20000000', NATIVE),
    );

    expect(
      await handler.handle(baseRequest({ toAddress: destinationAddress })),
    ).toStrictEqual({ amount: '8.999988' });
  });

  it('returns 0 when XRP balance is zero', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount: fundedAccount({ rawNativeBalance: '0' }),
    });

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '0',
    });
    expect(assertSenderCanCoverSendAmount).not.toHaveBeenCalled();
  });

  it('returns the full XRP balance when XRP cannot cover the fee', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler();
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      amount: '20',
    });
  });

  it('returns the full USDC trustline balance from the controller snapshot', async () => {
    const onChainAccount = fundedAccount({
      rawNativeBalance: '20000000',
      iouBalance: '5',
    });
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount,
    });

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '5' });
    expect(assertSenderCanCoverSendAmount).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_IOU,
      amount: new BigNumber('5'),
      useCache: true,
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

  it('returns the full USDC balance when XRP cannot cover the fee for a USDC send', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount: fundedAccount({
        rawNativeBalance: '1000000',
        iouBalance: '5',
      }),
    });
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '5' });
  });

  it('returns 0 when InsufficientBalanceException.balance is zero', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5' }),
    });
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(
      new InsufficientBalanceException('0', '5', USDC_IOU),
    );

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
  });

  it('returns 0 when the trustline balance is zero', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '0' }),
    });

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
    expect(assertSenderCanCoverSendAmount).not.toHaveBeenCalled();
  });

  it('returns 0 when the asset is not held', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler();

    expect(
      await handler.handle(baseRequest({ assetId: USDC_IOU })),
    ).toStrictEqual({ amount: '0' });
    expect(assertSenderCanCoverSendAmount).not.toHaveBeenCalled();
  });

  it('rethrows unexpected preflight failures', async () => {
    const { handler, assertSenderCanCoverSendAmount } = buildHandler({
      onChainAccount: fundedAccount({ iouBalance: '5' }),
    });
    assertSenderCanCoverSendAmount.mockRejectedValueOnce(new Error('boom'));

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
