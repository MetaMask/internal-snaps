import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { getAssetReference } from '../../../../utils';
import { getIouAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeAsset } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import type { ConfirmSignChangeAssetProps } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import { ConfirmSignChangeTrustOptInFormNames } from './events';

export type ConfirmSignChangeTrustOptInProps = Omit<
  ConfirmSignChangeAssetProps,
  'titleKey' | 'cancelButtonName' | 'confirmButtonName' | 'assetLink'
>;

/**
 * Trustline opt-in confirmation. Uses the shared layout with opt-in copy,
 * IOU explorer link, and button names.
 *
 * @param props - The confirmation props.
 * @returns The trustline opt-in confirmation view.
 */
export const ConfirmSignChangeTrustOptIn = (
  props: ConfirmSignChangeTrustOptInProps,
): ComponentOrElement => (
  <ConfirmSignChangeAsset
    {...props}
    titleKey="confirmation.signChangeTrustOptIn.title"
    assetLink={getIouAssetExplorerUrl(
      getAssetReference(props.assetMetadata.assetId),
    )}
    cancelButtonName={ConfirmSignChangeTrustOptInFormNames.Cancel}
    confirmButtonName={ConfirmSignChangeTrustOptInFormNames.Confirm}
  />
);
