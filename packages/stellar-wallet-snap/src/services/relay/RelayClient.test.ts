import { KnownCaip2ChainId } from '../../api';
import { TransactionSendException } from '../network/exceptions';
import { RelayClient } from './RelayClient';

describe('RelayClient', () => {
  const RELAY_URL = 'https://relay.test/api/relay';
  const SIGNED_XDR = 'AAAAAgAAAAB';

  const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('posts the signed envelope and returns the relay hash', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ hash: 'abc123' }));
    const client = new RelayClient({ url: RELAY_URL }, fetchMock);

    const hash = await client.submitTransaction({
      transactionXdr: SIGNED_XDR,
      scope: KnownCaip2ChainId.Mainnet,
      payFee: 'sponsor',
    });

    expect(hash).toBe('abc123');
    expect(fetchMock).toHaveBeenCalledWith(RELAY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        transaction: SIGNED_XDR,
        scope: KnownCaip2ChainId.Mainnet,
        payFee: 'sponsor',
      }),
    });
  });

  it('tells the relay the user pays the fee when it is not sponsored', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ hash: 'abc123' }));
    const client = new RelayClient({ url: RELAY_URL }, fetchMock);

    await client.submitTransaction({
      transactionXdr: SIGNED_XDR,
      scope: KnownCaip2ChainId.Mainnet,
      payFee: 'user',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ payFee: 'user' });
  });

  it('throws TransactionSendException on a non-2xx response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: 'nope' }, 500));
    const client = new RelayClient({ url: RELAY_URL }, fetchMock);

    await expect(
      client.submitTransaction({
        transactionXdr: SIGNED_XDR,
        scope: KnownCaip2ChainId.Mainnet,
        payFee: 'sponsor',
      }),
    ).rejects.toBeInstanceOf(TransactionSendException);
  });

  it('throws TransactionSendException when the response has no hash', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const client = new RelayClient({ url: RELAY_URL }, fetchMock);

    await expect(
      client.submitTransaction({
        transactionXdr: SIGNED_XDR,
        scope: KnownCaip2ChainId.Mainnet,
        payFee: 'sponsor',
      }),
    ).rejects.toBeInstanceOf(TransactionSendException);
  });

  it('throws TransactionSendException when the network request fails', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('offline'));
    const client = new RelayClient({ url: RELAY_URL }, fetchMock);

    await expect(
      client.submitTransaction({
        transactionXdr: SIGNED_XDR,
        scope: KnownCaip2ChainId.Mainnet,
        payFee: 'sponsor',
      }),
    ).rejects.toBeInstanceOf(TransactionSendException);
  });
});
