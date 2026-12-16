import * as snapNetworksUtils from '@metamask/snap-networks-utils';
import {
  BaseConfigProvider,
  InMemoryCache,
} from '@metamask/snap-networks-utils';
import type { ICache, Serializable } from '@metamask/snap-networks-utils';

import { Network } from '../../constants';
import type { ConfigProvider } from '../../services/config';
import {
  ConfigStruct,
  ENVIRONMENT,
} from '../../services/config/ConfigProvider';
import nativeTransferWithoutTimestampMock from '../../services/transactions/mocks/trongrid/account-transactions/native-transfer-without-timestamp.json';
import nativeTransferMock from '../../services/transactions/mocks/trongrid/account-transactions/native-transfer.json';
import { fetchPolicyReporting } from '../../utils/analytics';
import { mockLogger } from '../../utils/mockLogger';
import { TronHttpClient } from '../tron-http/TronHttpClient';
import { TrongridApiClient } from './TrongridApiClient';
import type { Trc20Balance, TransactionInfo } from './types';

type WithTrongridApiClientCallback<ReturnValue> = (payload: {
  client: TrongridApiClient;
  configProvider: ConfigProvider;
  tronHttpClient: TronHttpClient;
  cache: ICache<Serializable>;
}) => Promise<ReturnValue> | ReturnValue;

type WithTrongridApiClientOptions = {
  options: {
    trongridBaseUrls?: Record<Network, string>;
    tronHttpBaseUrls?: Record<Network, string>;
  };
};

/**
 * Wraps tests for TrongridApiClient by creating a fresh client with all
 * dependencies and restoring `global.fetch` afterward.
 *
 * @param args - Either a callback, or an options bag + callback. Options allow
 * overriding base URLs. The callback receives the client and its dependencies.
 * @returns The return value of the callback.
 */
async function withTrongridApiClient<ReturnValue>(
  ...args:
    | [WithTrongridApiClientCallback<ReturnValue>]
    | [WithTrongridApiClientOptions, WithTrongridApiClientCallback<ReturnValue>]
): Promise<ReturnValue> {
  const [{ options = {} }, testFunction] =
    args.length === 2 ? args : [{}, args[0]];

  const defaultBaseUrls = {
    [Network.Mainnet]: 'https://api.trongrid.io',
    [Network.Nile]: 'https://nile.trongrid.io',
    [Network.Shasta]: 'https://api.shasta.trongrid.io',
  };

  const configProvider = new BaseConfigProvider(
    {
      ...ENVIRONMENT,
      trongridApi: {
        baseUrls: options.trongridBaseUrls ?? defaultBaseUrls,
      },
      tronHttpApi: {
        baseUrls: options.tronHttpBaseUrls ?? defaultBaseUrls,
      },
    },
    ConfigStruct,
  );

  const tronHttpClient = new TronHttpClient({ configProvider });
  const cache = new InMemoryCache(mockLogger);
  const client = new TrongridApiClient({
    configProvider,
    tronHttpClient,
    cache,
  });

  const originalFetch = global.fetch;
  try {
    return await testFunction({
      client,
      configProvider,
      tronHttpClient,
      cache,
    });
  } finally {
    global.fetch = originalFetch;
  }
}

