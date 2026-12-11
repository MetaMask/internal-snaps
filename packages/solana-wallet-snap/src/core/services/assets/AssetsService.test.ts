import type {
  Asset,
  AssetMetadata as CoreAssetMetadata,
} from '@metamask/assets-controller';
import type { Caip19AssetId } from '@metamask/assets-controller';
import type { AssetsProvider } from '@metamask/snap-networks-utils';
import { InMemoryCache } from '@metamask/snap-networks-utils';
import type { Mocked } from 'vitest';

import type { TokenApiClient } from '../../clients/token-api-client/TokenApiClient';
import { KnownCaip19Id, Network } from '../../constants/solana';
import { MOCK_SOLANA_KEYRING_ACCOUNT_0 } from '../../test/mocks/solana-keyring-accounts';
import { mockLogger } from '../__mocks__/logger';
import { createMockConnection } from '../__mocks__/mockConnection';
import {
  MOCK_SOLANA_RPC_GET_BALANCE_AS_SDK_RESPONSE,
  MOCK_SOLANA_RPC_GET_TOKEN_ACCOUNTS_BY_OWNER_AS_SDK_RESPONSE,
} from '../__mocks__/mockSolanaRpcResponses';
import type { ConfigProvider } from '../config';
import type { SolanaConnection } from '../connection';
import { AssetsService } from './AssetsService';

const ACCOUNT_ID = 'test-account-id';
const SOL_MAINNET_ASSET_ID = KnownCaip19Id.SolMainnet as Caip19AssetId;
const SOL_DEVNET_ASSET_ID = KnownCaip19Id.SolDevnet as Caip19AssetId;
const USDC_MAINNET_ASSET_ID = KnownCaip19Id.UsdcMainnet as Caip19AssetId;

/**
 * Builds a controller asset for mapping tests.
 *
 * @param options - Fields to set on the controller asset.
 * @param options.id - CAIP-19 asset ID.
 * @param options.chainId - Chain ID. Defaults to Mainnet.
 * @param options.amount - UI balance amount (with decimals applied).
 * @param options.symbol - Asset symbol.
 * @param options.decimals - Asset decimals.
 * @returns A controller `Asset`.
 */
function createControllerAsset(options: {
  id: Caip19AssetId;
  chainId?: `${string}:${string}`;
  amount?: string;
  symbol?: string;
  decimals?: number;
}): Asset {
  const {
    id,
    chainId = Network.Mainnet,
    amount = '1',
    symbol = 'SOL',
    decimals = 9,
  } = options;

  return {
    id,
    chainId,
    balance: { amount },
    metadata: {
      type: 'fungible',
      symbol,
      name: symbol,
      decimals,
    },
    price: {
      assetPriceType: 'fungible',
      price: 0,
      lastUpdated: 0,
      usdPrice: 0,
    },
    fiatValue: 0,
  };
}

/**
 * Builds a fresh AssetsService and the mocks it is constructed with.
 *
 * @returns The service and its mock dependencies.
 */
function createAssetsServiceContext(): {
  assetsService: AssetsService;
  mockAssetsProvider: Mocked<
    Pick<
      AssetsProvider,
      | 'getAccountAssetByID'
      | 'getAccountAssetsByIDs'
      | 'getAccountAssetsByScope'
      | 'getAssetMetadata'
    >
  >;
  mockConfigProvider: Mocked<Pick<ConfigProvider, 'getActiveNetworks'>>;
  mockConnection: SolanaConnection;
  mockTokenApiClient: Mocked<Pick<TokenApiClient, 'getTokensMetadata'>>;
} {
  const mockAssetsProvider = {
    getAccountAssetByID: vi.fn().mockResolvedValue(undefined),
    getAccountAssetsByIDs: vi.fn().mockResolvedValue({}),
    getAccountAssetsByScope: vi.fn().mockResolvedValue({}),
    getAssetMetadata: vi.fn().mockResolvedValue(undefined),
  };

  const mockConfigProvider = {
    getActiveNetworks: vi
      .fn()
      .mockResolvedValue([Network.Mainnet, Network.Devnet]),
  };

  const mockConnection = createMockConnection();
  const mockTokenApiClient = {
    getTokensMetadata: vi.fn().mockResolvedValue({}),
  };

  const assetsService = new AssetsService({
    configProvider: mockConfigProvider as unknown as ConfigProvider,
    assetsProvider: mockAssetsProvider as unknown as AssetsProvider,
    connection: mockConnection,
    tokenApiClient: mockTokenApiClient as unknown as TokenApiClient,
    cache: new InMemoryCache(mockLogger),
  });

  return {
    assetsService,
    mockAssetsProvider,
    mockConfigProvider,
    mockConnection,
    mockTokenApiClient,
  };
}

