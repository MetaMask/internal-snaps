import { Asset } from '@metamask/snap-networks-utils';
import type {
  ComponentOrElement,
  GetPreferencesResult,
} from '@metamask/snaps-sdk';
import { Box, Icon, Text as SnapText } from '@metamask/snaps-sdk/jsx';

import { AppConfig } from '../../../config';
import { tokenPriceToFiat } from '../../../utils';
import { i18n } from '../../../utils/i18n';
import { xlmIcon } from '../../images';
import { FetchStatus } from '../api';
import type { FeeData } from '../api';

type FeesProps = {
  fee: FeeData;
  price: string | null;
  preferences: GetPreferencesResult;
  tokenPricesFetchStatus?: FetchStatus;
  // True when the transaction's source is the sponsor, so the sponsor pays the network fee.
  paidBySponsor?: boolean;
};

export const FeeRow = ({
  fee,
  preferences,
  price,
  tokenPricesFetchStatus = FetchStatus.Initial,
  paidBySponsor = false,
}: FeesProps): ComponentOrElement => {
  const translate = i18n(preferences.locale);
  const priceLoading = tokenPricesFetchStatus === FetchStatus.Fetching;
  const fiat = tokenPriceToFiat(
    fee.amount,
    price,
    preferences.currency,
    preferences.locale,
  );

  // DEV-ONLY: when gas sponsorship is on, or the sponsor is the transaction source, the sponsor
  // pays the fee. Show the sponsored row instead of the amount.
  const sponsored = AppConfig.sponsorship.gasEnabled || paidBySponsor;

  return (
    <Box>
      <Box alignment="space-between" direction="horizontal">
        {/* Left side - show text only for first item (native TRX) */}
        <SnapText fontWeight="medium" color="alternative">
          {translate('confirmation.transactionFee')}
        </SnapText>

        {sponsored ? (
          // "Paid by MetaMask" design: green check, green label. No chevron: the user cannot
          // switch to self-paid gas yet.
          <Box direction="horizontal" alignment="end">
            <Icon name="check" color="success" size="inherit" />
            <SnapText fontWeight="medium" color="success">
              {translate('confirmation.paidByMetaMask')}
            </SnapText>
          </Box>
        ) : (
          /* Right side - fee value with asset display including price */
          <Asset
            amount={fee.amount}
            symbol={fee.symbol}
            iconUrl={xlmIcon}
            fiat={fiat}
            isFiatLoading={priceLoading}
          />
        )}
      </Box>
    </Box>
  );
};
