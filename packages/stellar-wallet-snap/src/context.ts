import {
  createFetchPolicy,
  SecurityAlertsApiClient,
  State,
  AssetsProvider,
  RemoteFeatureFlagsProvider,
  InMemoryCache,
} from '@metamask/snap-networks-utils';
import type {
  AssetsProviderMessenger,
  RemoteFeatureFlagsProviderMessenger,
} from '@metamask/snap-networks-utils';
import { getMessenger } from '@metamask/snaps-sdk';
import { assert, object } from '@metamask/superstruct';

import type { CoreMessenger } from './api/core-messenger';
import { AppConfig } from './config';
import { KeyringHandler, CronjobHandler, UserInputHandler } from './handlers';
import { AccountResolver } from './handlers/accountResolver';
import type { IClientRequestHandler } from './handlers/clientRequest';
import {
  ChangeTrustOptHandler,
  ClientRequestHandler,
  ClientRequestMethod,
} from './handlers/clientRequest';
import { ComputeFeeHandler } from './handlers/clientRequest/computeFee';
import { ConfirmSendHandler } from './handlers/clientRequest/confirmSend';
import { GetMaxSendableAmountHandler } from './handlers/clientRequest/getMaxSendableAmount';
import { OnAddressInputHandler } from './handlers/clientRequest/onAddressInput';
import { OnAmountInputHandler } from './handlers/clientRequest/onAmountInput';
import { SignAndSendTransactionHandler } from './handlers/clientRequest/signAndSendTransaction';
import { SignProofOfOwnershipHandler } from './handlers/clientRequest/signProofOfOwnership';
import { SignProofOfOwnershipBatchHandler } from './handlers/clientRequest/signProofOfOwnershipBatch';
import type { ICronjobRequestHandler } from './handlers/cronjob/api';
import { BackgroundEventMethod } from './handlers/cronjob/api';
import {
  ConfirmationPriceRefresher,
  ConfirmationScanRefresher,
  ConfirmationTransactionRefresher,
  RefreshConfirmationContextHandler,
} from './handlers/cronjob/refreshConfirmationContext';
import { SyncAccountsHandler } from './handlers/cronjob/syncAccounts';
import { SyncAssetsHandler } from './handlers/cronjob/syncAssets';
import { TrackTransactionHandler } from './handlers/cronjob/trackTransaction';
import type { IKeyringRequestHandler } from './handlers/keyring';
import {
  MultichainMethod,
  PqSignMessageHandler,
  SignAuthEntryHandler,
  SignMessageHandler,
  SignTransactionHandler,
} from './handlers/keyring';
import { AccountService, AccountsRepository } from './services/account';
import {
  AssetMetadataRepository,
  AssetMetadataService,
} from './services/asset-metadata';
import { AssetsService, CoreAssetsAdapter } from './services/assets';
import { NetworkService } from './services/network';
import {
  OnChainAccountRepository,
  OnChainAccountService,
} from './services/on-chain-account';
import { PriceService } from './services/price';
import { DEFAULT_UNENCRYPTED_STATE } from './services/state/stateTypes';
import { SynchronizeService } from './services/sync/SynchronizeService';
import {
  TransactionBuilder,
  TransactionRepository,
  TransactionService,
} from './services/transaction';
import { TransactionScanService } from './services/transaction-scan';
import { WalletService } from './services/wallet';
import { ConfirmationUXController } from './ui/confirmation/controller';
import { logger, noOpLogger, trackError } from './utils';
import { analyticsService, fetchPolicyReporting } from './utils/analytics';

assert(AppConfig, object());

const state = new State({
  encrypted: false,
  defaultState: DEFAULT_UNENCRYPTED_STATE,
});

const accountsRepository = new AccountsRepository(state);
const transactionRepository = new TransactionRepository(state);
const assetMetadataRepository = new AssetMetadataRepository(state);

/** ------------------------------ Services  ------------------------------ */
const appCache = new InMemoryCache(noOpLogger);
const networkService = new NetworkService({ logger, cache: appCache });

