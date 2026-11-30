import type { Infer } from '@metamask/superstruct';
import {
  array,
  min,
  nullable,
  number,
  object,
  record,
  string,
  type,
} from '@metamask/superstruct';
import { CaipAssetTypeStruct } from '@metamask/utils';

/**
 * The structure of the spot price response from the MetaMask Price API, limited
 * to the fields this Snap consumes. The API may return additional fields; they
 * are ignored.
 */
export const SpotPriceStruct = type({
  id: string(),
  price: min(number(), 0),
});

export type SpotPrice = Infer<typeof SpotPriceStruct>;

/**
 * @example
 * {
 *   "bip122:000000000019d6689c085ae165831e93/slip44:0": {
 *     "id": "bitcoin",
 *     "price": 84302
 *   },
 *   "eip155:1/slip44:60": { ... },
 *   "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501": null
 */
export const GetSpotPricesResponseStruct = record(
  CaipAssetTypeStruct,
  nullable(SpotPriceStruct),
);

export type SpotPricesResponse = Infer<typeof GetSpotPricesResponseStruct>;

export const GetSpotPricesParamsStruct = object({
  // TODO: add validation to ensure the array is not empty
  assetIds: array(CaipAssetTypeStruct),
  vsCurrency: string(),
});
