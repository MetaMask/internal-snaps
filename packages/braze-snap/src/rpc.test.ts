import { onClientRequest } from './rpc';

describe('onClientRequest', () => {
  it('rejects unknown methods', async () => {
    await expect(
      onClientRequest({
        request: {
          jsonrpc: '2.0',
          id: 1,
          method: 'syncUser',
          params: {},
        },
      }),
    ).rejects.toThrow('The method does not exist / is not available.');
  });
});
