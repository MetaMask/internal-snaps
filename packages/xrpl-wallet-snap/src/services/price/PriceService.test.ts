import { InMemoryCache } from '@metamask/snap-networks-utils';
import type { CaipAssetType } from '@metamask/utils';
import type { MockInstance } from 'vitest';

import { AppConfig } from '../../config';
import { logger } from '../../utils';
import * as errorsUtils from '../../utils/errors';
import {
  USDC_IOU,
  USDC_MPT,
} from '../asset-metadata/__mocks__/assets.fixtures';
import type { SpotPrice } from './price-api/api';
import { PriceApiClient } from './price-api/PriceApiClient';
import { PriceService } from './PriceService';

const minimalSpot = (id: string, price: number): SpotPrice => ({
  id,
  price,
});

const SPOT_PRICES_CACHE_KEY_PREFIX = 'PriceService:getSpotPrices' as const;

const cacheKeySpotPrice = (
  assetId: CaipAssetType,
  vsCurrency: string,
): string => `${SPOT_PRICES_CACHE_KEY_PREFIX}:${assetId}:${vsCurrency}`;

function createPriceServiceTest(): {
  service: PriceService;
  cache: InMemoryCache;
  mgetSpy: MockInstance<InMemoryCache['mget']>;
  msetSpy: MockInstance<InMemoryCache['mset']>;
  getSpotPricesSpy: MockInstance<PriceApiClient['getSpotPrices']>;
  trackErrorSpy: MockInstance<typeof errorsUtils.trackError>;
} {
  const cache = new InMemoryCache(logger);
  const mgetSpy = vi.spyOn(cache, 'mget');
  const msetSpy = vi.spyOn(cache, 'mset');
  const getSpotPricesSpy = vi
    .spyOn(PriceApiClient.prototype, 'getSpotPrices')
    .mockResolvedValue({ [USDC_IOU]: null });
  const trackErrorSpy = vi
    .spyOn(errorsUtils, 'trackError')
    .mockResolvedValue(undefined);
  const service = new PriceService({ cache, logger });

  return {
    service,
    cache,
    mgetSpy,
    msetSpy,
    getSpotPricesSpy,
    trackErrorSpy,
  };
}

