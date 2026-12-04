import type { Network } from '../constants';
import type { TronNativeBalanceMetadata } from '../services/assets/types';

export type AssetEntity = {
  assetType: string;
  keyringAccountId: string;
  network: Network;
  symbol: string;
  decimals: number;
  rawAmount: string; // Without decimals
  uiAmount: string; // With decimals
  iconUrl: string; // Asset icon URL
  metadata?: TronNativeBalanceMetadata; // Native balance metadata only
};
