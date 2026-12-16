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

  describe('TRC10 token metadata', () => {
    const trc10Token = {
      id: '1002000',
      owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
      name: '5452433130',
      abbr: '5452',
      total_supply: 1_000_000,
      trx_num: 1,
      // eslint-disable-next-line id-denylist
      num: 1,
      precision: 6,
      start_time: 1,
      end_time: 2,
      description: '',
      url: '',
    };

    it('fetches the token and exposes decoded metadata', async () => {
      const fetchMock = vi
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify(trc10Token), { status: 200 }),
        );
      const client = new TronHttpClient({ configProvider });

      expect(
        await client.getTRC10TokenById('1002000', Network.Mainnet),
      ).toStrictEqual(trc10Token);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain('/wallet/getassetissuebyid');
      expect(JSON.parse(init.body as string)).toStrictEqual({
        value: '1002000',
      });
    });

    it('decodes the token name and symbol into metadata', async () => {
      const fetchMock = vi
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify(trc10Token), { status: 200 }),
        );
      const client = new TronHttpClient({ configProvider });

      expect(
        await client.getTRC10TokenMetadata('1002000', Network.Mainnet),
      ).toStrictEqual({
        name: 'TRC10',
        symbol: 'TR',
        decimals: 6,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects malformed token responses', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify({ id: '1002000' }), {
          status: 200,
        }),
      );
      const client = new TronHttpClient({ configProvider });

      await expect(
        client.getTRC10TokenById('1002000', Network.Mainnet),
      ).rejects.toThrow('Expected a string, but received: undefined');
    });
  });

  describe('getTransactionInfoById', () => {
    it('returns confirmed transaction info', async () => {
      const txInfo = { id: 'tx-id', blockNumber: 42 };
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify(txInfo), { status: 200 }),
      );
      const client = new TronHttpClient({ configProvider });

      expect(
        await client.getTransactionInfoById(Network.Mainnet, 'tx-id'),
      ).toStrictEqual(txInfo);
    });

    it('returns null when the transaction has no id or block number', async () => {
      const fetchMock = vi
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify({ id: 'tx-id' }), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify({ blockNumber: 42 }), {
            status: 200,
          }),
        );
      const client = new TronHttpClient({ configProvider });

      expect(
        await client.getTransactionInfoById(Network.Mainnet, 'tx-id'),
      ).toBeNull();
      expect(
        await client.getTransactionInfoById(Network.Mainnet, 'other-tx-id'),
      ).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('triggerConstantContract', () => {
    const response = {
      result: { result: true },
      energy_used: 100,
      constant_result: ['00'],
      transaction: {
        ret: [{ ret: 'SUCCESS' }],
        visible: true,
        txID: 'tx-id',
        raw_data: {
          contract: [
            {
              parameter: {
                value: {
                  data: '00',
                  owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
                  contract_address:
                    '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
                },
                type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
              },
              type: 'TriggerSmartContract',
            },
          ],
          ref_block_bytes: '0123',
          ref_block_hash: 'aabbccdd00112233',
          expiration: 1,
          timestamp: 1,
        },
        raw_data_hex: '00',
      },
    };

    it('returns the constant contract result and drops undefined fields', async () => {
      const fetchMock = vi
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify(response), { status: 200 }),
        );
      const client = new TronHttpClient({ configProvider });

      const result = await client.triggerConstantContract(Network.Mainnet, {
        owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        contract_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
        data: '00',
        call_value: undefined,
        token_id: undefined,
      });

      expect(result).toStrictEqual(response);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toStrictEqual({
        owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        contract_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
        data: '00',
      });
    });
  });

  describe('getContract', () => {
    it('returns contract info when the contract exists', async () => {
      const contract = {
        origin_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        consume_user_resource_percent: 30,
        origin_energy_limit: 1_000_000,
      };
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify(contract), { status: 200 }),
      );
      const client = new TronHttpClient({ configProvider });

      expect(await client.getContract(Network.Mainnet, '41bace')).toStrictEqual(
        contract,
      );
    });

    it('returns null for an empty contract response', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response(JSON.stringify({}), { status: 200 }),
      );
      const client = new TronHttpClient({ configProvider });

      expect(await client.getContract(Network.Mainnet, '41bace')).toBeNull();
    });

    it('rejects malformed contract responses', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response(
          JSON.stringify({ consume_user_resource_percent: -1 }),
          { status: 200 },
        ),
      );
      const client = new TronHttpClient({ configProvider });

      await expect(
        client.getContract(Network.Mainnet, '41bace'),
      ).rejects.toThrow('Expected a number greater than or equal to 0');
    });
  });

  it('retries and reports HTTP failures through the fetch policy', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new globalThis.Response('', { status: 500 }));
    const client = new TronHttpClient({ configProvider });

    await expect(
      client.getAccountResources(Network.Mainnet, 'address'),
    ).rejects.toThrow('HTTP error! status: 500');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
