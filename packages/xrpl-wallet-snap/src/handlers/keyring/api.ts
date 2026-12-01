import { KeyringRequestStruct } from '@metamask/keyring-api';
import { UuidStruct } from '@metamask/snap-networks-utils';
import {
  object,
  min,
  optional,
  string,
  integer,
  type,
  array,
  literal,
  number,
  union,
  nonempty,
  assign,
  nullable,
  enums,
  defaulted,
} from '@metamask/superstruct';
import type { Infer } from '@metamask/superstruct';
import { HexStruct } from '@metamask/utils';

import {
  KnownCaip19IouAssetStruct,
  KnownCaip19MptAssetStruct,
  KnownCaip19Slip44IdStruct,
  XrplTransactionHashStruct,
  XrplTransactionStringStruct,
} from '../../api';
import { XrplAddressStruct } from '../../api/address';
import { KnownCaip2ChainId, KnownCaip2ChainIdStruct } from '../../api/network';
import { PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL } from '../../constants';

/** JSON-RPC methods this keyring handles. */
export const MultichainMethod = {
  SignTransaction: 'signTransaction',
} as const;

export type MultichainMethod =
  (typeof MultichainMethod)[keyof typeof MultichainMethod];

/** Allowed {@link MultichainMethod} names. */
export const MultichainMethodStruct = enums(Object.values(MultichainMethod));

/** A {@link MultichainMethod} name. */
export type MultichainMethodType = Infer<typeof MultichainMethodStruct>;

/** Options for creating an account. Every field is optional. */
export const CreateAccountOptionsStruct = optional(
  object({
    entropySource: optional(nonempty(string())),
    index: optional(min(integer(), 0)),
    addressType: optional(nonempty(string())),
    scope: optional(nonempty(string())),
    metamask: optional(
      object({
        correlationId: optional(string()),
      }),
    ),
  }),
);

/**
 * JSON-RPC request used to find the account for an address.
 * The address is `params.opts.address`. Other fields are left as-is.
 */
export const ResolveAccountAddressJsonRpcRequestStruct = object({
  jsonrpc: literal('2.0'),
  id: union([string(), number(), literal(null)] as const),
  method: MultichainMethodStruct,
  params: type({
    opts: type({ address: XrplAddressStruct }),
  }),
});

/** Resolves an account address on one network. */
export const ResolveAccountAddressRequestStruct = object({
  request: ResolveAccountAddressJsonRpcRequestStruct,
  scope: KnownCaip2ChainIdStruct,
});

/**
 * Keyring request to sign a transaction.
 * `params.transaction` is a hex-encoded XRPL transaction.
 */
export const SignTransactionRequestStruct = assign(
  KeyringRequestStruct,
  object({
    request: object({
      method: literal(MultichainMethod.SignTransaction),
      params: object({
        transaction: XrplTransactionStringStruct,
      }),
    }),
    scope: literal(KnownCaip2ChainId.Mainnet),
    account: UuidStruct,
  }),
);

/**
 * One page of transactions for an account.
 *
 * `next` is an XRPL transaction hash (64 hex). Stored keyring transaction
 * ids are that hash, the same shape as {@link XrplTransactionHashStruct}.
 */
export const ListAccountTransactionsRequestStruct = object({
  accountId: UuidStruct,
  pagination: object({
    limit: min(integer(), 1),
    next: optional(nullable(XrplTransactionHashStruct)),
  }),
});

/** Signed transaction blob and its hash. */
export const SignTransactionResponseStruct = object({
  tx_blob: HexStruct,
  hash: HexStruct,
});

/** Account id for a get-account request. */
export const GetAccountRequestStruct = UuidStruct;

/**
 * Request to export an account secret.
 * The encoding defaults to {@link PRIVATE_KEY_EXPORT_ENCODING}.
 */
export const ExportAccountRequestStruct = object({
  accountId: UuidStruct,
  options: defaulted(
    object({
      type: literal('private-key'),
      encoding: defaulted(
        enums([PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL]),
        PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
      ),
    }),
    {
      type: 'private-key' as const,
      encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
    },
  ),
});

/** Account id for a delete-account request. */
export const DeleteAccountRequestStruct = UuidStruct;

/** Account id for a list-assets request. */
export const ListAccountAssetsRequestStruct = UuidStruct;

/** Account ids to mark as selected. */
export const SetSelectedAccountsRequestStruct = array(UuidStruct);

/** Account id and the assets to read balances for. */
export const GetAccountBalancesRequestStruct = object({
  accountId: UuidStruct,
  assets: array(
    union([
      KnownCaip19MptAssetStruct,
      KnownCaip19IouAssetStruct,
      KnownCaip19Slip44IdStruct,
    ]),
  ),
});

/** Options passed to account creation. */
export type CreateAccountOptions = Infer<typeof CreateAccountOptionsStruct>;

/** JSON-RPC body for an address lookup. */
export type ResolveAccountAddressJsonRpcRequest = Infer<
  typeof ResolveAccountAddressJsonRpcRequestStruct
>;

/** Account id for a get-account request. */
export type GetAccountRequest = Infer<typeof GetAccountRequestStruct>;

/** Request to export an account secret. */
export type ExportAccountRequest = Infer<typeof ExportAccountRequestStruct>;

/** Account id for a delete-account request. */
export type DeleteAccountRequest = Infer<typeof DeleteAccountRequestStruct>;

/** Account ids to mark as selected. */
export type SetSelectedAccountsRequest = Infer<
  typeof SetSelectedAccountsRequestStruct
>;

/** Keyring request to sign a transaction. */
export type SignTransactionRequest = Infer<typeof SignTransactionRequestStruct>;

/** Signed transaction blob and its hash. */
export type SignTransactionResponse = Infer<
  typeof SignTransactionResponseStruct
>;
