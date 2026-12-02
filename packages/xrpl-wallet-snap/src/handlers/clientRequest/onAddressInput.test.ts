import type { JsonRpcRequest } from '@metamask/utils';

import { ClientRequestMethod, MultiChainSendErrorCodes } from './api';
import type { OnAddressInputJsonRpcRequest } from './api';
import { OnAddressInputHandler } from './onAddressInput';

const xrplAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

describe('OnAddressInputHandler', () => {
  const handler = new OnAddressInputHandler();

  it('returns valid when the address passes validation', async () => {
    const request: OnAddressInputJsonRpcRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.OnAddressInput,
      params: { value: xrplAddress },
    };

    expect(await handler.handle(request)).toStrictEqual({
      valid: true,
      errors: [],
    });
  });

  it.each<JsonRpcRequest>([
    {
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.OnAddressInput,
      params: { value: 'not-an-xrpl-address' },
    },
    {
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.OnAmountInput,
      params: { value: xrplAddress },
    },
    {
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.OnAddressInput,
      params: {},
    },
  ])('returns invalid when the request fails validation', async (request) => {
    expect(await handler.handle(request)).toStrictEqual({
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    });
  });
});
