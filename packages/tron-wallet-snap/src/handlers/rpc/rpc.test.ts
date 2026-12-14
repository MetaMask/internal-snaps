import { KeyringRpcMethod } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type { JsonRpcRequest } from '@metamask/snaps-sdk';
import { MethodNotFoundError, UnauthorizedError } from '@metamask/snaps-sdk';

import { mockLogger } from '../../utils/mockLogger';
import { RpcHandler } from './rpc';

/**
 * Builds a JSON-RPC request for the given method.
 *
 * @param method - The RPC method name.
 * @returns The JSON-RPC request.
 */
function createRequest(method: string): JsonRpcRequest {
  return { jsonrpc: '2.0', id: 1, method };
}

describe('RpcHandler', () => {
  let rpcHandler: RpcHandler;

  beforeEach(() => {
    rpcHandler = new RpcHandler({ logger: mockLogger });
  });

  it('logs and rejects unknown methods from an authorized origin', async () => {
    const request = createRequest(KeyringRpcMethod.ListAccounts);

    await expect(
      rpcHandler.handle(DEFAULT_METAMASK_ORIGIN, request),
    ).rejects.toBeInstanceOf(MethodNotFoundError);
    expect(mockLogger.log).toHaveBeenCalledWith(
      '[👋 RpcHandler]',
      'Handling RPC request',
      request,
    );
  });

  it('rejects requests without an origin before logging', async () => {
    await expect(
      rpcHandler.handle('', createRequest(KeyringRpcMethod.ListAccounts)),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(mockLogger.log).not.toHaveBeenCalled();
  });

  it('rejects methods the origin is not allowed to call', async () => {
    await expect(
      rpcHandler.handle(
        'https://unknown.example',
        createRequest(KeyringRpcMethod.ListAccounts),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(mockLogger.log).not.toHaveBeenCalled();
  });
});
