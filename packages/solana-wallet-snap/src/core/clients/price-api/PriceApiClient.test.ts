/* eslint-disable @typescript-eslint/no-non-null-assertion */
import type { CaipAssetType } from '@metamask/keyring-api';
import type { Serializable, ICache } from '@metamask/snap-networks-utils';
import * as snapNetworksUtils from '@metamask/snap-networks-utils';
import { InMemoryCache } from '@metamask/snap-networks-utils';
import { cloneDeep } from 'lodash';
import type { Mock } from 'vitest';

import { KnownCaip19Id } from '../../constants/solana';
import { mockLogger } from '../../services/__mocks__/logger';
import type { ConfigProvider } from '../../services/config';
import { fetchPolicyReporting } from '../../utils/analytics';
import { MOCK_SPOT_PRICES } from './mocks/spot-prices';
import { PriceApiClient } from './PriceApiClient';
import type { SpotPrices, VsCurrencyParam } from './types';

describe('PriceApiClient', () => {
  let mockFetch: Mock;
  let mockCache: ICache<Serializable>;
  let client: PriceApiClient;
  let mockConfigProvider: ConfigProvider;

  beforeEach(() => {
    mockFetch = vi.fn();

    mockConfigProvider = {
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

    mockCache = new InMemoryCache(mockLogger);

    client = new PriceApiClient(
      mockConfigProvider,
      mockCache,
      mockFetch,
      mockLogger,
    );
  });

  describe('constructor', () => {
    it('reports outages through the fetch policy', () => {
      const createFetchPolicySpy = vi.spyOn(
        snapNetworksUtils,
        'createFetchPolicy',
      );

      client = new PriceApiClient(mockConfigProvider, mockCache);

      expect(createFetchPolicySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'price_api',
          ...fetchPolicyReporting,
        }),
      );
    });
  });

  describe('getMultipleSpotPrices', () => {
    const mockResponse: SpotPrices = {
      [KnownCaip19Id.SolMainnet]: MOCK_SPOT_PRICES[KnownCaip19Id.SolMainnet]!,
      [KnownCaip19Id.UsdcMainnet]: MOCK_SPOT_PRICES[KnownCaip19Id.UsdcMainnet]!,
    };

    describe('when the data is not cached', () => {
      it('returns an empty object without fetching when no token is requested', async () => {
        expect(await client.getMultipleSpotPrices([], 'usd')).toStrictEqual({});
        expect(mockFetch).not.toHaveBeenCalled();
      });

      it('fetches multiple spot prices successfully', async () => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce(JSON.stringify(mockResponse)),
        });

        const result = await client.getMultipleSpotPrices([
          KnownCaip19Id.SolMainnet,
          KnownCaip19Id.UsdcMainnet,
        ]);

        expect(mockFetch).toHaveBeenCalledWith(
          'https://some-mock-url.com/v3/spot-prices?vsCurrency=usd&assetIds=solana%3A5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp%2Fslip44%3A501%2Csolana%3A5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp%2Ftoken%3AEPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&includeMarketData=true',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        expect(result).toStrictEqual(mockResponse);
      });

      it('logs and throws an error if fetch fails', async () => {
        const mockError = new Error('Fetch failed');
        mockFetch.mockRejectedValue(mockError);

        await expect(
          client.getMultipleSpotPrices([
            KnownCaip19Id.SolLocalnet,
            KnownCaip19Id.UsdcLocalnet,
          ]),
        ).rejects.toThrow('Fetch failed');
        expect(mockLogger.error).toHaveBeenCalledWith(
          expect.objectContaining({
            message: mockError.message,
            cause: mockError,
          }),
          'Error fetching spot prices',
        );
      });

      it('throws an error if response is not ok', async () => {
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status: 404,
        });

        await expect(
          client.getMultipleSpotPrices([
            KnownCaip19Id.SolLocalnet,
            KnownCaip19Id.UsdcLocalnet,
          ]),
        ).rejects.toThrow('HTTP error! status: 404');
        expect(mockLogger.error).toHaveBeenCalledWith(
          expect.any(Error),
          'Error fetching spot prices',
        );
      });

      it('fetches spot price with custom vsCurrency', async () => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce(JSON.stringify(MOCK_SPOT_PRICES)),
        });

        await client.getMultipleSpotPrices(
          [KnownCaip19Id.SolMainnet, KnownCaip19Id.UsdcMainnet],
          'eur',
        );

        expect(mockFetch).toHaveBeenCalledWith(
          'https://some-mock-url.com/v3/spot-prices?vsCurrency=eur&assetIds=solana%3A5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp%2Fslip44%3A501%2Csolana%3A5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp%2Ftoken%3AEPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&includeMarketData=true',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      });

      it('handles malformed JSON response', async () => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce('Invalid JSON'),
        });

        await expect(
          client.getMultipleSpotPrices([
            KnownCaip19Id.SolLocalnet,
            KnownCaip19Id.UsdcLocalnet,
          ]),
        ).rejects.toThrow('Invalid JSON');
        expect(mockLogger.error).toHaveBeenCalledWith(
          expect.any(Error),
          'Error fetching spot prices',
        );
      });

      it('handles network timeout', async () => {
        mockFetch.mockRejectedValue(new Error('Network timeout'));

        await expect(
          client.getMultipleSpotPrices([
            KnownCaip19Id.SolLocalnet,
            KnownCaip19Id.UsdcLocalnet,
          ]),
        ).rejects.toThrow('Network timeout');
        expect(mockLogger.error).toHaveBeenCalledWith(
          expect.any(Error),
          'Error fetching spot prices',
        );
      });

      it('throws when malformed response from the Price API', async () => {
        const mockMalformedResponse = cloneDeep(mockResponse);
        mockMalformedResponse[KnownCaip19Id.SolMainnet]!.price = -999; // Price must be a positive number

        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi
            .fn()
            .mockResolvedValueOnce(JSON.stringify(mockMalformedResponse)),
        });

        await expect(
          client.getMultipleSpotPrices([KnownCaip19Id.SolMainnet]),
        ).rejects.toThrow(
          'At path: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501.price -- Expected a number greater than or equal to 0 but received `-999`',
        );
      });
    });

    describe('when the data is fully cached', () => {
      it('returns the cached data', async () => {
        const cachedData = {
          'PriceApiClient:getMultipleSpotPrices:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501:usd':
            MOCK_SPOT_PRICES[KnownCaip19Id.SolMainnet]!,
          'PriceApiClient:getMultipleSpotPrices:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:usd':
            MOCK_SPOT_PRICES[KnownCaip19Id.UsdcMainnet]!,
        };
        vi.spyOn(mockCache, 'mget').mockResolvedValueOnce(cachedData);
        vi.spyOn(mockCache, 'mset').mockResolvedValueOnce(undefined);

        const result = await client.getMultipleSpotPrices([
          KnownCaip19Id.SolMainnet,
          KnownCaip19Id.UsdcMainnet,
        ]);

        expect(result).toStrictEqual(mockResponse);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(mockCache.mset).not.toHaveBeenCalled();
      });
    });

    describe('when the data is partially cached', () => {
      it('returns the cached data', async () => {
        // Only the first token is cached, we will need to fetch the second one
        const cachedData = {
          'PriceApiClient:getMultipleSpotPrices:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501:usd':
            MOCK_SPOT_PRICES[KnownCaip19Id.SolMainnet]!,
        };
        vi.spyOn(mockCache, 'mget').mockResolvedValueOnce(cachedData);
        vi.spyOn(mockCache, 'mset').mockResolvedValueOnce(undefined);
        mockFetch.mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockResolvedValueOnce(
            JSON.stringify({
              [KnownCaip19Id.UsdcMainnet]:
                MOCK_SPOT_PRICES[KnownCaip19Id.UsdcMainnet]!,
            }),
          ),
        });

        const result = await client.getMultipleSpotPrices([
          KnownCaip19Id.SolMainnet,
          KnownCaip19Id.UsdcMainnet,
        ]);

        expect(result).toStrictEqual(mockResponse);

        // We should have fetched the second token only
        expect(mockFetch).toHaveBeenCalledWith(
          'https://some-mock-url.com/v3/spot-prices?vsCurrency=usd&assetIds=solana%3A5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp%2Ftoken%3AEPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&includeMarketData=true',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );

        // The second token should be added to the cache
        expect(mockCache.mset).toHaveBeenCalledWith([
          {
            key: 'PriceApiClient:getMultipleSpotPrices:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:usd',
            value: MOCK_SPOT_PRICES[KnownCaip19Id.UsdcMainnet]!,
            ttlMilliseconds: 0,
          },
        ]);
      });
    });
  });

  describe('security', () => {
    it('rejects invalid base URLs in constructor', () => {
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
            mockLogger,
          ),
      ).toThrow('Invalid URL format');
    });

    it('rejects tokenCaipAssetTypes that are invalid or that include malicious inputs', async () => {
      await expect(
        client.getMultipleSpotPrices([
          KnownCaip19Id.SolLocalnet,
          'INVALID<script>alert(1)</script>' as CaipAssetType,
        ]),
      ).rejects.toThrow(
        'At path: 1 -- Expected a value of type `CaipAssetType`, but received: `"INVALID<script>alert(1)</script>"`',
      );
    });

    it('rejects vsCurrency parameters that are invalid or that include malicious inputs', async () => {
      await expect(
        client.getMultipleSpotPrices(
          [KnownCaip19Id.SolLocalnet],
          'INVALID<script>alert(1)</script>',
        ),
      ).rejects.toThrow(/Expected/u);
    });

    it('handles URLs with multiple query parameters safely', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValueOnce('{}'),
      });

      await client.getMultipleSpotPrices([KnownCaip19Id.SolLocalnet]);

      // Verify URL is properly constructed with encoded parameters
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringMatching(
          /^https:\/\/some-mock-url\.com\/v3\/spot-prices\?([^&=]+=[^&]*&)*[^&=]+=.+$/u,
        ),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('rejects non-printable characters in input', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValueOnce('{}'),
      });

      await expect(
        client.getMultipleSpotPrices(
          [KnownCaip19Id.SolLocalnet],
          'usd\x00\x1F',
        ),
      ).rejects.toThrow(/Expected/u);
    });
  });
});
