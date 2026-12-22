import { FailurePhase } from '@metamask/snap-networks-utils';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { StructError } from '@metamask/superstruct';

import {
  AccountNotFoundException,
  DerivedAccountAddressMismatchException,
} from '../../services/account/exceptions';
import { NetworkServiceException } from '../../services/network/exceptions';
import {
  TransactionDeserializationException,
  TransactionValidationException,
} from '../../services/transaction/exceptions';
import { HttpException } from '../../utils';
import { StellarSnapException } from '../../utils/errors';
import type { Sep43ErrorData } from './api';

export class KeyringException extends StellarSnapException {}

/**
 * Thrown when private-key export fails. Messages must not include the secret.
 */
export class ExportAccountException extends KeyringException {}

/**
 * SEP-43 error codes.
 *
 * @see https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md
 */
export const Sep43ErrorCode = {
  /** Internal wallet error (JS runtime, programmer error, etc.). */
  Internal: -1,
  /** External service (Horizon, RPC, …) returned an error. */
  ExternalService: -2,
  /** Client app request is invalid (bad params, malformed XDR, unsupported option). */
  InvalidRequest: -3,
  /** User declined the confirmation. */
  UserRejected: -4,
} as const;

export type Sep43ErrorCode =
  (typeof Sep43ErrorCode)[keyof typeof Sep43ErrorCode];

/**
 * Generic SEP-43 message that's user-safe to forward to the dapp.
 *
 * Per-code default messages used when callers throw without a specific message.
 * The `ext` array carries optional richer context (e.g. underlying error message).
 */
export const SEP43_DEFAULT_MESSAGE: Record<Sep43ErrorCode, string> = {
  [Sep43ErrorCode.Internal]:
    'The wallet encountered an internal error. Please try again or contact the wallet if the problem persists.',
  [Sep43ErrorCode.ExternalService]:
    'An error occurred with an external service. Please try again.',
  [Sep43ErrorCode.InvalidRequest]:
    'Request is invalid. Please check the details and try again.',
  [Sep43ErrorCode.UserRejected]: 'The user rejected this request.',
};

/**
 * Structured SEP-43 error envelope returned to the dapp on failure.
 */
export class Sep43Error extends Error {
  readonly code: Sep43ErrorCode;

  readonly ext: string[] | undefined;

  readonly data: Sep43ErrorData | undefined;

  constructor(params: {
    code: Sep43ErrorCode;
    message?: string;
    ext?: string[];
    data?: Sep43ErrorData;
  }) {
    super(params.message ?? SEP43_DEFAULT_MESSAGE[params.code]);
    this.name = 'Sep43Error';
    this.code = params.code;
    this.ext = params.ext;
    this.data = params.data;
  }

  /**
   * Serializes to the SEP-43 `error` shape.
   *
   * @returns The serialized error payload (`message`, `code`, optional `ext`,
   * optional `data`).
   */
  toJSON(): {
    message: string;
    code: number;
    ext?: string[];
    data?: Sep43ErrorData;
  } {
    return {
      message: this.message,
      code: this.code,
      ...(this.ext === undefined ? {} : { ext: this.ext }),
      ...(this.data === undefined ? {} : { data: this.data }),
    };
  }
}

/**
 * The phases recorded by {@link tagFailurePhase}, keyed by the tagged error.
 * Tags live here rather than on the error so the tagged error keeps its
 * class, message, and stack for classification and Sentry tracking, and so
 * nothing internal is exposed on the SEP-43 envelope beyond `data`.
 */
const taggedFailurePhases = new WeakMap<object, FailurePhase>();

/**
 * Records the phase of the dApp transaction in which an error occurred, so
 * {@link toSep43Error} can tag the SEP-43 envelope when the failure reaches
 * the handler boundary.
 *
 * Following the convention of the other snaps' `tagFailurePhase`, an inner
 * stage's tag is never overridden by an outer one: an already-tagged error
 * keeps its first (innermost) tag, and {@link toSep43Error} keeps the `data`
 * of an already-classified {@link Sep43Error}.
 *
 * @param error - The error to tag.
 * @param phase - The phase in which the failure occurred.
 * @returns The same error, tagged.
 */
export function tagFailurePhase(error: unknown, phase: FailurePhase): Error {
  if (error instanceof Error) {
    if (!taggedFailurePhases.has(error)) {
      taggedFailurePhases.set(error, phase);
    }
    return error;
  }
  // Only `Error` values can be tagged; anything else is rethrown as is and
  // classified by `toSep43Error` from the phase derived from its code.
  return error as Error;
}

