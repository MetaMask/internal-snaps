import {
  InternalError,
  InvalidParamsError,
  SnapError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';

import { BrokenCircuitError } from '../fetchPolicy/createFetchPolicy';
import { mockLogger } from '../logger/__mocks__/Logger';
import type { TrackErrorFn } from './errors';
import { FailurePhase, withFailurePhase } from './failurePhase';
import { createSnapErrorHandling, createTrackError } from './trackError';
import type { TrackErrorCapableProvider } from './trackError';

const setupTrackErrorTest = (): {
  request: Mock;
  trackError: TrackErrorFn;
} => {
  vi.clearAllMocks();

  const request = vi.fn();
  const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
  const trackError = createTrackError({
    getSnapProvider,
    logError: mockLogger.error.bind(mockLogger),
  });

  return { request, trackError };
};

describe('trackError', () => {
  describe('createTrackError', () => {
    it('does not track UserRejectedRequestError', async () => {
      const { request, trackError } = setupTrackErrorTest();

      expect(await trackError(new UserRejectedRequestError())).toBeUndefined();

      expect(request).not.toHaveBeenCalled();
    });

    it('does not track a user rejection tagged with a failure phase', async () => {
      const { request, trackError } = setupTrackErrorTest();
      const tagged = withFailurePhase(
        new UserRejectedRequestError(),
        FailurePhase.Confirmation,
      );

      // `withFailurePhase` returns a generic `SnapError`, so the rejection is
      // no longer an `instanceof UserRejectedRequestError`.
      expect(tagged).not.toBeInstanceOf(UserRejectedRequestError);
      expect(tagged.code).toBe(4001);
      expect(tagged.data).toStrictEqual({ failurePhase: 'confirmation' });

      expect(await trackError(tagged)).toBeUndefined();
      expect(request).not.toHaveBeenCalled();
    });

    it('tracks tagged errors that are not user rejections', async () => {
      const { request, trackError } = setupTrackErrorTest();
      request.mockResolvedValue('tracked-error-id');

      const internal = withFailurePhase(
        new InternalError('Broadcast failed'),
        FailurePhase.Confirmation,
      );
      const invalidParams = withFailurePhase(
        new InvalidParamsError('Invalid params'),
        FailurePhase.Validation,
      );

      expect(await trackError(internal)).toBe('tracked-error-id');
      expect(await trackError(invalidParams)).toBe('tracked-error-id');
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('does not track errors a fetch policy already reported', async () => {
      const { request, trackError } = setupTrackErrorTest();

      expect(
        await trackError(
          new Error('Request failed', { cause: new BrokenCircuitError() }),
        ),
      ).toBeUndefined();

      expect(request).not.toHaveBeenCalled();
    });

    it('tracks errors and returns the Sentry event id', async () => {
      const { request, trackError } = setupTrackErrorTest();
      const originalError = new Error('Test error');
      request.mockResolvedValue('tracked-error-id');

      expect(await trackError(originalError)).toBe('tracked-error-id');

      expect(request).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: {
          error: expect.objectContaining({
            message: originalError.message,
          }),
        },
      });
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('does not throw when tracking fails', async () => {
      const { request, trackError } = setupTrackErrorTest();
      const originalError = new Error('Test error');
      const trackingError = new Error('Tracking failed');
      request.mockRejectedValue(trackingError);

      expect(await trackError(originalError)).toBeUndefined();

      expect(mockLogger.error).toHaveBeenCalledWith(
        { error: trackingError },
        'Failed to track error',
      );
    });

    it('uses prepareError before serializing', async () => {
      const request = vi.fn().mockResolvedValue('tracked-error-id');
      const prepareError = vi.fn(
        (error: unknown): Error => new Error(`wrapped: ${String(error)}`),
      );
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const trackError = createTrackError({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
        prepareError,
      });

      await trackError('raw error');

      expect(prepareError).toHaveBeenCalledWith('raw error');
      expect(request).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: {
          error: expect.objectContaining({
            message: 'wrapped: raw error',
          }),
        },
      });
    });

    it('uses shouldTrack to skip tracking', async () => {
      const request = vi.fn();
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const trackError = createTrackError({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
        shouldTrack: (error: unknown): boolean => error instanceof SnapError,
      });

      expect(await trackError(new Error('ignored'))).toBeUndefined();
      expect(request).not.toHaveBeenCalled();

      request.mockResolvedValue('tracked-error-id');
      expect(await trackError(new SnapError('tracked'))).toBe(
        'tracked-error-id',
      );
    });

    it('coerces non-Error values with the default prepareError', async () => {
      const { request, trackError } = setupTrackErrorTest();
      request.mockResolvedValue('tracked-error-id');

      expect(await trackError('string error')).toBe('tracked-error-id');

      expect(request).toHaveBeenCalledWith({
        method: 'snap_trackError',
        params: {
          error: expect.objectContaining({
            cause: expect.objectContaining({
              message: 'string error',
            }),
          }),
        },
      });
    });

    it('resolves the snap provider on each call', async () => {
      const firstRequest = vi.fn().mockResolvedValue('first-id');
      const secondRequest = vi.fn().mockResolvedValue('second-id');
      const getSnapProvider = vi
        .fn()
        .mockReturnValueOnce({ request: firstRequest })
        .mockReturnValueOnce({ request: secondRequest });
      const trackError = createTrackError({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
      });

      expect(await trackError(new Error('first'))).toBe('first-id');
      expect(await trackError(new Error('second'))).toBe('second-id');
      expect(getSnapProvider).toHaveBeenCalledTimes(2);
    });
  });

  describe('createSnapErrorHandling', () => {
    it('wires trackError into withCatchAndThrowSnapError', async () => {
      vi.clearAllMocks();

      const request = vi.fn().mockResolvedValue('tracked-error-id');
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const { trackError, withCatchAndThrowSnapError } =
        createSnapErrorHandling({
          getSnapProvider,
          logError: mockLogger.error.bind(mockLogger),
        });

      const originalError = new Error('Test error');
      const mockFn = vi.fn().mockRejectedValue(originalError);

      await expect(withCatchAndThrowSnapError(mockFn)).rejects.toThrow(
        SnapError,
      );

      expect(request).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      expect(await trackError(originalError)).toBe('tracked-error-id');
    });

    it('skips tracking for a tagged user rejection and rethrows it', async () => {
      vi.clearAllMocks();

      const request = vi.fn();
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const { withCatchAndThrowSnapError } = createSnapErrorHandling({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
      });
      const tagged = withFailurePhase(
        new UserRejectedRequestError('User rejected the request'),
        FailurePhase.Confirmation,
      );

      await expect(
        withCatchAndThrowSnapError(async () => {
          throw tagged;
        }),
      ).rejects.toBe(tagged);

      expect(tagged.code).toBe(4001);
      expect(tagged.data).toStrictEqual({ failurePhase: 'confirmation' });
      expect(request).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
    });

    it('forwards prepareError and shouldTrack to trackError', async () => {
      vi.clearAllMocks();

      const request = vi.fn().mockResolvedValue('tracked-error-id');
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const prepareError = vi.fn(
        (error: unknown): Error => new Error(`prepared: ${String(error)}`),
      );
      const shouldTrack = vi.fn(
        (error: unknown): boolean => error instanceof Error,
      );
      const { trackError } = createSnapErrorHandling({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
        prepareError,
        shouldTrack,
      });

      expect(await trackError('skip me')).toBeUndefined();
      expect(shouldTrack).toHaveBeenCalledWith('skip me');
      expect(prepareError).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();

      expect(await trackError(new Error('track me'))).toBe('tracked-error-id');
      expect(prepareError).toHaveBeenCalledWith(expect.any(Error));
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('uses a custom normalizeErrorFn in withCatchAndThrowSnapError', async () => {
      vi.clearAllMocks();

      const request = vi.fn().mockResolvedValue('tracked-error-id');
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const normalizeErrorFn = vi.fn(
        () => new UserRejectedRequestError('normalized'),
      );
      const { withCatchAndThrowSnapError } = createSnapErrorHandling({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
        normalizeErrorFn,
      });

      await expect(
        withCatchAndThrowSnapError(async () => {
          throw new Error('original');
        }),
      ).rejects.toThrow(UserRejectedRequestError);

      expect(normalizeErrorFn).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'original' }),
      );
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('uses a custom logError override in withCatchAndThrowSnapError', async () => {
      vi.clearAllMocks();

      const request = vi.fn().mockResolvedValue('tracked-error-id');
      const getSnapProvider = (): TrackErrorCapableProvider => ({ request });
      const customLogError = vi.fn();
      const { withCatchAndThrowSnapError } = createSnapErrorHandling({
        getSnapProvider,
        logError: mockLogger.error.bind(mockLogger),
      });
      const originalError = new Error('Test error');

      await expect(
        withCatchAndThrowSnapError(async () => {
          throw originalError;
        }, customLogError),
      ).rejects.toThrow(SnapError);

      expect(customLogError).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });
});
