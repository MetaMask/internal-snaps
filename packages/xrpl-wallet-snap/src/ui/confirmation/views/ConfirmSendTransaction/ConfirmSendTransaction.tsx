import {
  ActionHeader,
  requiresMaliciousAcknowledgement,
} from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import {
  Address,
  Box,
  Button,
  Container,
  Link,
  Section,
  Text as SnapText,
} from '@metamask/snaps-sdk/jsx';

import type { Locale } from '../../../../utils';
import { i18n } from '../../../../utils';
import type { ConfirmationViewBaseProps, FeeData } from '../../api';
import { FetchStatus } from '../../api';
import {
  AccountRow,
  ConfirmationAlerts,
  ConfirmationFooter,
  EstimatedChanges,
  FeeRow,
  OriginRow,
} from '../../components';
import { NetworkRow } from '../../components/Network';
import {
  getAccountExplorerUrl,
  getAccountName,
  isFetchInProgress,
  shouldDisableConfirmation,
} from '../../utils';
import { DestinationTagEditFormNames } from '../PaymentReference/constants';
import { ConfirmSendTransactionFormNames } from './events';

export type ConfirmSendTransactionProps = ConfirmationViewBaseProps & {
  account: { address: string };
  feeData: FeeData;
  toAddress: string;
};

export const ConfirmSendTransaction = ({
  account,
  toAddress,
  scope,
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
  destinationTag: contextPaymentReference,
}: ConfirmSendTransactionProps): ComponentOrElement => {
  const translate = i18n(locale);
  const { address } = account;
  const shouldDisableConfirmButton = shouldDisableConfirmation({
    scanFetchStatus,
    transactionsFetchStatus,
  });
  // Keep Add/Update available on requireDestTag (Error); only block while a
  // scan or re-validation is still in flight.
  const shouldDisableDestinationTagEdit =
    isFetchInProgress(scanFetchStatus) ||
    isFetchInProgress(transactionsFetchStatus) ||
    (transactionsFetchStatus === FetchStatus.Error &&
      errorMessage !== 'confirmation.txnError.requireDestTag');
  const destinationTag =
    typeof contextPaymentReference === 'string' &&
    contextPaymentReference.trim()
      ? contextPaymentReference.trim()
      : undefined;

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
        <ActionHeader title={translate('confirmation.transaction.title')} />

        {/* Always shown: the rows are seeded locally from the known send
            amount, so this is the only place the user sees what they're
            approving. Unlike sign-transaction (remote simulation, gated by the
            simulate-on-chain-actions preference), it must not be hidden. */}
        <EstimatedChanges
          changes={scan?.estimatedChanges ?? null}
          preferences={preferences}
          scanFetchStatus={scanFetchStatus}
        />

        <Section>
          <OriginRow origin={origin} locale={locale} />
          <AccountRow
            scope={scope}
            address={address}
            locale={locale}
            href={getAccountExplorerUrl(address)}
          />
          {/* To */}
          <Box alignment="space-between" direction="horizontal">
            <SnapText fontWeight="medium" color="alternative">
              {translate('confirmation.to')}
            </SnapText>
            <Link href={getAccountExplorerUrl(toAddress)}>
              <Address
                address={getAccountName(scope, toAddress)}
                truncate
                displayName
                avatar
              />
            </Link>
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

        <Section>
          <Box alignment="space-between" direction="horizontal">
            <SnapText fontWeight="medium" color="alternative">
              {translate('confirmation.destinationTag')}
            </SnapText>
            <Box direction="horizontal" alignment="end">
              <SnapText>
                {destinationTag ??
                  translate('confirmation.destinationTag.none')}
              </SnapText>
              <Button
                name={DestinationTagEditFormNames.Open}
                disabled={shouldDisableDestinationTagEdit}
              >
                {destinationTag
                  ? translate('confirmation.destinationTag.update')
                  : translate('confirmation.destinationTag.add')}
              </Button>
            </Box>
          </Box>
        </Section>
      </Box>
      <ConfirmationFooter
        locale={locale}
        cancelButtonName={ConfirmSendTransactionFormNames.Cancel}
        confirmButtonName={ConfirmSendTransactionFormNames.Confirm}
        confirmDisabled={shouldDisableConfirmButton}
        requiresAcknowledgement={requiresMaliciousAcknowledgement(
          preferences.useSecurityAlerts,
          scan?.validation?.type,
        )}
      />
    </Container>
  );
};
