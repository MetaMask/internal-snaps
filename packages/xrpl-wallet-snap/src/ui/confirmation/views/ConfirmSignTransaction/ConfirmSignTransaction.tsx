import {
  ActionHeader,
  requiresMaliciousAcknowledgement,
} from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';
import {
  Box,
  Container,
  Heading,
  Section,
  Text as SnapText,
  Divider,
  Copyable,
} from '@metamask/snaps-sdk/jsx';

import type { ReadableTransactionJson } from '../../../../services/transaction';
import type { Locale, LocalizedMessage } from '../../../../utils';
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
  ReadableParamsList,
} from '../../components';
import { NetworkRow } from '../../components/Network';
import { shouldDisableConfirmation } from '../../utils';
import { ConfirmSignTransactionFormNames } from './events';

export type ConfirmSignTransactionProps = ConfirmationViewBaseProps & {
  feeData: FeeData;
  readableTransaction: ReadableTransactionJson;
  account: { address: string };
};

type TransactionSectionProps = {
  readableTransaction: ReadableTransactionJson;
  signerAddress: string;
  locale: string;
  scope: ConfirmSignTransactionProps['scope'];
  preferences: ConfirmSignTransactionProps['preferences'];
  tokenPrices: ConfirmSignTransactionProps['tokenPrices'];
  priceLoading: boolean;
};

const TransactionSection = ({
  readableTransaction,
  signerAddress,
  locale,
  scope,
  preferences,
  tokenPrices,
  priceLoading,
}: TransactionSectionProps): ComponentOrElement => {
  const translate = i18n(locale);
  return (
    <Box alignment="space-between" direction="vertical">
      <Heading>
        {translate(
          `confirmation.transaction.${readableTransaction.type.toLowerCase()}` as LocalizedMessage,
        )}
      </Heading>
      {readableTransaction.account === signerAddress ? null : (
        <Box direction="vertical">
          <SnapText fontWeight="medium" color="alternative">
            {translate('confirmation.transaction.param.account')}
          </SnapText>
          <Copyable value={readableTransaction.account} />
        </Box>
      )}
      {readableTransaction.params.length === 0 ? null : (
        <ReadableParamsList
          params={readableTransaction.params}
          locale={locale}
          scope={scope}
          preferences={preferences}
          tokenPrices={tokenPrices}
          priceLoading={priceLoading}
        />
      )}
    </Box>
  );
};

export const ConfirmSignTransaction = ({
  readableTransaction,
  account,
  scope,
  locale,
  networkImage,
  origin,
  preferences,
  feeData,
  tokenPrices,
  tokenPricesFetchStatus = FetchStatus.Initial,
  scan,
  scanFetchStatus = FetchStatus.Initial,
}: ConfirmSignTransactionProps): ComponentOrElement => {
  const translate = i18n(locale);
  const { address } = account;
  const priceLoading = tokenPricesFetchStatus === FetchStatus.Fetching;
  const feePrice = tokenPrices?.[feeData.assetId] ?? null;
  // Sign-transaction has no local simulation/re-validation step, so only the
  // remote-scan-loading guard applies here.
  const shouldDisableConfirmButton = shouldDisableConfirmation({
    scanFetchStatus,
  });
  const destinationTagRow =
    readableTransaction.destinationTag === null ? null : (
      <Box alignment="space-between" direction="horizontal">
        <SnapText fontWeight="medium" color="alternative">
          {translate('confirmation.destinationTag')}
        </SnapText>
        <SnapText>{String(readableTransaction.destinationTag)}</SnapText>
      </Box>
    );

  return (
    <Container>
      <Box>
        <ConfirmationAlerts
          preferences={preferences}
          scan={scan}
          scanFetchStatus={scanFetchStatus}
          transactionsFetchStatus={FetchStatus.Initial}
        />
        <ActionHeader title={translate('confirmation.signTransaction.title')} />

        {preferences.simulateOnChainActions ? (
          <EstimatedChanges
            changes={scan?.estimatedChanges ?? null}
            preferences={preferences}
            scanFetchStatus={scanFetchStatus}
          />
        ) : null}

        <Section>
          <OriginRow origin={origin} locale={locale} />
          <AccountRow scope={scope} address={address} locale={locale} />
          <NetworkRow
            networkImage={networkImage}
            scope={scope}
            locale={locale as Locale}
          />
          <Box>{null}</Box>
          <FeeRow
            fee={feeData}
            preferences={preferences}
            price={feePrice}
            tokenPricesFetchStatus={tokenPricesFetchStatus}
          />
          {destinationTagRow}
        </Section>

        <Section>
          <TransactionSection
            readableTransaction={readableTransaction}
            signerAddress={address}
            locale={locale}
            scope={scope}
            preferences={preferences}
            tokenPrices={tokenPrices}
            priceLoading={priceLoading}
          />
          {readableTransaction.innerTransactions.map((inner, index) => (
            <Box key={`inner-${index}`} direction="vertical">
              <Divider />
              <TransactionSection
                readableTransaction={inner}
                signerAddress={address}
                locale={locale}
                scope={scope}
                preferences={preferences}
                tokenPrices={tokenPrices}
                priceLoading={priceLoading}
              />
            </Box>
          ))}
        </Section>
      </Box>
      <ConfirmationFooter
        locale={locale}
        cancelButtonName={ConfirmSignTransactionFormNames.Cancel}
        confirmButtonName={ConfirmSignTransactionFormNames.Confirm}
        confirmDisabled={shouldDisableConfirmButton}
        requiresAcknowledgement={requiresMaliciousAcknowledgement(
          preferences.useSecurityAlerts,
          scan?.validation?.type,
        )}
      />
    </Container>
  );
};
