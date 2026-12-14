import { getErrorMessage, SnapError } from '@metamask/snaps-sdk';
import type { Json, JsonRpcError } from '@metamask/utils';
import { isObject, isValidJson } from '@metamask/utils';

/**
 * The phases of a dApp transaction in which a snap can fail.
 */
export const FailurePhase = {
  Validation: 'validation',
  Confirmation: 'confirmation',
  SnapRpc: 'snap_rpc',
  Broadcast: 'broadcast',
  Unknown: 'unknown',
} as const;

export type FailurePhase = (typeof FailurePhase)[keyof typeof FailurePhase];

/**
 * Reads an error's `data` when it is an object of JSON values, for merging into
 * a new error. Unlike `getErrorData`, this reads the `data` property by value,
 * so it also sees the getter-based `data` of `SnapError` instances.
 *
 * @param error - The error to read the data from.
 * @returns The error's data, or an empty object if it has no usable data.
 */
function getExistingData(error: unknown): Record<string, Json> {
  const data = isObject(error) ? error.data : undefined;
  if (!isObject(data) || Array.isArray(data) || !isValidJson(data)) {
    return {};
  }
  return data;
}

/**
 * Tags an error with the phase of a dApp transaction in which it occurred, and
 * optionally an error code, so clients can classify the failure without parsing
 * the message.
 *
 * The tag is written to the error's `data`, as `failure_phase` and `error_code`.
 * The returned error is a `SnapError`: it is the only shape whose `data`
 * survives the snap-to-extension boundary on every handler, including keyring
 * requests.
 *
 * The original error's message and JSON-RPC code are preserved, and its
 * existing `data` fields are merged into the returned error rather than
 * replaced. The original error is not mutated.
 *
 * @param error - The error to tag.
 * @param phase - The phase in which the failure occurred.
 * @param errorCode - An optional string code that classifies the failure
 * further. Clients read it in preference to the numeric JSON-RPC code.
 * @returns The tagged error.
 */
export function withFailurePhase(
  error: unknown,
  phase: FailurePhase,
  errorCode?: string,
): SnapError {
  return new SnapError(
    {
      code: isObject(error) ? error.code : undefined,
      message: getErrorMessage(error),
    } as JsonRpcError,
    {
      ...getExistingData(error),
      failure_phase: phase,
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
    },
  );
}
