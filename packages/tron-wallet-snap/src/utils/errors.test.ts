import {
  BrokenCircuitError,
  createFetchPolicy,
  createFetchPolicyError,
  FailurePhase,
  FetchPolicyErrorName,
  withFailurePhase,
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

/**
 * Awaits a promise that is expected to reject, and returns the rejection
 * reason so tests can inspect the rethrown error's code and data.
 *
 * @param promise - The promise expected to reject.
 * @returns The rejection reason.
 */
async function getRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject.');
}

describe('errors', () => {
  describe('trackError', () => {
    it('does not track UserRejectedRequestError', async () => {
      const { mockSnapRequest } = setupTest();

      expect(await trackError(new UserRejectedRequestError())).toBeUndefined();

      expect(mockSnapRequest).not.toHaveBeenCalled();
    });

    it('does not track a failure-phase-tagged user rejection', async () => {
      const { mockSnapRequest } = setupTest();

      const taggedRejection = withFailurePhase(
        new UserRejectedRequestError(),
        FailurePhase.Confirmation,
      );

      expect(await trackError(taggedRejection)).toBeUndefined();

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

    it('skips tracking and rethrows a failure-phase-tagged user rejection', async () => {
      const { mockSnapRequest } = setupTest();
      const mockFn = vi
        .fn()
        .mockRejectedValue(
          withFailurePhase(
            new UserRejectedRequestError(),
            FailurePhase.Confirmation,
          ),
        );

      const rejection = await getRejection(withCatchAndThrowSnapError(mockFn));

      // The tagged rejection is an expected user action, so it never reaches
      // MetaMask Sentry.
      expect(mockSnapRequest).not.toHaveBeenCalled();

      // The boundary rethrows the tagged SnapError untouched, keeping the
      // code the client classifies and the failure-phase tag.
      expect(rejection).toBeInstanceOf(SnapError);
      expect((rejection as SnapError).code).toBe(4001);
      expect((rejection as SnapError).data).toStrictEqual({
        failurePhase: 'confirmation',
      });
    });
  });
});