const coreMessenger = getMessenger<CoreMessenger>();
const remoteFeatureFlagsProvider = new RemoteFeatureFlagsProvider({
  messenger: coreMessenger as RemoteFeatureFlagsProviderMessenger,
});
const assetsProvider = new AssetsProvider({
  messenger: coreMessenger as AssetsProviderMessenger,
});
const coreAssetsAdapter = new CoreAssetsAdapter({
  logger,
  getAccountAssetByID: assetsProvider.getAccountAssetByID.bind(assetsProvider),
  getAccountAssetsByIDs:
    assetsProvider.getAccountAssetsByIDs.bind(assetsProvider),
  getAccountAssetsByScope:
    assetsProvider.getAccountAssetsByScope.bind(assetsProvider),
  getAssetMetadata: assetsProvider.getAssetMetadata.bind(assetsProvider),
});
const assetsService = new AssetsService({
  coreAdapter: coreAssetsAdapter,
  remoteFeatureFlagsProvider,
});
const assetMetadataService = new AssetMetadataService({
  assetMetadataRepository,
  logger,
  assetsService,
});

const transactionBuilder = new TransactionBuilder();
const walletService = new WalletService();

const accountService = new AccountService({
  logger,
  accountsRepository,
  walletService,
});

const onChainAccountRepository = new OnChainAccountRepository(state);

const onChainAccountService = new OnChainAccountService({
  logger,
  networkService,
  onChainAccountRepository,
  assetsService,
  assetMetadataService,
});

const transactionService = new TransactionService({
  logger,
  transactionRepository,
  networkService,
  transactionBuilder,
  accountService,
});

const priceService = new PriceService({
  cache: new InMemoryCache(noOpLogger),
  logger,
});

const securityAlertsApiClient = new SecurityAlertsApiClient({
  scanUrl: `${AppConfig.api.securityAlertsApi.baseUrl}/stellar/transaction/scan`,
  policy: createFetchPolicy({
    service: 'security_alerts_api',
    logger: logger.withPrefix('[🛡️ SecurityAlertsApiClient]'),
    ...fetchPolicyReporting,
  }),
});

const transactionScanService = new TransactionScanService({
  securityAlertsApiClient,
  analyticsService,
  logger: logger.withPrefix('[🛡️ TransactionScanService]'),
  trackError,
});

const synchronizeService = new SynchronizeService({
  logger,
  onChainAccountService,
  assetMetadataService,
  transactionService,
});

/** UX Controller */
const confirmationUIController = new ConfirmationUXController();

/** ------------------------------ Account Resolver ------------------------------ */
const accountResolver = new AccountResolver({
  accountService,
  onChainAccountService,
  walletService,
});

/** ------------------------------ Keyring Handler ------------------------------ */
const signTransactionHandler = new SignTransactionHandler({
  logger,
  accountResolver,
  confirmationUIController,
  analyticsService,
});

const signMessageHandler = new SignMessageHandler({
  logger,
  accountResolver,
  confirmationUIController,
});

// Experimental WPN-2717 spike (POC only); see handlers/keyring/pqSignMessage.ts.
const pqSignMessageHandler = new PqSignMessageHandler({
  logger,
  accountResolver,
  confirmationUIController,
});

const signAuthEntryHandler = new SignAuthEntryHandler({
  logger,
  accountResolver,
  confirmationUIController,
});

const keyringMethodHandlers: Record<MultichainMethod, IKeyringRequestHandler> =
  {
    [MultichainMethod.SignTransaction]: signTransactionHandler,
    [MultichainMethod.SignMessage]: signMessageHandler,
    [MultichainMethod.PqSignMessage]: pqSignMessageHandler,
    [MultichainMethod.SignAuthEntry]: signAuthEntryHandler,
  };

const keyringHandler = new KeyringHandler({
  logger,
  accountService,
  onChainAccountService,
  transactionService,
  walletService,
  handlers: keyringMethodHandlers,
});

/** ------------------------------ User Handler ------------------------------ */
const userInputHandler = new UserInputHandler({
  logger,
});

/** ------------------------------ Cronjob Handler ------------------------------ */
const confirmationPriceRefresher = new ConfirmationPriceRefresher({
  logger,
  priceService,
});

const confirmationScanRefresher = new ConfirmationScanRefresher({
  logger,
  transactionScanService,
});

