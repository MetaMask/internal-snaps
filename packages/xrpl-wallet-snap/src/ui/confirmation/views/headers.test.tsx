import { ActionHeader } from '@metamask/snap-networks-utils';
import type { ActionHeaderProps } from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { KnownCaip2ChainId } from '../../../api';
import { XrplTransactionType } from '../../../services/network/api';
import { getSlip44AssetId, toCaip19IouAssetId } from '../../../utils';
import { defaultPreferences as preferences } from '../__fixtures__/confirmation.fixtures';
import { AccountActivationPrompt } from './AccountActivationPrompt/AccountActivationPrompt';
import { ConfirmSendTransaction } from './ConfirmSendTransaction/ConfirmSendTransaction';
import { ConfirmSignChangeMptOptIn } from './ConfirmSignChangeMptOptIn/ConfirmSignChangeMptOptIn';
import { ConfirmSignChangeMptOptOut } from './ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import { ConfirmSignChangeTrustOptIn } from './ConfirmSignChangeTrustOptIn/ConfirmSignChangeTrustOptIn';
import { ConfirmSignChangeTrustOptOut } from './ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';
import { ConfirmSignTransaction } from './ConfirmSignTransaction/ConfirmSignTransaction';
import { MaliciousAcknowledgementScreen } from './MaliciousAcknowledgement/MaliciousAcknowledgementScreen';
import { DestinationTagEditScreen as PaymentReferenceScreen } from './PaymentReference/PaymentReferenceScreen';

const scope = KnownCaip2ChainId.Mainnet;
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B';

const props = {
  account: { address },
  accountAddress: address,
  toAddress: address,
  scope,
  locale: 'en',
  networkImage: null,
  origin: null,
  preferences,
  scan: null,
  tokenPrices: {},
  message: 'Hello',
  assetMetadata: {
    assetId: toCaip19IouAssetId(scope, 'USDC', issuer),
    symbol: 'USDC',
    iconUrl: 'https://icon.example/usdc.png',
  },
  feeData: {
    assetId: getSlip44AssetId(scope),
    symbol: 'XRP',
    iconUrl: '',
    amount: '0.00001',
  },
  readableTransaction: {
    scope,
    type: XrplTransactionType.Payment,
    account: address,
    feeDrops: '100',
    destinationTag: null,
    params: [],
    innerTransactions: [],
  },
} as never;

describe.each<
  [string, (viewProps: never) => ComponentOrElement, ActionHeaderProps]
>([
  [
    'AccountActivationPrompt',
    AccountActivationPrompt,
    { title: 'Activate Xrpl Wallet' },
  ],
  [
    'ConfirmSendTransaction',
    ConfirmSendTransaction,
    { title: 'Transaction request' },
  ],
  [
    'ConfirmSignChangeTrustOptIn',
    ConfirmSignChangeTrustOptIn,
    { title: 'Add USDC trustline', iconUrl: 'https://icon.example/usdc.png' },
  ],
  [
    'ConfirmSignChangeTrustOptOut',
    ConfirmSignChangeTrustOptOut,
    {
      title: 'Remove USDC trustline',
      iconUrl: 'https://icon.example/usdc.png',
    },
  ],
  [
    'ConfirmSignChangeMptOptIn',
    ConfirmSignChangeMptOptIn,
    { title: 'Authorize USDC', iconUrl: 'https://icon.example/usdc.png' },
  ],
  [
    'ConfirmSignChangeMptOptOut',
    ConfirmSignChangeMptOptOut,
    {
      title: 'Remove USDC authorization',
      iconUrl: 'https://icon.example/usdc.png',
    },
  ],
  [
    'ConfirmSignTransaction',
    ConfirmSignTransaction,
    { title: 'Sign transaction' },
  ],
  [
    'MaliciousAcknowledgementScreen',
    MaliciousAcknowledgementScreen,
    { title: 'Malicious request' },
  ],
  [
    'PaymentReferenceScreen',
    PaymentReferenceScreen,
    { title: 'Destination tag' },
  ],
])('%s', (_name, View, header) => {
  it('renders the shared header', () => {
    expect(JSON.stringify(View(props))).toContain(
      JSON.stringify(ActionHeader(header)),
    );
  });
});
