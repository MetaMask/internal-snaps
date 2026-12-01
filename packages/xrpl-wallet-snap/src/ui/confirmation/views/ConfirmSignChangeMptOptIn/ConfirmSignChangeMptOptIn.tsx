import type { ComponentOrElement } from '@metamask/snaps-sdk';

import { getAssetReference } from '../../../../utils';
import { getMptAssetExplorerUrl } from '../../utils';
import { ConfirmSignChangeAsset } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import type { ConfirmSignChangeAssetProps } from '../ConfirmSignChangeAsset/ConfirmSignChangeAsset';
import { ConfirmSignChangeMptOptInFormNames } from './events';

export type ConfirmSignChangeMptOptInProps = Omit<
  ConfirmSignChangeAssetProps,
  'titleKey' | 'cancelButtonName' | 'confirmButtonName' | 'assetLink'
>;

/**
 * MPT authorization opt-in confirmation. Uses the shared layout with opt-in
 * copy, MPT explorer link, and button names.
 *
 * @param props - The confirmation props.
 * @returns The MPT opt-in confirmation view.
 */
export const ConfirmSignChangeMptOptIn = (
  props: ConfirmSignChangeMptOptInProps,
): ComponentOrElement => (
  <ConfirmSignChangeAsset
    {...props}
    titleKey="confirmation.signChangeMptOptIn.title"
    assetLink={getMptAssetExplorerUrl(
      getAssetReference(props.assetMetadata.assetId),
    )}
    cancelButtonName={ConfirmSignChangeMptOptInFormNames.Cancel}
    confirmButtonName={ConfirmSignChangeMptOptInFormNames.Confirm}
  />
);