/**
 * Reads the phase a stage recorded for an error with {@link tagFailurePhase}.
 *
 * @param error - The tagged error.
 * @returns The recorded phase, or `undefined` when the error was not tagged.
 */
function getTaggedFailurePhase(error: unknown): FailurePhase | undefined {
  return error instanceof Error ? taggedFailurePhases.get(error) : undefined;
}

/**
 * The phase of a dApp transaction a SEP-43 error code belongs to. Used when
 * the failing stage has not tagged the error itself.
 *
 * @param code - The SEP-43 error code.
 * @returns The phase the code belongs to.
 */
function getFailurePhase(code: Sep43ErrorCode): FailurePhase {
  switch (code) {
    case Sep43ErrorCode.InvalidRequest:
      return FailurePhase.Validation;
    case Sep43ErrorCode.UserRejected:
      return FailurePhase.Confirmation;
    default:
      return FailurePhase.SnapRpc;
  }
}

/**
 * Builds the client-facing classification of a SEP-43 failure: the phase of
 * the dApp transaction it failed in, plus `user_rejected` for rejections so
 * clients do not have to map the SEP-43 code themselves.
 *
 * @param code - The SEP-43 error code.
 * @param phase - The phase recorded by the failing stage, when it tagged the
 * error; the phase derived from the code is used otherwise.
 * @returns The error data for the SEP-43 envelope.
 */
function buildSep43ErrorData(
  code: Sep43ErrorCode,
  phase?: FailurePhase,
): Sep43ErrorData {
  return {
    failurePhase: phase ?? getFailurePhase(code),
    ...(code === Sep43ErrorCode.UserRejected
      ? { errorCode: 'user_rejected' }
      : {}),
  };
}

/**
 * Classifies a thrown error by SEP-43 code, message, and context.
 *
 * @param error - The thrown value.
 * @returns The SEP-43 code with the message and `ext` to serialize.
 */
function classifySep43Error(error: unknown): {
  code: Sep43ErrorCode;
  message?: string;
  ext?: string[];
} {
  if (error instanceof UserRejectedRequestError) {
    return { code: Sep43ErrorCode.UserRejected };
  }

  if (
    // `validateRequest` rewraps StructError as InvalidParamsError before it
    // reaches us, so we accept both shapes here.
    error instanceof InvalidParamsError ||
    error instanceof StructError ||
    // Catches AccountNotFoundException + DerivedAccountAddressMismatchException
    // (both extend AccountServiceException) — typically caused by a bad
    // `opts.address` from the dapp.
    error instanceof AccountNotFoundException ||
    error instanceof DerivedAccountAddressMismatchException ||
    error instanceof TransactionDeserializationException ||
    error instanceof TransactionValidationException
  ) {
    return {
      code: Sep43ErrorCode.InvalidRequest,
      ext: [error.message],
    };
  }

  if (
    error instanceof NetworkServiceException ||
    error instanceof HttpException
  ) {
    return {
      code: Sep43ErrorCode.ExternalService,
      ext: [error.message],
    };
  }

  // The message of an internal failure is not forwarded to the dapp; the
  // raw error is sent to Sentry by the handler instead.
  return { code: Sep43ErrorCode.Internal };
}

/**
 * Maps any thrown error to a {@link Sep43Error}, classifying by known internal types
 * and tagging it with the phase of the dApp transaction in which it failed.
 * Pass-through for `Sep43Error`; everything else falls back to {@link Sep43ErrorCode.Internal}.
 *
 * The classification (`data.failurePhase` and, for a rejected confirmation,
 * `data.errorCode`) is derived from the SEP-43 code. A stage that tagged the
 * error with {@link tagFailurePhase} overrides the derived phase, so a failure
 * is attributed to the stage that knows it best.
 *
 * @param error - The thrown value.
 * @returns A {@link Sep43Error} ready to serialize back to the dapp.
 */
export function toSep43Error(error: unknown): Sep43Error {
  if (error instanceof Sep43Error) {
    return error.data === undefined
      ? new Sep43Error({
          code: error.code,
          message: error.message,
          ext: error.ext,
          data: buildSep43ErrorData(error.code, getTaggedFailurePhase(error)),
        })
      : error;
  }

  const { code, message, ext } = classifySep43Error(error);
  return new Sep43Error({
    code,
    message,
    ext,
    data: buildSep43ErrorData(code, getTaggedFailurePhase(error)),
  });
}
