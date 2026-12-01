import type { Struct } from '@metamask/superstruct';
import { assert, create, StructError } from '@metamask/superstruct';
import { encode } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL } from '../../constants';
import {
  CreateAccountOptionsStruct,
  DeleteAccountRequestStruct,
  ExportAccountRequestStruct,
  GetAccountBalancesRequestStruct,
  GetAccountRequestStruct,
  ListAccountAssetsRequestStruct,
  ListAccountTransactionsRequestStruct,
  MultichainMethod,
  MultichainMethodStruct,
  ResolveAccountAddressRequestStruct,
  SetSelectedAccountsRequestStruct,
  SignTransactionRequestStruct,
  SignTransactionResponseStruct,
} from './api';

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const transactionHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';
const transaction = encode({
  TransactionType: 'Payment',
  Account: address,
  Destination: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
});

const signTransactionRequest = {
  id: accountId,
  origin: 'https://example.com',
  scope: KnownCaip2ChainId.Mainnet,
  account: accountId,
  request: {
    method: MultichainMethod.SignTransaction,
    params: { transaction },
  },
};

describe('MultichainMethodStruct', () => {
  it('accepts signTransaction', () => {
    expect(() =>
      assert(MultichainMethod.SignTransaction, MultichainMethodStruct),
    ).not.toThrow();
  });

  it('rejects an unsupported method', () => {
    expect(() => assert('eth_sendTransaction', MultichainMethodStruct)).toThrow(
      StructError,
    );
  });
});

describe('CreateAccountOptionsStruct', () => {
  it.each([
    undefined,
    {},
    { index: 0 },
    { entropySource: 'ulid-123', index: 1 },
    { addressType: 'xrpl', scope: 'xrpl:0' },
    { metamask: { correlationId: 'corr-1' } },
  ])('accepts valid options', (options) => {
    expect(() => assert(options, CreateAccountOptionsStruct)).not.toThrow();
  });

  it.each([{ index: -1 }, { entropySource: '' }, { entropySource: 1 }])(
    'rejects invalid options',
    (options) => {
      expect(() => assert(options, CreateAccountOptionsStruct)).toThrow(
        StructError,
      );
    },
  );
});

describe('ResolveAccountAddressRequestStruct', () => {
  it('accepts an address lookup and leaves other params in place', () => {
    expect(() =>
      assert(
        {
          request: {
            jsonrpc: '2.0',
            id: 1,
            method: MultichainMethod.SignTransaction,
            params: {
              transaction,
              opts: { address },
            },
          },
          scope: KnownCaip2ChainId.Mainnet,
        },
        ResolveAccountAddressRequestStruct,
      ),
    ).not.toThrow();
  });

  it.each([
    {
      request: {
        jsonrpc: '2.0',
        id: '1',
        method: 'signMessage',
        params: { opts: { address } },
      },
      scope: KnownCaip2ChainId.Mainnet,
    },
    {
      request: {
        method: MultichainMethod.SignTransaction,
        params: { opts: { address } },
      },
      scope: KnownCaip2ChainId.Mainnet,
    },
    {
      request: {
        jsonrpc: '2.0',
        id: '1',
        method: MultichainMethod.SignTransaction,
        params: { opts: { address: 'not-an-address' } },
      },
      scope: KnownCaip2ChainId.Mainnet,
    },
    {
      request: {
        jsonrpc: '2.0',
        id: '1',
        method: MultichainMethod.SignTransaction,
        params: { address },
      },
      scope: KnownCaip2ChainId.Mainnet,
    },
    {
      request: {
        jsonrpc: '2.0',
        id: '1',
        method: MultichainMethod.SignTransaction,
        params: { opts: { address } },
      },
      scope: 'xrpl:1',
    },
  ])('rejects an invalid address lookup', (request) => {
    expect(() => assert(request, ResolveAccountAddressRequestStruct)).toThrow(
      StructError,
    );
  });
});

describe('SignTransactionRequestStruct', () => {
  it('accepts a hex XRPL transaction', () => {
    expect(() =>
      assert(signTransactionRequest, SignTransactionRequestStruct),
    ).not.toThrow();
  });

  it.each([
    {
      ...signTransactionRequest,
      request: {
        method: 'signMessage',
        params: { transaction },
      },
    },
    {
      ...signTransactionRequest,
      request: {
        method: MultichainMethod.SignTransaction,
        params: { transaction: 'not-a-transaction' },
      },
    },
    {
      ...signTransactionRequest,
      account: 'not-a-uuid',
    },
    {
      ...signTransactionRequest,
      scope: 'xrpl:1',
    },
  ])('rejects an invalid sign request', (request) => {
    expect(() => assert(request, SignTransactionRequestStruct)).toThrow(
      StructError,
    );
  });
});

