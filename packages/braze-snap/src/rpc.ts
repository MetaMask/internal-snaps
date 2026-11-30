import type { OnClientRequestHandler } from '@metamask/snaps-sdk';
import { InvalidParamsError, MethodNotFoundError } from '@metamask/snaps-sdk';
import type { Struct } from '@metamask/superstruct';
import { validate } from '@metamask/superstruct';

import { SyncUserParamsStruct } from './structs';

export const BrazeMethod = {
  SyncUser: 'syncUser',
} as const;

export type SyncUserResult = {
  flushed: boolean;
};

/**
 * Validate request params against a struct.
 *
 * @param params - The request params.
 * @param struct - The struct to validate against.
 * @returns The validated params.
 * @throws {InvalidParamsError} If the params are invalid.
 */
function validateParams<Params>(
  params: unknown,
  struct: Struct<Params>,
): Params {
  const [error, value] = validate(params, struct);
  if (error) {
    throw new InvalidParamsError(error.message) as Error;
  }
  return value;
}

export const onClientRequest: OnClientRequestHandler = async ({ request }) => {
  switch (request.method) {
    case BrazeMethod.SyncUser:
      validateParams(request.params, SyncUserParamsStruct);
      return { flushed: false } satisfies SyncUserResult;

    default:
      throw new MethodNotFoundError() as Error;
  }
};
