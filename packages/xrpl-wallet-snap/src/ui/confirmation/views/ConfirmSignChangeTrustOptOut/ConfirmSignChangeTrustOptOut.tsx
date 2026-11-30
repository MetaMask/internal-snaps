import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { getAssetReference } from '../../../../utils';
import { getIouAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeAsset } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import type { ConfirmSignChangeAssetProps } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import { ConfirmSignChangeTrustOptOutFormNames } from './events';

export type ConfirmSignChangeTrustOptOutProps = Omit<
  ConfirmSignChangeAssetProps,
  'titleKey' | 'cancelButtonName' | 'confirmButtonName' | 'assetLink'
>;

/**
 * Trustline opt-out confirmation. Uses the shared layout with opt-out copy,
 * IOU explorer link, and button names.
 *
 * @param props - The confirmation props.
 * @returns The trustline opt-out confirmation view.
 */
export const ConfirmSignChangeTrustOptOut = (
  props: ConfirmSignChangeTrustOptOutProps,
): ComponentOrElement => (
  <ConfirmSignChangeAsset
    {...props}
    titleKey="confirmation.signChangeTrustOptOut.title"
    assetLink={getIouAssetExplorerUrl(
      getAssetReference(props.assetMetadata.assetId),
    )}
    cancelButtonName={ConfirmSignChangeTrustOptOutFormNames.Cancel}
    confirmButtonName={ConfirmSignChangeTrustOptOutFormNames.Confirm}
  />
);
