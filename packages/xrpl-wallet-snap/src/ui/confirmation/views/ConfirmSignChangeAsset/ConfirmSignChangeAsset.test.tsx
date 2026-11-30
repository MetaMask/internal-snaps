import { KnownCaip2ChainId } from '../../../../api';
import { toCaip19MptAssetId } from '../../../../utils';
import { defaultPreferences as preferences } from '../../__fixtures__/confirmation.fixtures';
import { getIouAssetExplorerUrl, getMptAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeMptOptIn } from '../ConfirmSignChangeMptOptIn/ConfirmSignChangeMptOptIn';
import { ConfirmSignChangeMptOptOut } from '../ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import { ConfirmSignChangeTrustOptIn } from '../ConfirmSignChangeTrustOptIn/ConfirmSignChangeTrustOptIn';
import { ConfirmSignChangeTrustOptOut } from '../ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';

const trustProps = {
  account: {
    address: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  },
  scope: KnownCaip2ChainId.Mainnet,
  assetMetadata: {
    assetId:
      'xrpl:pubnet/asset:USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    symbol: 'USDC',
    iconUrl: 'https://icon.example/usdc.png',
  },
  locale: 'en',
  networkImage: null,
  feeData: {
    assetId: 'xrpl:pubnet/slip44:144',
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
    address: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
  },
  scope: KnownCaip2ChainId.Mainnet,
  assetMetadata: {
    assetId: toCaip19MptAssetId(KnownCaip2ChainId.Mainnet, issuanceId),
    symbol: 'MPT',
    iconUrl: 'https://icon.example/mpt.png',
  },
  locale: 'en',
  networkImage: null,
  feeData: {
    assetId: 'xrpl:0/slip44:144',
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
      href: getIouAssetExplorerUrl(
        'USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      ),
      symbol: 'USDC',
    },
  ],
  [
    'ConfirmSignChangeTrustOptOut',
    ConfirmSignChangeTrustOptOut,
    trustProps,
    {
      iconSrc: 'https://icon.example/usdc.png',
      href: getIouAssetExplorerUrl(
        'USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      ),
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
  const serialized = JSON.stringify(View(props as never));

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
