import type { Asset, Caip19AssetId } from '@metamask/assets-controller';
import type { KeyringAccount } from '@metamask/keyring-api';
import type { AssetsProvider, Logger } from '@metamask/snap-networks-utils';
import type { AssetMetadata } from '@metamask/snaps-sdk';

import type { TokenApiClient } from '../../clients/token-api/TokenApiClient';
import type { AccountResources } from '../../clients/tron-http';
import type { TronHttpClient } from '../../clients/tron-http/TronHttpClient';
import { TrongridAccountNotFoundError } from '../../clients/trongrid/errors';
import type { TrongridApiClient } from '../../clients/trongrid/TrongridApiClient';
import type { Trc20Balance, TronAccount } from '../../clients/trongrid/types';
import { isActiveNetwork, Networks } from '../../constants';
import type { Network } from '../../constants';
import { extractScopesFromAssetIds } from '../../utils/caip';
import { toUiAmount } from '../../utils/conversion';
import { AssetFetchError } from './errors';
import type { TokenCaipAssetType, TronNativeBalanceMetadata } from './types';
import { toInternalAccount } from './utils/toInternalAccount';

/**
 * Placeholder price for assets built by the on-chain fallback. The Snap does
 * not price fallback balances; the AssetsController and Price API own pricing.
 */
const UNPRICED_FUNGIBLE_ASSET = {
  assetPriceType: 'fungible',
  price: 0,
  lastUpdated: 0,
  usdPrice: 0,
} as const;

/**
 * Reads account assets from the AssetsController.
 *
 * The Snap no longer stores, syncs or derives assets locally. Every read is a
 * one-shot call to the AssetsController, which is the source of truth, and the
 * controller `Asset` is used directly by callers.
 */
export class AssetsService {
  readonly #logger: Logger;

  readonly #assetsProvider: AssetsProvider;

  readonly #trongridApiClient: TrongridApiClient;

  readonly #tronHttpClient: TronHttpClient;

  readonly #tokenApiClient: TokenApiClient;

  constructor({
    logger,
    assetsProvider,
    trongridApiClient,
    tronHttpClient,
    tokenApiClient,
  }: {
    logger: Logger;
    assetsProvider: AssetsProvider;
    trongridApiClient: TrongridApiClient;
    tronHttpClient: TronHttpClient;
    tokenApiClient: TokenApiClient;
  }) {
    this.#logger = logger.withPrefix('[🪙 AssetsService]');
    this.#assetsProvider = assetsProvider;
    this.#trongridApiClient = trongridApiClient;
    this.#tronHttpClient = tronHttpClient;
    this.#tokenApiClient = tokenApiClient;
  }

  async getAccountAssetByID(
    accountId: string,
    assetId: string,
  ): Promise<Asset | null> {
    // The singular `AssetsController:getAccountAssetByID` action resolves to
    // `undefined` when the asset is unknown, which the JSON-RPC engine rejects
    // ("Response has no error or result"). The batch action returns an object,
    // so it is safe across the Snap messenger for missing assets.
    const [asset] = await this.getAccountAssetsByIDs(accountId, [assetId]);

    return asset ?? null;
  }

  async getAccountAssetsByIDs(
    accountId: string,
    assetIds: string[],
  ): Promise<(Asset | null)[]> {
    if (assetIds.length === 0) {
      return [];
    }

    const assets = await this.#assetsProvider.getAccountAssetsByIDs(
      accountId,
      assetIds as Caip19AssetId[],
    );
    const assetsById = new Map<string, Asset>(
      Object.values(assets).map((asset) => [asset.id, asset]),
    );

