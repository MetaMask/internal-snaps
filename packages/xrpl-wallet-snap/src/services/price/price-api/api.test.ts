import { assert, StructError } from '@metamask/superstruct';
import { cloneDeep, set } from 'lodash';

import { USDC_IOU } from '../../asset-metadata/__mocks__/assets.fixtures';
import {
  GetSpotPricesParamsStruct,
  GetSpotPricesResponseStruct,
  SpotPriceStruct,
} from './api';
import type { SpotPricesResponse } from './api';

const validSpotPrices: SpotPricesResponse = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501': {
    id: 'solana',
    price: 150,
  },
  'eip155:1/slip44:60': {
    id: 'ethereum',
    price: 2000,
  },
  [USDC_IOU]: null,
};

describe('price-api structs', () => {
  describe('SpotPriceStruct', () => {
    it('accepts minimal spot price fields', () => {
      expect(() =>
        assert({ id: 'xrp', price: 0.52 }, SpotPriceStruct),
      ).not.toThrow();
    });

    it('rejects negative price', () => {
      expect(() =>
        assert({ id: 'xrp', price: -0.01 }, SpotPriceStruct),
      ).toThrow(StructError);
    });

    it('accepts negative dilutedMarketCap', () => {
      expect(() =>
        assert(
          { id: 'xrp', price: 0.52, dilutedMarketCap: -1 },
          SpotPriceStruct,
        ),
      ).not.toThrow();
    });
  });

  describe('GetSpotPricesResponseStruct', () => {
    it('accepts valid spot prices map including null entry', () => {
      expect(() =>
        assert(validSpotPrices, GetSpotPricesResponseStruct),
      ).not.toThrow();
    });

    it('rejects negative price on an asset', () => {
      const spotPricesWithInvalidPrice = cloneDeep(validSpotPrices);
      set(
        spotPricesWithInvalidPrice,
        ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501', 'price'],
        -4,
      );

      expect(() =>
        assert(spotPricesWithInvalidPrice, GetSpotPricesResponseStruct),
      ).toThrow(StructError);
    });

    it('rejects invalid CAIP asset key', () => {
      expect(() =>
        assert(
          {
            'invalid-asset-key': { id: 'x', price: 1 },
          },
          GetSpotPricesResponseStruct,
        ),
      ).toThrow(StructError);
    });
  });

  describe('GetSpotPricesParamsStruct', () => {
    it('accepts assetIds and vsCurrency', () => {
      expect(() =>
        assert(
          {
            assetIds: [USDC_IOU],
            vsCurrency: 'usd',
          },
          GetSpotPricesParamsStruct,
        ),
      ).not.toThrow();
    });

    it('accepts any vsCurrency string', () => {
      expect(() =>
        assert(
          {
            assetIds: [USDC_IOU],
            vsCurrency: 'not-a-ticker',
          },
          GetSpotPricesParamsStruct,
        ),
      ).not.toThrow();
    });

    it('rejects a non-string vsCurrency', () => {
      expect(() =>
        assert(
          {
            assetIds: [USDC_IOU],
            vsCurrency: 1,
          },
          GetSpotPricesParamsStruct,
        ),
      ).toThrow(StructError);
    });
  });
});
