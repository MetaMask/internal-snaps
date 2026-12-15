import type { Asset } from '@metamask/assets-controller';
import { mnemonicPhraseToBytes, SLIP10Node } from '@metamask/key-tree';
import type {
  BIP32Node,
  HardenedBIP32Node,
  JsonSLIP10Node,
  UnhardenedBIP32Node,
} from '@metamask/key-tree';
import {
  AssetsProvider,
  DEFAULT_METAMASK_ORIGIN,
  InMemoryCache,
  InMemoryState,
} from '@metamask/snap-networks-utils';
import type { AssetsProviderMessenger } from '@metamask/snap-networks-utils';
import type { Json, JsonRpcRequest } from '@metamask/snaps-sdk';
import { computeAddress } from 'ethers';
import { cloneDeep } from 'lodash';
import nock from 'nock';
import { TronWeb } from 'tronweb';
import type { Mock } from 'vitest';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { PriceApiClient } from '../../src/clients/price-api/PriceApiClient';
import { SnapClient } from '../../src/clients/snap/SnapClient';
import { TokenApiClient } from '../../src/clients/token-api/TokenApiClient';
import { TronHttpClient } from '../../src/clients/tron-http/TronHttpClient';
import { TrongridApiClient } from '../../src/clients/trongrid/TrongridApiClient';
import { TronWebFactory } from '../../src/clients/tronweb/TronWebFactory';
import { Network } from '../../src/constants';
import snapContext from '../../src/context';
import type { TronKeyringAccount } from '../../src/entities/tronKeyringAccount';
import { ClientRequestHandler } from '../../src/handlers/clientRequest/clientRequest';
import { KeyringHandler } from '../../src/handlers/keyring/keyring';
import { AccountsRepository } from '../../src/services/accounts/AccountsRepository';
import { AccountsService } from '../../src/services/accounts/AccountsService';
import { AssetsService } from '../../src/services/assets/AssetsService';
import { configProvider } from '../../src/services/config';
import { ConfirmationHandler } from '../../src/services/confirmation/ConfirmationHandler';
import { FeeCalculatorService } from '../../src/services/send/FeeCalculatorService';
import { SendService } from '../../src/services/send/SendService';
import { StakingService } from '../../src/services/staking/StakingService';
import { DEFAULT_UNENCRYPTED_STATE } from '../../src/services/state/stateTypes';
import type { UnencryptedStateValue } from '../../src/services/state/stateTypes';
import { TransactionExpirationRefresherService } from '../../src/services/transaction-expiration-refresher/TransactionExpirationRefresherService';
import { TransactionsRepository } from '../../src/services/transactions/TransactionsRepository';
import { TransactionsService } from '../../src/services/transactions/TransactionsService';
import { WalletService } from '../../src/services/wallet/WalletService';
import { analyticsService } from '../../src/utils/analytics';
import { noOpLogger } from '../../src/utils/logger';
import { mockLogger } from '../../src/utils/mockLogger';

/**
 * Mnemonic the integration suites derive real key material from.
 *
 * The entropy boundary is faked (the Snap cannot call `snap_getBip32Entropy`
 * outside MetaMask), but the node it would return is derived for real, so
 * address derivation, signing and transaction building all run production
 * code.
 */
export const TEST_MNEMONIC =
  'test test test test test test test test test test test junk';

/**
 * Origin the MetaMask clients use when they call the Snap.
 */
export const TEST_ORIGIN = DEFAULT_METAMASK_ORIGIN;

/**
 * Preferences returned by the mocked `snap_getPreferences`.
 */
export const TEST_PREFERENCES = {
  locale: 'en',
  currency: 'usd',
  hideBalances: false,
  useSecurityAlerts: true,
  useExternalPricingData: true,
  simulateOnChainActions: true,
  useTokenDetection: true,
  batchCheckBalances: true,
  displayNftMedia: true,
  useNftDetection: true,
} as const;

/**
 * Converts one Snap entropy path segment (`44'`) into a key-tree node
 * (`bip32:44'`).
 *
 * @param segment - Path segment as received by `snap_getBip32Entropy`.
 * @returns The key-tree derivation node.
 */
function toBip32Node(segment: string): HardenedBIP32Node | UnhardenedBIP32Node {
  const hardened = segment.endsWith("'");
  const index = Number.parseInt(segment.replace("'", ''), 10);

  return hardened ? `bip32:${index}'` : `bip32:${index}`;
}

