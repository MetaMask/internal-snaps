import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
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
});
