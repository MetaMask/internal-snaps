import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { BigNumber } from 'bignumber.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { KEYRING_ACCOUNT_TYPE } from '../../constants';
import { NATIVE } from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { Transaction } from '../../services/transaction';
import {
  InsufficientBalanceException,
  RequiresDestinationTagException,
} from '../../services/transaction/exceptions';
import type { ConfirmSendJsonRpcRequest } from './api';
import { ClientRequestMethod } from './api';
import { ConfirmSendHandler } from './confirmSend';

vi.mock('../cronjob/trackTransaction', () => ({
  TrackTransactionHandler: {
    scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
  },
}));

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const toAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const scope = KnownCaip2ChainId.Mainnet;
const txHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

describe('ConfirmSendHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function fundedAccount(): OnChainAccount {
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
      rawNativeBalance: '20000000',
    });
  }

  function draftTransaction(fee = '12'): Transaction {
    return new Transaction(
      {
        TransactionType: 'Payment',
        Account: address,
        Destination: toAddress,
        Amount: '1000000',
        Fee: fee,
        Sequence: 1,
      },
      scope,
    );
  }

  type BuildHandlerResult = {
    handler: ConfirmSendHandler;
    confirmationUIController: {
      renderConfirmationDialog: ReturnType<typeof vi.fn>;
    };
    transactionService: {
      createValidatedSendTransaction: ReturnType<typeof vi.fn>;
      sendTransaction: ReturnType<typeof vi.fn>;
      savePendingKeyringTransaction: ReturnType<typeof vi.fn>;
      savePendingKeyringTransactionSafe: ReturnType<typeof vi.fn>;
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
    createValidatedSendTransaction: ReturnType<typeof vi.fn>;
    transaction: Transaction;
  };

  function buildHandler(overrides?: {
    confirmed?: boolean;
    createValidatedSendTransaction?: ReturnType<typeof vi.fn>;
  }): BuildHandlerResult {
    const onChainAccount = fundedAccount();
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
        assetId: NATIVE,
        symbol: 'XRP',
        iconUrl: 'https://icon.example/xrp.png',
        units: [{ decimals: 6, symbol: 'XRP' }],
      }),
    };

    const onChainAccountService = {
      bindAssetsBalancesFromOnChain: vi.fn().mockResolvedValue(undefined),
    };

    const transaction = draftTransaction();
    const createValidatedSendTransaction =
      overrides?.createValidatedSendTransaction ??
      vi.fn().mockResolvedValue({
        transaction,
        invokedAccounts: [],
      });

    const transactionService = {
      createValidatedSendTransaction,
      sendTransaction: vi.fn().mockResolvedValue(txHash),
      savePendingKeyringTransaction: vi.fn().mockResolvedValue(undefined),
      savePendingKeyringTransactionSafe: vi.fn().mockResolvedValue(undefined),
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

    const handler = new ConfirmSendHandler({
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
      confirmationUIController,
      transactionService,
      analyticsService,
      wallet,
      createValidatedSendTransaction,
      transaction,
    };
  }

  function request(amount = '1'): ConfirmSendJsonRpcRequest {
    return {
      jsonrpc: '2.0' as const,
      id: '1',
      method: ClientRequestMethod.ConfirmSend,
      params: {
        fromAccountId: accountId,
        accountId,
        scope,
        toAddress,
        assetId: NATIVE,
        amount,
      },
    };
  }

  it('returns valid when send validation succeeds', async () => {
    const {
      handler,
      createValidatedSendTransaction,
      analyticsService,
      wallet,
      transactionService,
    } = buildHandler();

    expect(await handler.handle(request())).toStrictEqual({
      valid: true,
      errors: [],
      transactionId: txHash,
    });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: NATIVE,
        amount: new BigNumber('1000000'),
        destination: toAddress,
        skipExceptions: [RequiresDestinationTagException],
      }),
    );
    expect(wallet.signTransaction).toHaveBeenCalled();
    expect(transactionService.sendTransaction).toHaveBeenCalled();
    expect(analyticsService.trackTransactionSubmitted).toHaveBeenCalled();
  });

  it('throws UserRejectedRequestError when confirmation is rejected', async () => {
    const { handler, analyticsService } = buildHandler({ confirmed: false });

    await expect(handler.handle(request())).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    );
    expect(analyticsService.trackTransactionRejected).toHaveBeenCalled();
  });

  it('shows the error confirmation when pre-submit validation fails', async () => {
    const { handler, confirmationUIController } = buildHandler({
      createValidatedSendTransaction: vi
        .fn()
        .mockRejectedValue(
          new InsufficientBalanceException('0', '1000000', NATIVE),
        ),
    });

    await expect(handler.handle(request())).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    );
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).toHaveBeenCalled();
  });

  it('rejects when the dialog returns a malformed destinationTag', async () => {
    const { handler, analyticsService, confirmationUIController } =
      buildHandler();
    confirmationUIController.renderConfirmationDialog.mockResolvedValue({
      confirmed: true,
      destinationTag: 'not-a-tag',
    });

    await expect(handler.handle(request())).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    );
    expect(analyticsService.trackTransactionRejected).toHaveBeenCalled();
    expect(analyticsService.trackTransactionApproved).not.toHaveBeenCalled();
  });

  it.each([null, '', '   ', undefined] as const)(
    'treats missing or blank destinationTag (%j) as absent on confirm',
    async (destinationTag) => {
      const {
        handler,
        createValidatedSendTransaction,
        confirmationUIController,
      } = buildHandler();
      confirmationUIController.renderConfirmationDialog.mockResolvedValue({
        confirmed: true,
        destinationTag,
      });

      expect(await handler.handle(request())).toStrictEqual({
        valid: true,
        errors: [],
        transactionId: txHash,
      });
      // Post-confirm rebuild must not invent a destinationTag.
      expect(
        createValidatedSendTransaction.mock.calls.at(-1)?.[0].destinationTag,
      ).toBeUndefined();
    },
  );

  it('passes a supplied destinationTag into the post-confirm rebuild', async () => {
    const {
      handler,
      createValidatedSendTransaction,
      confirmationUIController,
    } = buildHandler();
    confirmationUIController.renderConfirmationDialog.mockResolvedValue({
      confirmed: true,
      destinationTag: '4242',
    });

    expect(await handler.handle(request())).toStrictEqual({
      valid: true,
      errors: [],
      transactionId: txHash,
    });
    expect(
      createValidatedSendTransaction.mock.calls.at(-1)?.[0].destinationTag,
    ).toBe(4242);
  });

  it('still returns transactionId when track scheduling fails after submit', async () => {
    const { TrackTransactionHandler } =
      await import('../cronjob/trackTransaction');
    vi.mocked(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).mockRejectedValueOnce(new Error('schedule failed'));

    const { handler, transactionService } = buildHandler();

    expect(await handler.handle(request())).toStrictEqual({
      valid: true,
      errors: [],
      transactionId: txHash,
    });
    expect(transactionService.sendTransaction).toHaveBeenCalled();
  });

  it('throws when refreshed transaction fee exceeds the 20% buffer', async () => {
    const confirmed = draftTransaction('12');
    const refreshed = draftTransaction('1000');
    const createValidatedSendTransaction = vi
      .fn()
      .mockResolvedValueOnce({
        transaction: confirmed,
        invokedAccounts: [],
      })
      .mockResolvedValueOnce({
        transaction: refreshed,
        invokedAccounts: [],
      });

    const { handler } = buildHandler({ createValidatedSendTransaction });

    await expect(handler.handle(request())).rejects.toThrow(/fee/iu);
  });

  it('throws InvalidParamsError when amount fails struct validation', async () => {
    const { handler } = buildHandler();

    await expect(handler.handle(request('-1'))).rejects.toThrow(
      /Invalid|amount/iu,
    );
  });
});
