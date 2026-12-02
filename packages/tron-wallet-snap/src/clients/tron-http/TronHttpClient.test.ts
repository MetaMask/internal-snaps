import * as snapNetworksUtils from '@metamask/snap-networks-utils';
import {
  BaseConfigProvider,
  FetchPolicyErrorName,
} from '@metamask/snap-networks-utils';

import { Network } from '../../constants';
import {
  ConfigStruct,
  ENVIRONMENT,
} from '../../services/config/ConfigProvider';
import { fetchPolicyReporting } from '../../utils/analytics';
import { TronHttpClient } from './TronHttpClient';

describe('TronHttpClient', () => {
  const originalFetch = global.fetch;
  const configProvider = new BaseConfigProvider(ENVIRONMENT, ConfigStruct);

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('reports outages through the fetch policy of each network', () => {
    const createFetchPolicySpy = vi.spyOn(
      snapNetworksUtils,
      'createFetchPolicy',
    );

    expect(() => new TronHttpClient({ configProvider })).not.toThrow();

    for (const network of Object.values(Network)) {
      expect(createFetchPolicySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'tronweb_provider',
          chainIdCaip: network,
          ...fetchPolicyReporting,
        }),
      );
    }
  });

  it('retries when reading the response body fails', async () => {
    const failedResponse = new globalThis.Response('', { status: 200 });
    vi.spyOn(failedResponse, 'text').mockRejectedValueOnce(
      Object.assign(new Error('Body failed'), {
        name: FetchPolicyErrorName.Network,
      }),
    );
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(failedResponse)
      .mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify({ freeNetUsed: 1 }), {
          status: 200,
        }),
      );
    const client = new TronHttpClient({ configProvider });

    expect(
      await client.getAccountResources(Network.Mainnet, 'address'),
    ).toStrictEqual({ freeNetUsed: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves allowed 404 transaction responses', async () => {
    const response = new globalThis.Response('', { status: 404 });
    const textMock = vi
      .spyOn(response, 'text')
      .mockRejectedValueOnce(new Error('Body failed'));
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce(response);
    const client = new TronHttpClient({ configProvider });

    expect(
      await client.getTransactionInfoById(Network.Mainnet, 'tx-id'),
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(textMock).not.toHaveBeenCalled();
  });

  it('returns unclaimed staking rewards and defaults to zero', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify({ reward: 12345 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify({}), { status: 200 }),
      );
    const client = new TronHttpClient({ configProvider });

    expect(await client.getReward(Network.Mainnet, 'address')).toBe(12345);
    expect(await client.getReward(Network.Mainnet, 'other-address')).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe('request cache', () => {
    it('serves identical requests from the cache within the TTL', async () => {
      const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
        async () =>
          new globalThis.Response(JSON.stringify({ freeNetUsed: 1 }), {
            status: 200,
          }),
      );
      const client = new TronHttpClient({ configProvider });

      const first = await client.getAccountResources(
        Network.Mainnet,
        'address',
      );
      const cached = await client.getAccountResources(
        Network.Mainnet,
        'address',
      );

      expect(first).toStrictEqual({ freeNetUsed: 1 });
      expect(cached).toStrictEqual({ freeNetUsed: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('refetches identical requests after the cache TTL elapses', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
          async () =>
            new globalThis.Response(JSON.stringify({ freeNetUsed: 1 }), {
              status: 200,
            }),
        );
        const client = new TronHttpClient({ configProvider });

        await client.getAccountResources(Network.Mainnet, 'address');
        vi.advanceTimersByTime(5_001);
        await client.getAccountResources(Network.Mainnet, 'address');

        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not deduplicate requests with different arguments', async () => {
      const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(
        async () =>
          new globalThis.Response(JSON.stringify({ freeNetUsed: 1 }), {
            status: 200,
          }),
      );
      const client = new TronHttpClient({ configProvider });

      await Promise.all([
        client.getAccountResources(Network.Mainnet, 'address-1'),
        client.getAccountResources(Network.Mainnet, 'address-2'),
      ]);

      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
