import { MaliciousAcknowledgementScreen as SharedMaliciousAcknowledgementScreen } from '@metamask/snap-networks-utils';
import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { i18n } from '../../../../utils';

export type MaliciousAcknowledgementScreenProps = {
  locale: string;
  acknowledged?: boolean;
};

/**
 * Renders the shared acknowledgement screen with XRPL's translated labels.
 *
 * @param props - The screen props.
 * @param props.locale - The active locale.
 * @param props.acknowledged - Whether the risk checkbox is checked.
 * @returns The acknowledgement screen.
 */
export const MaliciousAcknowledgementScreen = ({
  locale,
  acknowledged = false,
}: MaliciousAcknowledgementScreenProps): ComponentOrElement => {
  const translate = i18n(locale);
  return (
    <SharedMaliciousAcknowledgementScreen
      labels={{
        title: translate('confirmation.maliciousAck.title'),
        description: translate('confirmation.maliciousAck.description'),
        checkbox: translate('confirmation.maliciousAck.checkbox'),
        proceed: translate('confirmation.maliciousAck.proceed'),
        back: translate('confirmation.maliciousAck.back'),
      }}
      acknowledged={acknowledged}
    />
  );
};
