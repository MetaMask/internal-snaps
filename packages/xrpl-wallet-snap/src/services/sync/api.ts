import type { KnownCaip2ChainId } from '../../api/network';
import type { XrplKeyringAccount } from '../account';
import type { OnChainAccount } from '../on-chain-account';

export type ActivatedAccountPair = {
  keyringAccount: XrplKeyringAccount;
  onChainAccount: OnChainAccount;
};

/**
 * Options for {@link SynchronizeService.synchronize}.
 */
export type SynchronizeOptions = {
  /** When false, skips transaction history sync. Defaults to `true`. */
  syncTransactions?: boolean;
  scope?: KnownCaip2ChainId;
};
