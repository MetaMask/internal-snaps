import type { Txid, Psbt, Amount, LocalOutput } from '@metamask/bitcoindevkit';
import type { KeyringRequest } from '@metamask/keyring-api';
import { SnapError } from '@metamask/snaps-sdk';
import { assert, StructError } from '@metamask/superstruct';
import * as Superstruct from '@metamask/superstruct';
import { mock } from 'vitest-mock-extended';

import type { BitcoinAccount, ConfirmationRepository } from '../entities';
import {
  AccountCapability,
  BroadcastError,
  ExternalServiceError,
  FormatError,
  UserActionError,
  ValidationError,
} from '../entities';
import type { AccountUseCases } from '../use-cases';
import { KeyringRequestHandler } from './KeyringRequestHandler';
import type { Utxo } from './mappings';
import * as Mappings from './mappings';
import { mapToUtxo } from './mappings';
import * as Parsers from './parsers';
import { parsePsbt } from './parsers';
import {
  BroadcastPsbtRequest,
  ComputeFeeRequest,
  FillPsbtRequest,
  GetUtxoRequest,
  SendTransferRequest,
  SignPsbtRequest,
} from './validation';

/* eslint-disable @typescript-eslint/naming-convention */
const mockPsbt = mock<Psbt>();
type TestKeyringRequest = {
  account?: string;
  id?: string;
  origin?: string;
  request: {
    method: string;
    params?: Record<string, unknown>;
  };
  scope?: string;
};

// `mock<KeyringRequest>` composes recursive mock utility types with
// `superstruct`'s `Infer`, which can trigger TS2589 in nested request
// fixtures.
const createKeyringRequest = ({
  account = 'account-id',
  id = 'account-id',
  origin: requestOrigin = 'metamask',
  request,
  scope = 'scope',
}: TestKeyringRequest): KeyringRequest =>
  ({
    account,
    id,
    origin: requestOrigin,
    request,
    scope,
  }) as KeyringRequest;

