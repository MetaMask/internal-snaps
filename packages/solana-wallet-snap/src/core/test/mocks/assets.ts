import type { Asset } from '@metamask/assets-controller';

import { KnownCaip19Id, Network } from '../../constants/solana';

export const MOCK_ASSET_0: Asset = {
  id: KnownCaip19Id.SolMainnet,
  chainId: Network.Mainnet,
  balance: {
    amount: '1',
  },
  metadata: {
    type: 'native',
    symbol: 'SOL',
    name: 'Solana',
    decimals: 9,
  },
  price: {
    assetPriceType: 'fungible',
    price: 0,
    lastUpdated: 0,
    usdPrice: 0,
  },
  fiatValue: 0,
};

export const MOCK_ASSET_1: Asset = {
  id: KnownCaip19Id.UsdcMainnet,
  chainId: Network.Mainnet,
  balance: {
    amount: '123.456789',
  },
  metadata: {
    type: 'spl',
    symbol: 'USDC',
    name: 'USDC',
    decimals: 6,
  },
  price: {
    assetPriceType: 'fungible',
    price: 0,
    lastUpdated: 0,
    usdPrice: 0,
  },
  fiatValue: 0,
};

export const MOCK_ASSET_2: Asset = {
  id: KnownCaip19Id.Ai16zMainnet,
  chainId: Network.Mainnet,
  balance: {
    amount: '987.654321',
  },
  metadata: {
    type: 'spl',
    symbol: 'AI16Z',
    name: 'ai16z',
    decimals: 9,
  },
  price: {
    assetPriceType: 'fungible',
    price: 0,
    lastUpdated: 0,
    usdPrice: 0,
  },
  fiatValue: 0,
};

export const MOCK_ASSETS: Asset[] = [MOCK_ASSET_0, MOCK_ASSET_1, MOCK_ASSET_2];
