import type { Asset, Caip19AssetId } from '@metamask/assets-controller';
import type { KeyringAccount } from '@metamask/keyring-api';
import type { AssetsProvider } from '@metamask/snap-networks-utils';
import type { Mocked } from 'vitest';

import type { TokenApiClient } from '../../clients/token-api/TokenApiClient';
import type { TronHttpClient } from '../../clients/tron-http/TronHttpClient';
import { TrongridAccountNotFoundError } from '../../clients/trongrid/errors';
import type { TrongridApiClient } from '../../clients/trongrid/TrongridApiClient';
import { KnownCaip19Id, Network } from '../../constants';
import { mockLogger } from '../../utils/mockLogger';
import { AssetsService } from './AssetsService';
import { AssetFetchError } from './errors';
import { readNativeBalanceMetadata } from './utils/nativeBalanceMetadata';

const ACCOUNT_ID = 'test-account-id';
const NATIVE_ASSET_ID = KnownCaip19Id.TrxMainnet;

const mockAccount: KeyringAccount = {
  id: ACCOUNT_ID,
  address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
  type: 'eip155:eoa',
  options: {},
  methods: [],
  scopes: [Network.Mainnet],
};

function buildControllerAsset(
  assetId: string,
  amount: string,
  metadata: {
    symbol?: string;
    decimals?: number;
    image?: string;
  } = {},
): Asset {
  return {
    id: assetId as Asset['id'],
    chainId: Network.Mainnet,
    balance: { amount },
    metadata: {
      type: 'fungible',
      symbol: metadata.symbol ?? '',
      name: metadata.symbol ?? '',
      decimals: metadata.decimals ?? 0,
      ...(metadata.image ? { image: metadata.image } : {}),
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

function createService(): {
  assetsService: AssetsService;
  mockAssetsProvider: Mocked<
    Pick<
      AssetsProvider,
      | 'getAccountAssetByID'
      | 'getAccountAssetsByIDs'
      | 'getAssets'
      | 'getAccountAssetsByScope'
    >
  >;
  mockTrongridApiClient: Mocked<
    Pick<
      TrongridApiClient,
      'getAccountInfoByAddress' | 'getTrc20BalancesByAddress'
    >
  >;
  mockTokenApiClient: Mocked<Pick<TokenApiClient, 'getTokensMetadata'>>;
  mockTronHttpClient: Mocked<
    Pick<TronHttpClient, 'getAccountResources' | 'getReward'>
  >;
} {
  const mockAssetsProvider: Mocked<
    Pick<
      AssetsProvider,
      | 'getAccountAssetByID'
      | 'getAccountAssetsByIDs'
      | 'getAssets'
      | 'getAccountAssetsByScope'
    >
  > = {
    getAccountAssetByID: vi.fn(),
    getAccountAssetsByIDs: vi.fn(),
    getAssets: vi.fn(),
    getAccountAssetsByScope: vi.fn(),
  };

  const mockTrongridApiClient: Mocked<
    Pick<
      TrongridApiClient,
      'getAccountInfoByAddress' | 'getTrc20BalancesByAddress'
    >
  > = {
    getAccountInfoByAddress: vi.fn(),
    getTrc20BalancesByAddress: vi.fn(),
  };

  const mockTokenApiClient: Mocked<Pick<TokenApiClient, 'getTokensMetadata'>> =
    {
      getTokensMetadata: vi.fn().mockResolvedValue({}),
    };

  const mockTronHttpClient: Mocked<
    Pick<TronHttpClient, 'getAccountResources' | 'getReward'>
  > = {
    getAccountResources: vi.fn().mockResolvedValue({}),
    getReward: vi.fn().mockResolvedValue(0),
  };

  const assetsService = new AssetsService({
    logger: mockLogger,
    assetsProvider: mockAssetsProvider as unknown as AssetsProvider,
    trongridApiClient: mockTrongridApiClient as unknown as TrongridApiClient,
    tronHttpClient: mockTronHttpClient as unknown as TronHttpClient,
    tokenApiClient: mockTokenApiClient as unknown as TokenApiClient,
  });

  return {
    assetsService,
    mockAssetsProvider,
    mockTrongridApiClient,
    mockTokenApiClient,
    mockTronHttpClient,
  };
}

describe('AssetsService', () => {
  describe('getAccountAssetByID', () => {
    it('resolves the asset through the batch getter', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAccountAssetsByIDs.mockResolvedValue({
        [NATIVE_ASSET_ID]: buildControllerAsset(NATIVE_ASSET_ID, '1.5', {
          symbol: 'TRX',
          decimals: 6,
        }),
      });

      const asset = await assetsService.getAccountAssetByID(
        ACCOUNT_ID,
        NATIVE_ASSET_ID,
      );

      expect(mockAssetsProvider.getAccountAssetsByIDs).toHaveBeenCalledWith(
        ACCOUNT_ID,
        [NATIVE_ASSET_ID],
      );
      // The singular controller action resolves to `undefined` for unknown
      // assets, which JSON-RPC rejects, so the batch action must be used.
      expect(mockAssetsProvider.getAccountAssetByID).not.toHaveBeenCalled();
      expect(asset).toMatchObject({
        id: NATIVE_ASSET_ID,
        chainId: Network.Mainnet,
        balance: { amount: '1.5' },
        metadata: { symbol: 'TRX', decimals: 6 },
      });
    });

    it('returns null when the asset is missing', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAccountAssetsByIDs.mockResolvedValue({});

      expect(
        await assetsService.getAccountAssetByID(ACCOUNT_ID, NATIVE_ASSET_ID),
      ).toBeNull();
    });

    it('preserves the native balance metadata', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      const metadata = {
        energy: { available: '400', limit: '500' },
        bandwidth: { available: '925', limit: '1000' },
        staking: {
          energy: '305',
          bandwidth: '206',
          rewards: '7',
          inLockPeriod: '11',
          readyForWithdrawal: '12',
        },
      };
      mockAssetsProvider.getAccountAssetsByIDs.mockResolvedValue({
        [NATIVE_ASSET_ID]: {
          ...buildControllerAsset(NATIVE_ASSET_ID, '1', {
            symbol: 'TRX',
            decimals: 6,
          }),
          balance: { amount: '1', metadata },
        },
      });

      expect(
        await assetsService.getAccountAssetByID(ACCOUNT_ID, NATIVE_ASSET_ID),
      ).toMatchObject({ balance: { amount: '1', metadata } });
    });
  });

  describe('getAccountAssetsByIDs', () => {
    it('returns an empty list for no asset IDs', async () => {
      const { assetsService, mockAssetsProvider } = createService();

      expect(
        await assetsService.getAccountAssetsByIDs(ACCOUNT_ID, []),
      ).toStrictEqual([]);
      expect(mockAssetsProvider.getAccountAssetsByIDs).not.toHaveBeenCalled();
    });

    it('returns assets in the requested order and nulls missing ones', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      const tokenId = `${Network.Mainnet}/trc20:TToken` as Caip19AssetId;
      mockAssetsProvider.getAccountAssetsByIDs.mockResolvedValue({
        [tokenId]: buildControllerAsset(tokenId, '2', {
          symbol: 'TOK',
          decimals: 2,
        }),
      });

      const result = await assetsService.getAccountAssetsByIDs(ACCOUNT_ID, [
        tokenId,
        NATIVE_ASSET_ID,
      ]);

      expect(mockAssetsProvider.getAccountAssetsByIDs).toHaveBeenCalledWith(
        ACCOUNT_ID,
        [tokenId, NATIVE_ASSET_ID],
      );
      expect(result).toStrictEqual([
        expect.objectContaining({ id: tokenId, balance: { amount: '2' } }),
        null,
      ]);
    });
  });

  describe('fetchAccountAssetsByIDs', () => {
    it('returns an empty list for no asset IDs', async () => {
      const { assetsService, mockAssetsProvider } = createService();

      expect(
        await assetsService.fetchAccountAssetsByIDs(mockAccount, []),
      ).toStrictEqual([]);
      expect(mockAssetsProvider.getAssets).not.toHaveBeenCalled();
    });

    it('force-fetches the controller assets for the requested scopes', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAssets.mockResolvedValue({
        [ACCOUNT_ID]: {
          [NATIVE_ASSET_ID]: buildControllerAsset(NATIVE_ASSET_ID, '3', {
            symbol: 'TRX',
            decimals: 6,
          }),
        },
      });

      const result = await assetsService.fetchAccountAssetsByIDs(mockAccount, [
        NATIVE_ASSET_ID,
      ]);

      expect(mockAssetsProvider.getAssets).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            id: ACCOUNT_ID,
            address: mockAccount.address,
            scopes: [Network.Mainnet],
          }),
        ],
        {
          chainIds: [Network.Mainnet],
          forceUpdate: true,
          bypassServerCache: true,
        },
      );
      expect(result).toStrictEqual([
        expect.objectContaining({
          id: NATIVE_ASSET_ID,
          balance: { amount: '3' },
        }),
      ]);
    });

    it('wraps controller failures in AssetFetchError', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAssets.mockRejectedValue(new Error('boom'));

      await expect(
        assetsService.fetchAccountAssetsByIDs(mockAccount, [NATIVE_ASSET_ID]),
      ).rejects.toBeInstanceOf(AssetFetchError);
    });
  });

  describe('fetchAccountAssetByID', () => {
    it('returns the single fetched asset', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAssets.mockResolvedValue({
        [ACCOUNT_ID]: {
          [NATIVE_ASSET_ID]: buildControllerAsset(NATIVE_ASSET_ID, '3'),
        },
      });

      expect(
        await assetsService.fetchAccountAssetByID(mockAccount, NATIVE_ASSET_ID),
      ).toMatchObject({ id: NATIVE_ASSET_ID, balance: { amount: '3' } });
    });

    it('returns null when the controller misses the asset', async () => {
      const { assetsService, mockAssetsProvider } = createService();
      mockAssetsProvider.getAssets.mockResolvedValue({});

      expect(
        await assetsService.fetchAccountAssetByID(mockAccount, NATIVE_ASSET_ID),
      ).toBeNull();
    });
  });

  describe('fetchAccountAssetsFromTrongrid', () => {
    it('builds native, TRC-10 and TRC-20 controller assets', async () => {
      const {
        assetsService,
        mockTrongridApiClient,
        mockTokenApiClient,
        mockTronHttpClient,
      } = createService();
      const now = Date.now();
      mockTrongridApiClient.getAccountInfoByAddress.mockResolvedValue({
        balance: 1_000_000,
        assetV2: [{ key: '1002000', value: '5' }],
        trc20: [{ TTokenAddress: '25' }],
        frozenV2: [{ amount: 300, type: 'ENERGY' }, { amount: 200 }],
        unfrozenV2: [
          { unfreeze_amount: 11, unfreeze_expire_time: now + 60_000 },
          { unfreeze_amount: 12, unfreeze_expire_time: now - 60_000 },
        ],
        account_resource: {
          delegated_frozenV2_balance_for_energy: 5,
          delegated_frozenV2_balance_for_bandwidth: 6,
        },
      } as never);
      mockTronHttpClient.getAccountResources.mockResolvedValue({
        EnergyLimit: 500,
        EnergyUsed: 100,
        freeNetLimit: 600,
        freeNetUsed: 50,
        NetLimit: 400,
        NetUsed: 25,
      });
      mockTronHttpClient.getReward.mockResolvedValue(7);
      mockTokenApiClient.getTokensMetadata.mockResolvedValue({
        [`${Network.Mainnet}/trc20:TTokenAddress`]: {
          fungible: true,
          name: 'Token',
          symbol: 'TOK',
          iconUrl: 'https://icon',
          units: [{ decimals: 2, symbol: 'TOK', name: 'Token' }],
        },
      } as never);

      const assets =
        await assetsService.fetchAccountAssetsFromTrongrid(mockAccount);

      expect(
        mockTrongridApiClient.getAccountInfoByAddress,
      ).toHaveBeenCalledWith(Network.Mainnet, mockAccount.address);
      expect(mockTronHttpClient.getAccountResources).toHaveBeenCalledWith(
        Network.Mainnet,
        mockAccount.address,
      );
      expect(mockTronHttpClient.getReward).toHaveBeenCalledWith(
        Network.Mainnet,
        mockAccount.address,
      );
      expect(assets).toStrictEqual([
        expect.objectContaining({
          id: NATIVE_ASSET_ID,
          chainId: Network.Mainnet,
          balance: {
            amount: '1',
            metadata: {
              energy: { available: '400', limit: '500' },
              bandwidth: { available: '925', limit: '1000' },
              staking: {
                energy: '305',
                bandwidth: '206',
                rewards: '7',
                inLockPeriod: '11',
                readyForWithdrawal: '12',
              },
            },
          },
          metadata: expect.objectContaining({ symbol: 'TRX', decimals: 6 }),
        }),
        expect.objectContaining({
          id: `${Network.Mainnet}/trc10:1002000`,
          balance: { amount: '5' },
        }),
        expect.objectContaining({
          id: `${Network.Mainnet}/trc20:TTokenAddress`,
          balance: { amount: '0.25' },
          metadata: expect.objectContaining({
            symbol: 'TOK',
            decimals: 2,
            image: 'https://icon',
          }),
        }),
      ] satisfies Asset[]);
    });

    it('falls back to the TRC-20 endpoint for inactive accounts', async () => {
      const { assetsService, mockTrongridApiClient } = createService();
      mockTrongridApiClient.getAccountInfoByAddress.mockRejectedValue(
        new TrongridAccountNotFoundError(),
      );
      mockTrongridApiClient.getTrc20BalancesByAddress.mockResolvedValue([
        { TTokenAddress: '10' },
      ]);

      const assets =
        await assetsService.fetchAccountAssetsFromTrongrid(mockAccount);

      expect(
        mockTrongridApiClient.getTrc20BalancesByAddress,
      ).toHaveBeenCalledWith(Network.Mainnet, mockAccount.address);
      expect(assets).toStrictEqual([
        expect.objectContaining({
          id: NATIVE_ASSET_ID,
          balance: {
            amount: '0',
            metadata: {
              energy: { available: '0', limit: '0' },
              bandwidth: { available: '0', limit: '0' },
              staking: {
                energy: '0',
                bandwidth: '0',
                rewards: '0',
                inLockPeriod: '0',
                readyForWithdrawal: '0',
              },
            },
          },
        }),
        expect.objectContaining({
          id: `${Network.Mainnet}/trc20:TTokenAddress`,
          balance: { amount: '10' },
        }),
      ]);
    });

    it('returns an empty TRC-20 list when the inactive-account fallback fails', async () => {
      const { assetsService, mockTrongridApiClient } = createService();
      const fallbackError = new Error('trc20 down');
      mockTrongridApiClient.getAccountInfoByAddress.mockRejectedValue(
        new TrongridAccountNotFoundError(),
      );
      mockTrongridApiClient.getTrc20BalancesByAddress.mockRejectedValue(
        fallbackError,
      );

      const assets =
        await assetsService.fetchAccountAssetsFromTrongrid(mockAccount);

      expect(mockLogger.warn).toHaveBeenCalledWith(
        '[🪙 AssetsService]',
        'Failed to fetch TRC20 balances for inactive account',
        { error: fallbackError, account: mockAccount, scope: Network.Mainnet },
      );
      expect(assets).toStrictEqual([
        expect.objectContaining({
          id: NATIVE_ASSET_ID,
          balance: expect.objectContaining({ amount: '0' }),
        }),
      ]);
    });

    it('ignores zero-value unfreezes and uses metadata symbol without units', async () => {
      const { assetsService, mockTrongridApiClient, mockTokenApiClient } =
        createService();
      const now = Date.now();
      mockTrongridApiClient.getAccountInfoByAddress.mockResolvedValue({
        balance: 0,
        trc20: [{ TTokenAddress: '5' }],
        unfrozenV2: [
          { unfreeze_amount: 0, unfreeze_expire_time: now + 60_000 },
          { unfreeze_amount: 3, unfreeze_expire_time: now + 60_000 },
        ],
      } as never);
      mockTokenApiClient.getTokensMetadata.mockResolvedValue({
        [`${Network.Mainnet}/trc20:TTokenAddress`]: {
          fungible: true,
          name: 'Token',
          symbol: 'TOK',
        },
      } as never);

      const assets =
        await assetsService.fetchAccountAssetsFromTrongrid(mockAccount);

      expect(
        assets.find(
          (asset) => asset.id === `${Network.Mainnet}/trc20:TTokenAddress`,
        ),
      ).toStrictEqual(
        expect.objectContaining({
          metadata: expect.objectContaining({ symbol: 'TOK', decimals: 0 }),
        }),
      );
      expect(
        readNativeBalanceMetadata(
          assets.find((asset) => asset.id === NATIVE_ASSET_ID),
        )?.staking,
      ).toStrictEqual({
        energy: '0',
        bandwidth: '0',
        rewards: '0',
        inLockPeriod: '3',
        readyForWithdrawal: '0',
      });
    });

    it('degrades resource and reward failures to zeroes', async () => {
      const { assetsService, mockTrongridApiClient, mockTronHttpClient } =
        createService();
      mockTrongridApiClient.getAccountInfoByAddress.mockResolvedValue({
        balance: 0,
      } as never);
      mockTronHttpClient.getAccountResources.mockRejectedValue(
        new Error('resources down'),
      );
      mockTronHttpClient.getReward.mockRejectedValue(new Error('reward down'));

      const assets =
        await assetsService.fetchAccountAssetsFromTrongrid(mockAccount);

      expect(readNativeBalanceMetadata(assets[0])).toStrictEqual({
        energy: { available: '0', limit: '0' },
        bandwidth: { available: '0', limit: '0' },
        staking: {
          energy: '0',
          bandwidth: '0',
          rewards: '0',
          inLockPeriod: '0',
          readyForWithdrawal: '0',
        },
      });
    });

    it('wraps unexpected account-info failures in AssetFetchError', async () => {
      const { assetsService, mockTrongridApiClient } = createService();
      mockTrongridApiClient.getAccountInfoByAddress.mockRejectedValue(
        new Error('grpc unavailable'),
      );

      await expect(
        assetsService.fetchAccountAssetsFromTrongrid(mockAccount),
      ).rejects.toBeInstanceOf(AssetFetchError);
    });
  });
});