describe('SignTransactionResponseStruct', () => {
  it('accepts a signed blob and hash', () => {
    expect(() =>
      assert(
        { tx_blob: transaction, hash: transactionHash },
        SignTransactionResponseStruct,
      ),
    ).not.toThrow();
  });

  it.each([
    { tx_blob: 'zz', hash: transactionHash },
    { tx_blob: transaction, hash: 'not-hex' },
    { tx_blob: transaction },
  ])('rejects an invalid sign response', (response) => {
    expect(() => assert(response, SignTransactionResponseStruct)).toThrow(
      StructError,
    );
  });
});

describe('account id requests', () => {
  it.each([
    ['getAccount', GetAccountRequestStruct],
    ['deleteAccount', DeleteAccountRequestStruct],
    ['listAccountAssets', ListAccountAssetsRequestStruct],
  ])('accepts an account id for %s', (_label, struct: Struct<string>) => {
    expect(() => assert(accountId, struct)).not.toThrow();
  });

  it.each([
    GetAccountRequestStruct,
    DeleteAccountRequestStruct,
    ListAccountAssetsRequestStruct,
  ])('rejects a non-uuid account id', (struct) => {
    expect(() => assert('not-a-uuid', struct)).toThrow(StructError);
  });
});

describe('ListAccountTransactionsRequestStruct', () => {
  it.each([
    { accountId, pagination: { limit: 1, next: null } },
    { accountId, pagination: { limit: 10, next: transactionHash } },
    { accountId, pagination: { limit: 10 } },
  ])('accepts a transaction page', (request) => {
    expect(() =>
      assert(request, ListAccountTransactionsRequestStruct),
    ).not.toThrow();
  });

  it.each([
    { accountId: 'not-a-uuid', pagination: { limit: 10, next: null } },
    { accountId, pagination: { limit: 0, next: null } },
    { accountId, pagination: { limit: 10, next: accountId } },
    { accountId, pagination: { limit: 10, next: 'not-a-hash' } },
  ])('rejects an invalid transaction page', (request) => {
    expect(() => assert(request, ListAccountTransactionsRequestStruct)).toThrow(
      StructError,
    );
  });
});

describe('SetSelectedAccountsRequestStruct', () => {
  it.each([
    { accountIds: [] as string[] },
    { accountIds: [accountId] },
    { accountIds: [accountId, accountId] },
  ])('accepts a list of account ids', ({ accountIds }) => {
    expect(() =>
      assert(accountIds, SetSelectedAccountsRequestStruct),
    ).not.toThrow();
  });

  it('rejects a non-uuid account id', () => {
    expect(() =>
      assert(['not-a-uuid'], SetSelectedAccountsRequestStruct),
    ).toThrow(StructError);
  });
});

describe('ExportAccountRequestStruct', () => {
  it.each([
    {
      request: { accountId },
      expected: {
        accountId,
        options: {
          type: 'private-key' as const,
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        },
      },
    },
    {
      request: { accountId, options: { type: 'private-key' as const } },
      expected: {
        accountId,
        options: {
          type: 'private-key' as const,
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        },
      },
    },
    {
      request: {
        accountId,
        options: {
          type: 'private-key' as const,
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        },
      },
      expected: {
        accountId,
        options: {
          type: 'private-key' as const,
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        },
      },
    },
  ])('accepts a valid exportAccount request', ({ request, expected }) => {
    expect(create(request, ExportAccountRequestStruct)).toStrictEqual(expected);
  });

  it.each([
    { accountId: 'not-a-uuid' },
    {
      accountId,
      options: {
        type: 'mnemonic',
        encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
      },
    },
    { accountId, options: { type: 'private-key', encoding: 'utf-8' } },
    { accountId, options: { type: 'private-key', encoding: 'base32' } },
    { accountId, options: { type: 'private-key', encoding: 'base58' } },
  ])('rejects an invalid exportAccount request', (request) => {
    expect(() => assert(request, ExportAccountRequestStruct)).toThrow(
      StructError,
    );
  });
});

describe('GetAccountBalancesRequestStruct', () => {
  it('accepts native, IOU, and MPT asset ids', () => {
    expect(() =>
      assert(
        {
          accountId,
          assets: [
            'xrpl:0/slip44:144',
            `xrpl:0/token:USD.${issuer}`,
            'xrpl:0/xls33:05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3',
          ],
        },
        GetAccountBalancesRequestStruct,
      ),
    ).not.toThrow();
  });

  it.each([
    { accountId: 'not-a-uuid', assets: ['xrpl:0/slip44:144'] },
    { accountId, assets: ['xrpl:0/slip44:148'] },
    { accountId, assets: ['xrpl:0/token:USD'] },
  ])('rejects an invalid balance request', (request) => {
    expect(() => assert(request, GetAccountBalancesRequestStruct)).toThrow(
      StructError,
    );
  });
});
