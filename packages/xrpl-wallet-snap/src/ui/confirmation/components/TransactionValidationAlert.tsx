import type {
  ComponentOrElement,
  GetPreferencesResult,
} from '@metamask/snaps-sdk';
import { Banner, Text as SnapText } from '@metamask/snaps-sdk/jsx';

import type { LocalizedMessage } from '../../../utils';
import { i18n } from '../../../utils';
import { FetchStatus } from '../api';

type TransactionValidationAlertProps = {
  preferences: GetPreferencesResult;
  transactionsFetchStatus: FetchStatus;
  errorMessage?: LocalizedMessage;
};

// Danger banner shown when the pending transaction is invalid: either
// pre-submit validation failed, or background re-validation found the
// transaction can no longer be submitted (expired, sequence, or balance).
export const TransactionValidationAlert = ({
  preferences,
  transactionsFetchStatus,
  errorMessage = 'confirmation.txnError.generic',
}: TransactionValidationAlertProps): ComponentOrElement | null => {
  if (transactionsFetchStatus !== FetchStatus.Error) {
    return null;
  }

  const translate = i18n(preferences.locale);
  const title = translate('confirmation.simulationErrorTitle');
  const subtitle = translate(errorMessage);

  return (
    <Banner title={title} severity="danger">
      <SnapText>{subtitle}</SnapText>
    </Banner>
  );
};