describe('PriceService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getSpotPrices', () => {
    it('calls PriceApiClient and stores result in cache', async () => {
      const { service, msetSpy, getSpotPricesSpy } = createPriceServiceTest();
      const spotResult = { [USDC_IOU]: null };

      getSpotPricesSpy.mockResolvedValueOnce(spotResult);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual(spotResult);

      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_IOU], 'usd');
      expect(msetSpy).toHaveBeenCalledWith([
        {
          key: cacheKeySpotPrice(USDC_IOU, 'usd'),
          value: null,
          ttlMilliseconds: AppConfig.cache.ttlMilliseconds.spotPrices,
        },
      ]);
    });

    it('returns cached spot prices without calling PriceApiClient', async () => {
      const { service, cache, getSpotPricesSpy } = createPriceServiceTest();
      const cached = { [USDC_IOU]: null };

      await cache.set(cacheKeySpotPrice(USDC_IOU, 'eur'), null);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'eur',
        }),
      ).toStrictEqual(cached);

      expect(getSpotPricesSpy).not.toHaveBeenCalled();
    });

    it('calls PriceApiClient when refreshCache is true', async () => {
      const { service, cache, getSpotPricesSpy } = createPriceServiceTest();

      await cache.set(cacheKeySpotPrice(USDC_IOU, 'usd'), null);

      await service.getSpotPrices(
        { assetIds: [USDC_IOU], vsCurrency: 'usd' },
        true,
      );

      expect(getSpotPricesSpy).toHaveBeenCalledTimes(1);
    });

    it('returns empty object without calling PriceApiClient when assetIds is empty', async () => {
      const { service, mgetSpy, msetSpy, getSpotPricesSpy } =
        createPriceServiceTest();

      expect(await service.getSpotPrices({ assetIds: [] })).toStrictEqual({});

      expect(getSpotPricesSpy).not.toHaveBeenCalled();
      expect(mgetSpy).toHaveBeenCalledWith([]);
      expect(msetSpy).not.toHaveBeenCalled();
    });

    it('deduplicates assetIds before calling PriceApiClient', async () => {
      const { service, msetSpy, getSpotPricesSpy } = createPriceServiceTest();
      const spotResult = {
        [USDC_IOU]: minimalSpot(USDC_IOU, 1),
      };

      getSpotPricesSpy.mockResolvedValueOnce(spotResult);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU, USDC_IOU],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual(spotResult);

      expect(getSpotPricesSpy).toHaveBeenCalledTimes(1);
      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_IOU], 'usd');
      expect(msetSpy).toHaveBeenCalledWith([
        {
          key: cacheKeySpotPrice(USDC_IOU, 'usd'),
          value: spotResult[USDC_IOU],
          ttlMilliseconds: AppConfig.cache.ttlMilliseconds.spotPrices,
        },
      ]);
    });

    it('uses default vsCurrency usd when vsCurrency is omitted', async () => {
      const { service, msetSpy, getSpotPricesSpy } = createPriceServiceTest();
      const spotResult = { [USDC_IOU]: null };

      getSpotPricesSpy.mockResolvedValueOnce(spotResult);

      await service.getSpotPrices({ assetIds: [USDC_IOU] });

      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_IOU], 'usd');
      expect(msetSpy).toHaveBeenCalledWith([
        {
          key: cacheKeySpotPrice(USDC_IOU, 'usd'),
          value: null,
          ttlMilliseconds: AppConfig.cache.ttlMilliseconds.spotPrices,
        },
      ]);
    });

    it('fetches only assets missing from cache on partial hit', async () => {
      const { service, cache, msetSpy, getSpotPricesSpy } =
        createPriceServiceTest();
      const cachedPrice = minimalSpot(USDC_IOU, 0.99);
      const mockPrice = minimalSpot(USDC_MPT, 2);

      await cache.set(cacheKeySpotPrice(USDC_IOU, 'usd'), cachedPrice);

      getSpotPricesSpy.mockResolvedValueOnce({
        [USDC_MPT]: mockPrice,
      });

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU, USDC_MPT],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual({
        [USDC_IOU]: cachedPrice,
        [USDC_MPT]: mockPrice,
      });

      expect(getSpotPricesSpy).toHaveBeenCalledTimes(1);
      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_MPT], 'usd');
      expect(msetSpy).toHaveBeenCalledWith([
        {
          key: cacheKeySpotPrice(USDC_MPT, 'usd'),
          value: mockPrice,
          ttlMilliseconds: AppConfig.cache.ttlMilliseconds.spotPrices,
        },
      ]);
    });

    it('returns all assets from cache when every asset is cached', async () => {
      const { service, cache, msetSpy, getSpotPricesSpy } =
        createPriceServiceTest();
      const usdcPrice = minimalSpot(USDC_IOU, 1);
      const mptPrice = minimalSpot(USDC_MPT, 3);

      await cache.set(cacheKeySpotPrice(USDC_IOU, 'usd'), usdcPrice);
      await cache.set(cacheKeySpotPrice(USDC_MPT, 'usd'), mptPrice);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU, USDC_MPT],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual({
        [USDC_IOU]: usdcPrice,
        [USDC_MPT]: mptPrice,
      });

      expect(getSpotPricesSpy).not.toHaveBeenCalled();
      expect(msetSpy).not.toHaveBeenCalled();
    });

    it('does not reuse cache across different vsCurrency values', async () => {
      const { service, cache, getSpotPricesSpy } = createPriceServiceTest();
      const usdPrice = minimalSpot(USDC_IOU, 1);

      await cache.set(cacheKeySpotPrice(USDC_IOU, 'usd'), usdPrice);
      getSpotPricesSpy.mockResolvedValueOnce({
        [USDC_IOU]: minimalSpot(USDC_IOU, 0.9),
      });

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'eur',
        }),
      ).toStrictEqual({
        [USDC_IOU]: minimalSpot(USDC_IOU, 0.9),
      });

      expect(getSpotPricesSpy).toHaveBeenCalledTimes(1);
      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_IOU], 'eur');
    });

    it('logs at warn level and reports when reading the cache fails', async () => {
      const { service, mgetSpy, getSpotPricesSpy, trackErrorSpy } =
        createPriceServiceTest();
      const cacheError = new Error('cache read unavailable');
      const spotResult = { [USDC_IOU]: null };

      mgetSpy.mockRejectedValueOnce(cacheError);
      getSpotPricesSpy.mockResolvedValueOnce(spotResult);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual(spotResult);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[PriceService]'),
        'Error fetching cached spot prices',
        cacheError,
      );
      expect(trackErrorSpy).toHaveBeenCalledWith(cacheError);
      expect(getSpotPricesSpy).toHaveBeenCalledWith([USDC_IOU], 'usd');
    });

    it('logs at warn level and reports when writing the cache fails', async () => {
      const { service, msetSpy, getSpotPricesSpy, trackErrorSpy } =
        createPriceServiceTest();
      const cacheError = new Error('cache write unavailable');
      const spotResult = { [USDC_IOU]: null };

      msetSpy.mockRejectedValueOnce(cacheError);
      getSpotPricesSpy.mockResolvedValueOnce(spotResult);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual(spotResult);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[PriceService]'),
        'Error caching spot prices',
        cacheError,
      );
      expect(trackErrorSpy).toHaveBeenCalledWith(cacheError);
    });

    it('logs at warn level and reports when PriceApiClient fails after a cache miss', async () => {
      const { service, getSpotPricesSpy, trackErrorSpy } =
        createPriceServiceTest();
      const apiError = new Error('price api unavailable');

      getSpotPricesSpy.mockRejectedValueOnce(apiError);

      expect(
        await service.getSpotPrices({
          assetIds: [USDC_IOU],
          vsCurrency: 'usd',
        }),
      ).toStrictEqual({});

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[PriceService]'),
        'Error caching spot prices',
        apiError,
      );
      expect(trackErrorSpy).toHaveBeenCalledWith(apiError);
    });
  });
});
