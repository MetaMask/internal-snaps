import { FailurePhase } from '@metamask/snap-networks-utils';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { assert, string, StructError } from '@metamask/superstruct';

import { KnownCaip2ChainId } from '../../api';
import {
  AccountNotFoundException,
  DerivedAccountAddressMismatchException,
} from '../../services/account/exceptions';
import { NetworkServiceException } from '../../services/network/exceptions';
import {
  TransactionDeserializationException,
  TransactionScopeNotMatchException,
  TransactionValidationException,
} from '../../services/transaction/exceptions';
import { HttpException } from '../../utils/errors';
import {
  SEP43_DEFAULT_MESSAGE,
  Sep43Error,
  Sep43ErrorCode,
  tagFailurePhase,
  toSep43Error,
} from './exceptions';

/**
 * Builds a real {@link StructError} as thrown by superstruct validation.
 *
 * @returns The caught struct error.
 */
function buildStructError(): StructError {
  try {
    assert(123, string());
  } catch (error) {
    return error as StructError;
  }
  throw new Error('Expected a StructError');
}

describe('Sep43Error', () => {
  it('defaults the message to the SEP-43 message for the code', () => {
    const error = new Sep43Error({ code: Sep43ErrorCode.ExternalService });

    expect(error.message).toBe(
      SEP43_DEFAULT_MESSAGE[Sep43ErrorCode.ExternalService],
    );
  });

  it('serializes to the SEP-43 error shape without data', () => {
    const error = new Sep43Error({
      code: Sep43ErrorCode.InvalidRequest,
      ext: ['Invalid XDR'],
    });

    expect(error.toJSON()).toStrictEqual({
      message: SEP43_DEFAULT_MESSAGE[Sep43ErrorCode.InvalidRequest],
      code: Sep43ErrorCode.InvalidRequest,
      ext: ['Invalid XDR'],
    });
  });

  it('serializes the failure phase data when present', () => {
    const error = new Sep43Error({
      code: Sep43ErrorCode.UserRejected,
      data: {
        failurePhase: FailurePhase.Confirmation,
        errorCode: 'user_rejected',
      },
    });

    expect(error.toJSON()).toStrictEqual({
      message: SEP43_DEFAULT_MESSAGE[Sep43ErrorCode.UserRejected],
      code: Sep43ErrorCode.UserRejected,
      data: {
        failurePhase: FailurePhase.Confirmation,
        errorCode: 'user_rejected',
      },
    });
  });
});

describe('tagFailurePhase', () => {
  it('returns the same error after tagging it', () => {
    const error = new Error('Failed to render the dialog');

    expect(tagFailurePhase(error, FailurePhase.Confirmation)).toBe(error);
  });

  it('keeps the first (innermost) tag when tagged again', () => {
    const error = new Error('Failed to render the dialog');
    tagFailurePhase(error, FailurePhase.Confirmation);
    tagFailurePhase(error, FailurePhase.SnapRpc);

    expect(toSep43Error(error).data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
    });
  });

  it('returns a non-error value unchanged after failing to tag it', () => {
    expect(tagFailurePhase('boom', FailurePhase.Confirmation)).toBe('boom');
  });
});

