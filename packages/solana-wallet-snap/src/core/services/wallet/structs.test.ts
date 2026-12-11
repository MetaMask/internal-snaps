import { create, is } from '@metamask/superstruct';

import { Network } from '../../constants/solana';
import {
  MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
  MOCK_SIGN_IN_REQUEST,
  MOCK_SIGN_MESSAGE_REQUEST,
  MOCK_SIGN_IN_RESPONSE,
  MOCK_SIGN_MESSAGE_RESPONSE,
  MOCK_SIGN_TRANSACTION_REQUEST,
} from './mocks';
import {
  SolanaSignAndSendTransactionOptionsStruct,
  SolanaSignAndSendTransactionRequestStruct,
  SolanaSignAndSendTransactionResponseStruct,
  SolanaSignInRequestStruct,
  SolanaSignInResponseStruct,
  SolanaSignMessageRequestStruct,
  SolanaSignMessageResponseStruct,
  SolanaSignTransactionRequestStruct,
  SolanaSignTransactionResponseStruct,
  SolanaWalletRequestStruct,
} from './structs';

describe('SolanaWalletRequestStruct', () => {
  it.each([
    MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
    MOCK_SIGN_TRANSACTION_REQUEST,
    MOCK_SIGN_MESSAGE_REQUEST,
    MOCK_SIGN_IN_REQUEST,
  ])('accepts a $method request', (request) => {
    expect(is(request, SolanaWalletRequestStruct)).toBe(true);
  });

  it('rejects unsupported methods', () => {
    expect(
      is(
        { method: 'unsupportedMethod', params: {} },
        SolanaWalletRequestStruct,
      ),
    ).toBe(false);
  });

  it('rejects requests with an unsupported scope', () => {
    expect(
      is(
        {
          ...MOCK_SIGN_TRANSACTION_REQUEST,
          params: {
            ...MOCK_SIGN_TRANSACTION_REQUEST.params,
            scope: 'solana:invalid',
          },
        },
        SolanaWalletRequestStruct,
      ),
    ).toBe(false);
  });

  it('rejects an empty account address', () => {
    expect(() =>
      create(
        {
          ...MOCK_SIGN_TRANSACTION_REQUEST,
          params: {
            ...MOCK_SIGN_TRANSACTION_REQUEST.params,
            account: { address: '' },
          },
        },
        SolanaSignTransactionRequestStruct,
      ),
    ).toThrow('Account address is required');
  });

  it('rejects an invalid account address', () => {
    expect(() =>
      create(
        {
          ...MOCK_SIGN_TRANSACTION_REQUEST,
          params: {
            ...MOCK_SIGN_TRANSACTION_REQUEST.params,
            account: { address: 'not a Solana address' },
          },
        },
        SolanaSignTransactionRequestStruct,
      ),
    ).toThrow('Invalid Solana address format');
  });

  it('rejects a transaction that is not base64 encoded', () => {
    expect(
      is(
        {
          ...MOCK_SIGN_TRANSACTION_REQUEST,
          params: {
            ...MOCK_SIGN_TRANSACTION_REQUEST.params,
            transaction: 'not base64!',
          },
        },
        SolanaSignTransactionRequestStruct,
      ),
    ).toBe(false);
  });

  it('accepts the transaction options', () => {
    expect(
      is(
        {
          commitment: 'confirmed',
          preflightCommitment: 'processed',
          minContextSlot: 1,
          skipPreflight: true,
          maxRetries: 3,
          sourceAssetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
          destAssetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
        },
        SolanaSignAndSendTransactionOptionsStruct,
      ),
    ).toBe(true);
  });
});

