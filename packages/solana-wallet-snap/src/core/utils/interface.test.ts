import { serialize } from '@metamask/snap-networks-utils';

import {
  createInterface,
  endTrace,
  getClientStatus,
  getInterfaceContext,
  getInterfaceContextOrThrow,
  getInterfaceState,
  getPreferences,
  listEntropySources,
  resolveInterface,
  scheduleBackgroundEvent,
  showDialog,
  startTrace,
  updateInterface,
  withInterfaceLock,
} from './interface';

const setupSnapRequest = (): { mockSnapRequest: ReturnType<typeof vi.fn> } => {
  vi.clearAllMocks();

  const mockSnapRequest = vi.fn();
  Object.assign(globalThis, {
    snap: {
      request: mockSnapRequest,
    },
  });

  return { mockSnapRequest };
};

describe('withInterfaceLock', () => {
  it('serializes work for one interface while allowing another to proceed', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];

    const first = withInterfaceLock('one', async () => {
      calls.push('first');
      await pending;
    });
    const second = withInterfaceLock('one', async () => {
      calls.push('second');
    });
    await withInterfaceLock('two', async () => {
      calls.push('other');
    });

    expect(calls).toStrictEqual(['first', 'other']);

    release();
    await Promise.all([first, second]);

    expect(calls).toStrictEqual(['first', 'other', 'second']);
  });

  it('releases the lock after an error', async () => {
    await expect(
      withInterfaceLock('one', async () => {
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await withInterfaceLock('one', async () => 42)).toBe(42);
  });

  it('returns the callback result', async () => {
    expect(await withInterfaceLock('one', async () => 'value')).toBe('value');
  });
});

describe('scheduleBackgroundEvent', () => {
  it('schedules the event with the given duration and empty params by default', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce('event-id');

    expect(
      await scheduleBackgroundEvent({
        method: 'refreshConfirmationEstimation',
        duration: 'PT20S',
      }),
    ).toBe('event-id');

    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_scheduleBackgroundEvent',
      params: {
        duration: 'PT20S',
        request: {
          method: 'refreshConfirmationEstimation',
          params: {},
        },
      },
    });
  });

  it('passes the given params to the background event', async () => {
    const { mockSnapRequest } = setupSnapRequest();

    await scheduleBackgroundEvent({
      method: 'onTransactionAdded',
      params: { interfaceId: 'interface-id' },
      duration: 'PT1S',
    });

    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_scheduleBackgroundEvent',
      params: {
        duration: 'PT1S',
        request: {
          method: 'onTransactionAdded',
          params: { interfaceId: 'interface-id' },
        },
      },
    });
  });
});

describe('listEntropySources', () => {
  it('returns the entropy sources from the snap', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    const sources = [{ id: 'primary', primary: true, name: 'Primary' }];
    mockSnapRequest.mockResolvedValueOnce(sources);

    expect(await listEntropySources()).toStrictEqual(sources);
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_listEntropySources',
    });
  });
});

describe('startTrace', () => {
  it('returns the trace ID from the snap', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce(7);

    expect(await startTrace('trace-name')).toBe(7);
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_startTrace',
      params: { name: 'trace-name' },
    });
  });

  it('returns null when the snap rejects the trace', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockRejectedValueOnce(new Error('unsupported'));

    expect(await startTrace('trace-name')).toBeNull();
  });
});

describe('endTrace', () => {
  it('ends the trace with the snap', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce('ended');

    expect(await endTrace('trace-name')).toBe('ended');
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_endTrace',
      params: { name: 'trace-name' },
    });
  });

  it('returns null when the snap rejects the end of the trace', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockRejectedValueOnce(new Error('unknown trace'));

    expect(await endTrace('trace-name')).toBeNull();
  });
});

describe('createInterface', () => {
  it('creates an interface with the serialized context', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    const ui = { name: 'Box', children: [] };
    mockSnapRequest.mockResolvedValueOnce('interface-id');

    expect(await createInterface(ui as never, { amount: '1' })).toBe(
      'interface-id',
    );
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_createInterface',
      params: {
        ui,
        context: serialize({ amount: '1' }),
      },
    });
  });
});

describe('updateInterface', () => {
  it('updates an interface with the serialized context', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    const ui = { name: 'Box', children: [] };

    await updateInterface('interface-id', ui as never, { amount: '2' });

    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_updateInterface',
      params: {
        id: 'interface-id',
        ui,
        context: serialize({ amount: '2' }),
      },
    });
  });
});

describe('getInterfaceState', () => {
  it('returns the interface state', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce({ form: 'state' });

    expect(await getInterfaceState('interface-id')).toStrictEqual({
      form: 'state',
    });
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_getInterfaceState',
      params: { id: 'interface-id' },
    });
  });
});

describe('resolveInterface', () => {
  it('resolves the interface with a value', async () => {
    const { mockSnapRequest } = setupSnapRequest();

    await resolveInterface('interface-id', { approved: true });

    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_resolveInterface',
      params: { id: 'interface-id', value: { approved: true } },
    });
  });
});

describe('showDialog', () => {
  it('shows the dialog', async () => {
    const { mockSnapRequest } = setupSnapRequest();

    await showDialog('dialog-id');

    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_dialog',
      params: { id: 'dialog-id' },
    });
  });
});

describe('getPreferences', () => {
  it('returns the snap preferences', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    const preferences = { locale: 'en' };
    mockSnapRequest.mockResolvedValueOnce(preferences);

    expect(await getPreferences()).toBe(preferences);
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_getPreferences',
    });
  });
});

describe('getInterfaceContext', () => {
  it('returns null when the interface has no context', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce(null);

    expect(await getInterfaceContext('interface-id')).toBeNull();
  });

  it('deserializes the interface context', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce(serialize({ amount: '1' }));

    expect(await getInterfaceContext('interface-id')).toStrictEqual({
      amount: '1',
    });
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_getInterfaceContext',
      params: { id: 'interface-id' },
    });
  });
});

describe('getInterfaceContextOrThrow', () => {
  it('returns the interface context', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce(serialize({ amount: '1' }));

    expect(await getInterfaceContextOrThrow('interface-id')).toStrictEqual({
      amount: '1',
    });
  });

  it('throws when the interface context is missing', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    mockSnapRequest.mockResolvedValueOnce(null);

    await expect(getInterfaceContextOrThrow('interface-id')).rejects.toThrow(
      'Interface context not found',
    );
  });
});

describe('getClientStatus', () => {
  it('returns the client status', async () => {
    const { mockSnapRequest } = setupSnapRequest();
    const status = { locked: false };
    mockSnapRequest.mockResolvedValueOnce(status);

    expect(await getClientStatus()).toBe(status);
    expect(mockSnapRequest).toHaveBeenCalledWith({
      method: 'snap_getClientStatus',
    });
  });
});
