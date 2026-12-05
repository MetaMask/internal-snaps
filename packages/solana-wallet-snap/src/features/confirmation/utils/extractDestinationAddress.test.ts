import type { InstructionParseResult } from '../../../entities';
import { extractDestinationAddress } from './extractDestinationAddress';

const createInstruction = ({
  type,
  destination,
  parsed = true,
}: {
  type: string;
  destination?: string;
  parsed?: boolean;
}): InstructionParseResult =>
  ({
    type,
    parsed: parsed
      ? {
          data: {},
          ...(destination && {
            accounts: {
              destination: { address: destination, role: 1 },
            },
          }),
        }
      : null,
  }) as unknown as InstructionParseResult;

describe('extractDestinationAddress', () => {
  it('returns null when there are no instructions', () => {
    expect(extractDestinationAddress([])).toBeNull();
  });

  it('returns null when there is no transfer instruction', () => {
    expect(
      extractDestinationAddress([
        createInstruction({ type: 'Approve', destination: 'ignored' }),
        createInstruction({ type: 'Unknown', destination: 'ignored' }),
      ]),
    ).toBeNull();
  });

  it('returns null when the transfer instruction could not be parsed', () => {
    expect(
      extractDestinationAddress([
        createInstruction({ type: 'TransferSol', parsed: false }),
      ]),
    ).toBeNull();
  });

  it('returns null when the parsed transfer instruction has no destination', () => {
    expect(
      extractDestinationAddress([createInstruction({ type: 'TransferSol' })]),
    ).toBeNull();
  });

  it('skips non-transfer instructions until it finds a destination', () => {
    expect(
      extractDestinationAddress([
        createInstruction({ type: 'Approve', destination: 'ignored' }),
        createInstruction({ type: 'Transfer' }),
        createInstruction({ type: 'TransferChecked', destination: 'dest' }),
      ]),
    ).toBe('dest');
  });

  it.each([
    'TransferSol',
    'TransferSolWithSeed',
    'Transfer',
    'TransferChecked',
    'TransferCheckedWithFee',
  ])('reads the destination of a %s instruction', (type) => {
    expect(
      extractDestinationAddress([
        createInstruction({ type, destination: 'dest' }),
      ]),
    ).toBe('dest');
  });
});
