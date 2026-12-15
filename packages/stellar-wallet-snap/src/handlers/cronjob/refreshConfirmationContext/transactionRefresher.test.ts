import { Networks } from '@stellar/stellar-sdk';

import { KnownCaip2ChainId } from '../../../api';
import type { AssetMetadataService } from '../../../services/asset-metadata';
import type { TransactionService } from '../../../services/transaction';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  RemoveTrustlineWithNonZeroBalanceException,
  RequiresMemoException,
  TransactionExpireException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
  UpdateTrustlineException,
} from '../../../services/transaction';
import type { MockClassicOperation } from '../../../services/transaction/__mocks__/transaction.fixtures';
import { buildMockClassicTransaction } from '../../../services/transaction/__mocks__/transaction.fixtures';
import { FetchStatus } from '../../../ui/confirmation/api';
import { formatFeeData } from '../../../ui/confirmation/utils';
import { getSlip44AssetId } from '../../../utils';
import { logger } from '../../../utils/logger';
import type { AccountResolver } from '../../accountResolver';
import {
  ChangeTrustOptAction,
  ClientRequestMethod,
} from '../../clientRequest/api';
import { createConfirmationDataContext } from './__fixtures__/context.fixtures';
import type { ConfirmationContextRefreshResult } from './api';
import { ConfirmationContextRefresherKey } from './api';
import { ConfirmationTransactionRefresher } from './transactionRefresher';