describe('TrongridApiClient', () => {
  it('reports outages through the fetch policy of each network', async () => {
    const createFetchPolicySpy = vi.spyOn(
      snapNetworksUtils,
      'createFetchPolicy',
    );

    await withTrongridApiClient(() => {
      for (const network of Object.values(Network)) {
        expect(createFetchPolicySpy).toHaveBeenCalledWith(
          expect.objectContaining({
            service: 'trongrid',
            chainIdCaip: network,
            ...fetchPolicyReporting,
          }),
        );
      }
    });
  });

  describe('getTrc20BalancesByAddress', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const normalizeBalances = (balances: Trc20Balance[]): Trc20Balance[] =>
      balances.map((balance) => ({ ...balance }));

    it('fetches and returns TRC20 balances for an address', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const mockTrc20Balances: Trc20Balance[] = [
          { TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '24249143' },
          { TGPuQ7g7H8GsUEXhwvvJop4zCncurEh2ht: '88123456' },
        ];

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: mockTrc20Balances,
              success: true,

              meta: { at: 1770121997373, page_size: 4 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(normalizeBalances(result)).toStrictEqual(mockTrc20Balances);

        expect(global.fetch).toHaveBeenCalledWith(
          `https://api.trongrid.io/v1/accounts/${mockAddress}/trc20/balance`,
          expect.objectContaining({
            headers: expect.objectContaining({
              'Content-Type': 'application/json',
            }),
          }),
        );
      });
    });

    it('returns empty array when no TRC20 tokens are found', async () => {
      await withTrongridApiClient(async ({ client }) => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [],
              success: true,

              meta: { at: 1770121997373, page_size: 0 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toStrictEqual([]);
      });
    });

    it('returns empty array when data is undefined', async () => {
      await withTrongridApiClient(async ({ client }) => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              success: true,

              meta: { at: 1770121997373, page_size: 0 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toStrictEqual([]);
      });
    });

    it('throws error when network base URL is invalid', async () => {
      const invalidBaseUrls = {
        [Network.Mainnet]: 'https://api.trongrid.io',
        [Network.Nile]: '',
        [Network.Shasta]: '',
      };

      // The config struct rejects invalid URLs, so a client that receives
      // them must be built from a mock provider, bypassing validation —
      // the same way a misconfigured deployment would reach the client.
      const configProvider = {
        config: {
          trongridApi: { baseUrls: invalidBaseUrls },
          tronHttpApi: { baseUrls: invalidBaseUrls },
        },
      } as unknown as ConfigProvider;

      const tronHttpClient = new TronHttpClient({ configProvider });
      const client = new TrongridApiClient({
        configProvider,
        tronHttpClient,
        cache: new InMemoryCache(mockLogger),
      });

      await expect(
        client.getTrc20BalancesByAddress(Network.Nile, mockAddress),
      ).rejects.toThrow('Invalid URL format');
    });

    it('throws error when HTTP request fails', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const fetchMock = vi
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            // eslint-disable-next-line no-restricted-globals
            new Response('', { status: 500 }),
          )
          .mockResolvedValueOnce(
            // eslint-disable-next-line no-restricted-globals
            new Response('', { status: 500 }),
          )
          .mockResolvedValueOnce(
            // eslint-disable-next-line no-restricted-globals
            new Response('', { status: 500 }),
          )
          .mockResolvedValueOnce(
            // eslint-disable-next-line no-restricted-globals
            new Response('', { status: 500 }),
          );

        await expect(
          client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('HTTP error! status: 500');
        expect(fetchMock).toHaveBeenCalledTimes(4);
      });
    });

    it('does not retry 404 responses', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response('', { status: 404 }),
        );

        await expect(
          client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('HTTP error! status: 404');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    it('retries when reading the response body fails', async () => {
      await withTrongridApiClient(async ({ client }) => {
        // eslint-disable-next-line no-restricted-globals
        const failedResponse = new Response('', { status: 200 });
        vi.spyOn(failedResponse, 'text').mockRejectedValueOnce(
          new Error('Body failed'),
        );
        const fetchMock = vi
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(failedResponse)
          .mockResolvedValueOnce(
            // eslint-disable-next-line no-restricted-globals
            new Response(
              JSON.stringify({
                data: [],
                success: true,
                meta: { at: 1770121997373, page_size: 0 },
              }),
              { status: 200 },
            ),
          );

        expect(
          await client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress),
        ).toStrictEqual([]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
    });

    it('throws error when API returns success: false', async () => {
      await withTrongridApiClient(async ({ client }) => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [],
              success: false,

              meta: { at: 1770121997373, page_size: 0 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        await expect(
          client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('API request failed');
      });
    });

    it('works with different networks', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const mockTrc20Balances: Trc20Balance[] = [
          { TTestToken123: '1000000' },
        ];

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: mockTrc20Balances,
              success: true,

              meta: { at: 1770121997373, page_size: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTrc20BalancesByAddress(
          Network.Nile,
          mockAddress,
        );

        expect(normalizeBalances(result)).toStrictEqual(mockTrc20Balances);

        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining('nile.trongrid.io'),
          expect.any(Object),
        );
      });
    });

    it('validates TRC20 balance data structure', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const validBalances: Trc20Balance[] = [
          { TokenAddress1: '100' },
          { TokenAddress2: '200' },
        ];

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: validBalances,
              success: true,

              meta: { at: 1770121997373, page_size: 2 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toHaveLength(2);
        const normalizedBalances = normalizeBalances(result);
        expect(normalizedBalances[0]).toStrictEqual({ TokenAddress1: '100' });
        expect(normalizedBalances[1]).toStrictEqual({ TokenAddress2: '200' });
      });
    });
  });

  describe('getTransactionInfoByAddress', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const mockTx = nativeTransferMock as TransactionInfo;

    it('fetches transactions without a limit query parameter by default', async () => {
      await withTrongridApiClient(async ({ client }) => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [mockTx],
              success: true,

              meta: { at: 1770121997373, page_size: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTransactionInfoByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toHaveLength(1);

        expect(global.fetch).toHaveBeenCalledWith(
          `https://api.trongrid.io/v1/accounts/${mockAddress}/transactions`,
          expect.any(Object),
        );
      });
    });

    it('appends limit to the query string when options.limit is set', async () => {
      await withTrongridApiClient(async ({ client }) => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [mockTx],
              success: true,

              meta: { at: 1770121997373, page_size: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        await client.getTransactionInfoByAddress(Network.Mainnet, mockAddress, {
          limit: 1,
        });

        expect(global.fetch).toHaveBeenCalledWith(
          `https://api.trongrid.io/v1/accounts/${mockAddress}/transactions?limit=1`,
          expect.any(Object),
        );
      });
    });

    it('accepts legacy internal_transactions entries with optional fields omitted', async () => {
      await withTrongridApiClient(async ({ client }) => {
        // Example seen live on tx aaff541203021b7398bfd29e0eeb28417eab93e113f2bf504d2169d1b8161500,
        // where a legacy internal_transactions entry omitted data.call_value.
        const transactionWithSparseInternalTransaction = {
          ...mockTx,

          internal_transactions: [
            {
              data: {
                note: '63616c6c',
              },
            },
          ],
        };

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [transactionWithSparseInternalTransaction],
              success: true,

              meta: { at: 1770121997373, page_size: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTransactionInfoByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toHaveLength(1);
      });
    });

    it('accepts raw transactions when raw_data.timestamp is omitted', async () => {
      await withTrongridApiClient(async ({ client }) => {
        // Example seen live on tx c4e8c4a45830e882e92062ede0ecd09702c51e4732385b9cf33590d470b08357,
        // where Trongrid omitted raw_data.timestamp entirely.

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              data: [nativeTransferWithoutTimestampMock],
              success: true,

              meta: { at: 1770121997373, page_size: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        const result = await client.getTransactionInfoByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(result).toHaveLength(1);
      });
    });
  });

  describe('getChainParameters', () => {
    it('returns fresh parameters when persisted cache operations fail', async () => {
      await withTrongridApiClient(async ({ client, tronHttpClient, cache }) => {
        const chainParameters = [{ key: 'getTransactionFee', value: 1000 }];
        vi.spyOn(cache, 'get').mockRejectedValueOnce(
          new Error('Cache read failed'),
        );
        vi.spyOn(cache, 'set').mockRejectedValueOnce(
          new Error('Cache write failed'),
        );
        vi.spyOn(tronHttpClient, 'getChainParameters').mockResolvedValueOnce(
          chainParameters,
        );
        vi.spyOn(
          tronHttpClient,
          'getNextMaintenanceTime',
        ).mockResolvedValueOnce(Date.now() + 3_600_000);

        expect(await client.getChainParameters(Network.Mainnet)).toStrictEqual(
          chainParameters,
        );
      });
    });

    it('reuses the cache across client recreation and isolates networks', async () => {
      await withTrongridApiClient(
        async ({ client, configProvider, tronHttpClient, cache }) => {
          const mainnetParameters = [{ key: 'getTransactionFee', value: 1000 }];
          const nileParameters = [{ key: 'getTransactionFee', value: 2000 }];
          const getChainParameters = vi
            .spyOn(tronHttpClient, 'getChainParameters')
            .mockResolvedValueOnce(mainnetParameters)
            .mockResolvedValueOnce(nileParameters);
          vi.spyOn(tronHttpClient, 'getNextMaintenanceTime').mockResolvedValue(
            Date.now() + 3_600_000,
          );

          expect(
            await client.getChainParameters(Network.Mainnet),
          ).toStrictEqual(mainnetParameters);

          const recreatedClient = new TrongridApiClient({
            configProvider,
            tronHttpClient,
            cache,
          });

          expect(
            await recreatedClient.getChainParameters(Network.Mainnet),
          ).toStrictEqual(mainnetParameters);
          expect(
            await recreatedClient.getChainParameters(Network.Nile),
          ).toStrictEqual(nileParameters);
          expect(getChainParameters).toHaveBeenCalledTimes(2);
          expect(getChainParameters).toHaveBeenNthCalledWith(
            1,
            Network.Mainnet,
          );
          expect(getChainParameters).toHaveBeenNthCalledWith(2, Network.Nile);
        },
      );
    });

    it('refreshes a recreated client after the maintenance window', async () => {
      await withTrongridApiClient(
        async ({ client, configProvider, tronHttpClient, cache }) => {
          const now = 1_700_000_000_000;
          const maintenanceTime = now + 3_600_000;
          const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);
          const getChainParameters = vi
            .spyOn(tronHttpClient, 'getChainParameters')
            .mockResolvedValueOnce([{ key: 'getTransactionFee', value: 1000 }])
            .mockResolvedValueOnce([{ key: 'getTransactionFee', value: 2000 }]);
          vi.spyOn(tronHttpClient, 'getNextMaintenanceTime')
            .mockResolvedValueOnce(maintenanceTime)
            .mockResolvedValueOnce(maintenanceTime + 3_600_000);

          await client.getChainParameters(Network.Mainnet);
          dateNow.mockReturnValue(maintenanceTime + 1);

          const recreatedClient = new TrongridApiClient({
            configProvider,
            tronHttpClient,
            cache,
          });

          expect(
            await recreatedClient.getChainParameters(Network.Mainnet),
          ).toStrictEqual([{ key: 'getTransactionFee', value: 2000 }]);
          expect(getChainParameters).toHaveBeenCalledTimes(2);
          dateNow.mockRestore();
        },
      );
    });
  });

  describe('peekCachedChainParameters', () => {
    it('returns undefined when no chain parameters are cached for the scope', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const peeked = await client.peekCachedChainParameters(Network.Mainnet);

        expect(peeked).toBeUndefined();
      });
    });

    it('returns the last-known cached chain parameters populated by getChainParameters', async () => {
      const chainParameters = [
        { key: 'getTransactionFee', value: 1000 },
        { key: 'getEnergyFee', value: 100 },
      ];

      await withTrongridApiClient(async ({ client }) => {
        // getChainParameters issues two fetches: chain parameters first, then
        // next-maintenance-time (the cache TTL).

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(JSON.stringify({ chainParameter: chainParameters }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
          // eslint-disable-next-line no-restricted-globals
          new Response(
            JSON.stringify({
              // eslint-disable-next-line id-denylist
              num: Date.now() + 3_600_000,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

        // Populate the cache and capture exactly what was cached.
        const live = await client.getChainParameters(Network.Mainnet);
        const peeked = await client.peekCachedChainParameters(Network.Mainnet);

        // Peek must return exactly what the live call cached (same reference and
        // shape), without triggering another fetch.
        expect(peeked).toStrictEqual(live);
        expect(peeked).toHaveLength(chainParameters.length);
        expect(peeked?.[0]?.key).toBe('getTransactionFee');
        expect(peeked?.[0]?.value).toBe(1000);
        expect(peeked?.[1]?.key).toBe('getEnergyFee');
        expect(peeked?.[1]?.value).toBe(100);
      });
    });
  });

  describe('request cache', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';

    it('serves identical requests from the cache within the TTL', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const mockTrc20Balances: Trc20Balance[] = [
          { TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '24249143' },
        ];
        const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
          async () =>
            // eslint-disable-next-line no-restricted-globals
            new Response(
              JSON.stringify({
                data: mockTrc20Balances,
                success: true,
                meta: { at: 1770121997373, page_size: 4 },
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              },
            ),
        );

        const first = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );
        const cached = await client.getTrc20BalancesByAddress(
          Network.Mainnet,
          mockAddress,
        );

        expect(first).toStrictEqual(mockTrc20Balances);
        expect(cached).toStrictEqual(mockTrc20Balances);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    it('refetches identical requests after the cache TTL elapses', async () => {
      vi.useFakeTimers();
      try {
        await withTrongridApiClient(async ({ client }) => {
          const mockTrc20Balances: Trc20Balance[] = [
            { TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '24249143' },
          ];
          const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
            async () =>
              // eslint-disable-next-line no-restricted-globals
              new Response(
                JSON.stringify({
                  data: mockTrc20Balances,
                  success: true,
                  meta: { at: 1770121997373, page_size: 4 },
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
          );

          await client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress);
          vi.advanceTimersByTime(5_001);
          await client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress);

          expect(fetchMock).toHaveBeenCalledTimes(2);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not deduplicate different requests', async () => {
      await withTrongridApiClient(async ({ client }) => {
        const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
          async () =>
            // eslint-disable-next-line no-restricted-globals
            new Response(
              JSON.stringify({
                data: [],
                success: true,
                meta: { at: 1770121997373, page_size: 4 },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        await Promise.all([
          client.getTrc20BalancesByAddress(Network.Mainnet, mockAddress),
          client.getTrc20BalancesByAddress(Network.Nile, mockAddress),
        ]);

        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('getAccountInfoByAddress', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const account = { address: mockAddress, balance: 1_000_000 };
    const meta = { at: 1770121997373, page_size: 1 };

    const respondWith = (body: unknown): void => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        // eslint-disable-next-line no-restricted-globals
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    it('returns the first account from a successful response', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [account], success: true, meta });

        expect(
          await client.getAccountInfoByAddress(Network.Mainnet, mockAddress),
        ).toStrictEqual(account);
      });
    });

    it('throws when the API reports failure', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [], success: false, meta });

        await expect(
          client.getAccountInfoByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('API request failed');
      });
    });

    it('throws when the account does not exist', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [], success: true, meta });

        await expect(
          client.getAccountInfoByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('Account not found');
      });
    });

    it('rejects responses with an invalid meta block', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [account], success: true, meta: {} });

        await expect(
          client.getAccountInfoByAddress(Network.Mainnet, mockAddress),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });

  describe('getTransactionInfoByAddress failures', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const meta = { at: 1770121997373, page_size: 1 };

    const respondWith = (body: unknown): void => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        // eslint-disable-next-line no-restricted-globals
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    it('throws when the API reports failure', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [], success: false, meta });

        await expect(
          client.getTransactionInfoByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('API request failed');
      });
    });

    it('throws when the data field is missing', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ success: true, meta });

        await expect(
          client.getTransactionInfoByAddress(Network.Mainnet, mockAddress),
        ).rejects.toThrow('API request failed');
      });
    });
  });

  describe('getContractTransactionInfoByAddress', () => {
    const mockAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const meta = { at: 1770121997373, page_size: 1 };
    const contractTx = {
      transaction_id: 'tx-id',
      token_info: {
        symbol: 'USDT',
        address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
        decimals: 6,
        name: 'Tether USD',
      },
      block_timestamp: 1770121997373,
      from: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
      to: 'TFDP1vFeSYPT6FUznL7zUjhg5X7p2AA8vw',
      type: 'Transfer',
      value: '1000000',
    };

    const respondWith = (body: unknown): void => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        // eslint-disable-next-line no-restricted-globals
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    it('returns TRC20 contract transactions for an address', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [contractTx], success: true, meta });

        expect(
          await client.getContractTransactionInfoByAddress(
            Network.Mainnet,
            mockAddress,
          ),
        ).toStrictEqual([contractTx]);
      });
    });

    it('throws when the API reports failure', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ data: [], success: false, meta });

        await expect(
          client.getContractTransactionInfoByAddress(
            Network.Mainnet,
            mockAddress,
          ),
        ).rejects.toThrow('API request failed');
      });
    });

    it('throws when the data field is missing', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({ success: true, meta });

        await expect(
          client.getContractTransactionInfoByAddress(
            Network.Mainnet,
            mockAddress,
          ),
        ).rejects.toThrow('API request failed');
      });
    });

    it('rejects malformed contract transaction entries', async () => {
      await withTrongridApiClient(async ({ client }) => {
        respondWith({
          data: [{ ...contractTx, value: undefined }],
          success: true,
          meta,
        });

        await expect(
          client.getContractTransactionInfoByAddress(
            Network.Mainnet,
            mockAddress,
          ),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });

  it('rejects TRC20 balance responses with an invalid meta block', async () => {
    await withTrongridApiClient(async ({ client }) => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        // eslint-disable-next-line no-restricted-globals
        new Response(JSON.stringify({ data: [], success: true, meta: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(
        client.getTrc20BalancesByAddress(
          Network.Mainnet,
          'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
        ),
      ).rejects.toBeInstanceOf(Error);
    });
  });
});
