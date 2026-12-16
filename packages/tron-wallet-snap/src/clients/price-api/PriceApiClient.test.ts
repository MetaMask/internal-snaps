/* eslint-disable @typescript-eslint/no-non-null-assertion */
import type { CaipAssetType } from '@metamask/keyring-api';
import type {
  ICache,
  Logger,
  Serializable,
} from '@metamask/snap-networks-utils';
import * as snapNetworksUtils from '@metamask/snap-networks-utils';
import { InMemoryCache } from '@metamask/snap-networks-utils';
import { cloneDeep } from 'lodash';
import type { Mock } from 'vitest';

import { KnownCaip19Id } from '../../constants';
import type { ConfigProvider } from '../../services/config';
import { fetchPolicyReporting } from '../../utils/analytics';
import { mockLogger } from '../../utils/mockLogger';
import { PriceApiClient } from './PriceApiClient';
import type { SpotPrices } from './types';

type PriceApiClientSetup = {
  client: PriceApiClient;
  mockCache: ICache<Serializable>;
  mockFetch: Mock;
};

/**
 * Creates a Price API client and executes a test with its isolated dependencies.
 *
 * @param testFn - The test body receiving the client, fetch mock, and cache.
 * @returns Whatever the test function returns.
 */
async function withPriceApiClient(
  testFn: (setup: PriceApiClientSetup) => void | Promise<void>,
): Promise<void> {
  const mockFetch = vi.fn();
  const logger = mockLogger as unknown as Logger;

  const mockConfigProvider: ConfigProvider = {
    config: {
      priceApi: {
        baseUrl: 'https://some-mock-url.com',
        chunkSize: 50,
        cacheTtlsMilliseconds: {
          spotPrices: 0,
        },
      },
    },
  } as ConfigProvider;

  const mockCache = new InMemoryCache(logger);
  const client = new PriceApiClient(
    mockConfigProvider,
    mockCache,
    mockFetch,
    logger,
  );

  await testFn({ client, mockCache, mockFetch });
}

