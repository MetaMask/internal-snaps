import { TransactionType } from '@metamask/keyring-api';
import { UuidStruct } from '@metamask/snap-networks-utils';
import type { Infer } from '@metamask/superstruct';
import {
  array,
  assign,
  boolean,
  enums,
  integer,
  literal,
  nonempty,
  object,
  optional,
  size,
  string,
  tuple,
  type,
  union,
} from '@metamask/superstruct';
import type { Json, JsonRpcRequest } from '@metamask/utils';

import {
  JsonRpcRequestStruct,
  KnownCaip2ChainIdStruct,
  UnSignedIntegerStruct,
  XrplAddressStruct,
  XrplTransactionHashStruct,
} from '../../api';
import { AppConfig } from '../../config';
import { ConfirmationInterfaceKeyStruct } from '../../ui/confirmation/api';
import { ConfirmationContextRefresherKeyStruct } from './refreshConfirmationContext/api';

/**
 * Interface for the client request handler.
 */
export type ICronjobRequestHandler = {
  handle: (request: JsonRpcRequest) => Promise<Json>;
};

export const BackgroundEventMethod = {
  SynchronizeAssets: 'synchronizeAssets',
  SynchronizeAccounts: 'synchronizeAccounts',
  TrackTransaction: 'trackTransaction',
  RefreshConfirmationContext: 'refreshConfirmationContext',
} as const;

export type BackgroundEventMethod =
  (typeof BackgroundEventMethod)[keyof typeof BackgroundEventMethod];

export const BackgroundEventMethodStruct = enums(
  Object.values(BackgroundEventMethod),
);

export const RefreshConfirmationContextParamsStruct = type({
  scope: KnownCaip2ChainIdStruct,
  interfaceId: nonempty(string()),
  interfaceKey: ConfirmationInterfaceKeyStruct,
  /** Refresher keys to run; omitted keys are skipped for this cycle. */
  refresherKeys: nonempty(array(ConfirmationContextRefresherKeyStruct)),
});

export const RefreshConfirmationContextJsonRpcRequestStruct = assign(
  JsonRpcRequestStruct,
  object({
    method: literal(BackgroundEventMethod.RefreshConfirmationContext),
    params: RefreshConfirmationContextParamsStruct,
  }),
);

export const TrackTransactionParamsStruct = type({
  txId: XrplTransactionHashStruct,
  // First entry: sender account UUID. Optional second entry: receiver Xrpl address.
  accountIdsOrAddresses: union([
    nonempty(tuple([UuidStruct])),
    nonempty(tuple([UuidStruct, XrplAddressStruct])),
  ]),
  scope: KnownCaip2ChainIdStruct,
  /**
   * Classification resolved when the transaction was submitted. Optional so a
   * track job scheduled before this field existed still validates.
   */
  transactionType: optional(enums(Object.values(TransactionType))),
  /**
   * Submit-time XRPL `LastLedgerSequence`. When set, a still-missing tx after
   * the validated ledger passes this value is treated as expired (Failed)
   * instead of retried forever as `txnNotFound`.
   */
  lastLedgerSequence: optional(UnSignedIntegerStruct),
  /** Reschedule counter; omitted on first schedule (treated as 0). */
  attempt: optional(
    size(integer(), 0, AppConfig.transaction.trackTransactionMaxReschedules),
  ),
});

export const SyncAccountParamsStruct = object({
  /** Omitted or undefined means “selected accounts” (declarative cron may send `{}`). */
  accountIds: optional(
    union([nonempty(array(UuidStruct)), literal('selected')]),
  ),
});

export const TrackTransactionJsonRpcRequestStruct = assign(
  JsonRpcRequestStruct,
  object({
    method: literal(BackgroundEventMethod.TrackTransaction),
    params: TrackTransactionParamsStruct,
  }),
);

export const SyncAccountJsonRpcRequestStruct = assign(
  JsonRpcRequestStruct,
  object({
    method: literal(BackgroundEventMethod.SynchronizeAccounts),
    // Omitted in declarative manifest cron jobs (matches Bitcoin wallet snap);
    // runtime defaults to synchronizing selected accounts.
    params: optional(SyncAccountParamsStruct),
  }),
);

export const SyncAssetsParamsStruct = object({});

export const SyncAssetsJsonRpcRequestStruct = assign(
  JsonRpcRequestStruct,
  object({
    method: literal(BackgroundEventMethod.SynchronizeAssets),
    // Omitted in declarative manifest cron jobs; handler ignores params if present.
    params: optional(SyncAssetsParamsStruct),
  }),
);

export const CronjobJsonRpcRequestStruct = object({
  status: boolean(),
});

export type CronjobJsonRpcRequest = Infer<typeof CronjobJsonRpcRequestStruct>;

export type TrackTransactionJsonRpcRequest = Infer<
  typeof TrackTransactionJsonRpcRequestStruct
>;

export type TrackTransactionParams = Infer<typeof TrackTransactionParamsStruct>;

export type SyncAccountJsonRpcRequest = Infer<
  typeof SyncAccountJsonRpcRequestStruct
>;

export type SyncAccountParams = Infer<typeof SyncAccountParamsStruct>;

export type SyncAssetsParams = Infer<typeof SyncAssetsParamsStruct>;

export type SyncAssetsJsonRpcRequest = Infer<
  typeof SyncAssetsJsonRpcRequestStruct
>;

export type RefreshConfirmationContextJsonRpcRequest = Infer<
  typeof RefreshConfirmationContextJsonRpcRequestStruct
>;

export type RefreshConfirmationContextParams = Infer<
  typeof RefreshConfirmationContextParamsStruct
>;
