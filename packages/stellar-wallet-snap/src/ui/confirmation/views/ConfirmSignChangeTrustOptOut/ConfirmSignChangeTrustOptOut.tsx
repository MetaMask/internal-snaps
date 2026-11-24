import type { Locale } from '@metamask/snap-networks-utils';
import {
  ActionHeader,
  Asset,
  i18n,
  requiresMaliciousAcknowledgement,
} from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import {
  Address,
  Box,
  Container,
  Icon,
  Section,
  Text as SnapText,
  Tooltip,
} from '@metamask/snaps-sdk/jsx';

import type { StellarKeyringAccount } from '../../../../services/account';
import type { StellarAssetMetadata } from '../../../../services/asset-metadata';
import { getAssetReference } from '../../../../utils';
import type {
  ConfirmationBaseProps,
  ContextWithPrices,
  FeeData,
} from '../../api';
import { FetchStatus } from '../../api';
import {
  ConfirmationAlerts,
  ConfirmationFooter,
  FeeRow,
} from '../../components';
import { NetworkRow } from '../../components/Network';
import {
  getAccountName,
  getClassicAssetExplorerUrl,
  shouldDisableConfirmation,
} from '../../utils';
import { ConfirmSignChangeTrustOptOutFormNames } from './events';

export type ConfirmSignChangeTrustOptOutProps = ConfirmationBaseProps &
  ContextWithPrices & {
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    feeData: FeeData;
  };

export const ConfirmSignChangeTrustOptOut = ({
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
}: ConfirmSignChangeTrustOptOutProps): ComponentOrElement => {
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
          title={t('confirmation.signChangeTrustOptOut.title', {
            asset: assetMetadata.symbol,
          })}
          iconUrl={assetMetadata.iconUrl}
        />

        <Section>
          {origin ? (
            <Box alignment="space-between" direction="horizontal">
              <Box direction="horizontal" alignment="start">
                <SnapText fontWeight="medium" color="alternative">
                  {t('confirmation.origin')}
                </SnapText>
                <Tooltip content={t('confirmation.origin.tooltip')}>
                  <Icon name="question" color="muted" />
                </Tooltip>
              </Box>
              <SnapText>{origin}</SnapText>
            </Box>
          ) : null}
          {/* From */}
          <Box alignment="space-between" direction="horizontal">
            <SnapText fontWeight="medium" color="alternative">
              {t('confirmation.account')}
            </SnapText>
            <Address
              address={getAccountName(scope, address)}
              truncate
              displayName
              avatar
            />
          </Box>
          <Box alignment="space-between" direction="horizontal">
            <SnapText fontWeight="medium" color="alternative">
              {t('confirmation.asset')}
            </SnapText>

            <Asset
              symbol={assetMetadata.symbol}
              iconUrl={assetMetadata.iconUrl}
              link={getClassicAssetExplorerUrl(
                getAssetReference(assetMetadata.assetId),
              )}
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
        cancelButtonName={ConfirmSignChangeTrustOptOutFormNames.Cancel}
        confirmButtonName={ConfirmSignChangeTrustOptOutFormNames.Confirm}
        confirmDisabled={shouldDisableConfirmButton}
        requiresAcknowledgement={requiresMaliciousAcknowledgement(
          preferences.useSecurityAlerts,
          scan?.validation?.type,
        )}
      />
    </Container>
  );
};
