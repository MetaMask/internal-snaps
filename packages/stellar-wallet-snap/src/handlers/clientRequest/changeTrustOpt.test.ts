import { TransactionType } from '@metamask/keyring-api';
import { emitSnapKeyringEvent } from '@metamask/keyring-snap-sdk';
import * as KeyringSnapSdk from '@metamask/keyring-snap-sdk';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { Networks } from '@stellar/stellar-sdk';
import { BigNumber } from 'bignumber.js';

import { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import { CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO } from '../../constants';
import { AccountService } from '../../services/account';
import { generateStellarKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import type { StellarAssetMetadata } from '../../services/asset-metadata';
import { AssetMetadataService } from '../../services/asset-metadata';
import {
  createMockAssetMetadataService,
  generateMockStellarAssetMetadata,
  USDC_CLASSIC,
} from '../../services/asset-metadata/__mocks__/assets.fixtures';
import {
  AccountNotActivatedException,
  NetworkService,
} from '../../services/network';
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
import {
  buildMockClassicTransaction,
  createMockTransactionService,
} from '../../services/transaction/__mocks__/transaction.fixtures';
import {
  RemoveTrustlineWithNonZeroBalanceException,
  TransactionValidationException,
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
import { render as renderAccountActivationPrompt } from '../../ui/confirmation/views/AccountActivationPrompt/render';
import * as AccountActivationPrompt from '../../ui/confirmation/views/AccountActivationPrompt/render';
import { logger } from '../../utils/logger';
import { AccountResolver } from '../accountResolver';
import { TrackTransactionHandler } from '../cronjob/trackTransaction';
import { ClientRequestMethod, ChangeTrustOptAction } from './api';
import type { ChangeTrustOptJsonRpcRequest } from './api';
import { ChangeTrustOptHandler } from './changeTrustOpt';

describe('ChangeTrustOptHandler', () => {
  beforeEach(() => {
    vi.spyOn(AccountActivationPrompt, 'render').mockResolvedValue(
      undefined as never,
    );
    vi.spyOn(KeyringSnapSdk, 'emitSnapKeyringEvent').mockResolvedValue(
      undefined,
    );
    vi.mocked(emitSnapKeyringEvent).mockReset();
    vi.mocked(emitSnapKeyringEvent).mockResolvedValue(undefined);
    vi.spyOn(
      TrackTransactionHandler,
      'scheduleBackgroundEvent',
    ).mockResolvedValue(undefined);
  });

  const accountId = '11111111-1111-4111-8111-111111111111';
  const scope = KnownCaip2ChainId.Mainnet;
  const assetId = USDC_CLASSIC;
  const transactionHash =
    '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1';
  const trustlineAsset = {
    assetType: 'credit_alphanum4',
    assetCode: 'USDC',
    assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    balance: 0,
  };

  const addRequest: ChangeTrustOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      accountId,
      scope,
      assetId,
      action: ChangeTrustOptAction.Add,
      limit: '1.5',
    },
  };
  const deleteRequest: ChangeTrustOptJsonRpcRequest = {
    jsonrpc: '2.0',
    id: 2,
    method: ClientRequestMethod.ChangeTrustOpt,
    params: {
      accountId,
      scope,
      assetId,
      action: ChangeTrustOptAction.Delete,
    },
  };

  function setup({ withTrustline = false }: { withTrustline?: boolean } = {}) {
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
      assets: withTrustline ? [trustlineAsset] : [],
    });
    const onChainAccount = new OnChainAccount(
      mockRawAccount,
      scope,
      horizonSource(mockRawAccount, scope),
    );

    const { accountService, onChainAccountService, walletService } =
      mockOnChainAccountService();
    const accountResolver = new AccountResolver({
      accountService,
      onChainAccountService,
      walletService,
    });
    const resolveAccountSpy = vi
      .spyOn(AccountService.prototype, 'resolveAccount')
      .mockResolvedValue({ account });
    const resolveOnChainAccountSpy = vi
      .spyOn(OnChainAccountService.prototype, 'resolveOnChainAccount')
      .mockResolvedValue(onChainAccount);
    const resolveWalletSpy = vi
      .spyOn(WalletService.prototype, 'resolveWallet')
      .mockResolvedValue(wallet);

    const signTransactionSpy = vi.spyOn(wallet, 'signTransaction');

    const {
      transactionService,
      transactionRepositorySaveSpy,
      transactionRepositorySaveManySpy,
    } = createMockTransactionService();
    const getBaseFeeSpy = vi
      .spyOn(NetworkService.prototype, 'getBaseFee')
      .mockResolvedValue(new BigNumber(100));
    const networkSendSpy = vi
      .spyOn(NetworkService.prototype, 'send')
      .mockResolvedValue(transactionHash);
    const createValidatedChangeTrustTransaction = vi.spyOn(
      TransactionService.prototype,
      'createValidatedChangeTrustTransaction',
    );
    const sendTransaction = vi.spyOn(
      TransactionService.prototype,
      'sendTransaction',
    );
    const savePendingKeyringTransaction = vi.spyOn(
      TransactionService.prototype,
      'savePendingKeyringTransactionSafe',
    );

    const { service: assetMetadataService } = createMockAssetMetadataService();
    const assetMetadata = generateMockStellarAssetMetadata()[assetId] as {
      symbol: string;
      assetId: string;
    } as StellarAssetMetadata;
    const resolve = vi
      .spyOn(AssetMetadataService.prototype, 'resolve')
      .mockResolvedValue(assetMetadata);

    const renderConfirmationDialog = vi
      .spyOn(ConfirmationUXController.prototype, 'renderConfirmationDialog')
      .mockResolvedValue(true);
    const confirmationUIController = new ConfirmationUXController();

    const trackTransactionAddedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionRejectedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionApprovedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionSubmittedSpy = vi.fn().mockResolvedValue(undefined);

    const handler = new ChangeTrustOptHandler({
      logger,
      accountResolver,
      transactionService,
      assetMetadataService,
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
      resolveAccountSpy,
      resolveOnChainAccountSpy,
      resolveWalletSpy,
      getBaseFeeSpy,
      networkSendSpy,
      createValidatedChangeTrustTransaction,
      sendTransaction,
      savePendingKeyringTransaction,
      transactionRepositorySaveSpy,
      transactionRepositorySaveManySpy,
      resolve,
      renderConfirmationDialog,
      signTransactionSpy,
      trackTransactionAddedSpy,
      trackTransactionRejectedSpy,
      trackTransactionApprovedSpy,
      trackTransactionSubmittedSpy,
    };
  }

  it('handles changeTrust opt-in and saves pending keyring transaction', async () => {
    const {
      handler,
      account,
      onChainAccount,
      wallet,
      assetMetadata,
      createValidatedChangeTrustTransaction,
      sendTransaction,
      savePendingKeyringTransaction,
      resolve,
      renderConfirmationDialog,
      signTransactionSpy,
    } = setup();

    const result = await handler.handle(addRequest);

    expect(result).toStrictEqual({
      status: true,
      transactionId: transactionHash,
    });

    expect(resolve).toHaveBeenCalledWith(assetId);
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith({
      onChainAccount,
      assetId,
      scope,
      limit: '1.5',
    });
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledTimes(2);
    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        scope,
        interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptIn,
        fee: '100',
        renderContext: {
          account,
          assetMetadata,
          paidBySponsor: false,
        },
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: expect.any(String),
        },
        transactionValidationRequest: {
          accountId: account.id,
          transaction: expect.any(String),
          request: expect.objectContaining({
            method: ClientRequestMethod.ChangeTrustOpt,
          }),
        },
      }),
    );
    const signedTransaction = signTransactionSpy.mock.calls[0]?.[0];
    expect(signedTransaction).toBeDefined();
    expect(sendTransaction).toHaveBeenCalledWith({
      wallet,
      onChainAccount,
      scope,
      transaction: signedTransaction,
    });
    expect(savePendingKeyringTransaction).toHaveBeenCalledWith({
      type: KeyringTransactionType.ChangeTrustOptIn,
      request: {
        txId: transactionHash,
        account,
        scope,
        asset: {
          type: assetId,
          unit: 'USDC',
          amount: '0',
          fungible: true,
        },
      },
    });
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).toHaveBeenCalledWith({
      txId: '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1',
      scope,
      accountIdsOrAddresses: [account.id],
      transactionType: TransactionType.TokenApprove,
    });
  });

  it('returns status false and shows account activation prompt when account is not funded', async () => {
    const {
      handler,
      wallet,
      resolveOnChainAccountSpy,
      createValidatedChangeTrustTransaction,
      renderConfirmationDialog,
    } = setup();
    resolveOnChainAccountSpy.mockRejectedValueOnce(
      new AccountNotActivatedException(wallet.address, scope),
    );

    const result = await handler.handle(addRequest);

    expect(result).toStrictEqual({ status: false });
    expect(renderAccountActivationPrompt).toHaveBeenCalledWith(wallet.address);
    expect(createValidatedChangeTrustTransaction).not.toHaveBeenCalled();
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  describe('activating an unactivated account with sponsored trustlines', () => {
    type MutableSponsorship = {
      trustlinesEnabled: boolean;
      sponsorAccountId: string;
    };
    const sponsorship = AppConfig.sponsorship as MutableSponsorship;
    const originalSponsorship = { ...sponsorship };

    afterEach(() => {
      Object.assign(sponsorship, originalSponsorship);
    });

    it('opens the trustline in the sponsored activation transaction instead of prompting', async () => {
      const sponsorId = getTestWallet().address;
      sponsorship.trustlinesEnabled = true;
      sponsorship.sponsorAccountId = sponsorId;
      const {
        handler,
        wallet,
        resolveOnChainAccountSpy,
        createValidatedChangeTrustTransaction,
        renderConfirmationDialog,
        sendTransaction,
        savePendingKeyringTransaction,
        signTransactionSpy,
      } = setup();
      // The account stays unactivated for the whole request, including the refresh after confirmation.
      resolveOnChainAccountSpy.mockRejectedValue(
        new AccountNotActivatedException(wallet.address, scope),
      );
      const sponsorRaw = createMockAccountWithBalances(sponsorId, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 100,
      });
      vi.spyOn(NetworkService.prototype, 'getAccount').mockResolvedValue(
        new OnChainAccount(sponsorRaw, scope, horizonSource(sponsorRaw, scope)),
      );
      const createActivating = vi.spyOn(
        TransactionService.prototype,
        'createValidatedActivatingChangeTrustTransaction',
      );
      sendTransaction.mockResolvedValueOnce(transactionHash);

      const result = await handler.handle(addRequest);

      expect(result).toStrictEqual({
        status: true,
        transactionId: transactionHash,
      });
      expect(renderAccountActivationPrompt).not.toHaveBeenCalled();
      expect(createValidatedChangeTrustTransaction).not.toHaveBeenCalled();
      expect(createActivating).toHaveBeenCalledWith({
        scope,
        newAccountId: wallet.address,
        assetId,
        limit: '1.5',
      });
      expect(renderConfirmationDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptIn,
          renderContext: expect.objectContaining({ paidBySponsor: true }),
        }),
      );
      expect(signTransactionSpy).toHaveBeenCalledTimes(1);
      expect(sendTransaction).toHaveBeenCalledWith({
        wallet,
        onChainAccount: undefined,
        scope,
        transaction: signTransactionSpy.mock.calls[0]?.[0],
      });
      expect(savePendingKeyringTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          type: KeyringTransactionType.ChangeTrustOptIn,
        }),
      );
    });

    it('still prompts for activation when sponsored trustlines are disabled', async () => {
      sponsorship.trustlinesEnabled = false;
      const { handler, wallet, resolveOnChainAccountSpy } = setup();
      resolveOnChainAccountSpy.mockRejectedValue(
        new AccountNotActivatedException(wallet.address, scope),
      );

      const result = await handler.handle(addRequest);

      expect(result).toStrictEqual({ status: false });
      expect(renderAccountActivationPrompt).toHaveBeenCalledWith(
        wallet.address,
      );
    });
  });

  it('returns success early for opt-in when trustline already exists', async () => {
    const {
      handler,
      createValidatedChangeTrustTransaction,
      resolve,
      renderConfirmationDialog,
      sendTransaction,
      savePendingKeyringTransaction,
      signTransactionSpy,
    } = setup({ withTrustline: true });

    const result = await handler.handle(addRequest);

    expect(result).toStrictEqual({ status: true });
    expect(resolve).toHaveBeenCalledWith(assetId);
    expect(createValidatedChangeTrustTransaction).not.toHaveBeenCalled();
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).not.toHaveBeenCalled();
  });

  it('returns success without submitting when the trustline appears between confirmation and submission', async () => {
    const {
      handler,
      wallet,
      resolveOnChainAccountSpy,
      onChainAccount,
      createValidatedChangeTrustTransaction,
      renderConfirmationDialog,
      sendTransaction,
      savePendingKeyringTransaction,
      signTransactionSpy,
    } = setup();

    const rawAccountWithTrustline = createMockAccountWithBalances(
      wallet.address,
      '1',
      {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 10,
        assets: [trustlineAsset],
      },
    );
    const onChainAccountWithTrustline = new OnChainAccount(
      rawAccountWithTrustline,
      scope,
      horizonSource(rawAccountWithTrustline, scope),
    );

    // Preflight resolves an account without the trustline so the dialog is shown,
    // but the post-confirmation refresh re-resolves an account that now has the
    // trustline, making the opt-in redundant.
    resolveOnChainAccountSpy
      .mockReset()
      .mockResolvedValueOnce(onChainAccount)
      .mockResolvedValue(onChainAccountWithTrustline);

    const result = await handler.handle(addRequest);

    expect(result).toStrictEqual({ status: true });
    expect(renderConfirmationDialog).toHaveBeenCalledTimes(1);
    // Only the pre-dialog build runs; the refresh bails out before rebuilding.
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledTimes(1);
    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).not.toHaveBeenCalled();
  });

  it('shows the opt-out confirmation then throws UserRejectedRequestError when the trustline does not exist', async () => {
    const {
      handler,
      account,
      assetMetadata,
      resolve,
      createValidatedChangeTrustTransaction,
      renderConfirmationDialog,
      sendTransaction,
      savePendingKeyringTransaction,
    } = setup();

    await expect(handler.handle(deleteRequest)).rejects.toThrow(
      UserRejectedRequestError,
    );

    expect(resolve).toHaveBeenCalledWith(assetId);
    expect(renderConfirmationDialog).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      scope,
      interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptOut,
      fee: '',
      renderContext: {
        account,
        assetMetadata,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: 'confirmation.txnError.trustlineNotFoundOnAccount',
      },
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
    });
    expect(createValidatedChangeTrustTransaction).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
  });

  it('shows the opt-out confirmation then throws UserRejectedRequestError when the trustline balance is non-zero', async () => {
    const {
      handler,
      account,
      assetMetadata,
      createValidatedChangeTrustTransaction,
      renderConfirmationDialog,
      sendTransaction,
    } = setup({ withTrustline: true });
    createValidatedChangeTrustTransaction.mockRejectedValueOnce(
      new RemoveTrustlineWithNonZeroBalanceException('balance'),
    );

    await expect(handler.handle(deleteRequest)).rejects.toThrow(
      UserRejectedRequestError,
    );

    expect(renderConfirmationDialog).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      scope,
      interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptOut,
      fee: '',
      renderContext: {
        account,
        assetMetadata,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: 'confirmation.txnError.trustlineNonZeroBalance',
      },
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
    });
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('shows the opt-in confirmation then throws UserRejectedRequestError when pre-submit validation fails', async () => {
    const {
      handler,
      account,
      assetMetadata,
      createValidatedChangeTrustTransaction,
      renderConfirmationDialog,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    createValidatedChangeTrustTransaction.mockRejectedValueOnce(
      new TransactionValidationException('x'),
    );

    await expect(handler.handle(addRequest)).rejects.toThrow(
      UserRejectedRequestError,
    );

    expect(renderConfirmationDialog).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      scope,
      interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptIn,
      fee: '',
      renderContext: {
        account,
        assetMetadata,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: 'confirmation.txnError.generic',
      },
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
    });
    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('handles changeTrust opt-out and enforces delete limit to 0', async () => {
    const {
      handler,
      account,
      onChainAccount,
      assetMetadata,
      createValidatedChangeTrustTransaction,
      sendTransaction,
      savePendingKeyringTransaction,
      renderConfirmationDialog,
      networkSendSpy,
    } = setup({ withTrustline: true });

    const result = await handler.handle(deleteRequest);

    expect(result).toStrictEqual({
      status: true,
      transactionId: transactionHash,
    });
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledWith({
      onChainAccount,
      assetId,
      scope,
      limit: '0',
    });
    expect(createValidatedChangeTrustTransaction).toHaveBeenCalledTimes(2);
    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        interfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptOut,
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: expect.any(String),
        },
        transactionValidationRequest: {
          accountId: account.id,
          transaction: expect.any(String),
          request: expect.objectContaining({
            method: ClientRequestMethod.ChangeTrustOpt,
          }),
        },
      }),
    );
    expect(sendTransaction).toHaveBeenCalled();
    expect(networkSendSpy).toHaveBeenCalledTimes(1);
    expect(savePendingKeyringTransaction).toHaveBeenCalledWith({
      type: KeyringTransactionType.ChangeTrustOptOut,
      request: {
        txId: transactionHash,
        account,
        scope,
        asset: {
          type: assetId,
          unit: assetMetadata.symbol,
          amount: '0',
          fungible: true,
        },
      },
    });
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).toHaveBeenCalledWith({
      txId: '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1',
      scope,
      accountIdsOrAddresses: [account.id],
      transactionType: TransactionType.TokenDisapprove,
    });
  });

  it('throws UserRejectedRequestError when confirmation is rejected', async () => {
    const {
      handler,
      renderConfirmationDialog,
      signTransactionSpy,
      sendTransaction,
      savePendingKeyringTransaction,
      networkSendSpy,
    } = setup();
    renderConfirmationDialog.mockResolvedValue(false);

    await expect(handler.handle(addRequest)).rejects.toThrow(
      UserRejectedRequestError,
    );

    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(networkSendSpy).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).not.toHaveBeenCalled();
  });

  it('throws when refreshed transaction fee exceeds the 20% buffer', async () => {
    const {
      handler,
      wallet,
      createValidatedChangeTrustTransaction,
      signTransactionSpy,
      sendTransaction,
      networkSendSpy,
      savePendingKeyringTransaction,
    } = setup();
    const confirmedFee = '100';
    const confirmedTransaction = buildMockClassicTransaction(
      [
        {
          type: 'changeTrust',
          params: {
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            limit: '1.5',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: '1',
        },
        baseFeePerOperation: confirmedFee,
      },
    );
    const exceedsBufferTransaction = buildMockClassicTransaction(
      [
        {
          type: 'changeTrust',
          params: {
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            limit: '1.5',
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
    createValidatedChangeTrustTransaction
      .mockResolvedValueOnce(confirmedTransaction)
      .mockResolvedValueOnce(exceedsBufferTransaction);

    await expect(handler.handle(addRequest)).rejects.toThrow(
      TransactionValidationException,
    );

    expect(signTransactionSpy).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(networkSendSpy).not.toHaveBeenCalled();
    expect(savePendingKeyringTransaction).not.toHaveBeenCalled();
  });

  it('allows a refreshed fee within the 20% buffer of the confirmed fee', async () => {
    const {
      handler,
      wallet,
      createValidatedChangeTrustTransaction,
      signTransactionSpy,
      sendTransaction,
    } = setup();
    const confirmedFee = '100';
    const confirmedTransaction = buildMockClassicTransaction(
      [
        {
          type: 'changeTrust',
          params: {
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            limit: '1.5',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: wallet.address,
          sequence: '1',
        },
        baseFeePerOperation: confirmedFee,
      },
    );
    const withinBufferTransaction = buildMockClassicTransaction(
      [
        {
          type: 'changeTrust',
          params: {
            asset: {
              code: 'USDC',
              issuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            },
            limit: '1.5',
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
          .toFixed(0),
      },
    );
    createValidatedChangeTrustTransaction
      .mockResolvedValueOnce(confirmedTransaction)
      .mockResolvedValueOnce(withinBufferTransaction);

    expect(await handler.handle(addRequest)).toStrictEqual({
      status: true,
      transactionId: transactionHash,
    });
    expect(signTransactionSpy).toHaveBeenCalledWith(withinBufferTransaction);
    expect(sendTransaction).toHaveBeenCalled();
  });

  it('continues successfully when saving pending transaction fails', async () => {
    const { handler, transactionRepositorySaveManySpy, sendTransaction } =
      setup();
    transactionRepositorySaveManySpy.mockRejectedValueOnce(
      new Error('failed save'),
    );

    const result = await handler.handle(addRequest);

    expect(result).toStrictEqual({
      status: true,
      transactionId: transactionHash,
    });
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(TrackTransactionHandler.scheduleBackgroundEvent).toHaveBeenCalled();
  });

  describe('tracks transaction events', () => {
    it('tracks transaction added', async () => {
      const { handler, account, trackTransactionAddedSpy } = setup();
      await handler.handle(addRequest);
      expect(trackTransactionAddedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.TokenApprove,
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

      await expect(handler.handle(addRequest)).rejects.toThrow(
        UserRejectedRequestError,
      );

      expect(trackTransactionRejectedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.TokenApprove,
      });
    });

    it('tracks transaction approved', async () => {
      const { handler, account, trackTransactionApprovedSpy } = setup();
      await handler.handle(addRequest);
      expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.TokenApprove,
      });
    });

    it('tracks transaction submitted after broadcast', async () => {
      const {
        handler,
        account,
        trackTransactionSubmittedSpy,
        sendTransaction,
      } = setup();
      await handler.handle(addRequest);

      expect(trackTransactionSubmittedSpy).toHaveBeenCalledWith({
        accountType: account.type,
        chainIdCaip: scope,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionType: TransactionType.TokenApprove,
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
        transactionType: TransactionType.TokenApprove,
      };

      it('reports the verdict the user saw on approved and submitted, and carries it to finalized', async () => {
        const {
          handler,
          account,
          renderConfirmationDialog,
          trackTransactionAddedSpy,
          trackTransactionApprovedSpy,
          trackTransactionSubmittedSpy,
        } = setup();
        renderConfirmationDialog.mockResolvedValue({
          confirmed: true,
          securityProperties: maliciousScanSecurityProperties,
        });

        await handler.handle(addRequest);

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
        expect(
          TrackTransactionHandler.scheduleBackgroundEvent,
        ).toHaveBeenCalledWith({
          txId: transactionHash,
          scope,
          accountIdsOrAddresses: [account.id],
          transactionType: TransactionType.TokenApprove,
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

        await expect(handler.handle(addRequest)).rejects.toThrow(
          UserRejectedRequestError,
        );

        expect(trackTransactionRejectedSpy).toHaveBeenCalledWith({
          ...expectedProperties,
          accountType: account.type,
          ...maliciousScanSecurityProperties,
        });
      });

      it('reports the verdict for an opt-out confirmation', async () => {
        const {
          handler,
          account,
          renderConfirmationDialog,
          trackTransactionApprovedSpy,
        } = setup({ withTrustline: true });
        renderConfirmationDialog.mockResolvedValue({
          confirmed: true,
          securityProperties: maliciousScanSecurityProperties,
        });

        await handler.handle(deleteRequest);

        expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
          ...expectedProperties,
          accountType: account.type,
          transactionType: TransactionType.TokenDisapprove,
          ...maliciousScanSecurityProperties,
        });
      });
    });
  });
});
