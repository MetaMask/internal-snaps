import { BigNumber } from 'bignumber.js';
import type { Mock } from 'vitest';

import { KnownCaip2ChainId } from '../../../api';
import { MAX_IOU } from '../../../constants';
import type { AssetMetadataService } from '../../../services/asset-metadata';
import {
  NATIVE,
  USDC_IOU,
  USDC_MPT,
} from '../../../services/asset-metadata/__mocks__/assets.fixtures';
import { getNativeAssetMetadata } from '../../../services/asset-metadata/utils';
import type { OnChainAccountService } from '../../../services/on-chain-account';
import { OnChainAccount } from '../../../services/on-chain-account';
import type { TransactionService } from '../../../services/transaction';
import { Transaction } from '../../../services/transaction';
import {
  DepositNotAuthorizedException,
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  InvalidDestinationTagException,
  MptHoldingNotFoundException,
  RemoveMptWithNonZeroBalanceException,
  RemoveTrustlineWithNonZeroBalanceException,
  RequiresDestinationTagException,
  TransactionExpireException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
} from '../../../services/transaction';
import type { SecurityScanRequest } from '../../../services/transaction-scan';
import { FetchStatus } from '../../../ui/confirmation/api';
import { formatFeeData } from '../../../ui/confirmation/utils';
import { logger } from '../../../utils/logger';
import type { AccountResolver } from '../../accountResolver';
import { ResolveAccountSource } from '../../accountResolver';
import {
  ChangeTrustOptAction,
  ClientRequestMethod,
} from '../../clientRequest/api';
import type {
  ChangeMptOptJsonRpcRequest,
  ChangeTrustOptJsonRpcRequest,
  ConfirmSendJsonRpcRequest,
} from '../../clientRequest/api';
import { createConfirmationDataContext } from './__fixtures__/context.fixtures';
import type {
  ConfirmationContextRefreshResult,
  ConfirmationDataContext,
} from './api';
import { ConfirmationContextRefresherKey } from './api';
import { ConfirmationTransactionRefresher } from './transactionRefresher';

