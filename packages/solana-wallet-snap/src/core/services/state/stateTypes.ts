import type { Transaction } from '@metamask/keyring-api';
import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import type { Address, Signature } from '@solana/kit';

import type { Subscription } from '../../../entities';

export type UnencryptedStateValue = {
  keyringAccounts: Record<string, ExtendedKeyringAccount>;
  mapInterfaceNameToId: Record<string, string>;
  transactions: Record<string, Transaction[]>;
  // we need to store the exhaustive list of signatures (including spam)
  // to keep track of the transactions per account. The field transactions above only stores non-spam transactions, which break the refreshAccounts cronjob logic.
  signatures: Record<Address, Signature[]>;
  subscriptions: Record<string, Subscription>;
  webSocketConnections: {
    closeWebSocketConnectionsBackgroundEventId: string | null;
  };
};

export const DEFAULT_UNENCRYPTED_STATE: UnencryptedStateValue = {
  keyringAccounts: {},
  mapInterfaceNameToId: {},
  transactions: {},
  signatures: {},
  subscriptions: {},
  webSocketConnections: {
    closeWebSocketConnectionsBackgroundEventId: null,
  },
};
