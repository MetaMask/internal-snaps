import { InternalError, SnapError } from '@metamask/snaps-sdk';

import { FailurePhase, withFailurePhase } from './failurePhase';

describe('withFailurePhase', () => {
  it('returns a new SnapError tagged with the failure phase', () => {
    const error = new SnapError('Broadcast failed');

    const tagged = withFailurePhase(error, FailurePhase.Broadcast);

    expect(tagged).toBeInstanceOf(SnapError);
    expect(tagged).not.toBe(error);
    expect(tagged.message).toBe('Broadcast failed');
    expect(tagged.data).toStrictEqual({ failure_phase: 'broadcast' });
  });

  it('preserves the code and message of JSON-RPC errors', () => {
    const error = new InternalError('Broadcast failed');

    const tagged = withFailurePhase(error, FailurePhase.SnapRpc);

    expect(tagged.code).toBe(error.code);
    expect(tagged.message).toBe('Broadcast failed');
  });

  it('merges the tag into existing object data without mutating the source', () => {
    const error = new SnapError('Broadcast failed', {
      existing: 'kept',
    });

    const tagged = withFailurePhase(error, FailurePhase.Broadcast, 'X');

    expect(tagged.data).toStrictEqual({
      existing: 'kept',
      failure_phase: 'broadcast',
      error_code: 'X',
    });
    expect(error.data).toStrictEqual({ existing: 'kept' });
  });

  it('overrides fields that are tagged again', () => {
    const error = new SnapError('boom', {
      failure_phase: 'validation',
      error_code: 'OLD',
    });

    const tagged = withFailurePhase(error, FailurePhase.Broadcast, 'NEW');

    expect(tagged.data).toStrictEqual({
      failure_phase: 'broadcast',
      error_code: 'NEW',
    });
  });

  it('tolerates non-object error data', () => {
    const error = Object.assign(new Error('boom'), {
      data: 'not-an-object',
    });

    const tagged = withFailurePhase(error, FailurePhase.Confirmation);

    expect(tagged.message).toBe('boom');
    expect(tagged.data).toStrictEqual({ failure_phase: 'confirmation' });
  });

  it('tolerates array error data', () => {
    const error = Object.assign(new Error('boom'), {
      data: ['unexpected'],
    });

    const tagged = withFailurePhase(error, FailurePhase.Confirmation);

    expect(tagged.message).toBe('boom');
    expect(tagged.data).toStrictEqual({ failure_phase: 'confirmation' });
  });

  it('drops error data that is not JSON-serializable', () => {
    const error = Object.assign(new Error('boom'), {
      code: -32000,
      data: { amount: 1n },
    });

    const tagged = withFailurePhase(error, FailurePhase.Broadcast, 'X');

    expect(tagged.code).toBe(-32000);
    expect(tagged.message).toBe('boom');
    expect(tagged.data).toStrictEqual({
      failure_phase: 'broadcast',
      error_code: 'X',
    });
  });

  it('drops circular error data', () => {
    const data: Record<string, unknown> = { existing: 'kept' };
    data.self = data;
    const error = Object.assign(new Error('boom'), { data });

    const tagged = withFailurePhase(error, FailurePhase.Broadcast);

    expect(tagged.message).toBe('boom');
    expect(tagged.data).toStrictEqual({ failure_phase: 'broadcast' });
  });

  it('converts plain errors to SnapErrors, keeping the message and data', () => {
    const error = Object.assign(new Error('Broadcast failed'), {
      data: { existing: 'kept' },
    });

    const tagged = withFailurePhase(error, FailurePhase.Broadcast, 'X');

    expect(tagged).toBeInstanceOf(SnapError);
    expect(tagged.message).toBe('Broadcast failed');
    expect(tagged.data).toStrictEqual({
      existing: 'kept',
      failure_phase: 'broadcast',
      error_code: 'X',
    });
  });

  it('omits error_code when it is not provided', () => {
    const tagged = withFailurePhase(new Error('boom'), FailurePhase.Unknown);

    expect(tagged.data).toStrictEqual({ failure_phase: 'unknown' });
    expect(tagged.data).not.toHaveProperty('error_code');
  });

  it('converts non-Error values, keeping their string form as the message', () => {
    const tagged = withFailurePhase('plain failure', FailurePhase.Unknown);

    expect(tagged).toBeInstanceOf(SnapError);
    expect(tagged.message).toBe('plain failure');
    expect(tagged.data).toStrictEqual({ failure_phase: 'unknown' });
  });
});
