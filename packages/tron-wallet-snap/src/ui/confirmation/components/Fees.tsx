import { Asset } from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import { Box, Text as SnapText } from '@metamask/snaps-sdk/jsx';
import type { IconProps } from '@metamask/snaps-sdk/jsx';

import type { SpotPrices } from '../../../clients/price-api/types';
import type { Fee, ResourceUsage } from '../../../services/send/types';
import { FetchStatus } from '../../../types/snap';
import type { Preferences } from '../../../types/snap';
import { formatFiat } from '../../../utils/formatFiat';
import { i18n } from '../../../utils/i18n';
import { isFetchStatusLoadingOrFetching } from '../../../utils/isFetchStatusLoadingOrFetching';
import { tokenToFiat } from '../../../utils/tokenToFiat';

const RESOURCE_ROWS: {
  type: keyof ResourceUsage;
  unit: string;
  iconName: IconProps['name'];
}[] = [
  { type: 'energy', unit: 'ENERGY', iconName: 'flash' },
  { type: 'bandwidth', unit: 'BANDWIDTH', iconName: 'connect' },
];

type FeesProps = {
  fees: Fee[];
  resources: ResourceUsage;
  preferences: Preferences;
  tokenPrices?: SpotPrices;
  tokenPricesFetchStatus?: FetchStatus;
};

export const Fees = ({
  fees,
  resources,
  preferences,
  tokenPrices = {},
  tokenPricesFetchStatus = FetchStatus.Initial,
}: FeesProps): ComponentOrElement => {
  const translate = i18n(preferences.locale);
  const priceLoading = isFetchStatusLoadingOrFetching(tokenPricesFetchStatus);

  return (
    <Box>
      {fees.map((feeItem, index) => {
        // Get the price for this specific fee asset
        const feePrice = tokenPrices[feeItem.asset.type]?.price ?? null;

        return (
          <Box
            key={`${feeItem.asset.type}-${feeItem.asset.unit}`}
            alignment="space-between"
            direction="horizontal"
          >
            {/* Left side - show text only for first item (native TRX) */}
            {index === 0 ? (
              <SnapText fontWeight="medium" color="alternative">
                {translate('confirmation.transactionFee')}
              </SnapText>
            ) : (
              <Box>{null}</Box>
            )}

            {/* Right side - fee value with asset display including price */}
            <Asset
              amount={feeItem.asset.amount}
              symbol={feeItem.asset.unit}
              iconUrl={feeItem.asset.iconUrl}
              fiat={
                feePrice
                  ? formatFiat(
                      tokenToFiat(feeItem.asset.amount, feePrice),
                      preferences.currency,
                      preferences.locale,
                    )
                  : null
              }
              isFiatLoading={priceLoading}
            />
          </Box>
        );
      })}
      {RESOURCE_ROWS.map(({ type, unit, iconName }) => {
        const amount = resources[type];
        if (Number(amount) === 0) {
          return null;
        }

        return (
          <Box key={type} alignment="space-between" direction="horizontal">
            <Box>{null}</Box>
            <Asset amount={amount} symbol={unit} iconName={iconName} />
          </Box>
        );
      })}
    </Box>
  );
};