/**
 * Derives the node `snap_getBip32Entropy` would return for a path.
 *
 * @param path - Path segments as received by `snap_getBip32Entropy`.
 * @returns The JSON node for that path.
 */
export async function deriveEntropyNode(
  path: string[],
): Promise<JsonSLIP10Node> {
  const segments: BIP32Node[] = path
    .filter((segment) => segment !== 'm')
    .map((segment) => toBip32Node(segment));

  const node = await SLIP10Node.fromDerivationPath({
    derivationPath: [mnemonicPhraseToBytes(TEST_MNEMONIC), ...segments],
    curve: 'secp256k1',
  });

  return node.toJSON();
}

/**
 * Returns the base58 TRON address at `m/44'/195'/0'/0/0` of the test mnemonic,
 * so suites can seed accounts that match the derived key material.
 *
 * @returns The derived TRON address.
 */
export async function getTestAddress(): Promise<string> {
  const node = await deriveEntropyNode(["44'", "195'", "0'", '0', '0']);

  if (!node.publicKey) {
    throw new Error('Unable to derive public key');
  }

  const address = TronWeb.address.fromHex(computeAddress(node.publicKey));

  if (!address) {
    throw new Error('Unable to derive address');
  }

  return address;
}

type HarnessControls = {
  /** Result `snap_dialog` resolves with. */
  dialogResult: Json;
  /** Whether `snap_getClientStatus` reports a locked client. */
  locked: boolean;
};

/**
 * The `snap.request` double: a spy over the Snap runtime boundary.
 */
export type SnapRequestMock = Mock<
  (request: { method: string; params?: Json }) => Promise<unknown>
>;

/**
 * Builds the `snap.request` implementation used by the harness.
 *
 * Every method the production graph calls is answered here. The state methods
 * are never reached because the harness wires an in-memory state manager.
 *
 * @param controls - Mutations the test can make (dialog outcome, lock state).
 * @returns The dispatcher.
 */
function createSnapDispatcher(
  controls: HarnessControls,
): (request: { method: string; params?: Json }) => Promise<unknown> {
  return async ({ method, params }) => {
    switch (method) {
      case 'snap_getBip32Entropy': {
        const { path } = params as unknown as { path: string[] };
        return deriveEntropyNode(path);
      }
      case 'snap_listEntropySources':
        return [{ id: 'primary', type: 'mnemonic', name: 'Primary' }];
      case 'snap_getClientStatus':
        return { locked: controls.locked };
      case 'snap_getPreferences':
        return TEST_PREFERENCES;
      case 'snap_createInterface':
        return 'test-interface-id';
      case 'snap_updateInterface':
        return 'test-interface-id';
      case 'snap_getInterfaceContext':
        return null;
      case 'snap_resolveInterface':
        return { id: 'test-interface-id' };
      case 'snap_dialog':
        return controls.dialogResult;
      case 'snap_scheduleBackgroundEvent':
        return 'test-background-event-id';
      case 'snap_trackError':
        return 'test-sentry-event-id';
      case 'snap_trackEvent':
        return null;
      case 'snap_manageState':
      case 'snap_setState':
      default:
        return null;
    }
  };
}

/**
 * The fake Core `AssetsController`: a mutable asset map plus the messenger the
 * production `AssetsProvider` calls it through.
 */
export type ControllerAssetsStub = {
  /** Assets exposed by the controller, keyed by CAIP-19 asset ID. */
  assets: Record<string, Asset>;
  /** Messenger handed to the real `AssetsProvider`. */
  messenger: AssetsProviderMessenger;
};

/**
 * Builds the Core `AssetsController` messenger double.
 *
 * The controller itself lives in the MetaMask core repo (a different layer), so
 * the Snap only ever sees the messenger actions it calls. Those are answered
 * from the mutable asset map the test seeds.
 *
 * @param assets - Mutable asset map, keyed by CAIP-19 asset ID.
 * @returns The messenger double.
 */
