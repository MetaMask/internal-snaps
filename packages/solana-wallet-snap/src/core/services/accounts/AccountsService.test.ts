import { AccountsService } from './AccountsService';

describe('AccountsService', () => {
  const mockAccount0 = { id: 'account-0' };
  const mockAccount1 = { id: 'account-1' };

  const createService = (
    repository: Record<string, ReturnType<typeof vi.fn>>,
  ): AccountsService => new AccountsService(repository as unknown as never);

  it('returns every account from the repository', async () => {
    const getAll = vi.fn().mockResolvedValue([mockAccount0, mockAccount1]);
    const service = createService({ getAll });

    expect(await service.getAll()).toStrictEqual([mockAccount0, mockAccount1]);
    expect(getAll).toHaveBeenCalledOnce();
  });

  it('finds an account by id', async () => {
    const findById = vi.fn().mockResolvedValue(mockAccount0);
    const service = createService({ findById });

    expect(await service.findById(mockAccount0.id)).toBe(mockAccount0);
    expect(findById).toHaveBeenCalledWith(mockAccount0.id);
  });

  it('finds accounts by ids', async () => {
    const findByIds = vi.fn().mockResolvedValue([mockAccount0]);
    const service = createService({ findByIds });

    expect(
      await service.findByIds([mockAccount0.id, mockAccount1.id]),
    ).toStrictEqual([mockAccount0]);
    expect(findByIds).toHaveBeenCalledWith([mockAccount0.id, mockAccount1.id]);
  });

  it('finds an account by address', async () => {
    const findByAddress = vi.fn().mockResolvedValue(mockAccount0);
    const service = createService({ findByAddress });

    expect(await service.findByAddress('address-0')).toBe(mockAccount0);
    expect(findByAddress).toHaveBeenCalledWith('address-0');
  });

  it('saves an account', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const service = createService({ save });

    await service.save(mockAccount0 as never);

    expect(save).toHaveBeenCalledWith(mockAccount0);
  });

  it('deletes an account', async () => {
    const deleteAccount = vi.fn().mockResolvedValue(undefined);
    const service = createService({ delete: deleteAccount });

    await service.delete(mockAccount0.id);

    expect(deleteAccount).toHaveBeenCalledWith(mockAccount0.id);
  });

  describe('getAllSelected', () => {
    it('returns the accounts whose ids are selected in the client', async () => {
      const account0 = { id: 'account-0' };
      const account1 = { id: 'account-1' };
      const mockAccountsRepository = {
        getAll: vi.fn().mockResolvedValue([account0, account1]),
      };
      const service = new AccountsService(
        mockAccountsRepository as unknown as never,
      );

      // The client reports the currently selected account ids.
      (globalThis as { snap?: unknown }).snap = {
        request: vi.fn().mockResolvedValue([account1.id]),
      };

      const result = await service.getAllSelected();

      expect(result).toStrictEqual([account1]);
    });

    it('returns an empty list when the client selected none of the accounts', async () => {
      const account0 = { id: 'account-0' };
      const mockAccountsRepository = {
        getAll: vi.fn().mockResolvedValue([account0]),
      };
      const service = new AccountsService(
        mockAccountsRepository as unknown as never,
      );

      (globalThis as { snap?: unknown }).snap = {
        request: vi.fn().mockResolvedValue([]),
      };

      const result = await service.getAllSelected();

      expect(result).toStrictEqual([]);
    });
  });
});
