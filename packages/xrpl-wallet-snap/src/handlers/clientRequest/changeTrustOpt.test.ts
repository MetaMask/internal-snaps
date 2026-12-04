import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { IOU_DECIMAL_PLACES, KEYRING_ACCOUNT_TYPE } from '../../constants';
import { USDC_IOU } from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { Transaction } from '../../services/transaction';
import type { ChangeTrustOptJsonRpcRequest } from './api';
import { ChangeTrustOptAction, ClientRequestMethod } from './api';
import { ChangeTrustOptHandler } from './changeTrustOpt';

vi.mock('../cronjob/trackTransaction', () => ({
  TrackTransactionHandler: {
    scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
  },
}));

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const scope = KnownCaip2ChainId.Mainnet;
const txHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

describe('ChangeTrustOptHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function iouHolding(
    limit = '1000000',
    balance = '0',
  ): {
    type: 'iou';
    assetId: typeof USDC_IOU;
    balance: string;
    decimals: 15;
    limit: string;
    qualityIn: number;
    qualityOut: number;
  } {
    return {
      type: 'iou' as const,
      assetId: USDC_IOU,
      balance,
      decimals: 15 as const,
      limit,
      qualityIn: 0,
      qualityOut: 0,
    };
  }

  function fundedAccount(withLine = false): OnChainAccount {
    return OnChainAccount.fromSerializable({
      accountId: address,
      sequenceNumber: '1',
      scope,
      meta: {
        ownerCount: withLine ? 1 : 0,
        sponsoringAccountCount: 0,
        sponsoringOwnerCount: 0,
        sponsoredOwnerCount: 0,
        paysOwnBaseReserve: true,
        flags: {},
      },
      balances: withLine ? [iouHolding()] : [],
      rawNativeBalance: '20000000',
    });
  }

  function draftTransaction(fee = '12'): Transaction {
    return new Transaction(
      {
        TransactionType: 'TrustSet',
        Account: address,
        LimitAmount: {
          // 4-char codes must be hex-padded for xrpl binary codec.
          currency: '5553444300000000000000000000000000000000',
          issuer: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY',
          value: '1000000',
        },
        Fee: fee,
        Sequence: 1,
      },
      scope,
    );
  }

  type BuildHandlerResult = {
    handler: ChangeTrustOptHandler;
    accountResolver: {
      resolveAccount: ReturnType<typeof vi.fn>;
    };
    transactionService: {
      createValidatedChangeTrustTransaction: ReturnType<typeof vi.fn>;
      sendTransaction: ReturnType<typeof vi.fn>;
      savePendingKeyringTransaction: ReturnType<typeof vi.fn>;
    };
    confirmationUIController: {
      renderConfirmationDialog: ReturnType<typeof vi.fn>;
    };
    analyticsService: {
      trackTransactionAdded: ReturnType<typeof vi.fn>;
      trackTransactionRejected: ReturnType<typeof vi.fn>;
      trackTransactionApproved: ReturnType<typeof vi.fn>;
      trackTransactionSubmitted: ReturnType<typeof vi.fn>;
    };
    wallet: {
      signTransaction: ReturnType<typeof vi.fn>;
    };
    createValidatedChangeTrustTransaction: ReturnType<typeof vi.fn>;
  };

  function buildHandler(overrides?: {
    onChainAccount?: OnChainAccount;
    confirmed?: boolean;
    createValidatedChangeTrustTransaction?: ReturnType<typeof vi.fn>;
  }): BuildHandlerResult {
    const onChainAccount = overrides?.onChainAccount ?? fundedAccount(false);
    const account = {
      id: accountId,
      address,
      type: KEYRING_ACCOUNT_TYPE,
    };
    const wallet = {
      signTransaction: vi.fn().mockReturnValue({
        signedTransaction: 'SIGNED',
      }),
    };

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
        account,
        onChainAccount,
        wallet,
      }),
    };

    const assetMetadataService = {
      resolve: vi.fn().mockResolvedValue({
        assetId: USDC_IOU,
        symbol: 'USDC',
        iconUrl: 'https://icon.example/usdc.png',
        units: [{ decimals: IOU_DECIMAL_PLACES, symbol: 'USDC' }],
      }),
    };

    const onChainAccountService = {
      bindAssetsBalancesFromOnChain: vi.fn().mockResolvedValue(undefined),
    };

    const transaction = draftTransaction();
    const createValidatedChangeTrustTransaction =
      overrides?.createValidatedChangeTrustTransaction ??
      vi.fn().mockResolvedValue(transaction);

    const transactionService = {
      createValidatedChangeTrustTransaction,
      sendTransaction: vi.fn().mockResolvedValue(txHash),
      savePendingKeyringTransaction: vi.fn().mockResolvedValue(undefined),
    };

    const confirmationUIController = {
      renderConfirmationDialog: vi
        .fn()
        .mockResolvedValue(overrides?.confirmed ?? true),
    };

    const analyticsService = {
      trackTransactionAdded: vi.fn().mockResolvedValue(undefined),
      trackTransactionRejected: vi.fn().mockResolvedValue(undefined),
      trackTransactionApproved: vi.fn().mockResolvedValue(undefined),
      trackTransactionSubmitted: vi.fn().mockResolvedValue(undefined),
    };

    const handler = new ChangeTrustOptHandler({
      logger: logger as never,
      accountResolver: accountResolver as never,
      assetMetadataService: assetMetadataService as never,
      transactionService: transactionService as never,
      confirmationUIController: confirmationUIController as never,
      analyticsService: analyticsService as never,
      onChainAccountService: onChainAccountService as never,
    });

    return {
      handler,
      accountResolver,
      transactionService,
      confirmationUIController,
      analyticsService,
      wallet,
      createValidatedChangeTrustTransaction,
    };
  }

  function request(
    action: (typeof ChangeTrustOptAction)[keyof typeof ChangeTrustOptAction],
    limit?: string,
  ): ChangeTrustOptJsonRpcRequest {
    return {
      jsonrpc: '2.0' as const,
      id: '1',
      method: ClientRequestMethod.ChangeTrustOpt,
      params: {
        accountId,
        scope,
        assetId: USDC_IOU,
        action,
        ...(action === ChangeTrustOptAction.Add && limit !== undefined
          ? { limit }
          : {}),
      },
    };
  }

  it('returns status true without submitting when opt-in trustline already exists', async () => {
    const { handler, confirmationUIController, transactionService } =
      buildHandler({
        onChainAccount: fundedAccount(true),
      });

    expect(
      await handler.handle(request(ChangeTrustOptAction.Add)),
    ).toStrictEqual({
      status: true,
    });
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
    expect(transactionService.sendTransaction).not.toHaveBeenCalled();
  });

  it('returns status true without submitting when opt-out trustline is already gone', async () => {
    const { handler, confirmationUIController, transactionService } =
      buildHandler({
        onChainAccount: fundedAccount(false),
      });

    expect(
      await handler.handle(request(ChangeTrustOptAction.Delete)),
    ).toStrictEqual({
      status: true,
    });
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
    expect(transactionService.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects when the user declines the confirmation', async () => {
    const { handler, analyticsService } = buildHandler({
      confirmed: false,
    });

    await expect(
      handler.handle(request(ChangeTrustOptAction.Add)),
    ).rejects.toBeInstanceOf(UserRejectedRequestError);
    expect(analyticsService.trackTransactionRejected).toHaveBeenCalled();
  });

  it('handles changeTrust opt-in and submits the transaction', async () => {
    const {
      handler,
      transactionService,
      analyticsService,
      wallet,
      createValidatedChangeTrustTransaction,
    } = buildHandler();

    expect(
      await handler.handle(request(ChangeTrustOptAction.Add)),
    ).toStrictEqual({
      status: true,
      transactionId: txHash,
    });
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        // Omitted Add limit defaults to MAX_IOU (not builder's '0').
        limit: '9999999999999999e80',
      }),
    );
    expect(wallet.signTransaction).toHaveBeenCalled();
    expect(transactionService.sendTransaction).toHaveBeenCalled();
    expect(analyticsService.trackTransactionSubmitted).toHaveBeenCalled();
  });

  it('passes an explicit Add limit through to the builder', async () => {
    const { handler, createValidatedChangeTrustTransaction } = buildHandler();

    await handler.handle(request(ChangeTrustOptAction.Add, '1000'));

    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: '1000',
      }),
    );
  });

  it('handles changeTrust opt-out with limit forced to 0', async () => {
    const { handler, createValidatedChangeTrustTransaction } = buildHandler({
      onChainAccount: fundedAccount(true),
    });

    expect(
      await handler.handle(request(ChangeTrustOptAction.Delete)),
    ).toStrictEqual({
      status: true,
      transactionId: txHash,
    });
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: '0',
      }),
    );
  });

  it('throws when the refreshed fee exceeds the 20% buffer', async () => {
    const createValidatedChangeTrustTransaction = vi
      .fn()
      .mockResolvedValueOnce(draftTransaction('12'))
      .mockResolvedValueOnce(draftTransaction('1000'));

    const { handler } = buildHandler({
      createValidatedChangeTrustTransaction,
    });

    await expect(
      handler.handle(request(ChangeTrustOptAction.Add)),
    ).rejects.toThrow(/fee/iu);
  });
});
