import { connection } from '../../../snapContext';
import { Network } from '../../constants/solana';
import { onProtocolRequest } from './onProtocolRequest';
import { SolanaProtocolRequestMethod } from './structs';

describe('onProtocolRequest', () => {
  const scope = Network.Mainnet;

  const createRequest = (
    method: string,
    params?: unknown,
  ): Record<string, unknown> => ({
    jsonrpc: '2.0',
    id: 1,
    method,
    ...(params === undefined ? {} : { params }),
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the genesis hash', async () => {
    const send = vi.fn().mockResolvedValue('genesis-hash');
    const getGenesisHash = vi.fn().mockReturnValue({ send });
    const getRpc = vi
      .spyOn(connection, 'getRpc')
      .mockReturnValue({ getGenesisHash } as never);

    const result = await onProtocolRequest({
      origin: 'https://example.com',
      originMetadata: null,
      scope,
      request: createRequest(
        SolanaProtocolRequestMethod.GetGenesisHash,
      ) as never,
    });

    expect(result).toBe('genesis-hash');
    expect(getRpc).toHaveBeenCalledWith(scope);
    expect(getGenesisHash).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('returns the latest blockhash', async () => {
    const getLatestBlockhash = vi
      .spyOn(connection, 'getLatestBlockhash')
      .mockResolvedValue({
        blockhash: 'latest-blockhash' as never,
        lastValidBlockHeight: 1n,
      });

    const result = await onProtocolRequest({
      origin: 'https://example.com',
      originMetadata: null,
      scope,
      request: createRequest(
        SolanaProtocolRequestMethod.GetLatestBlockhash,
      ) as never,
    });

    expect(result).toBe('latest-blockhash');
    expect(getLatestBlockhash).toHaveBeenCalledWith(scope);
  });

  it('returns the minimum balance for rent exemption as a string', async () => {
    const send = vi.fn().mockResolvedValue(2039280n);
    const getMinimumBalanceForRentExemption = vi.fn().mockReturnValue({ send });
    vi.spyOn(connection, 'getRpc').mockReturnValue({
      getMinimumBalanceForRentExemption,
    } as never);

    const result = await onProtocolRequest({
      origin: 'https://example.com',
      originMetadata: null,
      scope,
      request: createRequest(
        SolanaProtocolRequestMethod.GetMinimumBalanceForRentExemption,
        [2039280, { commitment: 'confirmed' }],
      ) as never,
    });

    expect(result).toBe('2039280');
    expect(getMinimumBalanceForRentExemption).toHaveBeenCalledWith(2039280n, {
      commitment: 'confirmed',
    });
  });

  it('rejects unsupported methods', async () => {
    await expect(
      onProtocolRequest({
        origin: 'https://example.com',
        originMetadata: null,
        scope,
        request: createRequest('unsupportedMethod') as never,
      }),
    ).rejects.toThrow('Unsupported method: unsupportedMethod');
  });

  it('rejects an invalid scope', async () => {
    await expect(
      onProtocolRequest({
        origin: 'https://example.com',
        originMetadata: null,
        scope: 'solana:invalid',
        request: createRequest(
          SolanaProtocolRequestMethod.GetLatestBlockhash,
        ) as never,
      }),
    ).rejects.toThrow('Expected one of');
  });

  it('rejects parameters that do not match the method', async () => {
    vi.spyOn(connection, 'getRpc').mockReturnValue({
      getMinimumBalanceForRentExemption: vi.fn(),
    } as never);

    await expect(
      onProtocolRequest({
        origin: 'https://example.com',
        originMetadata: null,
        scope,
        request: createRequest(
          SolanaProtocolRequestMethod.GetMinimumBalanceForRentExemption,
          ['not-a-number'],
        ) as never,
      }),
    ).rejects.toThrow('Expected a number');
  });
});