function createAssetsControllerMessenger(
  assets: Record<string, Asset>,
): AssetsProviderMessenger {
  const messenger = mock<AssetsProviderMessenger>();

  messenger.call.mockImplementation(((
    action: string,
    ...args: unknown[]
  ): unknown => {
    switch (action) {
      case 'AssetsController:getAccountAssetByID': {
        const [, assetId] = args as [string, string];
        return assets[assetId];
      }
      case 'AssetsController:getAccountAssetsByIDs': {
        const [, assetIds] = args as [string, string[]];
        return Object.fromEntries(
          assetIds
            .filter((assetId) => assets[assetId] !== undefined)
            .map((assetId) => [assetId, assets[assetId]]),
        );
      }
      case 'AssetsController:getAccountAssetsByScope': {
        const [, scope] = args as [string, string];
        return Object.values(assets).filter((asset) =>
          asset.id.startsWith(`${scope}/`),
        );
      }
      case 'AssetsController:getAssetMetadata': {
        const [assetId] = args as [string];
        return assets[assetId]?.metadata;
      }
      case 'AssetsController:getAssets': {
        const [accounts] = args as [{ id: string }[]];
        const byAsset = Object.fromEntries(
          Object.values(assets).map((asset) => [asset.id, asset]),
        );
        return Object.fromEntries(
          accounts.map((account) => [account.id, byAsset]),
        );
      }
      default:
        return null;
    }
  }) as AssetsProviderMessenger['call']);

  return messenger;
}

/**
 * The production object graph behind the Tron Snap handlers, with only the
 * boundaries doubled: the Snap runtime (`snap.request`), the network (`nock`)
 * and the Core `AssetsController` messenger.
 */
export type IntegrationHarness = {
  keyringHandler: KeyringHandler;
  clientRequestHandler: ClientRequestHandler;
  snapClient: SnapClient;
  accountsService: AccountsService;
  assetsService: AssetsService;
  transactionsService: TransactionsService;
  state: InMemoryState<UnencryptedStateValue>;
  snapRequest: SnapRequestMock;
  controller: ControllerAssetsStub;
  /** Sets the result `snap_dialog` resolves with (confirmation outcome). */
  setDialogResult: (result: Json) => void;
  /** Makes `snap_getClientStatus` report a locked MetaMask. */
  setClientLocked: (locked: boolean) => void;
  /** Writes accounts into the keyring state, as the AccountsController would. */
  seedAccounts: (...accounts: TronKeyringAccount[]) => Promise<void>;
  /** Nock scope for the Tron HTTP (JSON) API of a network. */
  tronHttpScope: (network?: Network) => nock.Scope;
  /** Nock scope for the TronGrid (REST) API of a network. */
  tronGridScope: (network?: Network) => nock.Scope;
  /** Nock scope for the token API. */
  tokenApiScope: () => nock.Scope;
  /** Nock scope for the price API. */
  priceApiScope: () => nock.Scope;
  /** Nock scope for the security alerts API. */
  securityAlertsScope: () => nock.Scope;
};

/**
 * Wires the Snap's production dependency graph for an integration test.
 *
 * Services, clients and handlers are the real implementations; only the Snap
 * runtime, HTTP and the Core assets messenger are doubled.
 *
 * @returns The harness.
 */
