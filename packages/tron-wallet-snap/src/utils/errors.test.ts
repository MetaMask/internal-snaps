import {
  BrokenCircuitError,
  createFetchPolicy,
  createFetchPolicyError,
  FetchPolicyErrorName,
} from '@metamask/snap-networks-utils';
import { SnapError, UserRejectedRequestError } from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';

import { trackError, withCatchAndThrowSnapError } from './errors';
import { mockLogger } from './mockLogger';

const setupTest = (): { mockSnapRequest: Mock } => {
  vi.clearAllMocks();

  const mockSnapRequest = vi.fn();
  Object.defineProperty(globalThis, 'snap', {
    configurable: true,
    value: { request: mockSnapRequest },
    writable: true,
  });

  return { mockSnapRequest };
};

describe('errors', () => {
  describe('trackError', () => {
    it('does not track UserRejectedRequestError', async () => {
      const { mockSnapRequest } = setupTest();

      expect(await trackError(new UserRejectedRequestError())).toBeUndefined();

      expect(mockSnapRequest).not.toHaveBeenCalled();
    });

    it('does not track errors the fetch policy already reported', async () => {
      const { mockSnapRequest } = setupTest();

      expect(await trackError(new BrokenCircuitError())).toBeUndefined();
      expect(
        await trackError(
          new Error('wrapped', { cause: new BrokenCircuitError() }),
        ),
      ).toBeUndefined();

      expect(mockSnapRequest).not.toHaveBeenCalled();
    });

    it('does not track a call that used up its retries', async () => {
      const { mockSnapRequest } = setupTest();
      const trackServiceDegraded = vi.fn().mockResolvedValue(undefined);
      const policy = createFetchPolicy({
        service: 'trongrid',
        logger: { warn: vi.fn(), error: vi.fn() },
        maxRetries: 0,
        analytics: {
          trackServiceDegraded,
          trackServiceUnavailable: vi.fn().mockResolvedValue(undefined),
        },
      });
      const error = createFetchPolicyError('fetch failed', {
        name: FetchPolicyErrorName.Network,
      });

      await expect(
        policy.execute(vi.fn().mockRejectedValue(error)),
      ).rejects.toBe(error);

      expect(trackServiceDegraded).toHaveBeenCalledTimes(1);
      expect(await trackError(error)).toBeUndefined();
      expect(mockSnapRequest).not.toHaveBeenCalled();
    });

    it('sanitizes errors before tracking', async () => {
      const { mockSnapRequest } = setupTest();
      mockSnapRequest.mockResolvedValue('tracked-error-id');

      await trackError(new Error('Failed to derive private key'));

      expect(mockSnapRequest).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: {
          error: expect.objectContaining({
            message:
              'Key derivation failed. Please check your connection and try again.',
          }),
        },
      });
    });
  });

  describe('withCatchAndThrowSnapError', () => {
    it('returns the result when the function succeeds', async () => {
      setupTest();

      const mockFn = vi.fn().mockResolvedValue('success');

      const result = await withCatchAndThrowSnapError(mockFn);

      expect(result).toBe('success');
      expect(mockFn).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('tracks, logs, and re-throws errors as SnapError', async () => {
      const { mockSnapRequest } = setupTest();
      mockSnapRequest.mockResolvedValue('tracked-error-id');

      const originalError = new Error('Test error');
      const mockFn = vi.fn().mockRejectedValue(originalError);

      await expect(withCatchAndThrowSnapError(mockFn)).rejects.toThrow(
        SnapError,
      );

      expect(mockSnapRequest).toHaveBeenCalledTimes(1);
      expect(mockFn).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
    });

    it('skips tracking RPC for user rejections', async () => {
      const { mockSnapRequest } = setupTest();
      const mockFn = vi.fn().mockRejectedValue(new UserRejectedRequestError());

      await expect(withCatchAndThrowSnapError(mockFn)).rejects.toThrow(
        UserRejectedRequestError,
      );

      expect(mockSnapRequest).not.toHaveBeenCalled();
    });
  });
});