/**
 * Mocks a successful RPC: the balance lookup succeeds and only the first token
 * program owns token accounts.
 *
 * @param connection - The mock connection to configure.
 */
function mockSuccessfulRpc(connection: SolanaConnection): void {
  vi.mocked(connection.getRpc).mockReturnValue({
    getBalance: vi.fn().mockReturnValue({
      send: vi
        .fn()
        .mockResolvedValue(MOCK_SOLANA_RPC_GET_BALANCE_AS_SDK_RESPONSE),
    }),
    getTokenAccountsByOwner: vi
      .fn()
      .mockReturnValueOnce({
        send: vi
          .fn()
          .mockResolvedValue(
            MOCK_SOLANA_RPC_GET_TOKEN_ACCOUNTS_BY_OWNER_AS_SDK_RESPONSE,
          ),
      })
      .mockReturnValue({
        send: vi.fn().mockResolvedValue({ value: [] }),
      }),
  } as unknown as ReturnType<SolanaConnection['getRpc']>);
}

describe('AssetsService', () => {
  describe('getAssetsMetadata', () => {
    it('returns controller metadata directly', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      const controllerMetadata: CoreAssetMetadata = {
        type: 'spl',
        name: 'USD Coin',
        symbol: 'USDC',
        decimals: 6,
        image: 'https://example.com/usdc.png',
      };
      mockAssetsProvider.getAssetMetadata.mockResolvedValue(controllerMetadata);

      const metadata = await assetsService.getAssetsMetadata([
        USDC_MAINNET_ASSET_ID,
      ]);

      expect(mockAssetsProvider.getAssetMetadata).toHaveBeenCalledWith(
        USDC_MAINNET_ASSET_ID,
      );
      expect(metadata[USDC_MAINNET_ASSET_ID]).toStrictEqual(controllerMetadata);
    });

    it('returns null for assets the controller cannot resolve', async () => {
      const { assetsService } = createAssetsServiceContext();

      const metadata = await assetsService.getAssetsMetadata([
        USDC_MAINNET_ASSET_ID,
      ]);

      expect(metadata[USDC_MAINNET_ASSET_ID]).toBeNull();
    });

    it('returns null when the controller read fails', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      mockAssetsProvider.getAssetMetadata.mockRejectedValue(
        new Error('invalid asset id'),
      );

      const metadata = await assetsService.getAssetsMetadata([
        USDC_MAINNET_ASSET_ID,
      ]);

      expect(metadata[USDC_MAINNET_ASSET_ID]).toBeNull();
    });
  });

  describe('getAccountAssetByID', () => {
    it('returns the controller asset directly', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      const controllerAsset = createControllerAsset({
        id: SOL_MAINNET_ASSET_ID,
      });
      mockAssetsProvider.getAccountAssetByID.mockResolvedValue(controllerAsset);

      const asset = await assetsService.getAccountAssetByID(
        ACCOUNT_ID,
        SOL_MAINNET_ASSET_ID,
      );

      expect(mockAssetsProvider.getAccountAssetByID).toHaveBeenCalledWith(
        ACCOUNT_ID,
        SOL_MAINNET_ASSET_ID,
      );
      expect(asset).toStrictEqual(controllerAsset);
    });

    it('returns null when the controller has no matching asset', async () => {
      const { assetsService } = createAssetsServiceContext();

      const asset = await assetsService.getAccountAssetByID(
        ACCOUNT_ID,
        SOL_MAINNET_ASSET_ID,
      );

      expect(asset).toBeNull();
    });
  });

  describe('getAccountAssetsByIDs', () => {
    it('returns controller assets keyed by ID', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      const solAsset = createControllerAsset({ id: SOL_MAINNET_ASSET_ID });
      mockAssetsProvider.getAccountAssetsByIDs.mockResolvedValue({
        [SOL_MAINNET_ASSET_ID]: solAsset,
      });

      const assets = await assetsService.getAccountAssetsByIDs(ACCOUNT_ID, [
        SOL_MAINNET_ASSET_ID,
        USDC_MAINNET_ASSET_ID,
      ]);

      expect(mockAssetsProvider.getAccountAssetsByIDs).toHaveBeenCalledWith(
        ACCOUNT_ID,
        [SOL_MAINNET_ASSET_ID, USDC_MAINNET_ASSET_ID],
      );
      expect(assets).toStrictEqual({
        [SOL_MAINNET_ASSET_ID]: solAsset,
      });
    });

    it('returns an empty record without reading the controller for an empty request', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();

      const assets = await assetsService.getAccountAssetsByIDs(ACCOUNT_ID, []);

      expect(assets).toStrictEqual({});
      expect(mockAssetsProvider.getAccountAssetsByIDs).not.toHaveBeenCalled();
    });
  });

  describe('getAccountAssetsByScope', () => {
    it('returns controller assets for the requested scope', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      const solAsset = createControllerAsset({ id: SOL_MAINNET_ASSET_ID });
      const usdcAsset = createControllerAsset({
        id: USDC_MAINNET_ASSET_ID,
        symbol: 'USDC',
        decimals: 6,
        amount: '123.456789',
      });
      mockAssetsProvider.getAccountAssetsByScope.mockResolvedValue({
        [SOL_MAINNET_ASSET_ID]: solAsset,
        [USDC_MAINNET_ASSET_ID]: usdcAsset,
      });

      const assets = await assetsService.getAccountAssetsByScope(
        Network.Mainnet,
        ACCOUNT_ID,
      );

      expect(mockAssetsProvider.getAccountAssetsByScope).toHaveBeenCalledWith(
        Network.Mainnet,
        ACCOUNT_ID,
      );
      expect(assets).toStrictEqual([solAsset, usdcAsset]);
    });
  });

  describe('getAccountAssets', () => {
    it('concatenates assets from the active networks', async () => {
      const { assetsService, mockAssetsProvider, mockConfigProvider } =
        createAssetsServiceContext();
      const solMainnetAsset = createControllerAsset({
        id: SOL_MAINNET_ASSET_ID,
      });
      const solDevnetAsset = createControllerAsset({
        id: SOL_DEVNET_ASSET_ID,
        chainId: Network.Devnet,
      });
      const assetsByScope = {
        [Network.Mainnet]: {
          [SOL_MAINNET_ASSET_ID]: solMainnetAsset,
        },
        [Network.Devnet]: {
          [SOL_DEVNET_ASSET_ID]: solDevnetAsset,
        },
      };
      mockAssetsProvider.getAccountAssetsByScope.mockImplementation(
        async (scope: `${string}:${string}`) =>
          assetsByScope[scope as keyof typeof assetsByScope],
      );

      const assets = await assetsService.getAccountAssets(ACCOUNT_ID);

      expect(mockConfigProvider.getActiveNetworks).toHaveBeenCalledTimes(1);
      expect(mockAssetsProvider.getAccountAssetsByScope).toHaveBeenCalledTimes(
        2,
      );
      expect(mockAssetsProvider.getAccountAssetsByScope).toHaveBeenCalledWith(
        Network.Mainnet,
        ACCOUNT_ID,
      );
      expect(mockAssetsProvider.getAccountAssetsByScope).toHaveBeenCalledWith(
        Network.Devnet,
        ACCOUNT_ID,
      );
      expect(assets).toStrictEqual([solMainnetAsset, solDevnetAsset]);
    });

    it('rejects when any active scope read fails', async () => {
      const { assetsService, mockAssetsProvider } =
        createAssetsServiceContext();
      mockAssetsProvider.getAccountAssetsByScope
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('devnet failed'));

      await expect(assetsService.getAccountAssets(ACCOUNT_ID)).rejects.toThrow(
        'devnet failed',
      );
    });
  });

  describe('fetchAccountAssetsFromRpc', () => {
    it('fetches the native and token assets of the active networks in controller format', async () => {
      const {
        assetsService,
        mockConfigProvider,
        mockConnection,
        mockTokenApiClient,
      } = createAssetsServiceContext();
      mockConfigProvider.getActiveNetworks.mockResolvedValue([Network.Mainnet]);
      mockTokenApiClient.getTokensMetadata.mockResolvedValue({
        [KnownCaip19Id.UsdcMainnet]: {
          name: 'USD Coin',
          symbol: 'USDC',
          fungible: true,
          iconUrl: 'https://example.com/usdc.png',
          units: [{ name: 'USD Coin', symbol: 'USDC', decimals: 6 }],
        },
      });
      mockSuccessfulRpc(mockConnection);

      const assets = await assetsService.fetchAccountAssetsFromRpc(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );

      expect(mockConfigProvider.getActiveNetworks).toHaveBeenCalledTimes(1);
      expect(mockTokenApiClient.getTokensMetadata).toHaveBeenCalledWith([
        KnownCaip19Id.UsdcMainnet,
        KnownCaip19Id.Ai16zMainnet,
      ]);
      expect(assets).toStrictEqual([
        {
          id: KnownCaip19Id.SolMainnet,
          chainId: Network.Mainnet,
          balance: {
            amount: '0.123456789',
          },
          metadata: {
            type: 'native',
            symbol: 'SOL',
            name: 'Solana',
            decimals: 9,
          },
          price: {
            assetPriceType: 'fungible',
            price: 0,
            lastUpdated: 0,
            usdPrice: 0,
          },
          fiatValue: 0,
        },
        {
          id: KnownCaip19Id.UsdcMainnet,
          chainId: Network.Mainnet,
          balance: {
            amount: '123.456789',
          },
          metadata: {
            type: 'spl',
            name: 'USD Coin',
            symbol: 'USDC',
            decimals: 6,
            image: 'https://example.com/usdc.png',
          },
          price: {
            assetPriceType: 'fungible',
            price: 0,
            lastUpdated: 0,
            usdPrice: 0,
          },
          fiatValue: 0,
        },
        {
          id: KnownCaip19Id.Ai16zMainnet,
          chainId: Network.Mainnet,
          balance: {
            amount: '987.654321',
          },
          metadata: {
            type: 'spl',
            name: 'UNKNOWN',
            symbol: 'UNKNOWN',
            decimals: 9,
          },
          price: {
            assetPriceType: 'fungible',
            price: 0,
            lastUpdated: 0,
            usdPrice: 0,
          },
          fiatValue: 0,
        },
      ]);
    });

    it('aggregates token accounts holding the same mint', async () => {
      const { assetsService, mockConfigProvider, mockConnection } =
        createAssetsServiceContext();
      mockConfigProvider.getActiveNetworks.mockResolvedValue([Network.Mainnet]);

      const [firstTokenAccount] =
        MOCK_SOLANA_RPC_GET_TOKEN_ACCOUNTS_BY_OWNER_AS_SDK_RESPONSE.value;
      const secondTokenAccount = structuredClone(
        firstTokenAccount as NonNullable<typeof firstTokenAccount>,
      );
      secondTokenAccount.account.data.parsed.info.tokenAmount.amount =
        '1000000';
      secondTokenAccount.account.data.parsed.info.tokenAmount.uiAmountString =
        '1';

      vi.mocked(mockConnection.getRpc).mockReturnValue({
        getBalance: vi.fn().mockReturnValue({
          send: vi
            .fn()
            .mockResolvedValue(MOCK_SOLANA_RPC_GET_BALANCE_AS_SDK_RESPONSE),
        }),
        getTokenAccountsByOwner: vi
          .fn()
          .mockReturnValueOnce({
            send: vi.fn().mockResolvedValue({
              value: [firstTokenAccount, secondTokenAccount],
            }),
          })
          .mockReturnValue({
            send: vi.fn().mockResolvedValue({ value: [] }),
          }),
      } as unknown as ReturnType<SolanaConnection['getRpc']>);

      const assets = await assetsService.fetchAccountAssetsFromRpc(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );

      expect(assets).toContainEqual(
        expect.objectContaining({
          id: KnownCaip19Id.UsdcMainnet,
          balance: { amount: '124.456789' },
        }),
      );
    });

    it('still returns the live assets when token metadata cannot be fetched', async () => {
      const {
        assetsService,
        mockConfigProvider,
        mockConnection,
        mockTokenApiClient,
      } = createAssetsServiceContext();
      mockConfigProvider.getActiveNetworks.mockResolvedValue([Network.Mainnet]);
      mockTokenApiClient.getTokensMetadata.mockRejectedValue(
        new Error('metadata down'),
      );
      mockSuccessfulRpc(mockConnection);

      const assets = await assetsService.fetchAccountAssetsFromRpc(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );

      expect(assets).toContainEqual(
        expect.objectContaining({
          id: KnownCaip19Id.UsdcMainnet,
          balance: { amount: '123.456789' },
          metadata: expect.objectContaining({
            symbol: 'UNKNOWN',
          }),
        }),
      );
    });

    it('fails instead of returning a partial result when an RPC call fails', async () => {
      const { assetsService, mockConfigProvider, mockConnection } =
        createAssetsServiceContext();
      mockConfigProvider.getActiveNetworks.mockResolvedValue([Network.Mainnet]);

      vi.mocked(mockConnection.getRpc).mockReturnValue({
        getBalance: vi.fn().mockReturnValue({
          send: vi.fn().mockRejectedValue(new Error('rpc down')),
        }),
        getTokenAccountsByOwner: vi.fn().mockReturnValue({
          send: vi
            .fn()
            .mockResolvedValue(
              MOCK_SOLANA_RPC_GET_TOKEN_ACCOUNTS_BY_OWNER_AS_SDK_RESPONSE,
            ),
        }),
      } as unknown as ReturnType<SolanaConnection['getRpc']>);

      await expect(
        assetsService.fetchAccountAssetsFromRpc(MOCK_SOLANA_KEYRING_ACCOUNT_0),
      ).rejects.toThrow('rpc down');
    });
  });
});