describe('ConfirmationTransactionRefresher', () => {
  const scope = KnownCaip2ChainId.Mainnet;
  const accountId = '11111111-1111-4111-8111-111111111111';
  const senderAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const toAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

  function buildPaymentTransaction(fee = '12'): Transaction {
    return new Transaction(
      {
        TransactionType: 'Payment',
        Account: senderAddress,
        Destination: toAddress,
        Amount: '1000000',
        Fee: fee,
        Sequence: 1,
      },
      scope,
    );
  }

  const transaction = buildPaymentTransaction();

  const sendRequest: ConfirmSendJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ConfirmSend,
    params: {
      scope,
      accountId,
      fromAccountId: accountId,
      toAddress,
      assetId: NATIVE,
      amount: '1',
    },
  };

  const changeTrustAddRequest: ChangeTrustOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      scope,
      accountId,
      assetId: USDC_IOU,
      action: ChangeTrustOptAction.Add,
      limit: '1000',
    },
  };

  const changeTrustDeleteRequest: ChangeTrustOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      scope,
      accountId,
      assetId: USDC_IOU,
      action: ChangeTrustOptAction.Delete,
    },
  };

  const changeMptOptInRequest: ChangeMptOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ChangeMptOpt,
    params: {
      scope,
      accountId,
      assetId: USDC_MPT,
      status: true,
    },
  };

  const changeMptOptOutRequest: ChangeMptOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ChangeMptOpt,
    params: {
      scope,
      accountId,
      assetId: USDC_MPT,
      status: false,
    },
  };

  type SendValidator = TransactionService['createValidatedSendTransaction'];
  type TrustValidator =
    TransactionService['createValidatedChangeTrustTransaction'];
  type MptValidator =
    TransactionService['createValidatedMptAuthorizeTransaction'];
  type ResolveAsset = AssetMetadataService['resolve'];
  type BindAssets = OnChainAccountService['bindAssetsBalancesFromOnChain'];
  // The production method is generic over load options. Pin the shape this
  // refresher actually requests so the mock return includes `onChainAccount`.
  type ResolveForRefresh = (params: {
    accountId: string;
    scope?: KnownCaip2ChainId;
    options: {
      onChainAccount: {
        load: true;
        source: typeof ResolveAccountSource.OnChain;
      };
      wallet: false;
    };
  }) => Promise<{ onChainAccount: OnChainAccount }>;

  function setup(): {
    refresher: ConfirmationTransactionRefresher;
    onChainAccount: OnChainAccount;
    resolveAccount: Mock<ResolveForRefresh>;
    createValidatedSendTransaction: Mock<
      (...args: Parameters<SendValidator>) => ReturnType<SendValidator>
    >;
    createValidatedChangeTrustTransaction: Mock<
      (...args: Parameters<TrustValidator>) => ReturnType<TrustValidator>
    >;
    createValidatedMptAuthorizeTransaction: Mock<
      (...args: Parameters<MptValidator>) => ReturnType<MptValidator>
    >;
    resolveAsset: Mock<
      (...args: Parameters<ResolveAsset>) => ReturnType<ResolveAsset>
    >;
    bindAssetsBalancesFromOnChain: Mock<
      (...args: Parameters<BindAssets>) => ReturnType<BindAssets>
    >;
  } {
    const onChainAccount = new OnChainAccount({
      accountId: senderAddress,
      sequenceNumber: '1',
      scope,
    });
    const resolveAccount = vi.fn<ResolveForRefresh>().mockResolvedValue({
      onChainAccount,
    });
    const createValidatedSendTransaction = vi
      .fn<(...args: Parameters<SendValidator>) => ReturnType<SendValidator>>()
      .mockResolvedValue({
        transaction,
        invokedAccounts: [],
      });
    const createValidatedChangeTrustTransaction = vi
      .fn<(...args: Parameters<TrustValidator>) => ReturnType<TrustValidator>>()
      .mockResolvedValue(transaction);
    const createValidatedMptAuthorizeTransaction = vi
      .fn<(...args: Parameters<MptValidator>) => ReturnType<MptValidator>>()
      .mockResolvedValue(transaction);
    const resolveAsset = vi
      .fn<(...args: Parameters<ResolveAsset>) => ReturnType<ResolveAsset>>()
      .mockResolvedValue(getNativeAssetMetadata(scope));
    const bindAssetsBalancesFromOnChain = vi
      .fn<(...args: Parameters<BindAssets>) => ReturnType<BindAssets>>()
      .mockResolvedValue(undefined);

    const refresher = new ConfirmationTransactionRefresher({
      logger,
      accountResolver: { resolveAccount } as unknown as AccountResolver,
      transactionService: {
        createValidatedSendTransaction,
        createValidatedChangeTrustTransaction,
        createValidatedMptAuthorizeTransaction,
      } as unknown as TransactionService,
      assetMetadataService: {
        resolve: resolveAsset,
      } as unknown as AssetMetadataService,
      onChainAccountService: {
        bindAssetsBalancesFromOnChain,
      } as unknown as OnChainAccountService,
    });

    return {
      refresher,
      onChainAccount,
      resolveAccount,
      createValidatedSendTransaction,
      createValidatedChangeTrustTransaction,
      createValidatedMptAuthorizeTransaction,
      resolveAsset,
      bindAssetsBalancesFromOnChain,
    };
  }

  function CreateTxContext(
    overrides: Partial<ConfirmationDataContext> = {},
  ): ConfirmationDataContext {
    return createConfirmationDataContext({
      transaction: transaction.toString(),
      transactionsFetchStatus: FetchStatus.Fetched,
      accountId,
      scope,
      origin: 'https://metamask.io',
      request: sendRequest,
      ...overrides,
    });
  }

  function expectedSuccessResult(
    securityScanRequest: SecurityScanRequest,
  ): NonNullable<ConfirmationContextRefreshResult> {
    const fee = transaction.fee.toFixed(0);
    return {
      result: {
        feeData: formatFeeData(scope, fee),
        securityScanRequest,
      },
      reschedule: true,
    };
  }

  function expectedSendArgs(
    onChainAccount: OnChainAccount,
    destinationTag: number | undefined,
  ): {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: typeof NATIVE;
    destination: string;
    amount: BigNumber;
    destinationTag: number | undefined;
  } {
    return {
      onChainAccount,
      scope,
      assetId: NATIVE,
      destination: toAddress,
      amount: new BigNumber('1000000'),
      destinationTag,
    };
  }

  it('uses the transaction refresher key', () => {
    const { refresher } = setup();
    expect(refresher.key).toBe(ConfirmationContextRefresherKey.Transaction);
  });

  it('re-validates the send transaction and propagates the rebuilt envelope to security scan', async () => {
    const {
      refresher,
      onChainAccount,
      resolveAccount,
      createValidatedSendTransaction,
      resolveAsset,
      bindAssetsBalancesFromOnChain,
    } = setup();
    const context = CreateTxContext();

    const result = await refresher.refresh(context);

    expect(refresher.isValidContext(context)).toBe(true);
    expect(resolveAccount).toHaveBeenCalledWith({
      accountId,
      scope,
      options: {
        onChainAccount: {
          load: true,
          source: ResolveAccountSource.OnChain,
        },
        wallet: false,
      },
    });
    expect(resolveAsset).toHaveBeenCalledWith(NATIVE);
    expect(bindAssetsBalancesFromOnChain).toHaveBeenCalledWith(
      onChainAccount,
      scope,
      [NATIVE],
    );
    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expectedSendArgs(onChainAccount, undefined),
    );
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: senderAddress,
        origin: 'https://metamask.io',
        scope,
        transaction: transaction.toString(),
      }),
    );
  });

  it('passes context.destinationTag into createValidatedSendTransaction', async () => {
    const { refresher, onChainAccount, createValidatedSendTransaction } =
      setup();

    await refresher.refresh(CreateTxContext({ destinationTag: '42' }));

    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expectedSendArgs(onChainAccount, 42),
    );
  });

  it.each(['', '   '])(
    'omits destinationTag when the confirmation field is blank (%j)',
    async (destinationTag) => {
      const { refresher, onChainAccount, createValidatedSendTransaction } =
        setup();

      await refresher.refresh(CreateTxContext({ destinationTag }));

      expect(createValidatedSendTransaction).toHaveBeenCalledWith(
        expectedSendArgs(onChainAccount, undefined),
      );
    },
  );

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
      error: new InvalidAssetForCreateAccountException(USDC_IOU),
      errorMessage: 'confirmation.txnError.invalidCreateAccountAsset',
    },
    {
      error: new DepositNotAuthorizedException(senderAddress, toAddress),
      errorMessage: 'confirmation.txnError.depositNotAuthorized',
    },
    {
      error: new InvalidDestinationTagException(),
      errorMessage: 'confirmation.destinationTag.error.invalid',
    },
    {
      error: new TrustlineNotAuthorizedException(USDC_IOU, senderAddress),
      errorMessage: 'confirmation.txnError.trustlineNotAuthorized',
    },
    {
      error: new TrustlineNotFoundException(USDC_IOU, senderAddress),
      errorMessage: 'confirmation.txnError.trustlineNotFoundOnAccount',
    },
    {
      error: new TrustlineNotFoundException(USDC_IOU, toAddress),
      errorMessage: 'confirmation.txnError.trustlineNotFound',
    },
    {
      error: new TrustlineExceedLimitException(USDC_IOU),
      errorMessage: 'confirmation.txnError.trustlineExceedLimit',
    },
    {
      error: new RemoveTrustlineWithNonZeroBalanceException('nonzero'),
      errorMessage: 'confirmation.txnError.trustlineNonZeroBalance',
    },
    {
      error: new MptHoldingNotFoundException(USDC_MPT, senderAddress),
      errorMessage: 'confirmation.txnError.mptHoldingNotFoundOnAccount',
    },
    {
      error: new MptHoldingNotFoundException(USDC_MPT, toAddress),
      errorMessage: 'confirmation.txnError.mptHoldingNotFound',
    },
    {
      error: new RemoveMptWithNonZeroBalanceException('balance'),
      errorMessage: 'confirmation.txnError.mptNonZeroBalance',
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
      const { refresher, createValidatedSendTransaction } = setup();
      createValidatedSendTransaction.mockRejectedValueOnce(error);

      const result = await refresher.refresh(CreateTxContext());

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

  it('pauses on RequiresDestinationTag without attaching a security scan request', async () => {
    const { refresher, createValidatedSendTransaction } = setup();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new RequiresDestinationTagException(toAddress),
    );

    const result = await refresher.refresh(CreateTxContext());

    expect(result).toStrictEqual({
      result: {
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: 'confirmation.txnError.requireDestTag',
        scanFetchStatus: FetchStatus.Error,
      },
      reschedule: false,
      pause: true,
    });
    expect(result?.result.securityScanRequest).toBeUndefined();
  });

  it('re-validates a change-trust opt-in transaction', async () => {
    const {
      refresher,
      onChainAccount,
      createValidatedChangeTrustTransaction,
      createValidatedSendTransaction,
      bindAssetsBalancesFromOnChain,
    } = setup();
    const context = CreateTxContext({
      request: changeTrustAddRequest,
    });

    const result = await refresher.refresh(context);

    expect(refresher.isValidContext(context)).toBe(true);
    expect(bindAssetsBalancesFromOnChain).toHaveBeenCalledWith(
      onChainAccount,
      scope,
      [USDC_IOU],
    );
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_IOU,
      limit: '1000',
    });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: senderAddress,
        origin: 'https://metamask.io',
        scope,
        transaction: transaction.toString(),
      }),
    );
  });

  it('re-validates a change-trust opt-out transaction with a zero limit', async () => {
    const { refresher, onChainAccount, createValidatedChangeTrustTransaction } =
      setup();

    await refresher.refresh(
      CreateTxContext({ request: changeTrustDeleteRequest }),
    );

    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_IOU,
      limit: '0',
    });
  });

  it('defaults omitted change-trust Add limit to MAX_IOU on refresh', async () => {
    const { refresher, onChainAccount, createValidatedChangeTrustTransaction } =
      setup();
    const requestWithoutLimit: ChangeTrustOptJsonRpcRequest = {
      ...changeTrustAddRequest,
      params: {
        scope,
        accountId,
        assetId: USDC_IOU,
        action: ChangeTrustOptAction.Add,
      },
    };

    await refresher.refresh(CreateTxContext({ request: requestWithoutLimit }));

    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_IOU,
      limit: MAX_IOU,
    });
  });

  it('re-validates a change-mpt opt-in transaction', async () => {
    const {
      refresher,
      onChainAccount,
      createValidatedMptAuthorizeTransaction,
      createValidatedSendTransaction,
      bindAssetsBalancesFromOnChain,
    } = setup();
    const context = CreateTxContext({
      request: changeMptOptInRequest,
    });

    const result = await refresher.refresh(context);

    expect(refresher.isValidContext(context)).toBe(true);
    expect(bindAssetsBalancesFromOnChain).toHaveBeenCalledWith(
      onChainAccount,
      scope,
      [USDC_MPT],
    );
    expect(createValidatedMptAuthorizeTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_MPT,
      authorize: true,
    });
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: senderAddress,
        origin: 'https://metamask.io',
        scope,
        transaction: transaction.toString(),
      }),
    );
  });

  it('re-validates a change-mpt opt-out transaction', async () => {
    const {
      refresher,
      onChainAccount,
      createValidatedMptAuthorizeTransaction,
    } = setup();

    await refresher.refresh(
      CreateTxContext({ request: changeMptOptOutRequest }),
    );

    expect(createValidatedMptAuthorizeTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId: USDC_MPT,
      authorize: false,
    });
  });

  it('renews the security-scan transaction with the rebuilt envelope', async () => {
    const { refresher } = setup();
    const securityScanRequest: SecurityScanRequest = {
      accountAddress: toAddress,
      origin: 'https://dapp.example',
      scope,
      transaction: buildPaymentTransaction('99').toString(),
    };

    const result = await refresher.refresh(
      CreateTxContext({ securityScanRequest }),
    );

    expect(result).toStrictEqual(
      expectedSuccessResult({
        ...securityScanRequest,
        transaction: transaction.toString(),
      }),
    );
  });

  it('renews the security-scan transaction for change-trust flows', async () => {
    const { refresher } = setup();
    const securityScanRequest: SecurityScanRequest = {
      accountAddress: toAddress,
      origin: 'https://dapp.example',
      scope,
      transaction: buildPaymentTransaction('99').toString(),
    };

    const result = await refresher.refresh(
      CreateTxContext({
        request: changeTrustAddRequest,
        securityScanRequest,
      }),
    );

    expect(result).toStrictEqual(
      expectedSuccessResult({
        ...securityScanRequest,
        transaction: transaction.toString(),
      }),
    );
  });

  it('renews the security-scan transaction for change-mpt flows', async () => {
    const { refresher } = setup();
    const securityScanRequest: SecurityScanRequest = {
      accountAddress: toAddress,
      origin: 'https://dapp.example',
      scope,
      transaction: buildPaymentTransaction('99').toString(),
    };

    const result = await refresher.refresh(
      CreateTxContext({
        request: changeMptOptInRequest,
        securityScanRequest,
      }),
    );

    expect(result).toStrictEqual(
      expectedSuccessResult({
        ...securityScanRequest,
        transaction: transaction.toString(),
      }),
    );
  });

  it('rebuilds the stored transaction on every refresh', async () => {
    const { refresher, createValidatedSendTransaction } = setup();

    const result = await refresher.refresh(
      CreateTxContext({
        transaction: buildPaymentTransaction('99').toString(),
      }),
    );

    expect(createValidatedSendTransaction).toHaveBeenCalled();
    expect(result).toStrictEqual(
      expectedSuccessResult({
        accountAddress: senderAddress,
        origin: 'https://metamask.io',
        scope,
        transaction: transaction.toString(),
      }),
    );
  });

  it('fetches while the stored transaction is still valid', () => {
    const { refresher } = setup();
    const context = CreateTxContext();

    expect(refresher.isValidContext(context)).toBe(true);
    expect(refresher.shouldFetch(context)).toBe(true);
  });

  it('does not re-fetch once the transaction is already marked invalid', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        CreateTxContext({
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
        CreateTxContext({
          transactionsFetchStatus: FetchStatus.Fetching,
        }),
      ),
    ).toStrictEqual({
      result: { transactionsFetchStatus: FetchStatus.Fetched },
      reschedule: false,
    });
  });
});
