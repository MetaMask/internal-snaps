import {
  SYSTEM_ERROR__RESULT_WITH_NEGATIVE_LAMPORTS,
  SYSTEM_PROGRAM_ADDRESS,
  getSystemErrorMessage,
} from '@solana-program/system';
import {
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SolanaError,
} from '@solana/kit';

import { logMaybeSolanaError } from './logMaybeSolanaError';

describe('logMaybeSolanaError', () => {
  const transactionMessage = {
    instructions: {
      0: { programAddress: SYSTEM_PROGRAM_ADDRESS },
    },
  };

  it('ignores errors that are not Solana errors', () => {
    const log = vi.fn();

    logMaybeSolanaError(new Error('plain error'), log);

    expect(log).not.toHaveBeenCalled();
  });

  it('logs the context and the system error message', () => {
    const log = vi.fn();
    const systemError = new SolanaError(
      SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
      {
        index: 0,
        code: SYSTEM_ERROR__RESULT_WITH_NEGATIVE_LAMPORTS,
      },
    );
    const error = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, {
      index: 0,
      code: 1,
      cause: systemError,
    });

    logMaybeSolanaError(error, log, transactionMessage);

    expect(log).toHaveBeenCalledExactlyOnceWith(
      error.context,
      '%s: %s',
      error.message,
      getSystemErrorMessage(SYSTEM_ERROR__RESULT_WITH_NEGATIVE_LAMPORTS),
    );
  });

  it('logs the cause when it is not a system error', () => {
    const log = vi.fn();
    const cause = new Error('transport failed');
    const error = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, {
      index: 0,
      code: 1,
      cause,
    });

    logMaybeSolanaError(error, log, transactionMessage);

    expect(log).toHaveBeenCalledExactlyOnceWith(
      error.context,
      '%s: %s',
      error.message,
      cause,
    );
  });

  it('does not report a system error when the failing instruction is another program', () => {
    const log = vi.fn();
    const systemError = new SolanaError(
      SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
      {
        index: 1,
        code: SYSTEM_ERROR__RESULT_WITH_NEGATIVE_LAMPORTS,
      },
    );
    const error = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, {
      index: 0,
      code: 1,
      cause: systemError,
    });

    logMaybeSolanaError(error, log, transactionMessage);

    expect(log).toHaveBeenCalledExactlyOnceWith(
      error.context,
      '%s: %s',
      error.message,
      systemError,
    );
  });
});