describe('KeyringRequestHandler', () => {
  const mockAccountsUseCases = mock<AccountUseCases>();
  const mockConfirmationRepository = mock<ConfirmationRepository>();
  const origin = 'metamask';

  /**
   * Runs the route call and returns the thrown error instead of failing the
   * test, so tests can assert on the error's code and data.
   *
   * @param route - The route call to make.
   * @returns The thrown error.
   */
  async function catchRouteError(
    route: () => Promise<unknown>,
  ): Promise<unknown> {
    try {
      return await route();
    } catch (error) {
      return error;
    }
  }

  const ACCOUNT_ADDRESS = 'test-account-address';
  const accountParam = {
    account: { address: ACCOUNT_ADDRESS },
  };

  const handler = new KeyringRequestHandler(
    mockAccountsUseCases,
    mockConfirmationRepository,
  );

  beforeEach(() => {
    vi.spyOn(Superstruct, 'assert').mockImplementation(() => undefined);
    vi.spyOn(Parsers, 'parsePsbt').mockReturnValue(mockPsbt);
    vi.spyOn(Mappings, 'mapToUtxo');
  });

  describe('route', () => {
    const mockRequest = createKeyringRequest({
      origin,
      request: { method: '' },
      id: 'account-id',
      scope: 'scope',
      account: 'account-id',
    });

    it('throws error if unrecognized method', async () => {
      await expect(
        handler.route({ ...mockRequest, request: { method: 'randomMethod' } }),
      ).rejects.toThrow('Unrecognized Bitcoin account capability');
    });
  });

  describe('signPsbt', () => {
    const mockOptions = { fill: false, broadcast: true };
    const mockAccount = mock<BitcoinAccount>();
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.SignPsbt,
        params: {
          ...accountParam,
          psbt: 'psbtBase64',
          feeRate: 3,
          options: mockOptions,
        },
      },
      account: 'account-id',
    });

    beforeEach(() => {
      mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      mockConfirmationRepository.insertSignPsbt.mockResolvedValue(undefined);
    });

    it('executes signPsbt with confirmation and propagates canBeMalleable when broadcasting', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txid'),
        }),
        canBeMalleable: false,
      });

      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        SignPsbtRequest,
      );
      expect(mockAccountsUseCases.get).toHaveBeenCalledWith('account-id');
      expect(mockAccountsUseCases.fillPsbt).not.toHaveBeenCalled();
      expect(mockConfirmationRepository.insertSignPsbt).toHaveBeenCalledWith(
        mockAccount,
        mockPsbt,
        'metamask',
        mockOptions,
      );
      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        'account-id',
        mockPsbt,
        'metamask',
        { fill: false, broadcast: true },
        3,
      );
      expect(result).toStrictEqual({
        psbt: 'psbtBase64',
        txid: 'txid',
        canBeMalleable: false,
      });
    });

    it('omits canBeMalleable when broadcast=false (no txid returned)', async () => {
      const noBroadcastRequest = createKeyringRequest({
        origin,
        request: {
          method: AccountCapability.SignPsbt,
          params: {
            psbt: 'psbtBase64',
            feeRate: 3,
            options: { fill: false, broadcast: false },
          },
        },
        account: 'account-id',
      });
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
      });

      const result = await handler.route(noBroadcastRequest);

      expect(result).toStrictEqual({ psbt: 'psbtBase64', txid: null });
    });

    it('throws AssertionError if usecase returns txid without canBeMalleable', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txid'),
        }),
        // canBeMalleable intentionally omitted — protocol violation
      });

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'signPsbt returned txid without canBeMalleable flag',
      );
    });

    it('passes canBeMalleable=true through for legacy P2PKH accounts', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txid'),
        }),
        canBeMalleable: true,
      });

      const result = await handler.route(mockRequest);

      expect(result).toStrictEqual({
        psbt: 'psbtBase64',
        txid: 'txid',
        canBeMalleable: true,
      });
    });

    it('fills the PSBT before showing the confirmation when options.fill is true', async () => {
      const fillOptions = { fill: true, broadcast: true };
      const fillRequest = createKeyringRequest({
        origin,
        request: {
          method: AccountCapability.SignPsbt,
          params: {
            ...accountParam,
            psbt: 'psbtBase64',
            feeRate: 3,
            options: fillOptions,
          },
        },
        account: 'account-id',
      });

      const filledPsbt = mock<Psbt>({
        toString: vi.fn().mockReturnValue('filledPsbtBase64'),
      });
      const psbtForConfirmation = mock<Psbt>();
      const psbtForSigning = mock<Psbt>();
      mockAccountsUseCases.fillPsbt.mockResolvedValue(filledPsbt);
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'signedPsbtBase64',
        txid: mock<Txid>({
          toString: vi.fn().mockReturnValue('txid'),
        }),
        canBeMalleable: false,
      });
      vi.mocked(parsePsbt)
        .mockReturnValueOnce(mockPsbt)
        .mockReturnValueOnce(psbtForConfirmation)
        .mockReturnValueOnce(psbtForSigning);

      await handler.route(fillRequest);

      const fillOrder =
        mockAccountsUseCases.fillPsbt.mock.invocationCallOrder[0];
      const insertOrder =
        mockConfirmationRepository.insertSignPsbt.mock.invocationCallOrder[0];
      const signOrder =
        mockAccountsUseCases.signPsbt.mock.invocationCallOrder[0];

      expect(fillOrder).toBeLessThan(insertOrder as number);
      expect(insertOrder).toBeLessThan(signOrder as number);

      expect(mockAccountsUseCases.fillPsbt).toHaveBeenCalledWith(
        'account-id',
        mockPsbt,
        3,
      );
      expect(parsePsbt).toHaveBeenNthCalledWith(1, 'psbtBase64');
      expect(parsePsbt).toHaveBeenNthCalledWith(2, 'filledPsbtBase64');
      expect(parsePsbt).toHaveBeenNthCalledWith(3, 'filledPsbtBase64');
      expect(mockConfirmationRepository.insertSignPsbt).toHaveBeenCalledWith(
        mockAccount,
        psbtForConfirmation,
        'metamask',
        fillOptions,
      );
      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalledWith(
        'account-id',
        psbtForSigning,
        'metamask',
        { fill: false, broadcast: true },
        3,
      );
      expect(psbtForSigning).not.toBe(psbtForConfirmation);
    });

    it('returns null txid when signPsbt result has no txid', async () => {
      mockAccountsUseCases.signPsbt.mockResolvedValue({
        psbt: 'psbtBase64',
        txid: undefined,
      });

      const result = await handler.route(mockRequest);

      expect(result).toStrictEqual({ psbt: 'psbtBase64', txid: null });
    });

    it('does not sign if user cancels confirmation', async () => {
      mockConfirmationRepository.insertSignPsbt.mockRejectedValue(
        new Error('User canceled the confirmation'),
      );

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'User canceled the confirmation',
      );

      expect(mockAccountsUseCases.signPsbt).not.toHaveBeenCalled();
    });

    it('does not show confirmation or sign if fillPsbt fails', async () => {
      const fillOptions = { fill: true, broadcast: true };
      const fillRequest = createKeyringRequest({
        origin,
        request: {
          method: AccountCapability.SignPsbt,
          params: {
            ...accountParam,
            psbt: 'psbtBase64',
            feeRate: 3,
            options: fillOptions,
          },
        },
        account: 'account-id',
      });
      const error = new Error('fee rate too high');
      mockAccountsUseCases.fillPsbt.mockRejectedValue(error);

      await expect(handler.route(fillRequest)).rejects.toThrow(
        'fee rate too high',
      );

      expect(mockConfirmationRepository.insertSignPsbt).not.toHaveBeenCalled();
      expect(mockAccountsUseCases.signPsbt).not.toHaveBeenCalled();
    });

    it('propagates errors from parsePsbt', async () => {
      const error = new Error('parsePsbt');
      vi.mocked(parsePsbt).mockImplementationOnce(() => {
        throw error;
      });

      await expect(
        handler.route({
          ...mockRequest,
          request: {
            ...mockRequest.request,
            params: {
              ...accountParam,
              psbt: 'invalidPsbt',
              options: mockOptions,
            },
          },
        }),
      ).rejects.toThrow('parsePsbt');

      expect(mockAccountsUseCases.signPsbt).not.toHaveBeenCalled();
    });

    it('propagates errors from signPsbt', async () => {
      const error = new Error('signing failed');
      mockAccountsUseCases.signPsbt.mockRejectedValue(error);

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'signing failed',
      );

      expect(mockAccountsUseCases.signPsbt).toHaveBeenCalled();
    });

    describe('failure phases', () => {
      const structFailure = {
        value: 'not-a-number',
        key: 'feeRate',
        type: 'number',
        refinement: undefined,
        message: 'Expected a number',
        branch: [],
        path: ['feeRate'],
      };

      it('tags a user rejection with the confirmation phase and code 4001', async () => {
        mockConfirmationRepository.insertSignPsbt.mockRejectedValue(
          new UserActionError('User canceled the confirmation'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(4001);
        expect((error as SnapError).message).toBe(
          'User canceled the confirmation',
        );
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'confirmation',
        });
      });

      it('tags a validation failure with the validation phase', async () => {
        mockAccountsUseCases.signPsbt.mockRejectedValue(
          new ValidationError('Invalid fee rate', { feeRate: 3 }),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).message).toBe('Invalid fee rate');
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('tags a malformed PSBT with the validation phase', async () => {
        vi.mocked(parsePsbt).mockImplementationOnce(() => {
          throw new FormatError('Invalid PSBT');
        });

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).message).toBe('Invalid PSBT');
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('tags a request validation failure with the validation phase', async () => {
        vi.mocked(assert).mockImplementationOnce(() => {
          throw new StructError(structFailure, function* emptyFailures() {
            yield structFailure;
          });
        });

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('tags a broadcast failure with the broadcast phase', async () => {
        mockAccountsUseCases.signPsbt.mockRejectedValue(
          new BroadcastError('Failed to broadcast transaction', {
            network: 'bitcoin',
          }),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).message).toBe(
          'Failed to broadcast transaction',
        );
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'broadcast',
        });
      });

      it('tags a fee-estimate failure with the snap RPC phase', async () => {
        const noBroadcastRequest = createKeyringRequest({
          origin,
          request: {
            method: AccountCapability.SignPsbt,
            params: {
              ...accountParam,
              psbt: 'psbtBase64',
              feeRate: 3,
              options: { fill: true, broadcast: false },
            },
          },
          account: 'account-id',
        });
        mockAccountsUseCases.fillPsbt.mockRejectedValue(
          new ExternalServiceError('Failed to fetch fee estimates', {
            network: 'bitcoin',
          }),
        );

        const error = await catchRouteError(() =>
          handler.route(noBroadcastRequest),
        );

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).message).toBe(
          'Failed to fetch fee estimates',
        );
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'snap_rpc',
        });
        expect(mockAccountsUseCases.signPsbt).not.toHaveBeenCalled();
      });

      it('tags an unexpected signing failure with the snap RPC phase', async () => {
        mockAccountsUseCases.signPsbt.mockRejectedValue(new Error('wasm trap'));

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'snap_rpc',
        });
      });
    });
  });

  describe('computeFee', () => {
    const mockRequest = createKeyringRequest({
      request: {
        method: AccountCapability.ComputeFee,
        params: {
          ...accountParam,
          psbt: 'psbtBase64',
          feeRate: 3,
        },
      },
      account: 'account-id',
    });

    it('executes computeFee', async () => {
      mockAccountsUseCases.computeFee.mockResolvedValue(
        mock<Amount>({
          to_sat: () => BigInt(1000),
        }),
      );

      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        ComputeFeeRequest,
      );
      expect(mockAccountsUseCases.computeFee).toHaveBeenCalledWith(
        'account-id',
        mockPsbt,
        3,
      );
      expect(result).toStrictEqual({ fee: '1000' });
    });

    it('propagates errors from parsePsbt', async () => {
      const error = new Error('parsePsbt');
      vi.mocked(parsePsbt).mockImplementationOnce(() => {
        throw error;
      });

      await expect(
        handler.route({
          ...mockRequest,
          request: {
            ...mockRequest.request,
            params: { ...accountParam, psbt: 'invalidPsbt' },
          },
        }),
      ).rejects.toThrow(error);

      expect(mockAccountsUseCases.computeFee).not.toHaveBeenCalled();
    });

    it('propagates errors from computeFee', async () => {
      const error = new Error();
      mockAccountsUseCases.computeFee.mockRejectedValue(error);

      await expect(handler.route(mockRequest)).rejects.toThrow(error);

      expect(mockAccountsUseCases.computeFee).toHaveBeenCalled();
    });

    it('does not tag errors from methods outside the dApp transaction flow', async () => {
      const error = new Error('storage failure');
      mockAccountsUseCases.computeFee.mockRejectedValue(error);

      const caught = await catchRouteError(() => handler.route(mockRequest));

      expect(caught).toBe(error);
    });
  });

  describe('fillPsbt', () => {
    const mockRequest = createKeyringRequest({
      request: {
        method: AccountCapability.FillPsbt,
        params: {
          ...accountParam,
          psbt: 'psbtBase64',
          feeRate: 3,
        },
      },
      account: 'account-id',
    });

    it('executes fillPsbt', async () => {
      const mockFilledPsbt = mock<Psbt>({
        toString: vi.fn().mockReturnValue('filledPsbtBase64'),
      });
      mockAccountsUseCases.fillPsbt.mockResolvedValue(mockFilledPsbt);

      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        FillPsbtRequest,
      );
      expect(mockAccountsUseCases.fillPsbt).toHaveBeenCalledWith(
        'account-id',
        mockPsbt,
        3,
      );
      expect(result).toStrictEqual({ psbt: 'filledPsbtBase64' });
    });

    it('propagates errors from parsePsbt', async () => {
      const error = new Error('parsePsbt');
      vi.mocked(parsePsbt).mockImplementationOnce(() => {
        throw error;
      });

      await expect(
        handler.route({
          ...mockRequest,
          request: {
            ...mockRequest.request,
            params: { ...accountParam, psbt: 'invalidPsbt' },
          },
        }),
      ).rejects.toThrow(error);

      expect(mockAccountsUseCases.fillPsbt).not.toHaveBeenCalled();
    });

    it('propagates errors from fillPsbt', async () => {
      const error = new Error();
      mockAccountsUseCases.fillPsbt.mockRejectedValue(error);

      await expect(handler.route(mockRequest)).rejects.toThrow(error);

      expect(mockAccountsUseCases.fillPsbt).toHaveBeenCalled();
    });
  });

  describe('broadcastPsbt', () => {
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.BroadcastPsbt,
        params: {
          ...accountParam,
          psbt: 'psbtBase64',
          feeRate: 3,
        },
      },
      account: 'account-id',
    });

    it('executes broadcastPsbt and propagates canBeMalleable', async () => {
      const mockTxid = mock<Txid>({
        toString: vi.fn().mockReturnValue('txid'),
      });
      mockAccountsUseCases.broadcastPsbt.mockResolvedValue({
        txid: mockTxid,
        canBeMalleable: false,
      });

      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        BroadcastPsbtRequest,
      );
      expect(mockAccountsUseCases.broadcastPsbt).toHaveBeenCalledWith(
        'account-id',
        mockPsbt,
        origin,
      );
      expect(result).toStrictEqual({ txid: 'txid', canBeMalleable: false });
    });

    it('passes canBeMalleable=true through for legacy P2PKH accounts', async () => {
      const mockTxid = mock<Txid>({
        toString: vi.fn().mockReturnValue('txid'),
      });
      mockAccountsUseCases.broadcastPsbt.mockResolvedValue({
        txid: mockTxid,
        canBeMalleable: true,
      });

      const result = await handler.route(mockRequest);

      expect(result).toStrictEqual({ txid: 'txid', canBeMalleable: true });
    });

    it('propagates errors from parsePsbt', async () => {
      const error = new Error('parsePsbt');
      vi.mocked(parsePsbt).mockImplementationOnce(() => {
        throw error;
      });

      await expect(
        handler.route({
          ...mockRequest,
          request: {
            ...mockRequest.request,
            params: { ...accountParam, psbt: 'invalidPsbt' },
          },
        }),
      ).rejects.toThrow('parsePsbt');

      expect(mockAccountsUseCases.broadcastPsbt).not.toHaveBeenCalled();
    });

    it('propagates errors from fillPsbt', async () => {
      const error = new Error('broadcast failed');
      mockAccountsUseCases.broadcastPsbt.mockRejectedValue(error);

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'broadcast failed',
      );

      expect(mockAccountsUseCases.broadcastPsbt).toHaveBeenCalled();
    });

    describe('failure phases', () => {
      it('tags a broadcast failure with the broadcast phase', async () => {
        mockAccountsUseCases.broadcastPsbt.mockRejectedValue(
          new BroadcastError('Failed to broadcast transaction', {
            network: 'bitcoin',
            txid: 'txid',
          }),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(-32603);
        expect((error as SnapError).message).toBe(
          'Failed to broadcast transaction',
        );
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'broadcast',
        });
      });

      it('tags a malformed PSBT with the validation phase', async () => {
        vi.mocked(parsePsbt).mockImplementationOnce(() => {
          throw new FormatError('Invalid PSBT');
        });

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('tags an unexpected broadcast failure with the snap RPC phase', async () => {
        mockAccountsUseCases.broadcastPsbt.mockRejectedValue(
          new Error('failed to extract transaction'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'snap_rpc',
        });
      });
    });
  });

  describe('sendTransfer', () => {
    const recipients = [
      {
        address: 'bcrt1qstku2y3pfh9av50lxj55arm8r5gj8tf2yv5nxz',
        amount: '1000',
      },
    ];
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.SendTransfer,
        params: {
          ...accountParam,
          recipients,
          feeRate: 3,
        },
      },
      account: 'account-id',
    });

    it('executes sendTransfer and propagates canBeMalleable', async () => {
      const mockTxid = mock<Txid>({
        toString: vi.fn().mockReturnValue('txid'),
      });
      mockAccountsUseCases.sendTransfer.mockResolvedValue({
        txid: mockTxid,
        canBeMalleable: false,
      });

      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        SendTransferRequest,
      );
      expect(mockAccountsUseCases.sendTransfer).toHaveBeenCalledWith(
        'account-id',
        recipients,
        origin,
        3,
      );
      expect(result).toStrictEqual({ txid: 'txid', canBeMalleable: false });
    });

    it('passes canBeMalleable=true through for legacy P2PKH accounts', async () => {
      const mockTxid = mock<Txid>({
        toString: vi.fn().mockReturnValue('txid'),
      });
      mockAccountsUseCases.sendTransfer.mockResolvedValue({
        txid: mockTxid,
        canBeMalleable: true,
      });

      const result = await handler.route(mockRequest);

      expect(result).toStrictEqual({ txid: 'txid', canBeMalleable: true });
    });

    it('propagates errors from sendTransfer', async () => {
      const error = new Error('transfer failed');
      mockAccountsUseCases.sendTransfer.mockRejectedValue(error);

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'transfer failed',
      );

      expect(mockAccountsUseCases.sendTransfer).toHaveBeenCalled();
    });

    describe('failure phases', () => {
      it('tags a user rejection with the confirmation phase and code 4001', async () => {
        mockAccountsUseCases.sendTransfer.mockRejectedValue(
          new UserActionError('User canceled the confirmation'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).code).toBe(4001);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'confirmation',
        });
      });

      it('tags a validation failure with the validation phase', async () => {
        mockAccountsUseCases.sendTransfer.mockRejectedValue(
          new ValidationError('There should be exactly one recipient'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'validation',
        });
      });

      it('tags a broadcast failure with the broadcast phase', async () => {
        mockAccountsUseCases.sendTransfer.mockRejectedValue(
          new BroadcastError('Failed to broadcast transaction'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'broadcast',
        });
      });

      it('tags a fee-estimate failure with the snap RPC phase', async () => {
        mockAccountsUseCases.sendTransfer.mockRejectedValue(
          new ExternalServiceError('Failed to fetch fee estimates', {
            network: 'bitcoin',
          }),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'snap_rpc',
        });
      });

      it('tags an unexpected transfer failure with the snap RPC phase', async () => {
        mockAccountsUseCases.sendTransfer.mockRejectedValue(
          new Error('insufficient funds'),
        );

        const error = await catchRouteError(() => handler.route(mockRequest));

        expect(error).toBeInstanceOf(SnapError);
        expect((error as SnapError).data).toStrictEqual({
          failurePhase: 'snap_rpc',
        });
      });
    });
  });

  describe('getUtxo', () => {
    const mockLocalOutput = mock<LocalOutput>();
    const mockAccount = mock<BitcoinAccount>({
      getUtxo: () => mockLocalOutput,
      network: 'bitcoin',
    });
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.GetUtxo,
        params: {
          ...accountParam,
          outpoint: 'mytxid:0',
        },
      },
      account: 'account-id',
    });

    it('executes getUtxo', async () => {
      const expectedUtxo = {
        derivationIndex: 0,
        outpoint: 'mytxid:0',
        value: '1000',
        scriptPubkey: 'scriptPubkey',
        scriptPubkeyHex: 'scriptPubkeyHex',
      };
      mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      vi.mocked(mapToUtxo).mockReturnValue(expectedUtxo);
      const result = await handler.route(mockRequest);

      expect(assert).toHaveBeenCalledWith(
        mockRequest.request.params,
        GetUtxoRequest,
      );
      expect(mockAccountsUseCases.get).toHaveBeenCalledWith('account-id');
      expect(result).toStrictEqual(expectedUtxo);
    });

    it('throws NotFoundError when UTXO does not exist', async () => {
      const emptyAccount = mock<BitcoinAccount>({
        getUtxo: () => undefined,
        network: 'bitcoin',
      });
      mockAccountsUseCases.get.mockResolvedValue(emptyAccount);

      await expect(handler.route(mockRequest)).rejects.toThrow(
        'UTXO not found',
      );
    });
  });

  describe('listUtxos', () => {
    const mockLocalOutput = mock<LocalOutput>();
    const mockAccount = mock<BitcoinAccount>({
      listUnspent: () => [mockLocalOutput, mockLocalOutput],
      network: 'bitcoin',
    });
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.ListUtxos,
      },
      account: 'account-id',
    });

    it('executes listUtxos', async () => {
      const mockUtxo = mock<Utxo>({
        derivationIndex: 0,
        outpoint: 'mytxid:0',
        value: '1000',
        scriptPubkey: 'scriptPubkey',
        scriptPubkeyHex: 'scriptPubkeyHex',
      });
      mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      vi.mocked(mapToUtxo).mockReturnValue(mockUtxo);
      const result = await handler.route(mockRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith('account-id');
      expect(result).toStrictEqual([mockUtxo, mockUtxo]);
    });
  });

  describe('publicDescriptor', () => {
    const mockAccount = mock<BitcoinAccount>({
      publicDescriptor: 'publicDescriptor',
    });
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.PublicDescriptor,
      },
      account: 'account-id',
    });

    it('executes publicDescriptor', async () => {
      mockAccountsUseCases.get.mockResolvedValue(mockAccount);
      const result = await handler.route(mockRequest);

      expect(mockAccountsUseCases.get).toHaveBeenCalledWith('account-id');
      expect(result).toBe('publicDescriptor');
    });
  });

  describe('signMessage', () => {
    const mockRequest = createKeyringRequest({
      origin,
      request: {
        method: AccountCapability.SignMessage,
        params: {
          ...accountParam,
          message: 'message',
        },
      },
      account: 'account-id',
    });

    it('executes signMessage', async () => {
      mockAccountsUseCases.signMessage.mockResolvedValue('signature');
      const result = await handler.route(mockRequest);

      expect(mockAccountsUseCases.signMessage).toHaveBeenCalledWith(
        'account-id',
        'message',
        'metamask',
      );
      expect(result).toStrictEqual({ signature: 'signature' });
    });
  });
});