describe('SolanaSignInRequestStruct', () => {
  it('sanitizes the sign-in fields', () => {
    const request = create(
      {
        ...MOCK_SIGN_IN_REQUEST,
        params: {
          ...MOCK_SIGN_IN_REQUEST.params,
          statement: '  I accept the terms of service  ',
          resources: ['https://example.com/claim', 'not a uri'],
        },
      },
      SolanaSignInRequestStruct,
    );

    expect(request.params.statement).toBe('I accept the terms of service');
    expect(request.params.resources).toStrictEqual([
      'https://example.com/claim',
    ]);
  });

  it('rejects an invalid domain', () => {
    expect(() =>
      create(
        {
          ...MOCK_SIGN_IN_REQUEST,
          params: { ...MOCK_SIGN_IN_REQUEST.params, domain: 'invalid' },
        },
        SolanaSignInRequestStruct,
      ),
    ).toThrow('Invalid domain format');
  });

  it('rejects an invalid address', () => {
    expect(() =>
      create(
        {
          ...MOCK_SIGN_IN_REQUEST,
          params: { ...MOCK_SIGN_IN_REQUEST.params, address: 'invalid' },
        },
        SolanaSignInRequestStruct,
      ),
    ).toThrow('Invalid Solana address format');
  });

  it('rejects a statement that is empty after sanitization', () => {
    expect(() =>
      create(
        {
          ...MOCK_SIGN_IN_REQUEST,
          params: { ...MOCK_SIGN_IN_REQUEST.params, statement: '   ' },
        },
        SolanaSignInRequestStruct,
      ),
    ).toThrow('Statement cannot be empty');
  });

  it('rejects an invalid timestamp', () => {
    const request = create(
      {
        ...MOCK_SIGN_IN_REQUEST,
        params: {
          ...MOCK_SIGN_IN_REQUEST.params,
          issuedAt: 'not-a-timestamp',
        },
      },
      SolanaSignInRequestStruct,
    );

    expect(request.params.issuedAt).toBe('');
  });
});

describe('SolanaSignMessageRequestStruct', () => {
  it('accepts a sign message request', () => {
    expect(is(MOCK_SIGN_MESSAGE_REQUEST, SolanaSignMessageRequestStruct)).toBe(
      true,
    );
  });

  it('rejects a message that is not base64 encoded', () => {
    expect(
      is(
        {
          ...MOCK_SIGN_MESSAGE_REQUEST,
          params: {
            ...MOCK_SIGN_MESSAGE_REQUEST.params,
            message: 'not base64!',
          },
        },
        SolanaSignMessageRequestStruct,
      ),
    ).toBe(false);
  });
});

describe('response structs', () => {
  it('accepts a sign and send transaction response', () => {
    expect(
      is(
        { signature: '2n1rfebBmxvRd6MMdDdV5V9Hyy34FRBgVc6EFGjH78fN' },
        SolanaSignAndSendTransactionResponseStruct,
      ),
    ).toBe(true);
  });

  it('rejects a signature that is not base58 encoded', () => {
    expect(
      is(
        { signature: 'not base58!' },
        SolanaSignAndSendTransactionResponseStruct,
      ),
    ).toBe(false);
  });

  it('accepts a sign transaction response', () => {
    expect(
      is(
        { signedTransaction: 'c2lnbmVkLXRyYW5zYWN0aW9u' },
        SolanaSignTransactionResponseStruct,
      ),
    ).toBe(true);
  });

  it('accepts a sign message response', () => {
    expect(
      is(MOCK_SIGN_MESSAGE_RESPONSE, SolanaSignMessageResponseStruct),
    ).toBe(true);
  });

  it('rejects an unknown signature type', () => {
    expect(
      is(
        { ...MOCK_SIGN_MESSAGE_RESPONSE, signatureType: 'secp256k1' },
        SolanaSignMessageResponseStruct,
      ),
    ).toBe(false);
  });

  it('accepts a sign in response', () => {
    expect(is(MOCK_SIGN_IN_RESPONSE, SolanaSignInResponseStruct)).toBe(true);
  });

  it('accepts a request with the testnet scope', () => {
    expect(
      is(
        {
          ...MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
          params: {
            ...MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST.params,
            scope: Network.Testnet,
          },
        },
        SolanaSignAndSendTransactionRequestStruct,
      ),
    ).toBe(true);
  });
});
