import type { WebSocketMessage } from '@metamask/snaps-sdk';

import { parseWebSocketMessage } from './parseWebSocketMessage';

const createMessage = (data: unknown): WebSocketMessage =>
  ({ data }) as WebSocketMessage;

const notification = {
  jsonrpc: '2.0',
  method: 'accountNotification',
  params: { subscription: 1, result: { value: 42 } },
};

describe('parseWebSocketMessage', () => {
  it('parses a JSON string message', () => {
    expect(
      parseWebSocketMessage(createMessage(JSON.stringify(notification))),
    ).toStrictEqual(notification);
  });

  it('returns an already parsed object message as is', () => {
    expect(parseWebSocketMessage(createMessage(notification))).toBe(
      notification,
    );
  });

  it('parses a SIP-20 text message with a string payload', () => {
    expect(
      parseWebSocketMessage(
        createMessage({ type: 'text', message: JSON.stringify(notification) }),
      ),
    ).toStrictEqual(notification);
  });

  it('parses a SIP-20 text message with an object payload', () => {
    expect(
      parseWebSocketMessage(
        createMessage({ type: 'text', message: notification }),
      ),
    ).toStrictEqual(notification);
  });

  it('parses a SIP-20 binary message', () => {
    const bytes = Uint8Array.from(Buffer.from(JSON.stringify(notification)));

    expect(
      parseWebSocketMessage(createMessage({ type: 'binary', message: bytes })),
    ).toStrictEqual(notification);
  });

  it('throws for an unknown SIP-20 message type', () => {
    expect(() =>
      parseWebSocketMessage(createMessage({ type: 'unknown' })),
    ).toThrow('Unknown message data');
  });
});
