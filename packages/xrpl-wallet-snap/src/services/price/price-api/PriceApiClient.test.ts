import * as snapNetworksUtils from '@metamask/snap-networks-utils';
import { buildUrl } from '@metamask/snap-networks-utils';
import type { MockedFunction } from 'vitest';

import {
  HttpException,
  HttpResponseException,
  InvalidHttpResponseException,
} from '../../../utils/errors';
import {
  USDC_IOU,
  USDC_MPT,
} from '../../asset-metadata/__mocks__/assets.fixtures';
import type { SpotPrice, SpotPricesResponse } from './api';
import { PriceApiClient } from './PriceApiClient';

const baseUrl = 'https://price.test';

function createJsonResponse(
  body: unknown,
  init: { ok?: boolean; status?: number } = {},
): Response {
  const { ok = true, status = ok ? 200 : 500 } = init;
  return {
    ok,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function createMinimalSpotPrice(id: string, price: number): SpotPrice {
  return { id, price };
}

function createClientTest(): {
  client: PriceApiClient;
  mockFetch: MockedFunction<typeof fetch>;
} {
  const mockFetch = vi.fn() as MockedFunction<typeof fetch>;
  return {
    client: new PriceApiClient({ baseUrl }, mockFetch),
    mockFetch,
  };
}

describe('PriceApiClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a fetch policy for the price API', () => {
    const createFetchPolicySpy = vi.spyOn(
      snapNetworksUtils,
      'createFetchPolicy',
    );

    createClientTest();

    expect(createFetchPolicySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        service: 'price_api',
      }),
    );
  });

  describe('getSpotPrices', () => {
    it.each([
      {
        name: 'default vsCurrency',
        invoke: (client: PriceApiClient): Promise<SpotPricesResponse> =>
          client.getSpotPrices([USDC_IOU]),
        expectedVsCurrency: 'usd',
      },
      {
        name: 'custom vsCurrency',
        invoke: (client: PriceApiClient): Promise<SpotPricesResponse> =>
          client.getSpotPrices([USDC_IOU], 'eur'),
        expectedVsCurrency: 'eur',
      },
    ])(
      'requests spot prices with $name',
      async ({ invoke, expectedVsCurrency }) => {
        const spotBody = {
          [USDC_IOU]: createMinimalSpotPrice('usdc', 1),
        };
        const { client, mockFetch } = createClientTest();
        mockFetch.mockResolvedValueOnce(createJsonResponse(spotBody));

        expect(await invoke(client)).toStrictEqual(spotBody);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toStrictEqual(
          buildUrl({
            baseUrl,
            path: '/v3/spot-prices',
            queryParams: {
              vsCurrency: expectedVsCurrency,
              assetIds: USDC_IOU,
              includeMarketData: 'true',
            },
          }),
        );
      },
    );

    it('passes all assetIds in a single request', async () => {
      const spotBody = {
        [USDC_IOU]: createMinimalSpotPrice('usdc', 1),
        [USDC_MPT]: createMinimalSpotPrice('mpt', 0.12),
      };
      const { client, mockFetch } = createClientTest();
      mockFetch.mockResolvedValueOnce(createJsonResponse(spotBody));

      expect(await client.getSpotPrices([USDC_IOU, USDC_MPT])).toStrictEqual(
        spotBody,
      );
      expect(mockFetch.mock.calls[0]?.[0]).toStrictEqual(
        buildUrl({
          baseUrl,
          path: '/v3/spot-prices',
          queryParams: {
            vsCurrency: 'usd',
            assetIds: `${USDC_IOU},${USDC_MPT}`,
            includeMarketData: 'true',
          },
        }),
      );
    });

    it('preserves duplicate assetIds in the request', async () => {
      const spotBody = {
        [USDC_IOU]: createMinimalSpotPrice('usdc', 1),
      };
      const { client, mockFetch } = createClientTest();
      mockFetch.mockResolvedValueOnce(createJsonResponse(spotBody));

      await client.getSpotPrices([USDC_IOU, USDC_IOU]);

      const urlArg = mockFetch.mock.calls[0]?.[0] as string;
      expect(new URL(urlArg).searchParams.get('assetIds')).toBe(
        `${USDC_IOU},${USDC_IOU}`,
      );
    });

    it.each([
      {
        name: 'HTTP error response',
        setup: (mockFetch: MockedFunction<typeof fetch>): void => {
          mockFetch.mockResolvedValue(
            createJsonResponse({}, { ok: false, status: 503 }),
          );
        },
        expected: HttpResponseException,
        fetchCalls: 4,
      },
      {
        name: 'invalid response body',
        setup: (mockFetch: MockedFunction<typeof fetch>): void => {
          mockFetch.mockResolvedValueOnce(
            createJsonResponse({ notValid: true }),
          );
        },
        expected: InvalidHttpResponseException,
        fetchCalls: 1,
      },
      {
        name: 'network fetch rejection',
        setup: (mockFetch: MockedFunction<typeof fetch>): void => {
          mockFetch.mockRejectedValue(
            Object.assign(new Error('network down'), {
              cause: { code: 'ECONNREFUSED' },
            }),
          );
        },
        expected: HttpException,
        fetchCalls: 4,
      },
    ])(
      'throws $expected.name for $name',
      async ({ setup, expected, fetchCalls }) => {
        const { client, mockFetch } = createClientTest();
        setup(mockFetch);

        await expect(client.getSpotPrices([USDC_IOU])).rejects.toThrow(
          expected,
        );
        expect(mockFetch).toHaveBeenCalledTimes(fetchCalls);
      },
    );

    it('retries when reading the response body fails', async () => {
      const spotBody = {
        [USDC_IOU]: createMinimalSpotPrice('usdc', 1),
      };
      const { client, mockFetch } = createClientTest();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          text: vi.fn().mockRejectedValueOnce(new Error('Body failed')),
        } as unknown as Response)
        .mockResolvedValueOnce(createJsonResponse(spotBody));

      expect(await client.getSpotPrices([USDC_IOU])).toStrictEqual(spotBody);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
});
