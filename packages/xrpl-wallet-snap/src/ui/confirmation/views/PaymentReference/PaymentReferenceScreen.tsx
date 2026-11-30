import { PaymentReferenceScreen } from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';

import type { LocalizedMessage } from '../../../../utils';
import { i18n } from '../../../../utils';
import { DestinationTagEditFormNames } from './constants';

export type DestinationTagEditScreenProps = {
  locale: string;
  destinationTag?: string;
  errorKey?: LocalizedMessage | null;
};

/**
 * Screen for adding or updating an XRPL destinationTag on send confirmation.
 *
 * @param props - The screen props.
 * @param props.locale - The active locale.
 * @param props.destinationTag - Current destinationTag text being edited.
 * @param props.errorKey - Optional validation error message key.
 * @returns The destinationTag edit screen.
 */
export const DestinationTagEditScreen = ({
  locale,
  destinationTag = '',
  errorKey,
}: DestinationTagEditScreenProps): ComponentOrElement => {
  const translate = i18n(locale);
  const errorText = errorKey ? translate(errorKey) : undefined;

  return (
    <PaymentReferenceScreen
      labels={{
        title: translate('confirmation.destinationTag.title'),
        description: translate('confirmation.destinationTag.description'),
        inputTitle: translate('confirmation.destinationTag'),
        inputPlaceholder: translate('confirmation.destinationTag.placeholder'),
        save: translate('confirmation.destinationTag.save'),
        back: translate('confirmation.destinationTag.back'),
      }}
      formNames={DestinationTagEditFormNames}
      paymentReference={destinationTag}
      errorText={errorText}
    />
  );
};