describe('PriceApiClient', () => {
  describe('constructor', () => {
    it('reports outages through the fetch policy', async () => {
      const createFetchPolicySpy = vi.spyOn(
        snapNetworksUtils,
        'createFetchPolicy',
      );

      await withPriceApiClient(() => {
        expect(createFetchPolicySpy).toHaveBeenCalledWith(
          expect.objectContaining({
            service: 'price_api',
            ...fetchPolicyReporting,
          }),
        );
      });
    });
  });

  describe('getMultipleSpotPrices', () => {
    const mockResponse: SpotPrices = {
      [KnownCaip19Id.TrxMainnet]: {
        id: 'tron',
        price: 0.123456789,
        marketCap: 1234567890.123456,
        allTimeHigh: 0.5,
        allTimeLow: 0.01,
        totalVolume: 123456789.123456,
        high1d: 0.13,
        low1d: 0.12,
        circulatingSupply: 1000000000,
        dilutedMarketCap: 1234567890.123456,
        marketCapPercentChange1d: 1.5,
        priceChange1d: 0.01,
        pricePercentChange1h: 0.5,
        pricePercentChange1d: 1.0,
        pricePercentChange7d: -2.0,
        pricePercentChange14d: 3.0,
        pricePercentChange30d: -1.0,
        pricePercentChange200d: 10.0,
        pricePercentChange1y: 20.0,
        bondingCurveProgressPercent: null,
        liquidity: null,
        totalSupply: null,
        holderCount: null,
        isMutable: null,
      },
      [KnownCaip19Id.UsdtMainnet]: {
        id: 'tether',
        price: 1.0,
        marketCap: 1000000000.0,
        allTimeHigh: 1.1,
        allTimeLow: 0.9,
        totalVolume: 50000000.0,
        high1d: 1.01,
        low1d: 0.99,
        circulatingSupply: 1000000000,
        dilutedMarketCap: 1000000000.0,
        marketCapPercentChange1d: 0.1,
        priceChange1d: 0.001,
        pricePercentChange1h: 0.01,
        pricePercentChange1d: 0.1,
        pricePercentChange7d: 0.0,
        pricePercentChange14d: 0.0,
        pricePercentChange30d: 0.0,
        pricePercentChange200d: 0.0,
        pricePercentChange1y: 0.0,
        bondingCurveProgressPercent: null,
        liquidity: null,
        totalSupply: null,
        holderCount: null,
        isMutable: null,
      },
    };

    describe('when the data is not cached', () => {
      it('fetches multiple spot prices successfully', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi.fn().mockResolvedValueOnce(JSON.stringify(mockResponse)),
          });

          const result = await client.getMultipleSpotPrices([
            KnownCaip19Id.TrxMainnet,
            KnownCaip19Id.UsdtMainnet,
          ]);

          expect(mockFetch).toHaveBeenCalledWith(
            'https://some-mock-url.com/v3/spot-prices?vsCurrency=usd&assetIds=tron%3A728126428%2Fslip44%3A195%2Ctron%3A728126428%2Ftrc20%3ATR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t&includeMarketData=true',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
          );
          expect(result).toStrictEqual(mockResponse);
        });
      });

      it('skips assets the Price API cannot price', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi.fn().mockResolvedValueOnce(
              JSON.stringify({
                [KnownCaip19Id.TrxMainnet]:
                  mockResponse[KnownCaip19Id.TrxMainnet]!,
              }),
            ),
          });

          const result = await client.getMultipleSpotPrices([
            KnownCaip19Id.TrxMainnet,
            KnownCaip19Id.BandwidthMainnet,
            KnownCaip19Id.EnergyMainnet,
          ]);

          expect(mockFetch).toHaveBeenCalledWith(
            'https://some-mock-url.com/v3/spot-prices?vsCurrency=usd&assetIds=tron%3A728126428%2Fslip44%3A195&includeMarketData=true',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
          );
          expect(result).toStrictEqual({
            [KnownCaip19Id.TrxMainnet]: mockResponse[KnownCaip19Id.TrxMainnet]!,
          });
        });
      });

      it('does not call the Price API when no asset is priceable', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          expect(
            await client.getMultipleSpotPrices([
              KnownCaip19Id.BandwidthMainnet,
              KnownCaip19Id.EnergyMainnet,
            ]),
          ).toStrictEqual({});
          expect(mockFetch).not.toHaveBeenCalled();
        });
      });

      it('logs and throws an error if fetch fails', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          const mockError = new Error('Fetch failed');
          mockFetch.mockRejectedValue(mockError);

          await expect(
            client.getMultipleSpotPrices([
              KnownCaip19Id.TrxMainnet,
              KnownCaip19Id.UsdtMainnet,
            ]),
          ).rejects.toThrow('Fetch failed');
          expect(mockLogger.error).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'Fetch failed' }),
            'Error fetching spot prices',
          );
        });
      });

      it('throws an error if response is not ok', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockResolvedValueOnce({
            ok: false,
            status: 404,
          });

          await expect(
            client.getMultipleSpotPrices([
              KnownCaip19Id.TrxMainnet,
              KnownCaip19Id.UsdtMainnet,
            ]),
          ).rejects.toThrow('HTTP error! status: 404');
          expect(mockLogger.error).toHaveBeenCalledWith(
            expect.any(Error),
            'Error fetching spot prices',
          );
        });
      });

      it('fetches spot price with custom vsCurrency', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi.fn().mockResolvedValueOnce(JSON.stringify(mockResponse)),
          });

          await client.getMultipleSpotPrices(
            [KnownCaip19Id.TrxMainnet, KnownCaip19Id.UsdtMainnet],
            'eur',
          );

          expect(mockFetch).toHaveBeenCalledWith(
            'https://some-mock-url.com/v3/spot-prices?vsCurrency=eur&assetIds=tron%3A728126428%2Fslip44%3A195%2Ctron%3A728126428%2Ftrc20%3ATR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t&includeMarketData=true',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
          );
        });
      });

      it('handles malformed JSON response', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi.fn().mockResolvedValueOnce('Invalid JSON'),
          });

          await expect(
            client.getMultipleSpotPrices([
              KnownCaip19Id.TrxMainnet,
              KnownCaip19Id.UsdtMainnet,
            ]),
          ).rejects.toThrow('Invalid JSON');
          expect(mockLogger.error).toHaveBeenCalledWith(
            expect.any(Error),
            'Error fetching spot prices',
          );
        });
      });

      it('handles network timeout', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch.mockRejectedValue(new Error('Network timeout'));

          await expect(
            client.getMultipleSpotPrices([
              KnownCaip19Id.TrxMainnet,
              KnownCaip19Id.UsdtMainnet,
            ]),
          ).rejects.toThrow('Network timeout');
          expect(mockLogger.error).toHaveBeenCalledWith(
            expect.any(Error),
            'Error fetching spot prices',
          );
        });
      });

      it('retries when reading the response body fails', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          mockFetch
            .mockResolvedValueOnce({
              ok: true,
              text: vi.fn().mockRejectedValueOnce(new Error('Body failed')),
            })
            .mockResolvedValueOnce({
              ok: true,
              text: vi.fn().mockResolvedValueOnce(JSON.stringify(mockResponse)),
            });

          expect(
            await client.getMultipleSpotPrices([
              KnownCaip19Id.TrxMainnet,
              KnownCaip19Id.UsdtMainnet,
            ]),
          ).toStrictEqual(mockResponse);
          expect(mockFetch).toHaveBeenCalledTimes(2);
        });
      });

      it('throws when malformed response from the Price API', async () => {
        await withPriceApiClient(async ({ client, mockFetch }) => {
          const mockMalformedResponse = cloneDeep(mockResponse);
          mockMalformedResponse[KnownCaip19Id.TrxMainnet]!.price = -999; // Price must be a positive number

          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi
              .fn()
              .mockResolvedValueOnce(JSON.stringify(mockMalformedResponse)),
          });

          await expect(
            client.getMultipleSpotPrices([KnownCaip19Id.TrxMainnet]),
          ).rejects.toThrow(
            'At path: tron:728126428/slip44:195.price -- Expected a number greater than or equal to 0 but received `-999`',
          );
        });
      });
    });

    describe('when the data is fully cached', () => {
      it('returns the cached data', async () => {
        await withPriceApiClient(async ({ client, mockCache, mockFetch }) => {
          const cachedData = {
            'PriceApiClient:getMultipleSpotPrices:tron:728126428/slip44:195:usd':
              mockResponse[KnownCaip19Id.TrxMainnet]!,
            'PriceApiClient:getMultipleSpotPrices:tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t:usd':
              mockResponse[KnownCaip19Id.UsdtMainnet]!,
          };
          vi.spyOn(mockCache, 'mget').mockResolvedValueOnce(cachedData);
          vi.spyOn(mockCache, 'mset').mockResolvedValueOnce(undefined);

          const result = await client.getMultipleSpotPrices([
            KnownCaip19Id.TrxMainnet,
            KnownCaip19Id.UsdtMainnet,
          ]);

          expect(result).toStrictEqual(mockResponse);
          expect(mockFetch).not.toHaveBeenCalled();
          expect(mockCache.mset).not.toHaveBeenCalled();
        });
      });
    });

    describe('when the cache returns an unexpected key', () => {
      it('throws an invalid cache key error', async () => {
        await withPriceApiClient(async ({ client, mockCache }) => {
          vi.spyOn(mockCache, 'mget').mockResolvedValueOnce({
            INVALID_KEY: mockResponse[KnownCaip19Id.TrxMainnet]!,
          });

          await expect(
            client.getMultipleSpotPrices([KnownCaip19Id.TrxMainnet]),
          ).rejects.toThrow('Invalid cache key');
        });
      });
    });

    describe('when the data is partially cached', () => {
      it('returns the cached data', async () => {
        await withPriceApiClient(async ({ client, mockCache, mockFetch }) => {
          // Only the first token is cached, we will need to fetch the second one
          const cachedData = {
            'PriceApiClient:getMultipleSpotPrices:tron:728126428/slip44:195:usd':
              mockResponse[KnownCaip19Id.TrxMainnet]!,
          };
          vi.spyOn(mockCache, 'mget').mockResolvedValueOnce(cachedData);
          vi.spyOn(mockCache, 'mset').mockResolvedValueOnce(undefined);
          mockFetch.mockResolvedValueOnce({
            ok: true,
            text: vi.fn().mockResolvedValueOnce(
              JSON.stringify({
                [KnownCaip19Id.UsdtMainnet]:
                  mockResponse[KnownCaip19Id.UsdtMainnet]!,
              }),
            ),
          });

          const result = await client.getMultipleSpotPrices([
            KnownCaip19Id.TrxMainnet,
            KnownCaip19Id.UsdtMainnet,
          ]);

          expect(result).toStrictEqual(mockResponse);

          // We should have fetched the second token only
          expect(mockFetch).toHaveBeenCalledWith(
            'https://some-mock-url.com/v3/spot-prices?vsCurrency=usd&assetIds=tron%3A728126428%2Ftrc20%3ATR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t&includeMarketData=true',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
          );

          // The second token should be added to the cache
          expect(mockCache.mset).toHaveBeenCalledWith([
            {
              key: 'PriceApiClient:getMultipleSpotPrices:tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t:usd',
              value: mockResponse[KnownCaip19Id.UsdtMainnet]!,
              ttlMilliseconds: 0,
            },
          ]);
        });
      });
    });
  });

  describe('security', () => {
    it('rejects invalid base URLs in constructor', async () => {
      await withPriceApiClient(async ({ mockCache, mockFetch }) => {
        const logger = mockLogger as unknown as Logger;
        const invalidConfigProvider = {
          config: {
            priceApi: {
              baseUrl: 'invalid-url',
              chunkSize: 50,
              cacheTtlsMilliseconds: {
                spotPrices: 0,
              },
            },
          },
        } as ConfigProvider;

        expect(
          () =>
            new PriceApiClient(
              invalidConfigProvider,
              mockCache,
              mockFetch,
              logger,
            ),
        ).toThrow('Invalid URL format');
      });
    });

    it('rejects tokenCaipAssetTypes that are invalid or that include malicious inputs', async () => {
      await withPriceApiClient(async ({ client }) => {
        await expect(
          client.getMultipleSpotPrices([
            KnownCaip19Id.TrxMainnet,
            'INVALID<script>alert(1)</script>' as CaipAssetType,
          ]),
        ).rejects.toThrow(
          'At path: 1 -- Expected a value of type `CaipAssetType`, but received: `"INVALID<script>alert(1)</script>"`',
        );
      });
    });

    it('rejects vsCurrency parameters that are invalid or that include malicious inputs', async () => {
      await withPriceApiClient(async ({ client }) => {
        await expect(
          client.getMultipleSpotPrices(
            [KnownCaip19Id.TrxMainnet],
            'INVALID<script>alert(1)</script>',
          ),
        ).rejects.toThrow(/Expected/u);
      });
    });

    it('handles URLs with multiple query parameters safely', async () => {
      await withPriceApiClient(async ({ client, mockFetch }) => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce('{}'),
        });

        await client.getMultipleSpotPrices([KnownCaip19Id.TrxMainnet]);

        // Verify URL is properly constructed with encoded parameters
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(
            /^https:\/\/some-mock-url\.com\/v3\/spot-prices\?([^&=]+=[^&]*&)*[^&=]+=.+$/u,
          ),
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      });
    });

    it('rejects non-printable characters in input', async () => {
      await withPriceApiClient(async ({ client, mockFetch }) => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce('{}'),
        });

        await expect(
          client.getMultipleSpotPrices(
            [KnownCaip19Id.TrxMainnet],
            'usd\x00\x1F',
          ),
        ).rejects.toThrow(/Expected/u);
      });
    });
  });
});
