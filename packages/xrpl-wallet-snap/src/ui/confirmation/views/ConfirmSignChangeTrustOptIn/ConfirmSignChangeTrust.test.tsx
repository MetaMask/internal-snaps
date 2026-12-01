import { KnownCaip2ChainId } from '../../../../api';
import {
  getAssetReference,
  getSlip44AssetId,
  toCaip19IouAssetId,
} from '../../../../utils';
import { defaultPreferences as preferences } from '../../__fixtures__/confirmation.fixtures';
import { getIouAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeTrustOptOut } from '../ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';
import { ConfirmSignChangeTrustOptIn } from './ConfirmSignChangeTrustOptIn';

type Props = Parameters<typeof ConfirmSignChangeTrustOptIn>[0];

const scope = KnownCaip2ChainId.Mainnet;
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B';
const usdcAssetId = toCaip19IouAssetId(scope, 'USDC', issuer);
const usdcAssetReference = getAssetReference(usdcAssetId);

const props = {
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
    assetId: getSlip44AssetId(scope),
    symbol: 'XRP',
    iconUrl: '',
    amount: '0.00001',
  },
  tokenPrices: {},
  origin: null,
  preferences,
  scan: null,
} as unknown as Props;

describe.each([
  ['ConfirmSignChangeTrustOptIn', ConfirmSignChangeTrustOptIn],
  ['ConfirmSignChangeTrustOptOut', ConfirmSignChangeTrustOptOut],
] as const)('%s', (_name, View) => {
  const serialized = JSON.stringify(View(props));

  it('renders the asset icon at the large size in the header', () => {
    expect(serialized).toContain(
      '"src":"https://icon.example/usdc.png","height":48,"width":48',
    );
  });

  it('renders the asset row as an explorer link without an amount', () => {
    expect(serialized).toContain(
      `"href":"${getIouAssetExplorerUrl(usdcAssetReference)}","children":"USDC"`,
    );
  });
});
