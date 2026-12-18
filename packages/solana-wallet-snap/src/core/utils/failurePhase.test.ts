import {
  BrokenCircuitError,
  FailurePhase,
  withFailurePhase,
} from '@metamask/snap-networks-utils';
import { SnapError, UserRejectedRequestError } from '@metamask/snaps-sdk';

import { tagFailurePhase } from './failurePhase';

describe('tagFailurePhase', () => {
  it('tags an untagged error with the given phase', () => {
    const tagged = tagFailurePhase(
      new Error('Signing failed'),
      FailurePhase.SnapRpc,
    );

    expect(tagged).toBeInstanceOf(SnapError);
    expect(tagged.message).toBe('Signing failed');
    expect(tagged.data).toStrictEqual({ failurePhase: 'snap_rpc' });
  });

  it('preserves the JSON-RPC code and message of Snap RPC errors', () => {
    const tagged = tagFailurePhase(
      new UserRejectedRequestError(),
      FailurePhase.Confirmation,
    );

    expect(tagged.code).toBe(4001);
    expect(tagged.message).toBe('User rejected the request.');
    expect(tagged.data).toStrictEqual({ failurePhase: 'confirmation' });
  });

  it('keeps an error that already carries a failure phase', () => {
    const error = withFailurePhase(
      new Error('Broadcast failed'),
      FailurePhase.Broadcast,
    );

    const tagged = tagFailurePhase(error, FailurePhase.SnapRpc);

    expect(tagged).toBe(error);
    expect(tagged.data).toStrictEqual({ failurePhase: 'broadcast' });
  });

  it('tags errors that only look tagged when the data is not an object', () => {
    const error = Object.assign(new Error('boom'), { data: 'not-an-object' });

    const tagged = tagFailurePhase(error, FailurePhase.Validation);

    expect(tagged.message).toBe('boom');
    expect(tagged.data).toStrictEqual({ failurePhase: 'validation' });
  });

  it('preserves the cause of wrapped errors', () => {
    const cause = new Error('RPC failed');

    const tagged = tagFailurePhase(cause, FailurePhase.Broadcast);

    expect(tagged.cause).toBe(cause);
    expect(tagged.message).toBe('RPC failed');
    expect(tagged.code).toBe(-32603);
    expect(tagged.data).toStrictEqual({ failurePhase: 'broadcast' });
  });

  it('preserves the cause of wrapped fetch-policy errors', () => {
    const cause = new BrokenCircuitError();

    const tagged = tagFailurePhase(cause, FailurePhase.Broadcast);

    expect(tagged.cause).toBe(cause);
    expect(tagged.message).toBe(cause.message);
    expect(tagged.data).toStrictEqual({ failurePhase: 'broadcast' });
  });

  it('keeps the cause chain of an error that already has a cause', () => {
    const root = new Error('root');
    const middle = new Error('middle', { cause: root });

    const tagged = tagFailurePhase(middle, FailurePhase.SnapRpc);

    expect(tagged.cause).toBe(middle);
    expect((tagged.cause as Error).cause).toBe(root);
  });

  it('does not set a cause for non-Error values', () => {
    const tagged = tagFailurePhase('plain failure', FailurePhase.Unknown);

    expect(tagged.cause).toBeUndefined();
  });

  it('does not leak the cause into the JSON-RPC serialization', () => {
    const cause = new Error('RPC failed');

    const tagged = tagFailurePhase(cause, FailurePhase.Broadcast);

    expect(tagged.serialize()).toStrictEqual({
      code: -31002,
      message: 'Snap Error',
      data: {
        cause: {
          code: -32603,
          message: 'RPC failed',
          stack: tagged.stack,
          data: { failurePhase: 'broadcast' },
        },
      },
    });
  });
});
