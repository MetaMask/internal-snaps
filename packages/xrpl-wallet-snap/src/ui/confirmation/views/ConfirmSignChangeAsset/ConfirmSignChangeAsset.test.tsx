import { KnownCaip2ChainId } from '../../../../api';
import {
  getAssetReference,
  getSlip44AssetId,
  toCaip19IouAssetId,
  toCaip19MptAssetId,
} from '../../../../utils';
import { defaultPreferences as preferences } from '../../__fixtures__/confirmation.fixtures';
import { getIouAssetExplorerUrl, getMptAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeMptOptIn } from '../ConfirmSignChangeMptOptIn/ConfirmSignChangeMptOptIn';
import { ConfirmSignChangeMptOptOut } from '../ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import { ConfirmSignChangeTrustOptIn } from '../ConfirmSignChangeTrustOptIn/ConfirmSignChangeTrustOptIn';
import { ConfirmSignChangeTrustOptOut } from '../ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';

const scope = KnownCaip2ChainId.Mainnet;
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B';
const usdcAssetId = toCaip19IouAssetId(scope, 'USDC', issuer);
const usdcAssetReference = getAssetReference(usdcAssetId);
const nativeAssetId = getSlip44AssetId(scope);

const trustProps = {
  account: {
    address,
  },
  scope,
  assetMetadata: {
    assetId: usdcAssetId,
    symbol: 'USDC',
    iconUrl: 'https://icon.example/usdc.png',
  },
  locale: 'en',
  networkImage: null,
  feeData: {
    assetId: nativeAssetId,
    symbol: 'XRP',
    iconUrl: '',
    amount: '0.00001',
  },
  tokenPrices: {},
  origin: null,
  preferences,
  scan: null,
} as unknown as Parameters<typeof ConfirmSignChangeTrustOptIn>[0];

const issuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const mptProps = {
  account: {
    address,
  },
  scope,
  assetMetadata: {
    assetId: toCaip19MptAssetId(scope, issuanceId),
    symbol: 'MPT',
    iconUrl: 'https://icon.example/mpt.png',
  },
  locale: 'en',
  networkImage: null,
  feeData: {
    assetId: nativeAssetId,
    symbol: 'XRP',
    iconUrl: '',
    amount: '0.00001',
  },
  tokenPrices: {},
  origin: null,
  preferences,
  scan: null,
} as unknown as Parameters<typeof ConfirmSignChangeMptOptIn>[0];

describe.each([
  [
    'ConfirmSignChangeTrustOptIn',
    ConfirmSignChangeTrustOptIn,
    trustProps,
    {
      iconSrc: 'https://icon.example/usdc.png',
      href: getIouAssetExplorerUrl(usdcAssetReference),
      symbol: 'USDC',
    },
  ],
  [
    'ConfirmSignChangeTrustOptOut',
    ConfirmSignChangeTrustOptOut,
    trustProps,
    {
      iconSrc: 'https://icon.example/usdc.png',
      href: getIouAssetExplorerUrl(usdcAssetReference),
      symbol: 'USDC',
    },
  ],
  [
    'ConfirmSignChangeMptOptIn',
    ConfirmSignChangeMptOptIn,
    mptProps,
    {
      iconSrc: 'https://icon.example/mpt.png',
      href: getMptAssetExplorerUrl(issuanceId),
      symbol: 'MPT',
    },
  ],
  [
    'ConfirmSignChangeMptOptOut',
    ConfirmSignChangeMptOptOut,
    mptProps,
    {
      iconSrc: 'https://icon.example/mpt.png',
      href: getMptAssetExplorerUrl(issuanceId),
      symbol: 'MPT',
    },
  ],
] as const)('%s', (_name, View, props, expected) => {
  const serialized = JSON.stringify(View(props));

  it('renders the asset icon at the large size in the header', () => {
    expect(serialized).toContain(
      `"src":"${expected.iconSrc}","height":48,"width":48`,
    );
  });

  it('renders the asset row as an explorer link without an amount', () => {
    expect(serialized).toContain(
      `"href":"${expected.href}","children":"${expected.symbol}"`,
    );
  });
});
