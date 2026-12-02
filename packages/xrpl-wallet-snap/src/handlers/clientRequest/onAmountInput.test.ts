import { InvalidParamsError } from '@metamask/snaps-sdk';
import { BigNumber } from 'bignumber.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { IOU_DECIMAL_PLACES } from '../../constants';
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
  TransactionValidationException,
  TrustlineExceedLimitException,
} from '../../services/transaction/exceptions';
import { TransactionAutofillerFillItems } from '../../services/transaction/TransactionAutofiller';
import { ClientRequestMethod, MultiChainSendErrorCodes } from './api';
import type { OnAmountInputJsonRpcRequest } from './api';
import { OnAmountInputHandler } from './onAmountInput';

const destinationAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const scope = KnownCaip2ChainId.Mainnet;
const assetId = USDC_IOU;

describe('OnAmountInputHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fundedAccount(): OnChainAccount {
    return OnChainAccount.fromSerializable({
      accountId: address,
      sequenceNumber: '1',
      scope,
      meta: {
        ownerCount: 1,
        sponsoringAccountCount: 0,
        sponsoringOwnerCount: 0,
        sponsoredOwnerCount: 0,
        paysOwnBaseReserve: true,
        flags: {},
      },
      balances: [
        {
          type: 'iou' as const,
          assetId: USDC_IOU,
          balance: '100',
          decimals: 15 as const,
          limit: '1000000',
          qualityIn: 0,
          qualityOut: 0,
        },
      ],
      rawNativeBalance: '20000000',
    });
  }

  type BuildHandlerResult = {
    handler: OnAmountInputHandler;
    onChainAccount: OnChainAccount | null;
    createValidatedSendTransaction: ReturnType<typeof vi.fn>;
    accountResolver: {
      resolveAccount: ReturnType<typeof vi.fn>;
    };
    assetMetadataService: {
      resolve: ReturnType<typeof vi.fn>;
    };
  };

  function buildHandler(overrides?: {
    onChainAccount?: OnChainAccount | null;
    createValidatedSendTransaction?: ReturnType<typeof vi.fn>;
    decimals?: number;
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
      resolve: vi.fn().mockResolvedValue({
        assetId,
        symbol: 'USDC',
        units: [{ decimals: overrides?.decimals ?? IOU_DECIMAL_PLACES }],
      }),
    };

    const createValidatedSendTransaction =
      overrides?.createValidatedSendTransaction ??
      vi.fn().mockResolvedValue({});

    const transactionService = {
      createValidatedSendTransaction,
    };

    const handler = new OnAmountInputHandler({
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
      assetMetadataService,
    };
  }

  function baseRequest(
    overrides: Partial<
      Pick<
        OnAmountInputJsonRpcRequest['params'],
        'accountId' | 'assetId' | 'value' | 'toAddress'
      >
    > = {},
  ): OnAmountInputJsonRpcRequest {
    return {
      jsonrpc: '2.0' as const,
      id: 1,
      method: ClientRequestMethod.OnAmountInput,
      params: {
        accountId,
        assetId,
        value: '1',
        scope,
        ...overrides,
      },
    };
  }

  it('throws InvalidParamsError when value has more decimal places than XRP allows', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();

    await expect(
      handler.handle(baseRequest({ assetId: NATIVE, value: '1.1234567' })),
    ).rejects.toThrow(InvalidParamsError);
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('returns valid when send validation succeeds', async () => {
    const { handler, onChainAccount, createValidatedSendTransaction } =
      buildHandler();

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: true,
      errors: [],
    });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId,
      amount: new BigNumber('1'),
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

  it('resolves on-chain account using scope derived from assetId', async () => {
    const { handler, accountResolver } = buildHandler();

    await handler.handle(baseRequest({ assetId: NATIVE, value: '1' }));

    expect(accountResolver.resolveAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: KnownCaip2ChainId.Mainnet,
      }),
    );
  });

  it('uses the sender as destination even when params.toAddress is set', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();

    await handler.handle(baseRequest({ toAddress: destinationAddress }));

    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: address,
      }),
    );
  });

  it('maps InsufficientBalanceException to InsufficientBalance', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('0', '1', assetId),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.InsufficientBalance }],
    });
  });

  it('maps InsufficientBalanceToCoverFeeException to InsufficientBalanceToCoverFee', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceToCoverFeeException('0', '12'),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: false,
      errors: [
        { code: MultiChainSendErrorCodes.InsufficientBalanceToCoverFee },
      ],
    });
  });

  it('maps TransactionValidationException to Invalid', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new TransactionValidationException('nope'),
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    });
  });

  it('maps AccountNotActivatedException to Invalid', async () => {
    const { handler } = buildHandler({ onChainAccount: null });

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    });
  });

  it('maps unexpected Error to Invalid', async () => {
    const { handler, createValidatedSendTransaction } = buildHandler();
    createValidatedSendTransaction.mockRejectedValueOnce(new Error('boom'));

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    });
  });

  it('throws InvalidParamsError when the request fails struct validation', async () => {
    const { handler } = buildHandler();

    await expect(
      handler.handle({
        ...baseRequest(),
        params: { accountId, assetId: 'not-an-asset', value: '1' },
      }),
    ).rejects.toThrow(InvalidParamsError);
  });
});
