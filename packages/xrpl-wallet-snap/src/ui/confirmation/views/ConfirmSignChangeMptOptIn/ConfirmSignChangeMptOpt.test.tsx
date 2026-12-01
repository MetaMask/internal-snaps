import { KnownCaip2ChainId } from '../../../../api';
import { getSlip44AssetId, toCaip19MptAssetId } from '../../../../utils';
import { defaultPreferences as preferences } from '../../__fixtures__/confirmation.fixtures';
import { getMptAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeMptOptOut } from '../ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import { ConfirmSignChangeMptOptIn } from './ConfirmSignChangeMptOptIn';

type Props = Parameters<typeof ConfirmSignChangeMptOptIn>[0];

const scope = KnownCaip2ChainId.Mainnet;
const issuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const assetId = toCaip19MptAssetId(scope, issuanceId);

const props = {
  account: {
    address: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
  },
  scope,
  assetMetadata: {
    assetId,
    symbol: 'MPT',
    iconUrl: 'https://icon.example/mpt.png',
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
  ['ConfirmSignChangeMptOptIn', ConfirmSignChangeMptOptIn],
  ['ConfirmSignChangeMptOptOut', ConfirmSignChangeMptOptOut],
] as const)('%s', (_name, View) => {
  const serialized = JSON.stringify(View(props));

  it('renders the asset icon at the large size in the header', () => {
    expect(serialized).toContain(
      '"src":"https://icon.example/mpt.png","height":48,"width":48',
    );
  });

  it('renders the asset row as an MPT explorer link without an amount', () => {
    expect(serialized).toContain(
      `"href":"${getMptAssetExplorerUrl(issuanceId)}","children":"MPT"`,
    );
  });
});
