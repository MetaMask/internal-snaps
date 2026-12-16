import type { SnapClient } from '../../../../clients/snap/SnapClient';
import type { TransactionScanResult } from '../../../../services/transaction-scan/types';
import { FetchStatus } from '../../../../types/snap';
import { ConfirmSignTransactionFormNames, createEventHandlers } from './events';
import type { ConfirmSignTransactionContext } from './types';

const INTERFACE_ID = 'interface-id';

const createContext = (
  context: Partial<ConfirmSignTransactionContext> = {},
): ConfirmSignTransactionContext =>
  ({
    transaction: { rawDataHex: '0x', type: 'TransferContract' },
    preferences: { useSecurityAlerts: false },
    scan: null,
    scanFetchStatus: FetchStatus.Fetched,
    isInsufficientBalance: false,
    ...context,
  }) as unknown as ConfirmSignTransactionContext;

describe('ConfirmSignTransaction event handlers', () => {
  let resolveInterface: ReturnType<typeof vi.fn>;
  let getInterfaceContext: ReturnType<typeof vi.fn>;
  let handlers: ReturnType<typeof createEventHandlers>;

  beforeEach(() => {
    resolveInterface = vi.fn();
    getInterfaceContext = vi.fn();
    handlers = createEventHandlers({
      resolveInterface,
      getInterfaceContext,
      withInterfaceLock: vi.fn(
        async (_id: string, callback: () => Promise<unknown>) => callback(),
      ),
    } as unknown as SnapClient);
  });

  it('resolves the interface with false on cancel', async () => {
    await handlers[ConfirmSignTransactionFormNames.Cancel]?.({
      id: INTERFACE_ID,
    });

    expect(resolveInterface).toHaveBeenCalledWith(INTERFACE_ID, false);
  });

  it('resolves the interface with true when confirmation is allowed', async () => {
    getInterfaceContext.mockResolvedValue(createContext());

    await handlers[ConfirmSignTransactionFormNames.Confirm]?.({
      id: INTERFACE_ID,
    });

    expect(getInterfaceContext).toHaveBeenCalledWith(INTERFACE_ID);
    expect(resolveInterface).toHaveBeenCalledWith(INTERFACE_ID, true);
  });

  it('does not resolve when the interface context is missing', async () => {
    getInterfaceContext.mockResolvedValue(null);

    await handlers[ConfirmSignTransactionFormNames.Confirm]?.({
      id: INTERFACE_ID,
    });

    expect(resolveInterface).not.toHaveBeenCalled();
  });

  it('does not resolve while the transaction scan is loading', async () => {
    getInterfaceContext.mockResolvedValue(
      createContext({ scanFetchStatus: FetchStatus.Loading }),
    );

    await handlers[ConfirmSignTransactionFormNames.Confirm]?.({
      id: INTERFACE_ID,
    });

    expect(resolveInterface).not.toHaveBeenCalled();
  });

  it('does not resolve when the balance is insufficient', async () => {
    getInterfaceContext.mockResolvedValue(
      createContext({ isInsufficientBalance: true }),
    );

    await handlers[ConfirmSignTransactionFormNames.Confirm]?.({
      id: INTERFACE_ID,
    });

    expect(resolveInterface).not.toHaveBeenCalled();
  });

  it('does not resolve when a malicious acknowledgement is required', async () => {
    getInterfaceContext.mockResolvedValue(
      createContext({
        preferences: { useSecurityAlerts: true } as never,
        scan: {
          validation: { type: 'Malicious', reason: 'malicious' },
        } as unknown as TransactionScanResult,
      }),
    );

    await handlers[ConfirmSignTransactionFormNames.Confirm]?.({
      id: INTERFACE_ID,
    });

    expect(resolveInterface).not.toHaveBeenCalled();
  });
});