const confirmationTransactionRefresher = new ConfirmationTransactionRefresher({
  logger,
  transactionService,
  assetMetadataService,
  accountResolver,
});

const refreshConfirmationContextHandler = new RefreshConfirmationContextHandler(
  {
    logger,
    confirmationUIController,
    refreshers: [
      confirmationPriceRefresher,
      confirmationScanRefresher,
      confirmationTransactionRefresher,
    ],
  },
);

const trackTransactionHandler = new TrackTransactionHandler({
  logger,
  networkService,
  synchronizeService,
  accountService,
  analyticsService,
});

const syncAccountsHandler = new SyncAccountsHandler({
  logger,
  accountService,
  synchronizeService,
});

const syncAssetsHandler = new SyncAssetsHandler({
  logger,
  synchronizeService,
});

const cronjobMethodHandlers: Record<
  BackgroundEventMethod,
  ICronjobRequestHandler
> = {
  [BackgroundEventMethod.RefreshConfirmationContext]:
    refreshConfirmationContextHandler,
  [BackgroundEventMethod.TrackTransaction]: trackTransactionHandler,
  [BackgroundEventMethod.SynchronizeAccounts]: syncAccountsHandler,
  [BackgroundEventMethod.SynchronizeAssets]: syncAssetsHandler,
};

const cronjobHandler = new CronjobHandler({
  handlers: cronjobMethodHandlers,
});

/** ------------------------------ Client Request Handlers ------------------------------ */
const changeTrustOptHandler = new ChangeTrustOptHandler({
  logger,
  accountResolver,
  assetMetadataService,
  transactionService,
  confirmationUIController,
  analyticsService,
});

const onAddressInputHandler = new OnAddressInputHandler();

const onAmountInputHandler = new OnAmountInputHandler({
  logger,
  accountResolver,
  assetMetadataService,
  transactionService,
});

const getMaxSendableAmountHandler = new GetMaxSendableAmountHandler({
  logger,
  accountResolver,
  assetMetadataService,
  transactionService,
});

const signAndSendTransactionHandler = new SignAndSendTransactionHandler({
  logger,
  accountResolver,
  transactionService,
  assetMetadataService,
  analyticsService,
});

const confirmSendHandler = new ConfirmSendHandler({
  logger,
  accountResolver,
  transactionService,
  assetMetadataService,
  confirmationUIController,
  analyticsService,
});

const computeFeeHandler = new ComputeFeeHandler({
  logger,
  accountResolver,
  transactionService,
});

const signProofOfOwnershipHandler = new SignProofOfOwnershipHandler({
  logger,
  accountResolver,
});

const signProofOfOwnershipBatchHandler = new SignProofOfOwnershipBatchHandler({
  logger,
  accountService,
  walletService,
});

const clientRequestMethodHandlers: Record<
  ClientRequestMethod,
  IClientRequestHandler
> = {
  [ClientRequestMethod.ChangeTrustOpt]: changeTrustOptHandler,
  [ClientRequestMethod.OnAddressInput]: onAddressInputHandler,
  [ClientRequestMethod.OnAmountInput]: onAmountInputHandler,
  [ClientRequestMethod.GetMaxSendableAmount]: getMaxSendableAmountHandler,
  [ClientRequestMethod.ConfirmSend]: confirmSendHandler,
  [ClientRequestMethod.SignAndSendTransaction]: signAndSendTransactionHandler,
  [ClientRequestMethod.ComputeFee]: computeFeeHandler,
  [ClientRequestMethod.SignProofOfOwnership]: signProofOfOwnershipHandler,
  [ClientRequestMethod.SignProofOfOwnershipBatch]:
    signProofOfOwnershipBatchHandler,
};

const clientRequestHandler = new ClientRequestHandler({
  handlers: clientRequestMethodHandlers,
});

/** ------------------------------ Export Handlers ------------------------------ */
export {
  assetsService,
  clientRequestHandler,
  cronjobHandler,
  keyringHandler,
  userInputHandler,
  signTransactionHandler,
  signMessageHandler,
  signAuthEntryHandler,
  confirmationUIController,
};
