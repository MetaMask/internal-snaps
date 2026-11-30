import type { JsonRpcRequest } from '@metamask/utils';

import { BrazeMethod, onClientRequest } from './rpc';

const PARAMS = {
  profileId: 'profile-id',
  config: {
    apiKey: '00000000-0000-0000-0000-000000000000',
    endpoint: 'sdk.iad-01.braze.com',
    appVersion: '13.0.0',
  },
};

/**
 * Call the client request handler.
 *
 * @param method - The method.
 * @param params - The params.
 * @returns The handler result.
 */
async function call(method: string, params: unknown): Promise<unknown> {
  return onClientRequest({
    request: {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    } as JsonRpcRequest,
  });
}

describe('onClientRequest', () => {
  it('rejects unknown methods', async () => {
    await expect(call('wipeData', {})).rejects.toThrow(
      'The method does not exist / is not available.',
    );
  });

  describe('syncUser', () => {
    it('validates params and returns unimplemented flushed: false stub', async () => {
      expect(await call(BrazeMethod.SyncUser, PARAMS)).toStrictEqual({
        flushed: false,
      });
    });

    it.each([
      ['missing params', undefined],
      ['an empty profile ID', { ...PARAMS, profileId: '' }],
      ['an empty language', { ...PARAMS, language: '' }],
      [
        'an endpoint with a path or scheme',
        {
          ...PARAMS,
          config: {
            ...PARAMS.config,
            endpoint: 'https://sdk.iad-01.braze.com/evil',
          },
        },
      ],
      [
        'an endpoint with invalid host syntax',
        {
          ...PARAMS,
          config: {
            ...PARAMS.config,
            endpoint: '[invalid',
          },
        },
      ],
      ['unknown fields', { ...PARAMS, extra: true }],
    ])('rejects %s', async (_, params) => {
      await expect(call(BrazeMethod.SyncUser, params)).rejects.toThrow(
        expect.objectContaining({ code: -32602 }),
      );
    });
  });
});
