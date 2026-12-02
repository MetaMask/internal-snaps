import type {
  AssetsProvider,
  ExtendedKeyringAccount,
  ICache,
  Serializable,
} from '@metamask/snap-networks-utils';
import type { FungibleAssetMetadata } from '@metamask/snaps-sdk';
import type { CaipAssetType, CaipChainId } from '@metamask/utils';
import { Duration } from '@metamask/utils';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import type { Address } from '@solana/kit';
import { address as asAddress } from '@solana/kit';
import { BigNumber } from 'bignumber.js';

import type { AssetEntity, NativeAsset, TokenAsset } from '../../../entities';
import type { TokenApiClient } from '../../clients/token-api-client/TokenApiClient';
import type { Network } from '../../constants/solana';
import { SolanaCaip19Tokens } from '../../constants/solana';
import { useCache } from '../../utils/caching';
import { fromTokenUnits } from '../../utils/fromTokenUnit';
import { tokenAddressToCaip19 } from '../../utils/tokenAddressToCaip19';
import type { ConfigProvider } from '../config';
import type { SolanaConnection } from '../connection';
import type { AssetMetadata } from './types';
import { mapControllerAsset } from './utils/mapControllerAsset';

/**
 * The fields of a token account that the service uses, kept serializable so
 * the token account lookups can be cached.
 */
type TokenAccountWithMetadata = {
  scope: Network;
  assetType: ReturnType<typeof tokenAddressToCaip19>;
  mint: string;
  amount: string;
  decimals: number;
  uiAmountString: string | null;
} & Serializable;

/**
 * Reads assets from the AssetsController, which owns all Solana asset state.
 * The live RPC fetch is the fallback for the keyring asset methods.
 */
export class AssetsService {
  readonly #configProvider: ConfigProvider;

  readonly #assetsProvider: AssetsProvider;

  readonly #connection: SolanaConnection;

  readonly #tokenApiClient: TokenApiClient;

  readonly #cache: ICache<Serializable>;

  public static readonly cacheTtlsMilliseconds = {
    tokenAccountsByOwner: 5 * Duration.Second,
  };

  constructor({
    configProvider,
    assetsProvider,
    connection,
    tokenApiClient,
    cache,
  }: {
    configProvider: ConfigProvider;
    assetsProvider: AssetsProvider;
    connection: SolanaConnection;
    tokenApiClient: TokenApiClient;
    cache: ICache<Serializable>;
  }) {
    this.#configProvider = configProvider;
    this.#assetsProvider = assetsProvider;
    this.#connection = connection;
    this.#tokenApiClient = tokenApiClient;
    this.#cache = cache;
  }

  /**
   * Returns a single account asset by CAIP-19 ID, or `null` if missing.
   *
   * @param accountId - Keyring account ID.
   * @param assetId - CAIP-19 asset ID.
   * @returns The mapped asset, or `null` when missing.
   */
  async getAccountAssetByID(
    accountId: string,
    assetId: CaipAssetType,
  ): Promise<AssetEntity | null> {
    const asset = await this.#assetsProvider.getAccountAssetByID(
      accountId,
      assetId,
    );

