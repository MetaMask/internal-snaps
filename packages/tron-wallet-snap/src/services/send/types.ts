import type { FeeType } from '@metamask/keyring-api';
import type { BigNumber } from 'bignumber.js';

import type { SendErrorCodes } from '../../handlers/clientRequest/types';
import type { NativeCaipAssetType } from '../assets/types';

export type TransactionResult = {
  success: boolean;
  txId: string;
  // TODO: Replace `any` with type
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction: any;
};

export type FeeAsset = {
  unit: string;
  type: NativeCaipAssetType;
  amount: string;
  fungible: true;
  iconUrl?: string;
};

export type Fee = {
  type: FeeType;
  asset: FeeAsset;
};

/**
 * Raw Energy and Bandwidth consumed by a transaction. They are network
 * resources, not assets: they have no CAIP-19 ID and cannot be priced.
 */
export type ResourceUsage = {
  energy: string;
  bandwidth: string;
};

export type ComputeFeeResult = {
  /** Fees charged in real assets. TRX is always first, even when it is 0. */
  fees: Fee[];
  /** Network resources consumed by the transaction. */
  resources: ResourceUsage;
};

export type ActivationTransfer = {
  toAddress: string;
  ownerAddress: string;
};

export type ActivationAssessment = {
  isActivatingAccount: boolean;
  ownerAddress: string | undefined;
};

export type AccountActivationFee = {
  trxFee: BigNumber;
  bandwidthNeeded: BigNumber;
};

export type SendValidationErrorCode =
  | (typeof SendErrorCodes)['InsufficientBalance']
  | (typeof SendErrorCodes)['InsufficientBalanceToCoverFee'];

export type SendValidationResult = {
  valid: boolean;
  errorCode?: SendValidationErrorCode;
};
