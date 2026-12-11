import type { Logger } from '@metamask/snap-networks-utils';
import type { EntropySource } from '@metamask/snaps-sdk';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';

import type { Preferences } from '../../types/snap';
import { mockLogger } from '../../utils/mockLogger';
import { SnapClient } from './SnapClient';

// Mock the global snap object
const mockSnapRequest = vi.fn();
vi.stubGlobal('snap', {
  request: mockSnapRequest,
});

/**
 * Creates a fresh SnapClient and executes the given test function with it.
 * Resets the `snap.request` mock before each invocation.
 *
 * @param testFn - The test body receiving the client and mock.
 * @returns Whatever the test function returns.
 */
async function withSnapClient(
  testFn: (setup: {
    snapClient: SnapClient;
    mockSnapRequest: Mock;
    mockLogger: Logger;
  }) => void | Promise<void>,
): Promise<void> {
  mockSnapRequest.mockReset();
  const snapClient = new SnapClient();
  await testFn({ snapClient, mockSnapRequest, mockLogger });
}

describe('SnapClient', () => {
  describe('withInterfaceLock', () => {
    it('serializes work for one interface while allowing another to proceed', async () => {
      await withSnapClient(async ({ snapClient }) => {
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        const calls: string[] = [];
        const first = snapClient.withInterfaceLock('one', async () => {
          calls.push('first');
          await pending;
        });
        const second = snapClient.withInterfaceLock('one', async () => {
          calls.push('second');
        });
        await snapClient.withInterfaceLock('two', async () => {
          calls.push('other');
        });
        expect(calls).toStrictEqual(['first', 'other']);
        release();
        await Promise.all([first, second]);
        expect(calls).toStrictEqual(['first', 'other', 'second']);
      });
    });

    it('releases the lock after an error and returns callback values', async () => {
      await withSnapClient(async ({ snapClient }) => {
        await expect(
          snapClient.withInterfaceLock('one', async () => {
            throw new Error('failed');
          }),
        ).rejects.toThrow('failed');
        expect(await snapClient.withInterfaceLock('one', async () => 42)).toBe(
          42,
        );
      });
    });
  });
  describe('getInterfaceContext', () => {
    it('returns context when interface exists', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          const mockContext = { foo: 'bar' };
          mockRequest.mockResolvedValue(mockContext);

          const result = await snapClient.getInterfaceContext('test-id');

          expect(result).toStrictEqual(mockContext);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_getInterfaceContext',
            params: { id: 'test-id' },
          });
        },
      );
    });

    it('returns null when rawContext is falsy', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue(null);

          const result = await snapClient.getInterfaceContext('test-id');

          expect(result).toBeNull();
        },
      );
    });
  });

  describe('updateInterface', () => {
    it('returns the update result on success', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue(null);

          const result = await snapClient.updateInterface(
            'test-id',
            '<div>test</div>',
            { context: 'data' },
          );

          expect(result).toBeNull();
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_updateInterface',
            params: {
              id: 'test-id',
              ui: '<div>test</div>',
              context: { context: 'data' },
            },
          });
        },
      );
    });
  });

  describe('trackError', () => {
    it('does not call snap_trackError for user rejections', async () => {
      await withSnapClient(
        async ({
          snapClient,
          mockSnapRequest: mockRequest,
          mockLogger: logger,
        }) => {
          const result = await snapClient.trackError(
            new UserRejectedRequestError(),
          );

          expect(result).toBeUndefined();
          expect(mockRequest).not.toHaveBeenCalled();
          expect(logger.error).not.toHaveBeenCalled();
        },
      );
    });

    it('returns the Sentry event ID and forwards the serialized error', async () => {
      await withSnapClient(
        async ({
          snapClient,
          mockSnapRequest: mockRequest,
          mockLogger: logger,
        }) => {
          mockRequest.mockResolvedValue('evt_abc123');
          const error = new Error('boom');
          error.name = 'BoomError';

          const result = await snapClient.trackError(error);

          expect(result).toBe('evt_abc123');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_trackError',
            params: {
              error: expect.objectContaining({
                name: 'BoomError',
                message: 'boom',
                cause: null,
              }),
            },
          });
          expect(logger.error).not.toHaveBeenCalled();
        },
      );
    });

    it('swallows RPC failures and logs an error', async () => {
      await withSnapClient(
        async ({
          snapClient,
          mockSnapRequest: mockRequest,
          mockLogger: logger,
        }) => {
          const rpcError = new Error('rpc down');
          mockRequest.mockRejectedValue(rpcError);

          const result = await snapClient.trackError(new Error('x'));

          expect(result).toBeUndefined();
          expect(logger.error).toHaveBeenCalledTimes(1);
          expect(logger.error).toHaveBeenCalledWith(
            { error: rpcError },
            'Failed to track error',
          );
        },
      );
    });

    it('serializes the error cause recursively', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue('evt_xyz');
          const inner = new Error('inner');
          const outer = new Error('outer', { cause: inner });

          await snapClient.trackError(outer);

          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_trackError',
            params: {
              error: expect.objectContaining({
                message: 'outer',
                cause: expect.objectContaining({
                  name: 'Error',
                  message: 'inner',
                }),
              }),
            },
          });
        },
      );
    });
  });

  describe('getBip32Entropy', () => {
    it('forwards the entropy source when one is provided', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          const node = { publicKey: 'pub' };
          mockRequest.mockResolvedValue(node);

          const result = await snapClient.getBip32Entropy({
            entropySource: 'entropy-source-1',
            path: ['m', "44'", "195'"],
            curve: 'secp256k1',
          });

          expect(result).toBe(node);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_getBip32Entropy',
            params: {
              path: ['m', "44'", "195'"],
              curve: 'secp256k1',
              source: 'entropy-source-1',
            },
          });
        },
      );
    });

    it('omits the source when no entropy source is provided', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue({ publicKey: 'pub' });

          await snapClient.getBip32Entropy({
            path: ['m', "44'", "195'"],
            curve: 'ed25519',
          });

          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_getBip32Entropy',
            params: {
              path: ['m', "44'", "195'"],
              curve: 'ed25519',
            },
          });
        },
      );
    });
  });

  describe('createInterface', () => {
    it('creates an interface with the provided UI and context', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue('interface-id');

          const result = await snapClient.createInterface('<div />', {
            foo: 'bar',
          });

          expect(result).toBe('interface-id');
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_createInterface',
            params: { ui: '<div />', context: { foo: 'bar' } },
          });
        },
      );
    });
  });

  describe('resolveInterface', () => {
    it('resolves the interface with the provided value', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue(null);

          const result = await snapClient.resolveInterface(
            'interface-id',
            true,
          );

          expect(result).toBeNull();
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_resolveInterface',
            params: { id: 'interface-id', value: true },
          });
        },
      );
    });
  });

  describe('showDialog', () => {
    it('shows the dialog for an interface', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue(true);

          const result = await snapClient.showDialog('interface-id');

          expect(result).toBe(true);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_dialog',
            params: { id: 'interface-id' },
          });
        },
      );
    });
  });

  describe('getPreferences', () => {
    it('returns the snap preferences', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          const preferences = {
            locale: 'en',
            currency: 'usd',
          } as Preferences;
          mockRequest.mockResolvedValue(preferences);

          const result = await snapClient.getPreferences();

          expect(result).toBe(preferences);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_getPreferences',
          });
        },
      );
    });
  });

  describe('getClientStatus', () => {
    it('returns the client lock status', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue({ locked: false });

          const result = await snapClient.getClientStatus();

          expect(result).toStrictEqual({ locked: false });
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_getClientStatus',
          });
        },
      );
    });
  });

  describe('scheduleBackgroundEvent', () => {
    it('schedules an event with explicit params', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue('event-id');

          const result = await snapClient.scheduleBackgroundEvent({
            method: 'refresh',
            params: { accountId: 'account-1' },
            duration: 'PT1M',
          });

          expect(result).toBe('event-id');
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_scheduleBackgroundEvent',
            params: {
              duration: 'PT1M',
              request: {
                method: 'refresh',
                params: { accountId: 'account-1' },
              },
            },
          });
        },
      );
    });

    it('defaults params to an empty object', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          mockRequest.mockResolvedValue('event-id');

          await snapClient.scheduleBackgroundEvent({
            method: 'refresh',
            duration: 'PT1M',
          });

          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_scheduleBackgroundEvent',
            params: {
              duration: 'PT1M',
              request: { method: 'refresh', params: {} },
            },
          });
        },
      );
    });
  });

  describe('listEntropySources', () => {
    it('returns the available entropy sources', async () => {
      await withSnapClient(
        async ({ snapClient, mockSnapRequest: mockRequest }) => {
          const sources = [{ id: 'entropy-1' }] as EntropySource[];
          mockRequest.mockResolvedValue(sources);

          const result = await snapClient.listEntropySources();

          expect(result).toBe(sources);
          expect(mockRequest).toHaveBeenCalledWith({
            method: 'snap_listEntropySources',
          });
        },
      );
    });
  });
});