    return asset ? mapControllerAsset(accountId, asset) : null;
  }

  /**
   * Returns account assets for the given CAIP-19 IDs, keyed by asset ID.
   * Missing assets are `null`.
   *
   * @param accountId - Keyring account ID.
   * @param assetIds - CAIP-19 asset IDs to resolve.
   * @returns Assets keyed by CAIP-19 ID, `null` when missing.
   */
  async getAccountAssetsByIDs(
    accountId: string,
    assetIds: CaipAssetType[],
  ): Promise<Record<CaipAssetType, AssetEntity | null>> {
    if (assetIds.length === 0) {
      return {};
    }

    const assets = await this.#assetsProvider.getAccountAssetsByIDs(
      accountId,
      assetIds,
    );

    return Object.fromEntries(
      assetIds.map((assetId) => {
        const asset = assets[assetId];
        return [assetId, asset ? mapControllerAsset(accountId, asset) : null];
      }),
    );
  }

  /**
   * Returns account assets for the given Solana scope.
   *
   * @param scope - CAIP-2 chain ID to filter results.
   * @param accountId - Keyring account ID.
   * @returns The account assets on the scope.
   */
  async getAccountAssetsByScope(
    scope: CaipChainId,
    accountId: string,
  ): Promise<AssetEntity[]> {
    const assets = await this.#assetsProvider.getAccountAssetsByScope(
      scope,
      accountId,
    );

    return Object.values(assets).map((asset) =>
      mapControllerAsset(accountId, asset),
    );
  }

  /**
   * Returns assets for an account across all active Solana networks.
   *
   * @param accountId - Keyring account ID.
   * @returns The account assets across active networks.
   */
  async getAccountAssets(accountId: string): Promise<AssetEntity[]> {
    const scopes = await this.#configProvider.getActiveNetworks();
    const assets = await Promise.all(
      scopes.map(async (scope) =>
        this.getAccountAssetsByScope(scope, accountId),
      ),
    );

    return assets.flat();
  }

  /**
   * Returns asset metadata from the AssetsController, keyed by CAIP-19 ID.
   * Assets the controller does not know about are `null`.
   *
   * @param assetTypes - CAIP-19 asset IDs to resolve metadata for.
   * @returns Metadata keyed by CAIP-19 ID, `null` when unavailable.
   */
  async getAssetsMetadata(
    assetTypes: CaipAssetType[],
  ): Promise<Record<CaipAssetType, AssetMetadata | null>> {
    const entries = await Promise.all(
      assetTypes.map(async (assetType) => {
        try {
          const metadata =
            await this.#assetsProvider.getAssetMetadata(assetType);

          if (!metadata) {
            return [assetType, null] as const;
          }

          return [
            assetType,
            {
              name: metadata.name,
              symbol: metadata.symbol,
              fungible: true,
              iconUrl: metadata.image ?? '',
              units: [
                {
                  name: metadata.name,
                  symbol: metadata.symbol,
                  decimals: metadata.decimals,
                },
              ],
            } satisfies FungibleAssetMetadata,
          ] as const;
        } catch {
          return [assetType, null] as const;
        }
      }),
    );

    return Object.fromEntries(entries);
  }

  /**
   * Fetches all live assets and balances for the given account from the
   * Solana RPC nodes. The fallback path for live asset fetching, used by the
   * keyring asset methods when the AssetsController cannot serve them. It
   * fails as a whole when an RPC call fails, so a partial or empty result is
   * never mistaken for the real balances.
   *
   * @param account - The account to fetch live assets for.
   * @returns The live assets and balances of the account.
   */
  async fetchAccountAssetsFromRpc(
    account: ExtendedKeyringAccount,
  ): Promise<AssetEntity[]> {
    const scopes = await this.#configProvider.getActiveNetworks();

    const [nativeAssets, tokenAccounts] = await Promise.all([
      Promise.all(
        scopes.map(async (scope) => this.#fetchNativeAsset(account, scope)),
      ),
      this.#fetchTokenAccountsMultiple(account, scopes),
    ]);

    let tokenMetadata: Record<string, FungibleAssetMetadata | undefined> = {};
    try {
      tokenMetadata = await this.#tokenApiClient.getTokensMetadata(
        tokenAccounts.map(({ assetType }) => assetType),
      );
    } catch {
      // The symbols are cosmetic: serve live balances even when the Token API
      // is unavailable.
    }

    const tokenAssetsByKey = new Map<string, TokenAsset>();

    for (const {
      assetType,
      scope,
      mint,
      amount,
      decimals,
      uiAmountString,
    } of tokenAccounts) {
      const key = `${scope}:${mint}`;
      const existingAsset = tokenAssetsByKey.get(key);
      const uiAmount = uiAmountString ?? fromTokenUnits(amount, decimals);

      if (existingAsset) {
        existingAsset.rawAmount = (
          BigInt(existingAsset.rawAmount) + BigInt(amount)
        ).toString();
        existingAsset.uiAmount = new BigNumber(existingAsset.uiAmount)
          .plus(uiAmount)
          .toFixed();
        continue;
      }

      tokenAssetsByKey.set(key, {
        assetType,
        keyringAccountId: account.id,
        network: scope,
        mint,
        symbol: tokenMetadata[assetType]?.symbol ?? 'UNKNOWN',
        decimals,
        rawAmount: amount,
        uiAmount,
      });
    }

    return [...nativeAssets, ...tokenAssetsByKey.values()];
  }

  async #fetchNativeAsset(
    account: ExtendedKeyringAccount,
    scope: Network,
  ): Promise<NativeAsset> {
    const { value } = await this.#connection
      .getRpc(scope)
      .getBalance(asAddress(account.address))
      .send();

    return {
      assetType: `${scope}/${SolanaCaip19Tokens.SOL}`,
      keyringAccountId: account.id,
      network: scope,
      address: account.address,
      symbol: 'SOL',
      decimals: 9,
      rawAmount: value.toString(),
      uiAmount: fromTokenUnits(value, 9),
    };
  }

  async #fetchTokenAccountsMultiple(
    account: ExtendedKeyringAccount,
    scopes: Network[],
  ): Promise<TokenAccountWithMetadata[]> {
    const fetchTokenAccountsCached = useCache<
      [ExtendedKeyringAccount, Address, Network],
      TokenAccountWithMetadata[]
    >(this.#fetchTokenAccounts.bind(this), this.#cache, {
      functionName: 'AssetsService:fetchTokenAccounts',
      ttlMilliseconds: AssetsService.cacheTtlsMilliseconds.tokenAccountsByOwner,
      generateCacheKey: (functionName, args) => {
        const [owner, programId, scope] = args as [
          ExtendedKeyringAccount,
          Address,
          Network,
        ];
        return `${functionName}:${owner.id}:${programId}:${scope}`;
      },
    });

    const programIds = [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS];
    const combinations = programIds.flatMap((programId) =>
      scopes.map((scope) => ({ programId, scope })),
    );

    const responses = await Promise.all(
      combinations.map(async ({ programId, scope }) =>
        fetchTokenAccountsCached(account, programId, scope),
      ),
    );

    return responses.flat();
  }

  async #fetchTokenAccounts(
    account: ExtendedKeyringAccount,
    programId: Address,
    scope: Network,
  ): Promise<TokenAccountWithMetadata[]> {
    const response = await this.#connection
      .getRpc(scope)
      .getTokenAccountsByOwner(
        asAddress(account.address),
        { programId },
        { encoding: 'jsonParsed' },
      )
      .send();

    return response.value.map((token) => {
      const { mint, tokenAmount } = token.account.data.parsed.info;

      return {
        scope,
        assetType: tokenAddressToCaip19(scope, mint),
        mint,
        amount: tokenAmount.amount,
        decimals: tokenAmount.decimals,
        uiAmountString: tokenAmount.uiAmountString,
      };
    });
  }
}
