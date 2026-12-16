import type { Transaction } from '@metamask/keyring-api';

import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';

export type UnencryptedStateValue = {
  keyringAccounts: Record<string, TronKeyringAccount>;
  transactions: Record<string, Transaction[]>;
  mapInterfaceNameToId: Record<string, string>;
};

export const DEFAULT_UNENCRYPTED_STATE: UnencryptedStateValue = {
  keyringAccounts: {},
  transactions: {},
  mapInterfaceNameToId: {},
};
