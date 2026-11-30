import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import {
  enums,
  Infer,
  literal,
  object,
  optional,
  refine,
  string,
  type,
  union,
} from '@metamask/superstruct';

import {
  KnownCaip2ChainId,
  UnSignedIntegerStruct,
  ValidXrplDropsStruct,
  XrplAddressStruct,
} from '../../api';
import { XrplTransactionType } from '../network';

/**
 * Snap-state transaction with optional reconcile metadata.
 * `reconcileAttemptCount` is internal-only and must be stripped before keyring emit/read APIs.
 */
export type XrplKeyringTransaction = KeyringTransaction & {
  reconcileAttemptCount?: number;
};

/**
 * The order of onChain transactions to fetch.
 */
export const TransactionOrder = {
  ASC: 'asc',
  DESC: 'desc',
} as const;

export type TransactionOrder =
  (typeof TransactionOrder)[keyof typeof TransactionOrder];

const NonBatchTransactionTypeStruct = enums(
  Object.values(XrplTransactionType).filter(
    (transactionType) => transactionType !== XrplTransactionType.Batch,
  ),
);

/**
 * One inner transaction of a `Batch`, checked before autofill fills defaults.
 *
 * `Fee` must be omitted or `"0"`. `SigningPubKey` must be omitted or `""`.
 * `TxnSignature` and `Signers` are rejected. Other transaction fields are allowed.
 */
export const BatchInnerTransactionStruct = refine(
  type({
    TransactionType: NonBatchTransactionTypeStruct,
    Account: XrplAddressStruct,
    Fee: optional(literal('0')),
    Flags: optional(UnSignedIntegerStruct),
    Sequence: optional(UnSignedIntegerStruct),
    TicketSequence: optional(UnSignedIntegerStruct),
    SigningPubKey: optional(literal('')),
  }),
  'batch_inner_transaction',
  (value) => {
    const inner = value as {
      TxnSignature?: unknown;
      Signers?: unknown;
    };
    if (inner.TxnSignature !== undefined && inner.TxnSignature !== null) {
      return 'Inner Batch transaction must not include TxnSignature';
    }
    if (inner.Signers !== undefined && inner.Signers !== null) {
      return 'Inner Batch transaction must not include Signers';
    }
    return true;
  },
);

export type BatchInnerTransaction = Infer<typeof BatchInnerTransactionStruct>;

export const NativePaymentStruct = ValidXrplDropsStruct;

export const IouPaymentStruct = object({
  currency: string(),
  issuer: string(),
  value: string(),
});

export const PaymentAmountStruct = union([
  NativePaymentStruct,
  IouPaymentStruct,
]);

export type PaymentAmount = Infer<typeof PaymentAmountStruct>;

export type TransactionStateValue = {
  transactions: Record<string, XrplKeyringTransaction[]>;
  lastScanTokens: Record<string, Record<KnownCaip2ChainId, string | null>>;
};
