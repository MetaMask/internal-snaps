import type { SnapClient } from '../../../../clients/snap/SnapClient';
import { ConfirmSignMessageFormNames, createEventHandlers } from './events';

const INTERFACE_ID = 'interface-id';

describe('ConfirmSignMessage event handlers', () => {
  const resolveInterface = vi.fn();
  const snapClient = { resolveInterface } as unknown as SnapClient;
  const handlers = createEventHandlers(snapClient);

  it('resolves the interface with false on cancel', async () => {
    await handlers[ConfirmSignMessageFormNames.Cancel]?.({ id: INTERFACE_ID });

    expect(resolveInterface).toHaveBeenCalledWith(INTERFACE_ID, false);
  });

  it('resolves the interface with true on confirm', async () => {
    await handlers[ConfirmSignMessageFormNames.Confirm]?.({ id: INTERFACE_ID });

    expect(resolveInterface).toHaveBeenCalledWith(INTERFACE_ID, true);
  });
});
