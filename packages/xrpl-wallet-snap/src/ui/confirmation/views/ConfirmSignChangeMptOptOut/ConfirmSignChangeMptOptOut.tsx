import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { getAssetReference } from '../../../../utils';
import { getMptAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeAsset } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import type { ConfirmSignChangeAssetProps } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import { ConfirmSignChangeMptOptOutFormNames } from './events';

export type ConfirmSignChangeMptOptOutProps = Omit<
  ConfirmSignChangeAssetProps,
  'titleKey' | 'cancelButtonName' | 'confirmButtonName' | 'assetLink'
>;

/**
 * MPT authorization opt-out confirmation. Uses the shared layout with opt-out
 * copy, MPT explorer link, and button names.
 *
 * @param props - The confirmation props.
 * @returns The MPT opt-out confirmation view.
 */
export const ConfirmSignChangeMptOptOut = (
  props: ConfirmSignChangeMptOptOutProps,
): ComponentOrElement => (
  <ConfirmSignChangeAsset
    {...props}
    titleKey="confirmation.signChangeMptOptOut.title"
    assetLink={getMptAssetExplorerUrl(
      getAssetReference(props.assetMetadata.assetId),
    )}
    cancelButtonName={ConfirmSignChangeMptOptOutFormNames.Cancel}
    confirmButtonName={ConfirmSignChangeMptOptOutFormNames.Confirm}
  />
);
