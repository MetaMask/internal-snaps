export { createSnapErrorHandling, createTrackError } from './trackError';
export { HttpError } from './httpError';
export {
  SynchronizationError,
  formatAccountSyncFailures,
  getSyncFailuresFromSettledResult,
  getUnreportedSyncFailures,
} from './syncError';
export type { AccountSyncFailure } from './syncError';
export { FailurePhase, withFailurePhase } from './failurePhase';
export { createWithCatchAndThrowSnapError, normalizeError } from './errors';
export { stringifyReason } from './stringifyReason';
export { isSnapRpcError } from './snapRpcError';
export type {
  CreateSnapErrorHandlingOptions,
  CreateTrackErrorOptions,
  PrepareErrorForTrackingFn,
  ShouldTrackErrorFn,
  SnapTrackErrorRequest,
  TrackErrorCapableProvider,
} from './trackError';
export type {
  CreateWithCatchAndThrowSnapErrorOptions,
  LogErrorFn,
  NormalizeErrorFn,
  TrackErrorFn,
} from './errors';
export type { SnapRpcError } from './snapRpcError';