export function createIntegrationHarness(): IntegrationHarness {
  const controls: HarnessControls = { dialogResult: true, locked: false };
  const dispatcher = createSnapDispatcher(controls);
  const snapRequest = vi.fn(
    async (request: { method: string; params?: Json }) => dispatcher(request),
  );

  (
    globalThis as typeof globalThis & { snap: { request: unknown } }
  ).snap.request = snapRequest;

  const state = new InMemoryState<UnencryptedStateValue>(
    cloneDeep(DEFAULT_UNENCRYPTED_STATE),
  );

  const snapClient = new SnapClient();
  const accountsRepository = new AccountsRepository(state);
  const transactionsRepository = new TransactionsRepository(state);

  const tronHttpClient = new TronHttpClient({ configProvider });
  const trongridApiClient = new TrongridApiClient({
    configProvider,
    tronHttpClient,
    cache: new InMemoryCache(noOpLogger),
  });
  const tronWebFactory = new TronWebFactory({ configProvider });
  const priceApiClient = new PriceApiClient(
    configProvider,
    new InMemoryCache(noOpLogger),
  );
  const tokenApiClient = new TokenApiClient(configProvider);

  const controller: ControllerAssetsStub = {
    assets: {},
    messenger: createAssetsControllerMessenger({}),
  };
  controller.messenger = createAssetsControllerMessenger(controller.assets);

  const assetsProvider = new AssetsProvider({
    messenger: controller.messenger,
  });

  const assetsService = new AssetsService({
    logger: mockLogger,
    assetsProvider,
    trongridApiClient,
    tronHttpClient,
    tokenApiClient,
  });

  const transactionsService = new TransactionsService({
    logger: mockLogger,
    transactionsRepository,
    trongridApiClient,
    tronHttpClient,
    priceApiClient,
    snapClient,
  });

  const accountsService = new AccountsService({
    logger: mockLogger,
    snapClient,
    accountsRepository,
    configProvider,
    transactionsService,
  });

  const feeCalculatorService = new FeeCalculatorService({
    logger: mockLogger,
    trongridApiClient,
    tronHttpClient,
    snapClient,
  });

  const transactionExpirationRefresherService =
    new TransactionExpirationRefresherService({
      tronWebFactory,
    });

  const sendService = new SendService({
    logger: mockLogger,
    snapClient,
    accountsService,
    assetsService,
    tronWebFactory,
    feeCalculatorService,
    transactionExpirationRefresherService,
    analyticsService,
  });

  const stakingService = new StakingService({
    logger: mockLogger,
    snapClient,
    accountsService,
    tronWebFactory,
    transactionExpirationRefresherService,
  });

  const walletService = new WalletService({
    logger: mockLogger,
    accountsService,
    tronWebFactory,
  });

  const confirmationHandler = new ConfirmationHandler({
    snapClient,
    state,
    tronWebFactory,
    feeCalculatorService,
    logger: mockLogger,
    analyticsService,
  });

  const clientRequestHandler = new ClientRequestHandler({
    logger: mockLogger,
    snapClient,
    accountsService,
    assetsService,
    sendService,
    tronWebFactory,
    feeCalculatorService,
    stakingService,
    confirmationHandler,
    transactionsService,
    transactionExpirationRefresherService,
    analyticsService,
  });

  const keyringHandler = new KeyringHandler({
    logger: mockLogger,
    snapClient,
    accountsService,
    assetsService,
    transactionsService,
    walletService,
    confirmationHandler,
  });

  /**
   * `ConfirmationHandler` and the confirmation views read the Snap context
   * singleton, and some suites replace that module with a stub. Module mocks
   * outlive their file in a shared worker (`isolate: false`), so the context is
   * re-pointed at the services built here: the confirmation flows then always
   * run against this harness, with this test's state and network doubles.
   */
  Object.assign(snapContext, {
    snapClient,
    state,
    analyticsService,
    priceApiClient,
    accountsService,
    assetsService,
    transactionsService,
    sendService,
    walletService,
    feeCalculatorService,
    tronHttpClient,
    tronWebFactory,
    confirmationHandler,
    transactionExpirationRefresherService,
    clientRequestHandler,
    keyringHandler,
  });

  const { baseUrls: tronHttpBaseUrls } = configProvider.config.tronHttpApi;
  const { baseUrls: tronGridBaseUrls } = configProvider.config.trongridApi;

  return {
    keyringHandler,
    clientRequestHandler,
    snapClient,
    accountsService,
    assetsService,
    transactionsService,
    state,
    snapRequest,
    controller,
    setDialogResult: (result) => {
      controls.dialogResult = result;
    },
    setClientLocked: (locked) => {
      controls.locked = locked;
    },
    seedAccounts: async (...accounts) => {
      await state.update((currentState) => ({
        ...currentState,
        keyringAccounts: {
          ...currentState.keyringAccounts,
          ...Object.fromEntries(
            accounts.map((account) => [account.id, account]),
          ),
        },
      }));
    },
    tronHttpScope: (network = Network.Mainnet) =>
      nock(tronHttpBaseUrls[network]),
    tronGridScope: (network = Network.Mainnet) =>
      nock(tronGridBaseUrls[network]),
    tokenApiScope: () => nock(configProvider.config.tokenApi.baseUrl),
    priceApiScope: () => nock(configProvider.config.priceApi.baseUrl),
    securityAlertsScope: () =>
      nock(configProvider.config.securityAlertsApi.baseUrl),
  };
}

/**
 * Builds a keyring JSON-RPC request for the given method and params.
 *
 * @param method - The keyring RPC method.
 * @param params - The method params.
 * @returns The JSON-RPC request.
 */
export function keyringRequest(method: string, params?: Json): JsonRpcRequest {
  return {
    jsonrpc: '2.0',
    id: 1,
    method,
    ...(params === undefined ? {} : { params }),
  } as JsonRpcRequest;
}
