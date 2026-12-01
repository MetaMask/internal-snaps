import type { ComponentOrElement } from '@metamask/snaps-sdk';
import { Box, Icon, Text as SnapText, Tooltip } from '@metamask/snaps-sdk/jsx';

import { i18n } from '../../../utils';

type OriginRowProps = {
  origin: string | null | undefined;
  locale: string;
};

/**
 * Renders the confirmation origin row when an origin is present.
 *
 * @param props - The component props.
 * @param props.origin - Request origin, or null/undefined when hidden.
 * @param props.locale - Locale for labels.
 * @returns The origin row, or `null` when there is no origin.
 */
export const OriginRow = ({
  origin,
  locale,
}: OriginRowProps): ComponentOrElement | null => {
  if (!origin) {
    return null;
  }

  const translate = i18n(locale);

  return (
    <Box alignment="space-between" direction="horizontal">
      <Box direction="horizontal" alignment="start">
        <SnapText fontWeight="medium" color="alternative">
          {translate('confirmation.origin')}
        </SnapText>
        <Tooltip content={translate('confirmation.origin.tooltip')}>
          <Icon name="question" color="muted" />
        </Tooltip>
      </Box>
      <SnapText>{origin}</SnapText>
    </Box>
  );
};
