import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
import type { GetPreferencesResult } from '@metamask/snaps-sdk';
import {
  DisconnectedError,
  InternalError,
  InvalidInputError,
  InvalidParamsError,
  MethodNotFoundError,
  ResourceNotFoundError,
  SnapError,
  UnauthorizedError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { StructError } from '@metamask/superstruct';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  AssertionError,
  BaseError,
  ExternalServiceError,
  FormatError,
  InexistentMethodError,
  NotFoundError,
  PermissionError,
  StorageError,
  UserActionError,
  ValidationError,
  WalletError,
} from '../entities';
import type { Logger, SnapClient, Translator } from '../entities';
import * as Errors from '../utils/errors';
import { HandlerMiddleware } from './HandlerMiddleware';

describe('HandlerMiddleware', () => {
  const mockLogger = mock<Logger>();
  const mockSnapClient = mock<SnapClient>({
    getPreferences: vi.fn(),
  });
  const mockTranslator = mock<Translator>({
    load: vi.fn(),
  });
  let mockTrackError: Mock;

  const middleware = new HandlerMiddleware(
    mockLogger,
    mockSnapClient,
    mockTranslator,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    mockTrackError = vi
      .spyOn(Errors, 'trackError')
      .mockResolvedValue(undefined) as unknown as Mock;
    mockSnapClient.getPreferences.mockResolvedValue({
      locale: 'en',
    } as GetPreferencesResult);
    mockTranslator.load.mockResolvedValue({});
  });

  describe('handle', () => {
    it('executes the function successfully', async () => {
      const mockFn = vi.fn().mockResolvedValue('success');

      const result = await middleware.handle(mockFn);

      expect(result).toBe('success');
    });

    it('wraps an unexpected Error and preserves its message', async () => {
      const error = new Error('boom');
      const mockFn = vi.fn().mockRejectedValue(error);

      await expect(middleware.handle(mockFn)).rejects.toThrow('boom');
      expect(mockSnapClient.getPreferences).toHaveBeenCalled();
      expect(mockTranslator.load).toHaveBeenCalledWith('en');
      expect(mockLogger.error).toHaveBeenCalledWith(error);
      expect(mockTrackError).toHaveBeenCalledWith(error);
    });

    it('tracks an unexpected Error before rethrowing it as a SnapError', async () => {
      const error = new Error('tracked boom');
      const mockFn = vi.fn().mockRejectedValue(error);

      await expect(middleware.handle(mockFn)).rejects.toThrow('tracked boom');
      expect(mockTrackError).toHaveBeenCalledWith(error);
    });

    it('continues to throw a SnapError when trackError is invoked', async () => {
      const error = new Error('boom after tracking failure');
      const mockFn = vi.fn().mockRejectedValue(error);

      await expect(middleware.handle(mockFn)).rejects.toThrow(error.message);

      expect(mockTrackError).toHaveBeenCalledWith(error);
      expect(mockSnapClient.getPreferences).toHaveBeenCalled();
    });

    it('wraps a non-Error thrown value by stringifying it', async () => {
      const mockFn = vi.fn().mockRejectedValue('string failure');

      await expect(middleware.handle(mockFn)).rejects.toThrow('string failure');
      expect(mockLogger.error).toHaveBeenCalledWith('string failure');
      expect(mockTrackError).toHaveBeenCalledWith('string failure');
    });

    it('wraps a thrown plain object by stringifying it', async () => {
      const thrown = { foo: 'bar' };
      const mockFn = vi.fn().mockRejectedValue(thrown);

      await expect(middleware.handle(mockFn)).rejects.toThrow(
        '[object Object]',
      );
      expect(mockLogger.error).toHaveBeenCalledWith(thrown);
      expect(mockTrackError).toHaveBeenCalledWith(thrown);
    });

    it('uses the message property if it exists on a thrown plain object', async () => {
      const thrown = { message: 'InsufficientFunds', code: 11 };
      const mockFn = vi.fn().mockRejectedValue(thrown);

      await expect(middleware.handle(mockFn)).rejects.toThrow(
        'InsufficientFunds',
      );
      expect(mockLogger.error).toHaveBeenCalledWith(thrown);
      expect(mockTrackError).toHaveBeenCalledWith(thrown);
    });

    it('handles error successfully if instance of BaseError', async () => {
      const error = new BaseError('Test error', 1);
      const mockFn = vi.fn().mockRejectedValue(error);
      mockTranslator.load.mockResolvedValue({
        'error.1': { message: 'Test error' },
      });

      await expect(middleware.handle(mockFn)).rejects.toThrow('Test error');
      expect(mockSnapClient.getPreferences).toHaveBeenCalled();
      expect(mockTranslator.load).toHaveBeenCalledWith('en');
      expect(mockLogger.error).toHaveBeenCalledWith(error, error.data);
      expect(mockTrackError).toHaveBeenCalledWith(error);
    });

    it('includes the concrete external service failure in the returned error message', async () => {
      const error = new ExternalServiceError('Failed to synchronize account', {
        account: 'account-1',
      });
      const mockFn = vi.fn().mockRejectedValue(error);
      mockTranslator.load.mockResolvedValue({
        'error.3000': { message: 'Connection error' },
      });

      await expect(middleware.handle(mockFn)).rejects.toThrow(
        'Connection error: Failed to synchronize account',
      );
      expect(mockTrackError).toHaveBeenCalledWith(error);
    });

    it('preserves the failure phase and code of an already-tagged SnapError', async () => {
      const tagged = withFailurePhase(
        new UserRejectedRequestError('User canceled the confirmation'),
        FailurePhase.Confirmation,
      );
      const mockFn = vi.fn().mockRejectedValue(tagged);

      let caught: unknown;
      try {
        await middleware.handle(mockFn);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(SnapError);
      expect((caught as SnapError).code).toBe(4001);
      expect((caught as SnapError).message).toBe(
        'User canceled the confirmation',
      );
      expect((caught as SnapError).data).toStrictEqual({
        failurePhase: 'confirmation',
      });
    });

    it('preserves the failure phase data of a tagged broadcast error', async () => {
      const tagged = withFailurePhase(
        new Error('Failed to broadcast transaction'),
        FailurePhase.Broadcast,
      );
      const mockFn = vi.fn().mockRejectedValue(tagged);

      let caught: unknown;
      try {
        await middleware.handle(mockFn);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(SnapError);
      expect((caught as SnapError).message).toBe(
        'Failed to broadcast transaction',
      );
      expect((caught as SnapError).data).toStrictEqual({
        failurePhase: 'broadcast',
      });
    });

    it('re-wraps an untagged SnapError, flattening its code and dropping its data', async () => {
      const error = new SnapError(
        new FormatError(
          'Only native segwit (BIP-84) derivation paths are supported',
        ),
      );
      const mockFn = vi.fn().mockRejectedValue(error);

      let caught: unknown;
      try {
        await middleware.handle(mockFn);
      } catch (handlerError) {
        caught = handlerError;
      }

      expect(caught).toBeInstanceOf(SnapError);
      expect((caught as SnapError).code).toBe(-32603);
      expect((caught as SnapError).message).toBe(
        'Only native segwit (BIP-84) derivation paths are supported',
      );
      expect((caught as SnapError).data).toBeUndefined();
    });

    it('keeps failure-phase data when re-wrapping a BaseError into a Snap error', async () => {
      const error = new ValidationError('bad value', {
        failurePhase: 'validation',
      });
      const mockFn = vi.fn().mockRejectedValue(error);
      mockTranslator.load.mockResolvedValue({
        'error.1000': { message: 'Translated' },
      });

      let caught: unknown;
      try {
        await middleware.handle(mockFn);
      } catch (handlerError) {
        caught = handlerError;
      }

      expect(caught).toBeInstanceOf(InvalidParamsError);
      expect((caught as { data?: unknown }).data).toStrictEqual({
        failurePhase: 'validation',
      });
    });
  });

  describe('handle error mapping', () => {
    const cases: {
      name: string;
      create: () => BaseError;
      translationKey: string;
      expected: new (...args: never[]) => Error;
      expectedMessage: string;
    }[] = [
      {
        name: 'FormatError',
        create: () => new FormatError('bad format', { field: 'amount' }),
        translationKey: 'error.0',
        expected: InvalidInputError,
        expectedMessage: 'Translated: bad format',
      },
      {
        name: 'ValidationError',
        create: () => new ValidationError('bad value', { field: 'amount' }),
        translationKey: 'error.1000',
        expected: InvalidParamsError,
        expectedMessage: 'Translated: bad value',
      },
      {
        name: 'NotFoundError',
        create: () => new NotFoundError('missing', { id: 'account-1' }),
        translationKey: 'error.2000',
        expected: ResourceNotFoundError,
        expectedMessage: 'Translated: missing',
      },
      {
        name: 'ExternalServiceError',
        create: () => new ExternalServiceError('service down'),
        translationKey: 'error.3000',
        expected: DisconnectedError,
        expectedMessage: 'Translated: service down',
      },
      {
        name: 'WalletError',
        create: () => new WalletError('wallet failure'),
        translationKey: 'error.4000',
        expected: InternalError,
        expectedMessage: 'Translated',
      },
      {
        name: 'StorageError',
        create: () => new StorageError('storage failure'),
        translationKey: 'error.5000',
        expected: InternalError,
        expectedMessage: 'Translated',
      },
      {
        name: 'InexistentMethodError',
        create: () => new InexistentMethodError('no such method'),
        translationKey: 'error.6000',
        expected: MethodNotFoundError,
        expectedMessage: 'Translated: no such method',
      },
      {
        name: 'PermissionError',
        create: () => new PermissionError('not allowed'),
        translationKey: 'error.7000',
        expected: UnauthorizedError,
        expectedMessage: 'Translated: not allowed',
      },
      {
        name: 'UserActionError',
        create: () => new UserActionError('user cancelled'),
        translationKey: 'error.8000',
        expected: UserRejectedRequestError,
        expectedMessage: 'Translated: user cancelled',
      },
      {
        name: 'AssertionError',
        create: () => new AssertionError('assertion failed'),
        translationKey: 'error.9000',
        expected: InternalError,
        expectedMessage: 'Translated',
      },
    ];

    it.each(cases)(
      'maps $name to the matching Snap error',
      async ({ create, translationKey, expected, expectedMessage }) => {
        const error = create();
        const mockFn = vi.fn().mockRejectedValue(error);
        mockTranslator.load.mockResolvedValue({
          [translationKey]: { message: 'Translated' },
        });

        let caught: unknown;
        try {
          await middleware.handle(mockFn);
        } catch (handlerError) {
          caught = handlerError;
        }

        expect(caught).toBeInstanceOf(expected);
        expect((caught as Error).message).toBe(expectedMessage);
        expect((caught as { data?: unknown }).data).toStrictEqual(error.data);
      },
    );

    it('falls back to the internal error message when the code has no translation', async () => {
      const error = new WalletError('wallet failure');
      const mockFn = vi.fn().mockRejectedValue(error);
      mockTranslator.load.mockResolvedValue({
        'error.internal': { message: 'Internal failure' },
      });

      await expect(middleware.handle(mockFn)).rejects.toThrow(
        'Internal failure',
      );
    });

    it('falls back to a hardcoded message when no translation exists', async () => {
      const error = new WalletError('wallet failure');
      const mockFn = vi.fn().mockRejectedValue(error);

      await expect(middleware.handle(mockFn)).rejects.toThrow('Internal error');
    });

    it('maps a StructError to an InvalidInputError', async () => {
      const failure = {
        value: 'not-a-number',
        key: 'amount',
        type: 'number',
        refinement: undefined,
        message: 'Expected a number',
        branch: [],
        path: ['amount'],
      };
      const error = new StructError(failure, function* emptyFailures() {
        yield failure;
      });
      const mockFn = vi.fn().mockRejectedValue(error);
      mockTranslator.load.mockResolvedValue({
        'error.0': { message: 'Invalid format' },
      });

      let caught: unknown;
      try {
        await middleware.handle(mockFn);
      } catch (handlerError) {
        caught = handlerError;
      }

      expect(caught).toBeInstanceOf(InvalidInputError);
      expect((caught as Error).message).toBe(
        'Invalid format: At path: amount -- Expected a number',
      );
    });

    it('uses a hardcoded message for a StructError without a translation', async () => {
      const failure = {
        value: 'not-a-number',
        key: 'amount',
        type: 'number',
        refinement: undefined,
        message: 'Expected a number',
        branch: [],
        path: ['amount'],
      };
      const error = new StructError(failure, function* emptyFailures() {
        yield failure;
      });
      const mockFn = vi.fn().mockRejectedValue(error);

      await expect(middleware.handle(mockFn)).rejects.toThrow(
        'Invalid format: At path: amount -- Expected a number',
      );
    });
  });
});
