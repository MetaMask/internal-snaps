import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
import type { SnapError } from '@metamask/snaps-sdk';
import { isObject } from '@metamask/utils';

/**
 * Whether the error already carries a failure phase, e.g. because an inner
 * stage of the dApp transaction flow has already tagged it.
 *
 * Only `withFailurePhase` writes that field, and it always returns a
 * `SnapError`, so a tagged error can be rethrown as is.
 *
 * @param error - The error to check.
 * @returns True if the error already carries a failure phase.
 */
function hasFailurePhase(error: unknown): boolean {
  return (
    isObject(error) &&
    isObject(error.data) &&
    typeof error.data.failurePhase === 'string'
  );
}

/**
 * Tags an error with the phase of the dApp transaction in which it occurred.
 *
 * This wraps `withFailurePhase` for use across stages: an error that already
 * carries a failure phase is returned as is, because the inner stage that
 * tagged it knows the phase best, and tagging it again would override the
 * existing tag.
 *
 * @param error - The error to tag.
 * @param phase - The phase in which the failure occurred.
 * @returns The tagged error.
 */
export function tagFailurePhase(
  error: unknown,
  phase: FailurePhase,
): SnapError {
  if (hasFailurePhase(error)) {
    return error as SnapError;
  }

  const tagged = withFailurePhase(error, phase);

  // The fresh `SnapError` drops the original error's `cause` chain, which
  // `isReportedFetchPolicyError` walks to suppress errors a fetch policy has
  // already reported. Keep the chain, so wrapped fetch-policy failures are not
  // reported twice. `cause` is not part of the JSON-RPC serialization.
  if (error instanceof Error && tagged.cause === undefined) {
    tagged.cause = error;
  }

  return tagged;
}