    return assetIds.map((assetId) => assetsById.get(assetId) ?? null);
  }

  /**
   * Fetches a single fresh asset for the given asset ID.
   *
   * @param account - The keyring account to fetch the asset for.
   * @param assetId - CAIP-19 asset ID to resolve a fresh value for.
   * @returns The fresh asset, or `null` if it could not be resolved.
   */
  async fetchAccountAssetByID(
    account: KeyringAccount,
    assetId: Caip19AssetId,
  ): Promise<Asset | null> {
    const [asset] = await this.fetchAccountAssetsByIDs(account, [assetId]);
    return asset ?? null;
  }

  /**
   * Fetches fresh assets for the requested asset IDs, guaranteeing up-to-date
   * data for flows that act on-chain or display actionable values.
   *
   * @param account - The keyring account to fetch assets for.
   * @param assetIds - CAIP-19 asset IDs to resolve fresh values for.
   * @throws {@link AssetFetchError} When the controller fetch fails.
   * @returns Assets in the same order as the requested asset IDs, with `null`
   * for asset IDs that could not be resolved.
   */
  async fetchAccountAssetsByIDs(
    account: KeyringAccount,
    assetIds: Caip19AssetId[],
  ): Promise<(Asset | null)[]> {
    if (assetIds.length === 0) {
      return [];
    }

    const scopes = extractScopesFromAssetIds(assetIds);

    const controllerAssets = await this.#assetsProvider
      .getAssets([{ ...toInternalAccount(account), scopes }], {
        chainIds: scopes,
        forceUpdate: true,
        bypassServerCache: true,
      })
      .catch((error: unknown) => {
        throw error instanceof AssetFetchError
          ? error
          : new AssetFetchError(
              'Failed to fetch assets via the AssetsController',
              { cause: error },
            );
      });

    const assetsById = new Map<Caip19AssetId, Asset>(
      Object.values(controllerAssets[account.id] ?? {}).map((asset: Asset) => [
        asset.id,
        asset,
      ]),
    );

    return assetIds.map((assetId) => assetsById.get(assetId) ?? null);
  }

  /**
   * Fetches TRX, TRC-10 and TRC-20 balances straight from TronGrid.
   *
   * This is the last-resort fallback used only by the keyring
   * `getAccountAssets` and `getAccountBalances` methods, when the
   * AssetsController has no data yet. No asset is stored or emitted. The native
   * TRX asset carries the resource and staking metadata the Accounts API reports
   * on the TRX balance, so the AssetsController can keep rendering it.
   *
   * @param account - The keyring account to fetch assets for.
   * @throws {@link AssetFetchError} When the on-chain account cannot be read.
   * @returns The account's on-chain assets in controller format.
   */
  async fetchAccountAssetsFromTrongrid(
    account: KeyringAccount,
  ): Promise<Asset[]> {
    const activeScopes = account.scopes.filter(isActiveNetwork);
    const results = await Promise.all(
      activeScopes.map((scope) => this.#fetchScopeAssets(scope, account)),
    );

    return results.flat();
  }

  async #fetchScopeAssets(
    scope: Network,
    account: KeyringAccount,
  ): Promise<Asset[]> {
    const [accountInfoRequest, resourcesRequest, rewardsRequest] =
      await Promise.allSettled([
        this.#trongridApiClient.getAccountInfoByAddress(scope, account.address),
        this.#tronHttpClient.getAccountResources(scope, account.address),
        this.#tronHttpClient.getReward(scope, account.address),
      ]);

    const resources =
      resourcesRequest.status === 'fulfilled' ? resourcesRequest.value : {};
    const stakingRewards =
      rewardsRequest.status === 'fulfilled'
        ? Math.max(0, rewardsRequest.value)
        : 0;

    if (accountInfoRequest.status === 'rejected') {
      const reason: unknown = accountInfoRequest.reason;
      if (!(reason instanceof TrongridAccountNotFoundError)) {
        throw new AssetFetchError('Failed to fetch account info', {
          cause: reason,
        });
      }

      this.#logger.info(
        'Account not found on-chain, treating as inactive account',
        { account, scope },
      );

      const trc20Balances = await this.#trongridApiClient
        .getTrc20BalancesByAddress(scope, account.address)
        .catch((fallbackError: unknown) => {
          this.#logger.warn(
            'Failed to fetch TRC20 balances for inactive account',
            { error: fallbackError, account, scope },
          );
          return [];
        });

      return this.#buildAssets({
        scope,
        nativeBalance: 0,
        trc10Balances: [],
        trc20Balances,
        resources,
        stakingRewards,
      });
    }

    const accountInfo = accountInfoRequest.value;

    return this.#buildAssets({
      scope,
      nativeBalance: accountInfo.balance ?? 0,
      trc10Balances: accountInfo.assetV2 ?? [],
      trc20Balances: accountInfo.trc20 ?? [],
      resources,
      stakingRewards,
      accountInfo,
    });
  }

  async #buildAssets({
    scope,
    nativeBalance,
    trc10Balances,
    trc20Balances,
    resources,
    stakingRewards,
    accountInfo,
  }: {
    scope: Network;
    nativeBalance: number;
    trc10Balances: TronAccount['assetV2'];
    trc20Balances: Trc20Balance[];
    resources: AccountResources | Record<string, never>;
    stakingRewards: number;
    accountInfo?: TronAccount;
  }): Promise<Asset[]> {
    const trc10Assets = (trc10Balances ?? []).map((tokenObject) => ({
      id: `${scope}/trc10:${tokenObject.key}`,
      rawAmount: tokenObject.value?.toString() ?? '0',
      type: 'trc10' as const,
    }));

    const trc20Assets = trc20Balances.flatMap((tokenObject) =>
      Object.entries(tokenObject).map(([address, balance]) => ({
        id: `${scope}/trc20:${address}`,
        rawAmount: balance,
        type: 'trc20' as const,
      })),
    );

    const tokenMetadata = await this.#getTokensMetadata([
      ...trc10Assets.map((asset) => asset.id),
      ...trc20Assets.map((asset) => asset.id),
    ]);

    const { nativeToken } = Networks[scope];

    return [
      {
        id: nativeToken.id,
        chainId: scope,
        balance: {
          amount: toUiAmount(nativeBalance, nativeToken.decimals).toString(),
          metadata: this.#buildNativeMetadata({
            resources,
            stakingRewards,
            accountInfo,
          }),
        },
        metadata: {
          type: 'native',
          symbol: nativeToken.symbol,
          name: nativeToken.name,
          decimals: nativeToken.decimals,
          image: nativeToken.iconUrl,
        },
        price: UNPRICED_FUNGIBLE_ASSET,
        fiatValue: 0,
      },
      ...[...trc10Assets, ...trc20Assets].map((asset) =>
        this.#buildTokenAsset(scope, asset, tokenMetadata),
      ),
    ];
  }

  /**
   * Builds a controller asset for a TRC-10 or TRC-20 token from its on-chain
   * balance and the Token API metadata, when available.
   *
   * @param scope - The network the token lives on.
   * @param token - The token ID, raw balance and standard.
   * @param token.rawAmount - The balance in the token's smallest unit.
   * @param token.id - The CAIP-19 asset ID.
   * @param token.type - The Tron token standard (TRC-10 or TRC-20).
   * @param assetsMetadata - Token API metadata keyed by CAIP-19 asset ID.
   * @returns The token as a controller asset.
   */
  #buildTokenAsset(
    scope: Network,
    {
      id,
      rawAmount,
      type,
    }: { id: string; rawAmount: string; type: 'trc10' | 'trc20' },
    assetsMetadata: Record<string, AssetMetadata | null>,
  ): Asset {
    const tokenMetadata = assetsMetadata[id];
    const unit = tokenMetadata?.fungible ? tokenMetadata.units?.[0] : undefined;
    const symbol = unit?.symbol ?? tokenMetadata?.symbol ?? '';
    const decimals = unit?.decimals ?? 0;

    return {
      id: id as Caip19AssetId,
      chainId: scope,
      balance: {
        amount: toUiAmount(rawAmount, decimals).toString(),
      },
      metadata: {
        type,
        symbol,
        name: tokenMetadata?.fungible ? (tokenMetadata.name ?? symbol) : symbol,
        decimals,
        ...(tokenMetadata?.fungible && tokenMetadata.iconUrl
          ? { image: tokenMetadata.iconUrl }
          : {}),
      },
      price: UNPRICED_FUNGIBLE_ASSET,
      fiatValue: 0,
    };
  }

  /**
   * Builds the native TRX balance metadata in the same shape the Accounts API
   * reports and the AssetsController stores.
   *
   * @param options - Options object.
   * @param options.resources - On-chain energy and bandwidth resources.
   * @param options.stakingRewards - Unclaimed staking rewards in sun.
   * @param options.accountInfo - On-chain account, when it exists.
   * @returns The native balance metadata.
   */
  #buildNativeMetadata({
    resources,
    stakingRewards,
    accountInfo,
  }: {
    resources: AccountResources | Record<string, never>;
    stakingRewards: number;
    accountInfo?: TronAccount;
  }): TronNativeBalanceMetadata {
    const energyLimit = resources.EnergyLimit ?? 0;
    const energyUsed = resources.EnergyUsed ?? 0;
    const bandwidthLimit =
      (resources.freeNetLimit ?? 0) + (resources.NetLimit ?? 0);
    const bandwidthUsed =
      (resources.freeNetUsed ?? 0) + (resources.NetUsed ?? 0);

    let stakedEnergy = 0;
    let stakedBandwidth = 0;
    accountInfo?.frozenV2?.forEach((frozen) => {
      const amount = frozen.amount ?? 0;
      if (frozen.type === 'ENERGY') {
        stakedEnergy += amount;
      } else if (!frozen.type) {
        stakedBandwidth += amount;
      }
    });
    stakedEnergy +=
      accountInfo?.account_resource?.delegated_frozenV2_balance_for_energy ?? 0;
    stakedBandwidth +=
      accountInfo?.account_resource?.delegated_frozenV2_balance_for_bandwidth ??
      0;

    const now = Date.now();
    let inLockPeriod = 0;
    let readyForWithdrawal = 0;
    accountInfo?.unfrozenV2?.forEach((unfrozen) => {
      const amount = unfrozen.unfreeze_amount ?? 0;
      if (amount <= 0) {
        return;
      }

      if ((unfrozen.unfreeze_expire_time ?? 0) > now) {
        inLockPeriod += amount;
      } else {
        readyForWithdrawal += amount;
      }
    });

    return {
      energy: {
        available: Math.max(0, energyLimit - energyUsed).toString(),
        limit: energyLimit.toString(),
      },
      bandwidth: {
        available: Math.max(0, bandwidthLimit - bandwidthUsed).toString(),
        limit: bandwidthLimit.toString(),
      },
      staking: {
        energy: stakedEnergy.toString(),
        bandwidth: stakedBandwidth.toString(),
        rewards: stakingRewards.toString(),
        inLockPeriod: inLockPeriod.toString(),
        readyForWithdrawal: readyForWithdrawal.toString(),
      },
    };
  }

  async #getTokensMetadata(
    assetTypes: string[],
  ): Promise<Record<string, AssetMetadata | null>> {
    if (assetTypes.length === 0) {
      return {};
    }

    return this.#tokenApiClient.getTokensMetadata(
      assetTypes as TokenCaipAssetType[],
    );
  }
}
