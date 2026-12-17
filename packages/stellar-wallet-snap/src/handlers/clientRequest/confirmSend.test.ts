import { TransactionType } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { Account, MuxedAccount, Networks } from '@stellar/stellar-sdk';
import { BigNumber } from 'bignumber.js';

import { KnownCaip2ChainId } from '../../api';
import { CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO } from '../../constants';
import { AccountService } from '../../services/account';
import { generateStellarKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import type { StellarAssetMetadata } from '../../services/asset-metadata';
import { AssetMetadataService } from '../../services/asset-metadata';
import {
  createMockAssetMetadataService,
  generateMockStellarAssetMetadata,
  USDC_CLASSIC,
  USDC_SEP41,
} from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { AccountNotActivatedException } from '../../services/network';
import {
  OnChainAccount,
  OnChainAccountService,
} from '../../services/on-chain-account';
import {
  createMockAccountWithBalances,
  DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
  horizonSource,
  mockOnChainAccountService,
} from '../../services/on-chain-account/__mocks__/onChainAccount.fixtures';
import { TransactionService } from '../../services/transaction';
import { AssetChangeDirection } from '../../services/transaction-scan';
import {
  buildMockClassicTransaction,
  createMockTransactionService,
} from '../../services/transaction/__mocks__/transaction.fixtures';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  RequiresMemoException,
  TransactionExpireException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
} from '../../services/transaction/exceptions';
import { KeyringTransactionType } from '../../services/transaction/KeyringTransactionBuilder';
import { WalletService } from '../../services/wallet';
import { getTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import { maliciousScanSecurityProperties } from '../../ui/confirmation/__fixtures__/confirmation.fixtures';
import {
  ConfirmationInterfaceKey,
  FetchStatus,
} from '../../ui/confirmation/api';
import { ConfirmationUXController } from '../../ui/confirmation/controller';
import * as AccountActivationPrompt from '../../ui/confirmation/views/AccountActivationPrompt/render';
import { logger } from '../../utils/logger';
import { AccountResolver } from '../accountResolver';
import { TrackTransactionHandler } from '../cronjob/trackTransaction';
import { ClientRequestMethod, MultiChainSendErrorCodes } from './api';
import type { ConfirmSendJsonRpcRequest } from './api';
import { ConfirmSendHandler } from './confirmSend';

const destinationAddress =
  'GDTF7ERUQVTX23ZD6NY5XRYC5IQAKWFVTQ6IXSMEZWGVNDDGPYCVHRZP';

describe('ConfirmSendHandler', () => {
  beforeEach(() => {
    vi.spyOn(AccountActivationPrompt, 'render').mockResolvedValue(
      undefined as never,
    );
  });

  const accountId = '11111111-1111-4111-8111-111111111111';
  const assetId = USDC_CLASSIC;
  const scope = KnownCaip2ChainId.Mainnet;
  const transactionId =
    '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1';

  function setup() {
    const wallet = getTestWallet();
    const account = generateStellarKeyringAccount(
      accountId,
      wallet.address,
      'entropy-source-1',
      0,
    );
    const mockRawAccount = createMockAccountWithBalances(wallet.address, '1', {
      ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
      nativeBalance: 10,
      assets: [],
    });
    const onChainAccount = new OnChainAccount(
      mockRawAccount,
      scope,
      horizonSource(mockRawAccount, scope),
    );

    const { accountService, onChainAccountService, walletService } =
      mockOnChainAccountService();
    vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
      account,
    });
    const resolveOnChainAccountSpy = vi
      .spyOn(OnChainAccountService.prototype, 'resolveOnChainAccount')
      .mockResolvedValue(onChainAccount);
    vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
      wallet,
    );

    const transaction = buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: destinationAddress,
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: onChainAccount.sequenceNumber,
        },
      },
    );

    const { transactionService, transactionRepositorySaveManySpy } =
      createMockTransactionService();
    const createDraftSendTransactionForConfirm = vi
      .spyOn(
        TransactionService.prototype,
        'createDraftSendTransactionForConfirm',
      )
      .mockResolvedValue({ transaction, requiresMemoRecovery: false });
    const createValidatedSendTransaction = vi
      .spyOn(TransactionService.prototype, 'createValidatedSendTransaction')
      .mockResolvedValue(transaction);
    const sendTransaction = vi
      .spyOn(TransactionService.prototype, 'sendTransaction')
      .mockResolvedValue(transactionId);
    const savePendingKeyringTransaction = vi.spyOn(
      TransactionService.prototype,
      'savePendingKeyringTransactionSafe',
    );
    const signTransactionSpy = vi.spyOn(wallet, 'signTransaction');
    const scheduleBackgroundEvent = vi
      .spyOn(TrackTransactionHandler, 'scheduleBackgroundEvent')
      .mockResolvedValue(undefined);

    const { service: assetMetadataService } = createMockAssetMetadataService();
    const assetMetadata = generateMockStellarAssetMetadata()[
      assetId
    ] as StellarAssetMetadata;
    vi.spyOn(AssetMetadataService.prototype, 'resolve').mockResolvedValue(
      assetMetadata,
    );

    const accountResolver = new AccountResolver({
      accountService,
      onChainAccountService,
      walletService,
    });

    const renderConfirmationDialog = vi
      .spyOn(ConfirmationUXController.prototype, 'renderConfirmationDialog')
      .mockResolvedValue(true);
    const confirmationUIController = new ConfirmationUXController();

    const trackTransactionAddedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionRejectedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionApprovedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionSubmittedSpy = vi.fn().mockResolvedValue(undefined);

    const handler = new ConfirmSendHandler({
      logger,
      accountResolver,
      assetMetadataService,
      transactionService,
      confirmationUIController,
      analyticsService: {
        trackTransactionAdded: trackTransactionAddedSpy,
        trackTransactionRejected: trackTransactionRejectedSpy,
        trackTransactionApproved: trackTransactionApprovedSpy,
        trackTransactionSubmitted: trackTransactionSubmittedSpy,
      } as never,
    });

    return {
      handler,
      account,
      onChainAccount,
      wallet,
      assetMetadata,
      transaction,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
      resolveOnChainAccountSpy,
      renderConfirmationDialog,
      sendTransaction,
      savePendingKeyringTransaction,
      signTransactionSpy,
      scheduleBackgroundEvent,
      transactionRepositorySaveManySpy,
      trackTransactionAddedSpy,
      trackTransactionRejectedSpy,
      trackTransactionApprovedSpy,
      trackTransactionSubmittedSpy,
    };
  }

  function baseRequest(
    overrides: Partial<
      Pick<
        ConfirmSendJsonRpcRequest['params'],
        'fromAccountId' | 'toAddress' | 'assetId' | 'amount' | 'memo'
      >
    > = {},
  ) {
    return {
      jsonrpc: '2.0' as const,
      id: 1,
      method: ClientRequestMethod.ConfirmSend,
      params: {
        fromAccountId: accountId,
        assetId,
        toAddress: destinationAddress,
        amount: '1',
        ...overrides,
      },
    };
  }

  it('returns invalid when value has more decimal places than the asset supports', async () => {
    const sep41AssetId = USDC_SEP41;
    const {
      handler,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
    } = setup();
    const assetMetadata = generateMockStellarAssetMetadata()[
      sep41AssetId
    ] as StellarAssetMetadata;
    vi.spyOn(AssetMetadataService.prototype, 'resolve').mockResolvedValue(
      assetMetadata,
    );

    expect(
      await handler.handle(
        baseRequest({ assetId: sep41AssetId, amount: '1.12345678' }),
      ),
    ).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    });
    expect(createDraftSendTransactionForConfirm).not.toHaveBeenCalled();
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('returns valid when send validation succeeds', async () => {
    const {
      handler,
      account,
      onChainAccount,
      wallet,
      assetMetadata,
      transaction,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
      renderConfirmationDialog,
      signTransactionSpy,
      sendTransaction,
      savePendingKeyringTransaction,
      scheduleBackgroundEvent,
    } = setup();

    // Capture XDR before signing mutates the transaction.
    const unsignedScanXdr = transaction.getRaw().toXdr();

    const result = await handler.handle(baseRequest());

    expect(result).toStrictEqual({
      valid: true,
      errors: [],
      transactionId,
    });
    expect(createDraftSendTransactionForConfirm).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId,
      amount: new BigNumber('10000000'),
      destination: destinationAddress,
    });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId,
      amount: new BigNumber('10000000'),
      destination: destinationAddress,
    });
    expect(renderConfirmationDialog).toHaveBeenCalledWith({
      scope,
      interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
      fee: transaction.totalFee.toString(),
      origin: DEFAULT_METAMASK_ORIGIN,
      renderContext: {
        account,
        toAddress: destinationAddress,
        supportsMemo: true,
      },
      renderOptions: {
        loadPrice: true,
        securityScanning: true,
        localSimulation: true,
      },
      securityScanRequest: {
        accountAddress: account.address,
        transaction: unsignedScanXdr,
      },
      initialScan: {
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              value: '1',
              price: null,
              symbol: assetMetadata.symbol,
              name: assetMetadata.name,
              logo: assetMetadata.iconUrl,
            },
          ],
        },
        validation: null,
        error: null,
        validationError: null,
      },
      transactionValidationRequest: {
        accountId: account.id,
        transaction: unsignedScanXdr,
        request: expect.objectContaining({
          method: ClientRequestMethod.ConfirmSend,
        }),
      },
      tokenPrices: {
        [assetId]: null,
      },
    });
    expect(signTransactionSpy).toHaveBeenCalledWith(transaction);
    expect(sendTransaction).toHaveBeenCalledWith({
      wallet,
      onChainAccount,
      scope,
      transaction,
      pollTransaction: false,
    });
    expect(savePendingKeyringTransaction).toHaveBeenCalledWith({
      type: KeyringTransactionType.Send,
      request: {
        txId: transactionId,
        account,
        scope,
        toAddress: destinationAddress,
        asset: {
          type: assetId,
          unit: 'USDC',
          amount: '1',
          fungible: true,
        },
      },
    });
    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      txId: transactionId,
      scope,
      accountIdsOrAddresses: [account.id, destinationAddress],
      transactionType: TransactionType.Send,
    });
  });

  it('schedules tracking with the base account of a muxed destination', async () => {
    const { handler, account, scheduleBackgroundEvent } = setup();
    const muxedDestination = new MuxedAccount(
      new Account(destinationAddress, '0'),
      '42',
    ).accountId();

    await handler.handle(baseRequest({ toAddress: muxedDestination }));

    expect(scheduleBackgroundEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        accountIdsOrAddresses: [account.id, destinationAddress],
      }),
    );
  });

  it('throws UserRejectedRequestError when confirmation is rejected', async () => {
    const {
      handler,
      renderConfirmationDialog,
      signTransactionSpy,
      sendTransaction,
      savePendingKeyringTransaction,
      scheduleBackgroundEvent,
    } = setup();
    renderConfirmationDialog.mockResolvedValue(false);

    await expect(handler.handle(baseRequest())).rejects.toThrow(
      UserRejectedRequestError,
    );

    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).not.toHaveBeenCalled();
  });

  it('rebuilds the transaction after confirmation before signing', async () => {
    const {
      handler,
      onChainAccount,
      wallet,
      createValidatedSendTransaction,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    const refreshedTransaction = buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: destinationAddress,
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: '2',
        },
      },
    );
    createValidatedSendTransaction.mockResolvedValueOnce(refreshedTransaction);

    await handler.handle(baseRequest());

    expect(createValidatedSendTransaction).toHaveBeenCalledTimes(1);
    expect(signTransactionSpy).toHaveBeenCalledWith(refreshedTransaction);
    expect(sendTransaction).toHaveBeenCalledWith({
      wallet,
      onChainAccount,
      scope,
      transaction: refreshedTransaction,
      pollTransaction: false,
    });
  });

  it('throws when refreshed transaction fee exceeds the 20% buffer', async () => {
    const {
      handler,
      wallet,
      createValidatedSendTransaction,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    // Default confirmed fee is 200 stroops; just over the buffer limit.
    const confirmedFee = '200';
    const exceedsBufferTransaction = buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: destinationAddress,
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: '2',
        },
        baseFeePerOperation: new BigNumber(confirmedFee)
          .multipliedBy(CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO)
          .plus(1)
          .toFixed(0),
      },
    );
    createValidatedSendTransaction.mockResolvedValueOnce(
      exceedsBufferTransaction,
    );

    await expect(handler.handle(baseRequest())).rejects.toThrow(
      TransactionValidationException,
    );
    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('allows a refreshed fee within the 20% buffer of the confirmed fee', async () => {
    const {
      handler,
      wallet,
      createValidatedSendTransaction,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    const withinBufferTransaction = buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: destinationAddress,
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: '2',
        },
        // Default confirmed fee is 200 stroops; exactly at the buffer limit.
        baseFeePerOperation: new BigNumber('200')
          .multipliedBy(CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO)
          .toFixed(0),
      },
    );
    createValidatedSendTransaction.mockResolvedValueOnce(
      withinBufferTransaction,
    );

    expect(await handler.handle(baseRequest())).toStrictEqual({
      valid: true,
      errors: [],
      transactionId,
    });
    expect(signTransactionSpy).toHaveBeenCalledWith(withinBufferTransaction);
    expect(sendTransaction).toHaveBeenCalled();
  });

  describe('pre-submit validation errors', () => {
    it.each([
      {
        error: new InsufficientBalanceException('0', '1'),
        message: 'confirmation.txnError.insufficientBalance',
      },
      {
        error: new InsufficientBalanceToCoverFeeException('0', '1'),
        message: 'confirmation.txnError.insufficientBalanceToCoverFee',
      },
      {
        error: new InvalidAmountForCreateAccountException('0.5'),
        message: 'confirmation.txnError.invalidCreateAccountAmount',
      },
      {
        error: new InvalidAssetForCreateAccountException(assetId),
        message: 'confirmation.txnError.invalidCreateAccountAsset',
      },
      {
        error: new TrustlineNotAuthorizedException(assetId, destinationAddress),
        message: 'confirmation.txnError.trustlineNotAuthorized',
      },
      {
        error: new TrustlineNotFoundException(assetId, destinationAddress),
        message: 'confirmation.txnError.trustlineNotFound',
      },
      {
        error: new TrustlineExceedLimitException(assetId),
        message: 'confirmation.txnError.trustlineExceedLimit',
      },
      {
        error: new TransactionExpireException(0),
        message: 'confirmation.txnError.expired',
      },
      {
        error: new TransactionValidationException('x'),
        message: 'confirmation.txnError.generic',
      },
    ])(
      'shows the send confirmation with $message then throws UserRejectedRequestError',
      async ({ error, message }) => {
        const {
          handler,
          account,
          assetMetadata,
          createDraftSendTransactionForConfirm,
          renderConfirmationDialog,
          signTransactionSpy,
          sendTransaction,
        } = setup();
        createDraftSendTransactionForConfirm.mockRejectedValueOnce(error);

        await expect(handler.handle(baseRequest())).rejects.toThrow(
          UserRejectedRequestError,
        );
        expect(renderConfirmationDialog).toHaveBeenCalledWith({
          scope,
          interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
          fee: '',
          origin: DEFAULT_METAMASK_ORIGIN,
          renderContext: {
            account,
            toAddress: destinationAddress,
            supportsMemo: true,
            transactionsFetchStatus: FetchStatus.Error,
            errorMessage: message,
          },
          renderOptions: {
            loadPrice: false,
            securityScanning: false,
            localSimulation: false,
          },
          initialScan: {
            status: 'ERROR',
            estimatedChanges: {
              assets: [
                {
                  type: AssetChangeDirection.Out,
                  value: '1',
                  price: null,
                  symbol: assetMetadata.symbol,
                  name: assetMetadata.name,
                  logo: assetMetadata.iconUrl,
                },
              ],
            },
            validation: null,
            error: null,
            validationError: null,
          },
          tokenPrices: {
            [assetId]: null,
          },
        });
        expect(signTransactionSpy).not.toHaveBeenCalled();
        expect(sendTransaction).not.toHaveBeenCalled();
      },
    );

    it('opens a send confirmation when the destination requires a memo', async () => {
      const {
        handler,
        account,
        transaction,
        createDraftSendTransactionForConfirm,
        createValidatedSendTransaction,
        renderConfirmationDialog,
        signTransactionSpy,
        sendTransaction,
      } = setup();
      createDraftSendTransactionForConfirm.mockResolvedValueOnce({
        transaction,
        requiresMemoRecovery: true,
      });
      createValidatedSendTransaction.mockResolvedValueOnce(transaction);
      renderConfirmationDialog.mockResolvedValueOnce({
        confirmed: true,
        memo: 'exchange-ref',
      });

      expect(await handler.handle(baseRequest())).toStrictEqual({
        valid: true,
        errors: [],
        transactionId,
      });
      expect(createDraftSendTransactionForConfirm).toHaveBeenCalledTimes(1);
      expect(createValidatedSendTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          memo: 'exchange-ref',
        }),
      );
      expect(renderConfirmationDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          renderContext: expect.objectContaining({
            account,
            toAddress: destinationAddress,
            transactionsFetchStatus: FetchStatus.Error,
            scanFetchStatus: FetchStatus.Error,
            errorMessage: 'confirmation.txnError.requiresMemo',
          }),
          renderOptions: {
            loadPrice: true,
            securityScanning: true,
            localSimulation: true,
          },
        }),
      );
      expect(signTransactionSpy).toHaveBeenCalled();
      expect(sendTransaction).toHaveBeenCalled();
    });

    it('throws when RequiresMemo recovery confirms without a memo', async () => {
      const {
        handler,
        transaction,
        createDraftSendTransactionForConfirm,
        createValidatedSendTransaction,
        renderConfirmationDialog,
        signTransactionSpy,
        sendTransaction,
      } = setup();
      createDraftSendTransactionForConfirm.mockResolvedValueOnce({
        transaction,
        requiresMemoRecovery: true,
      });
      createValidatedSendTransaction.mockRejectedValueOnce(
        new RequiresMemoException(destinationAddress),
      );
      renderConfirmationDialog.mockResolvedValueOnce({ confirmed: true });

      await expect(handler.handle(baseRequest())).rejects.toThrow(
        RequiresMemoException,
      );
      expect(createValidatedSendTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          destination: destinationAddress,
        }),
      );
      expect(signTransactionSpy).not.toHaveBeenCalled();
      expect(sendTransaction).not.toHaveBeenCalled();
    });

    it('shows the error confirmation when the confirmation draft build fails', async () => {
      const {
        handler,
        createDraftSendTransactionForConfirm,
        renderConfirmationDialog,
        signTransactionSpy,
        sendTransaction,
      } = setup();
      createDraftSendTransactionForConfirm.mockRejectedValueOnce(
        new InsufficientBalanceException('0', '1'),
      );
      renderConfirmationDialog.mockResolvedValue(false);

      await expect(handler.handle(baseRequest())).rejects.toThrow(
        UserRejectedRequestError,
      );
      expect(createDraftSendTransactionForConfirm).toHaveBeenCalledTimes(1);
      expect(renderConfirmationDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          renderContext: expect.objectContaining({
            errorMessage: 'confirmation.txnError.insufficientBalance',
          }),
          renderOptions: {
            loadPrice: false,
            securityScanning: false,
            localSimulation: false,
          },
        }),
      );
      expect(signTransactionSpy).not.toHaveBeenCalled();
      expect(sendTransaction).not.toHaveBeenCalled();
    });

    it('throws UserRejectedRequestError after the user dismisses the validation confirmation', async () => {
      const {
        handler,
        createDraftSendTransactionForConfirm,
        renderConfirmationDialog,
      } = setup();
      createDraftSendTransactionForConfirm.mockRejectedValueOnce(
        new InsufficientBalanceException('0', '1'),
      );
      renderConfirmationDialog.mockResolvedValue(false);

      await expect(handler.handle(baseRequest())).rejects.toThrow(
        UserRejectedRequestError,
      );
    });
  });

  it('passes dialog memo into the post-confirm rebuild without mutating request params', async () => {
    const {
      handler,
      onChainAccount,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
      renderConfirmationDialog,
    } = setup();
    renderConfirmationDialog.mockResolvedValueOnce({
      confirmed: true,
      memo: '  deposit-ref  ',
    });

    await handler.handle(baseRequest());

    expect(createDraftSendTransactionForConfirm).toHaveBeenCalledWith({
      onChainAccount,
      scope,
      assetId,
      amount: new BigNumber('10000000'),
      destination: destinationAddress,
    });
    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        memo: 'deposit-ref',
      }),
    );
  });

  it.each([{ memo: 'deposit-ref' }, { memo: '123456789' }])(
    'forwards client memo %j into the draft and post-confirm rebuild',
    async ({ memo }) => {
      const {
        handler,
        onChainAccount,
        createDraftSendTransactionForConfirm,
        createValidatedSendTransaction,
      } = setup();

      await handler.handle(baseRequest({ memo }));

      expect(createDraftSendTransactionForConfirm).toHaveBeenCalledWith(
        expect.objectContaining({ onChainAccount, memo }),
      );
      expect(createValidatedSendTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ memo }),
      );
    },
  );

  it('prefers the client memo over the dialog memo', async () => {
    const {
      handler,
      createValidatedSendTransaction,
      renderConfirmationDialog,
    } = setup();
    renderConfirmationDialog.mockResolvedValueOnce({
      confirmed: true,
      memo: 'dialog-ref',
    });

    await handler.handle(baseRequest({ memo: 'provider-ref' }));

    expect(createValidatedSendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ memo: 'provider-ref' }),
    );
  });

  it('seeds the client memo into the confirmation as read-only', async () => {
    const { handler, renderConfirmationDialog } = setup();

    await handler.handle(baseRequest({ memo: '  provider-ref  ' }));

    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        renderContext: expect.objectContaining({
          memo: 'provider-ref',
          memoEditable: false,
        }),
      }),
    );
  });

  it('rejects a client memo that does not satisfy a memo-required destination', async () => {
    const {
      handler,
      transaction,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
      renderConfirmationDialog,
    } = setup();
    createDraftSendTransactionForConfirm.mockResolvedValueOnce({
      transaction,
      requiresMemoRecovery: true,
    });

    await expect(handler.handle(baseRequest({ memo: '   ' }))).rejects.toThrow(
      RequiresMemoException,
    );

    expect(renderConfirmationDialog).not.toHaveBeenCalled();
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('throws without a second confirmation when refresh fails after approval', async () => {
    const {
      handler,
      createValidatedSendTransaction,
      renderConfirmationDialog,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    createValidatedSendTransaction.mockRejectedValueOnce(
      new InsufficientBalanceException('0', '1'),
    );

    await expect(handler.handle(baseRequest())).rejects.toThrow(
      InsufficientBalanceException,
    );
    expect(renderConfirmationDialog).toHaveBeenCalledTimes(1);
    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
      }),
    );
    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('shows the account activation prompt when the sender account is not activated', async () => {
    const {
      handler,
      resolveOnChainAccountSpy,
      renderConfirmationDialog,
      wallet,
    } = setup();
    resolveOnChainAccountSpy.mockRejectedValueOnce(
      new AccountNotActivatedException(wallet.address, scope),
    );

    await expect(handler.handle(baseRequest())).rejects.toThrow(
      AccountNotActivatedException,
    );
    expect(AccountActivationPrompt.render).toHaveBeenCalledWith(wallet.address);
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  it('continues successfully when saving pending transaction fails', async () => {
    const {
      handler,
      transactionRepositorySaveManySpy,
      sendTransaction,
      scheduleBackgroundEvent,
    } = setup();
    transactionRepositorySaveManySpy.mockRejectedValueOnce(
      new Error('failed save'),
    );

    const result = await handler.handle(baseRequest());

    expect(result).toStrictEqual({
      valid: true,
      errors: [],
      transactionId,
    });
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(scheduleBackgroundEvent).toHaveBeenCalled();
  });

  it('throws InvalidParamsError when amount fails struct validation', async () => {
    const {
      handler,
      createDraftSendTransactionForConfirm,
      createValidatedSendTransaction,
    } = setup();

    await expect(
      handler.handle(baseRequest({ amount: '1.00000001' })),
    ).rejects.toThrow(InvalidParamsError);

    expect(createDraftSendTransactionForConfirm).not.toHaveBeenCalled();
    expect(createValidatedSendTransaction).not.toHaveBeenCalled();
  });

  it('throws InvalidParamsError when the request fails struct validation', async () => {
    const { handler } = setup();
    const badRequest = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: ClientRequestMethod.OnAmountInput,
      params: {
        accountId,
        assetId,
        amount: '',
      },
    };

    await expect(handler.handle(badRequest)).rejects.toThrow(
      InvalidParamsError,
    );
  });

  describe('tracks transaction events', () => {
    it('tracks transaction added', async () => {
      const { handler, account, trackTransactionAddedSpy } = setup();
      await handler.handle(baseRequest());
      expect(trackTransactionAddedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.Send,
      });
    });

    it('tracks transaction rejected', async () => {
      const {
        handler,
        account,
        trackTransactionRejectedSpy,
        renderConfirmationDialog,
      } = setup();
      renderConfirmationDialog.mockResolvedValue(false);

      await expect(handler.handle(baseRequest())).rejects.toThrow(
        UserRejectedRequestError,
      );

      expect(trackTransactionRejectedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.Send,
      });
    });

    it('tracks transaction approved', async () => {
      const { handler, account, trackTransactionApprovedSpy } = setup();
      await handler.handle(baseRequest());
      expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.Send,
      });
    });

    it('tracks transaction submitted after broadcast', async () => {
      const {
        handler,
        account,
        trackTransactionSubmittedSpy,
        sendTransaction,
      } = setup();
      await handler.handle(baseRequest());

      expect(trackTransactionSubmittedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.Send,
      });

      const submittedOrder =
        trackTransactionSubmittedSpy.mock.invocationCallOrder[0];
      const sendOrder = sendTransaction.mock.invocationCallOrder[0];
      expect(sendOrder).toBeLessThan(submittedOrder as number);
    });

    describe('security verdict', () => {
      const expectedProperties = {
        origin: DEFAULT_METAMASK_ORIGIN,
        chainIdCaip: scope,
        transactionType: TransactionType.Send,
      };

      it('reports the verdict the user saw on approved and submitted, and carries it to finalized', async () => {
        const {
          handler,
          account,
          renderConfirmationDialog,
          trackTransactionAddedSpy,
          trackTransactionApprovedSpy,
          trackTransactionSubmittedSpy,
          scheduleBackgroundEvent,
        } = setup();
        renderConfirmationDialog.mockResolvedValue({
          confirmed: true,
          securityProperties: maliciousScanSecurityProperties,
        });

        await handler.handle(baseRequest());

        const properties = {
          ...expectedProperties,
          accountType: account.type,
        };
        expect(trackTransactionAddedSpy).toHaveBeenCalledWith(properties);
        expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
          ...properties,
          ...maliciousScanSecurityProperties,
        });
        expect(trackTransactionSubmittedSpy).toHaveBeenCalledWith({
          ...properties,
          ...maliciousScanSecurityProperties,
        });
        expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
          txId: transactionId,
          scope,
          accountIdsOrAddresses: [account.id, destinationAddress],
          transactionType: TransactionType.Send,
          securityProperties: maliciousScanSecurityProperties,
        });
      });

      it('reports the verdict the user saw on rejected', async () => {
        const {
          handler,
          account,
          renderConfirmationDialog,
          trackTransactionRejectedSpy,
        } = setup();
        renderConfirmationDialog.mockResolvedValue({
          confirmed: false,
          securityProperties: maliciousScanSecurityProperties,
        });

        await expect(handler.handle(baseRequest())).rejects.toThrow(
          UserRejectedRequestError,
        );

        expect(trackTransactionRejectedSpy).toHaveBeenCalledWith({
          ...expectedProperties,
          accountType: account.type,
          ...maliciousScanSecurityProperties,
        });
      });

      it('reports Loading when the dialog resolved before the scan completed', async () => {
        const {
          handler,
          renderConfirmationDialog,
          trackTransactionApprovedSpy,
        } = setup();
        renderConfirmationDialog.mockResolvedValue({
          confirmed: true,
          securityProperties: {
            securityAlertResponse: 'Loading',
            securityAlertReason: 'validation_in_progress',
          },
        });

        await handler.handle(baseRequest());

        expect(trackTransactionApprovedSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            securityAlertResponse: 'Loading',
            securityAlertReason: 'validation_in_progress',
          }),
        );
      });

      it('reports no verdict when the dialog resolved without one', async () => {
        const {
          handler,
          account,
          renderConfirmationDialog,
          trackTransactionApprovedSpy,
          scheduleBackgroundEvent,
        } = setup();
        renderConfirmationDialog.mockResolvedValue({ confirmed: true });

        await handler.handle(baseRequest());

        expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
          ...expectedProperties,
          accountType: account.type,
        });
        expect(scheduleBackgroundEvent).toHaveBeenCalledWith(
          expect.not.objectContaining({
            securityProperties: expect.anything(),
          }),
        );
      });
    });
  });
});
