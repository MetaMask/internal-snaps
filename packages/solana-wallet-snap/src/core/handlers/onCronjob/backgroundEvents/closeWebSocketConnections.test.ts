import { webSocketConnectionService } from '../../../../snapContext';
import { closeWebSocketConnections } from './closeWebSocketConnections';

describe('closeWebSocketConnections', () => {
  it('closes every WebSocket connection', async () => {
    const closeAllConnections = vi
      .spyOn(webSocketConnectionService, 'closeAllConnections')
      .mockResolvedValue(undefined);

    await closeWebSocketConnections({
      request: {
        jsonrpc: '2.0',
        id: '1',
        method: 'closeWebSocketConnections',
        params: {},
      },
    });

    expect(closeAllConnections).toHaveBeenCalledOnce();
  });
});