describe('ConfirmationTransactionRefresher', () => {
  const scope = KnownCaip2ChainId.Testnet;
  const accountId = '11111111-1111-4111-8111-111111111111';
  const toAddress = 'GDPMFLKUGASUTWBN2XGYYKD27QGHCYH4BUFUTER4L23INYQ4JHDWFOIE';

  const paymentOperations: MockClassicOperation[] = [
    {
      type: 'payment',
      params: { destination: toAddress, asset: 'native', amount: '1' },
    },
  ];

  const transaction = buildMockClassicTransaction(paymentOperations, {
    networkPassphrase: Networks.TESTNET,
  });
  const transactionXdr = transaction.getRaw().toXdr();

  // The envelope previously held in the security-scan request. Each refresh
  // cycle rebuilds the transaction and swaps this for the freshly rebuilt one.
  const scanTransactionXdr = buildMockClassicTransaction(paymentOperations, {
    networkPassphrase: Networks.TESTNET,
    timeout: 600,
  })
    .getRaw()
    .toXdr();

  const sendRequest = {
    jsonrpc: '2.0' as const,
    id: 1,
    method: ClientRequestMethod.ConfirmSend,
    params: {
      scope,
      accountId,
      fromAccountId: accountId,
      toAddress,
      assetId: getSlip44AssetId(scope),
      amount: '1',
    },
  };

  const classicAssetId = `stellar:testnet/asset:USDC-${toAddress}`;

  const changeTrustAddRequest = {
    jsonrpc: '2.0' as const,
    id: 1,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      scope,
      accountId,
      assetId: classicAssetId,
      action: ChangeTrustOptAction.Add,
      limit: '1000',
    },
  };

  const changeTrustDeleteRequest = {
    jsonrpc: '2.0' as const,
    id: 1,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      scope,
      accountId,
      assetId: classicAssetId,
      action: ChangeTrustOptAction.Delete,
    },
  };

  function setup() {
    const accountResolver = {
      resolveAccount: vi
        .fn()
        .mockResolvedValue({ onChainAccount: { accountId, scope } }),
    };
    const transactionService = {
      createValidatedSendTransaction: vi.fn().mockResolvedValue(transaction),
      createValidatedChangeTrustTransaction: vi
        .fn()
        .mockResolvedValue(transaction),
      createValidatedActivatingChangeTrustTransaction: vi
        .fn()
        .mockResolvedValue(transaction),
    };
    const assetMetadataService = {
      resolve: vi.fn().mockResolvedValue({ units: [{ decimals: 7 }] }),
    };

    const refresher = new ConfirmationTransactionRefresher({
      logger,
      accountResolver: accountResolver as unknown as AccountResolver,
      transactionService: transactionService as unknown as TransactionService,
      assetMetadataService:
        assetMetadataService as unknown as AssetMetadataService,
    });

    return {
      refresher,
      accountResolver,
      transactionService,
      assetMetadataService,
    };
  }

  function createTransactionContext(
    overrides: Parameters<typeof createConfirmationDataContext>[0] = {},
  ) {
    return createConfirmationDataContext({
      transaction: transactionXdr,
      transactionsFetchStatus: FetchStatus.Fetched,
      accountId,
      scope,
      origin: 'https://metamask.io',
      request: sendRequest,
      ...overrides,
    });
  }

  function expectedSuccessResult(securityScanRequest: {
    accountAddress: string;
    origin: string;
    scope: KnownCaip2ChainId;
    transaction: string;
  }): NonNullable<ConfirmationContextRefreshResult> {
    const fee = transaction.totalFee.toFixed(0);
    return {
      result: {
        feeData: formatFeeData(scope, fee),
        securityScanRequest,
      },
      reschedule: true,
    };
  }

  it('uses the transaction refresher key', () => {
    const { refresher } = setup();
    expect(refresher.key).toBe(ConfirmationContextRefresherKey.Transaction);
  });

  it('re-validates the send transaction and propagates the rebuilt envelope to security scan', async () => {
    const { refresher, transactionService } = setup();

    const result = await refresher.refresh(createTransactionContext());

    expect(
      transactionService.createValidatedSendTransaction,
    ).toHaveBeenCalledWith({
      onChainAccount: { accountId, scope },
      scope,
      assetId: sendRequest.params.assetId,
      destination: toAddress,
      amount: expect.anything(),
    });
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: accountId,
        origin: 'https://metamask.io',
        scope,
        transaction: transactionXdr,
      }),
    );
  });

  it('passes context.memo into createValidatedSendTransaction on ConfirmSend rebuild', async () => {
    const { refresher, transactionService } = setup();

    await refresher.refresh(
      createTransactionContext({ memo: '  exchange-ref  ' }),
    );

    expect(
      transactionService.createValidatedSendTransaction,
    ).toHaveBeenCalledWith({
      onChainAccount: { accountId, scope },
      scope,
      assetId: sendRequest.params.assetId,
      destination: toAddress,
      amount: expect.anything(),
      memo: '  exchange-ref  ',
    });
  });

  it.each([
    {
      error: new InsufficientBalanceException('1', '2'),
      errorMessage: 'confirmation.txnError.insufficientBalance',
    },
    {
      error: new InsufficientBalanceToCoverFeeException('1', '2'),
      errorMessage: 'confirmation.txnError.insufficientBalanceToCoverFee',
    },
    {
      error: new InsufficientBalanceToCoverBaseReserveException('1', '2'),
      errorMessage:
        'confirmation.txnError.insufficientBalanceToCoverBaseReserve',
    },
    {
      error: new InvalidAmountForCreateAccountException('0.5'),
      errorMessage: 'confirmation.txnError.invalidCreateAccountAmount',
    },
    {
      error: new InvalidAssetForCreateAccountException(classicAssetId),
      errorMessage: 'confirmation.txnError.invalidCreateAccountAsset',
    },
    {
      error: new TrustlineNotAuthorizedException(classicAssetId, accountId),
      errorMessage: 'confirmation.txnError.trustlineNotAuthorized',
    },
    {
      error: new TrustlineNotFoundException(classicAssetId, accountId),
      errorMessage: 'confirmation.txnError.trustlineNotFoundOnAccount',
    },
    {
      error: new TrustlineNotFoundException(classicAssetId, toAddress),
      errorMessage: 'confirmation.txnError.trustlineNotFound',
    },
    {
      error: new TrustlineExceedLimitException(classicAssetId),
      errorMessage: 'confirmation.txnError.trustlineExceedLimit',
    },
    {
      error: new RemoveTrustlineWithNonZeroBalanceException('nonzero'),
      errorMessage: 'confirmation.txnError.trustlineNonZeroBalance',
    },
    {
      error: new UpdateTrustlineException('limit'),
      errorMessage: 'confirmation.txnError.updateTrustlineLimit',
    },
    {
      error: new TransactionExpireException(1),
      errorMessage: 'confirmation.txnError.expired',
    },
    {
      error: new TransactionValidationException('unknown'),
      errorMessage: 'confirmation.txnError.generic',
    },
    {
      error: new Error('unknown'),
      errorMessage: 'confirmation.txnError.generic',
    },
  ])(
    'marks the transaction invalid when re-validation throws ($errorMessage)',
    async ({ error, errorMessage }) => {
      const { refresher, transactionService } = setup();
      transactionService.createValidatedSendTransaction.mockRejectedValueOnce(
        error,
      );

      const result = await refresher.refresh(createTransactionContext());

      expect(result).toStrictEqual({
        result: {
          transactionsFetchStatus: FetchStatus.Error,
          errorMessage,
          scanFetchStatus: FetchStatus.Error,
        },
        reschedule: false,
        pause: true,
      });
    },
  );

  it('pauses on RequiresMemo without nulling securityScanRequest', async () => {
    const { refresher, transactionService } = setup();
    transactionService.createValidatedSendTransaction.mockRejectedValueOnce(
      new RequiresMemoException(toAddress),
    );

    const result = await refresher.refresh(createTransactionContext());

    expect(result).toStrictEqual({
      result: {
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: 'confirmation.txnError.requiresMemo',
        scanFetchStatus: FetchStatus.Error,
      },
      reschedule: false,
      pause: true,
    });
    expect(result?.result.securityScanRequest).toBeUndefined();
  });

  it('re-validates a change-trust opt-in transaction', async () => {
    const { refresher, transactionService } = setup();

    const result = await refresher.refresh(
      createTransactionContext({ request: changeTrustAddRequest }),
    );

    expect(
      transactionService.createValidatedChangeTrustTransaction,
    ).toHaveBeenCalledWith({
      onChainAccount: { accountId, scope },
      scope,
      assetId: classicAssetId,
      limit: '1000',
    });
    expect(
      transactionService.createValidatedSendTransaction,
    ).not.toHaveBeenCalled();
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: accountId,
        origin: 'https://metamask.io',
        scope,
        transaction: transactionXdr,
      }),
    );
  });

  it('rebuilds the activating trustline for an unactivated account when sponsored trustlines are on', async () => {
    const { refresher, accountResolver, transactionService } = setup();
    const { AppConfig } = await import('../../../config');
    const sponsorship = AppConfig.sponsorship as { trustlinesEnabled: boolean };
    const original = sponsorship.trustlinesEnabled;
    sponsorship.trustlinesEnabled = true;
    try {
      const { AccountNotActivatedException } =
        await import('../../../services/network/exceptions');
      const keyringAccount = { address: accountId };
      accountResolver.resolveAccount
        .mockRejectedValueOnce(
          new AccountNotActivatedException(accountId, scope),
        )
        .mockResolvedValueOnce({ account: keyringAccount });

      const result = await refresher.refresh(
        createTransactionContext({ request: changeTrustAddRequest }),
      );

      expect(
        (
          transactionService as unknown as {
            createValidatedActivatingChangeTrustTransaction: ReturnType<
              typeof vi.fn
            >;
          }
        ).createValidatedActivatingChangeTrustTransaction,
      ).toHaveBeenCalledWith({
        scope,
        newAccountId: accountId,
        assetId: classicAssetId,
        limit: '1000',
      });
      expect(result).toStrictEqual(
        expectedSuccessResult({
          accountAddress: accountId,
          origin: 'https://metamask.io',
          scope,
          transaction: transactionXdr,
        }),
      );
    } finally {
      sponsorship.trustlinesEnabled = original;
    }
  });

  it('re-validates a change-trust opt-out transaction with a zero limit', async () => {
    const { refresher, transactionService } = setup();

    await refresher.refresh(
      createTransactionContext({ request: changeTrustDeleteRequest }),
    );

    expect(
      transactionService.createValidatedChangeTrustTransaction,
    ).toHaveBeenCalledWith({
      onChainAccount: { accountId, scope },
      scope,
      assetId: classicAssetId,
      limit: '0',
    });
  });

  it('renews the security-scan transaction with the rebuilt envelope', async () => {
    const { refresher } = setup();
    const securityScanRequest = {
      accountAddress: toAddress,
      origin: 'https://dapp.example',
      scope,
      transaction: scanTransactionXdr,
    };

    const result = await refresher.refresh(
      createTransactionContext({ securityScanRequest }),
    );

    expect(result).toStrictEqual(
      expectedSuccessResult({
        ...securityScanRequest,
        transaction: transactionXdr,
      }),
    );
  });

  it('renews the security-scan transaction for change-trust flows', async () => {
    const { refresher } = setup();
    const securityScanRequest = {
      accountAddress: toAddress,
      origin: 'https://dapp.example',
      scope,
      transaction: scanTransactionXdr,
    };

    const result = await refresher.refresh(
      createTransactionContext({
        request: changeTrustAddRequest,
        securityScanRequest,
      }),
    );

    expect(result).toStrictEqual(
      expectedSuccessResult({
        ...securityScanRequest,
        transaction: transactionXdr,
      }),
    );
  });

  it('rebuilds when the stored envelope has expired', async () => {
    const { refresher, transactionService } = setup();
    const mockNow = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(mockNow);

    try {
      const expiredTransaction = buildMockClassicTransaction(
        [
          {
            type: 'payment',
            params: { destination: toAddress, asset: 'native', amount: '1' },
          },
        ],
        { networkPassphrase: Networks.TESTNET, timeout: 1 },
      );
      vi.advanceTimersByTime(2000);

      const result = await refresher.refresh(
        createTransactionContext({
          transaction: expiredTransaction.getRaw().toXdr(),
        }),
      );

      expect(
        transactionService.createValidatedSendTransaction,
      ).toHaveBeenCalled();
      expect(result).toStrictEqual(
        expectedSuccessResult({
          accountAddress: accountId,
          origin: 'https://metamask.io',
          scope,
          transaction: transactionXdr,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-fetch once the transaction is already marked invalid', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        createTransactionContext({
          transactionsFetchStatus: FetchStatus.Error,
        }),
      ),
    ).toBe(false);
  });

  it('does not re-fetch when the context is missing transaction fields', () => {
    const { refresher } = setup();

    expect(refresher.shouldFetch(createConfirmationDataContext())).toBe(false);
  });

  it('clears a stuck loading state via recovery', () => {
    const { refresher } = setup();

    expect(
      refresher.recoveryResult(
        createTransactionContext({
          transactionsFetchStatus: FetchStatus.Fetching,
        }),
      ),
    ).toStrictEqual({
      result: { transactionsFetchStatus: FetchStatus.Fetched },
      reschedule: false,
    });
  });
});
