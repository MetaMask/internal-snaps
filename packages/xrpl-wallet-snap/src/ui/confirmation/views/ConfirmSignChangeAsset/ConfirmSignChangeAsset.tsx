import {
  ActionHeader,
  Asset,
  requiresMaliciousAcknowledgement,
} from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import {
  Box,
  Container,
  Section,
  Text as SnapText,
} from '@metamask/snaps-sdk/jsx';

import type { Locale, LocalizedMessage } from '../../../../utils';
import { i18n } from '../../../../utils';
import type { ConfirmationViewBaseProps, FeeData } from '../../api';
import { FetchStatus } from '../../api';
import {
  AccountRow,
  ConfirmationAlerts,
  ConfirmationFooter,
  FeeRow,
  OriginRow,
} from '../../components';
import { NetworkRow } from '../../components/Network';
import { shouldDisableConfirmation } from '../../utils';

export type ConfirmSignChangeAssetProps = ConfirmationViewBaseProps & {
  account: { address: string };
  assetMetadata: {
    assetId: string;
    symbol: string;
    iconUrl: string | null;
  };
  feeData: FeeData;
  /** Explorer URL for the asset row link. */
  assetLink: string;
  titleKey: LocalizedMessage;
  cancelButtonName: string;
  confirmButtonName: string;
};

/**
 * Shared trustline / MPT authorization confirmation layout. Callers supply the
 * title locale key, asset explorer link, and footer button names so each flow
 * keeps its own events.
 *
 * @param props - The confirmation props.
 * @returns The asset authorization confirmation view.
 */
export const ConfirmSignChangeAsset = ({
  account,
  scope,
  assetMetadata,
  locale,
  networkImage,
  feeData,
  tokenPrices,
  origin,
  preferences,
  tokenPricesFetchStatus = FetchStatus.Initial,
  scan,
  scanFetchStatus = FetchStatus.Initial,
  transactionsFetchStatus = FetchStatus.Initial,
  errorMessage,
  assetLink,
  titleKey,
  cancelButtonName,
  confirmButtonName,
}: ConfirmSignChangeAssetProps): ComponentOrElement => {
  const t = i18n(locale);
  const { address } = account;
  const shouldDisableConfirmButton = shouldDisableConfirmation({
    scanFetchStatus,
    transactionsFetchStatus,
  });

  return (
    <Container>
      <Box>
        <ConfirmationAlerts
          preferences={preferences}
          scan={scan}
          scanFetchStatus={scanFetchStatus}
          transactionsFetchStatus={transactionsFetchStatus}
          errorMessage={errorMessage}
        />
        <ActionHeader
          title={t(titleKey, {
            asset: assetMetadata.symbol,
          })}
          iconUrl={assetMetadata.iconUrl}
        />

        <Section>
          <OriginRow origin={origin} locale={locale} />
          <AccountRow scope={scope} address={address} locale={locale} />
          <Box alignment="space-between" direction="horizontal">
            <SnapText fontWeight="medium" color="alternative">
              {t('confirmation.asset')}
            </SnapText>

            <Asset
              symbol={assetMetadata.symbol}
              iconUrl={assetMetadata.iconUrl}
              link={assetLink}
            />
          </Box>

          {/* Network */}
          <NetworkRow
            networkImage={networkImage}
            scope={scope}
            locale={locale as Locale}
          />
          <Box>{null}</Box>
          {/* Fee Breakdown */}
          {Object.keys(feeData).length === 0 ? null : (
            <FeeRow
              fee={feeData}
              price={tokenPrices?.[feeData.assetId] ?? null}
              preferences={preferences}
              tokenPricesFetchStatus={tokenPricesFetchStatus}
            />
          )}
        </Section>
      </Box>
      <ConfirmationFooter
        locale={locale}
        cancelButtonName={cancelButtonName}
        confirmButtonName={confirmButtonName}
        confirmDisabled={shouldDisableConfirmButton}
        requiresAcknowledgement={requiresMaliciousAcknowledgement(
          preferences.useSecurityAlerts,
          scan?.validation?.type,
        )}
      />
    </Container>
  );
};
