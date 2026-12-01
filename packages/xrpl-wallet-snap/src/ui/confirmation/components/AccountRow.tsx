import type { ComponentOrElement } from '@metamask/snaps-sdk';
import { Address, Box, Link, Text as SnapText } from '@metamask/snaps-sdk/jsx';

import type { KnownCaip2ChainId } from '../../../api';
import { i18n } from '../../../utils';
import { getAccountName } from '../utils';

type AccountRowProps = {
  scope: KnownCaip2ChainId;
  address: string;
  locale: string;
  /** When set, wraps the address in an explorer link. */
  href?: string;
};

/**
 * Renders the confirmation account (from) row.
 *
 * @param props - The component props.
 * @param props.scope - CAIP-2 chain id used to build the account id.
 * @param props.address - Account address.
 * @param props.locale - Locale for the row label.
 * @param props.href - Optional explorer URL wrapping the address.
 * @returns The account row.
 */
export const AccountRow = ({
  scope,
  address,
  locale,
  href,
}: AccountRowProps): ComponentOrElement => {
  const translate = i18n(locale);
  const addressElement = (
    <Address
      address={getAccountName(scope, address)}
      truncate
      displayName
      avatar
    />
  );

  return (
    <Box alignment="space-between" direction="horizontal">
      <SnapText fontWeight="medium" color="alternative">
        {translate('confirmation.account')}
      </SnapText>
      {href ? <Link href={href}>{addressElement}</Link> : addressElement}
    </Box>
  );
};