describe('toSep43Error', () => {
  it('passes a classified error through and keeps its data', () => {
    const error = new Sep43Error({
      code: Sep43ErrorCode.Internal,
      data: { failurePhase: FailurePhase.Confirmation },
    });

    expect(toSep43Error(error)).toBe(error);
  });

  it('derives the failure phase of a classified error without data', () => {
    const error = new Sep43Error({
      code: Sep43ErrorCode.InvalidRequest,
      message: 'Authorization bound address does not match the signing account',
    });

    const classified = toSep43Error(error);

    expect(classified).not.toBe(error);
    expect(classified.code).toBe(Sep43ErrorCode.InvalidRequest);
    expect(classified.message).toBe(
      'Authorization bound address does not match the signing account',
    );
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Validation,
    });
  });

  it('applies the tagged phase over the derived phase of a classified error', () => {
    const error = tagFailurePhase(
      new Sep43Error({ code: Sep43ErrorCode.Internal }),
      FailurePhase.Confirmation,
    );

    expect(toSep43Error(error).data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
    });
  });

  it('keeps the data of a classified error over a tag from an outer stage', () => {
    const error = tagFailurePhase(
      new Sep43Error({
        code: Sep43ErrorCode.Internal,
        data: { failurePhase: FailurePhase.SnapRpc },
      }),
      FailurePhase.Confirmation,
    );

    expect(toSep43Error(error).data).toStrictEqual({
      failurePhase: FailurePhase.SnapRpc,
    });
  });

  it('maps a user rejection to the confirmation phase with user_rejected', () => {
    const classified = toSep43Error(new UserRejectedRequestError());

    expect(classified.code).toBe(Sep43ErrorCode.UserRejected);
    expect(classified.message).toBe(
      SEP43_DEFAULT_MESSAGE[Sep43ErrorCode.UserRejected],
    );
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
      errorCode: 'user_rejected',
    });
  });

  it('keeps user_rejected when a rejection is tagged with the confirmation phase', () => {
    const classified = toSep43Error(
      tagFailurePhase(
        new UserRejectedRequestError(),
        FailurePhase.Confirmation,
      ),
    );

    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
      errorCode: 'user_rejected',
    });
  });

  it.each([
    ['invalid params', new InvalidParamsError('Invalid request parameters')],
    ['a struct error', buildStructError()],
    [
      'a missing account',
      new AccountNotFoundException('22222222-2222-4222-8222-222222222222'),
    ],
    [
      'an address mismatch',
      new DerivedAccountAddressMismatchException(
        'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      ),
    ],
    ['a malformed transaction', new TransactionDeserializationException()],
    [
      'a scope mismatch',
      new TransactionScopeNotMatchException(
        KnownCaip2ChainId.Mainnet,
        KnownCaip2ChainId.Testnet,
      ),
    ],
    [
      'a transaction validation failure',
      new TransactionValidationException('Invalid transaction'),
    ],
  ])('maps %s to the validation phase', (_label, error) => {
    const classified = toSep43Error(error);

    expect(classified.code).toBe(Sep43ErrorCode.InvalidRequest);
    expect(classified.ext).toStrictEqual([error.message]);
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Validation,
    });
  });

  it.each([
    ['a network failure', new NetworkServiceException('Horizon is down')],
    ['an HTTP failure', new HttpException('HTTP error!')],
  ])('maps %s to the snap_rpc phase', (_label, error) => {
    const classified = toSep43Error(error);

    expect(classified.code).toBe(Sep43ErrorCode.ExternalService);
    expect(classified.ext).toStrictEqual([error.message]);
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.SnapRpc,
    });
  });

  it('maps an unexpected error to the snap_rpc phase', () => {
    const classified = toSep43Error(new Error('Unexpected failure'));

    expect(classified.code).toBe(Sep43ErrorCode.Internal);
    expect(classified.message).toBe(
      SEP43_DEFAULT_MESSAGE[Sep43ErrorCode.Internal],
    );
    expect(classified.ext).toBeUndefined();
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.SnapRpc,
    });
  });

  it('maps a non-error value to the snap_rpc phase', () => {
    const classified = toSep43Error('boom');

    expect(classified.code).toBe(Sep43ErrorCode.Internal);
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.SnapRpc,
    });
  });

  it('tags an internal failure from the confirmation stage with the confirmation phase', () => {
    const classified = toSep43Error(
      tagFailurePhase(
        new Error('Failed to render the dialog'),
        FailurePhase.Confirmation,
      ),
    );

    expect(classified.code).toBe(Sep43ErrorCode.Internal);
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
    });
    expect(classified.data).not.toHaveProperty('errorCode');
  });

  it('keeps the external service code of a confirmation stage failure', () => {
    const classified = toSep43Error(
      tagFailurePhase(
        new HttpException('HTTP error!'),
        FailurePhase.Confirmation,
      ),
    );

    expect(classified.code).toBe(Sep43ErrorCode.ExternalService);
    expect(classified.data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
    });
  });
});
