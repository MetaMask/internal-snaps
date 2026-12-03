import { BigNumber } from 'bignumber.js';

import { ValidIouAmountStruct } from '../api/amount';
import type { KnownCaip19IouAssetId } from '../api/asset';
import { IOU_DECIMAL_PLACES } from '../constants';
import { formatIouAmount, toLedgerSendAmount } from './currency';

const nativeId = 'xrpl:0/slip44:144';
const iouId =
  'xrpl:0/token:USD.rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY' as KnownCaip19IouAssetId;

describe('toLedgerSendAmount', () => {
  it('converts XRP display units to drops', () => {
    expect(
      toLedgerSendAmount(nativeId, new BigNumber('1.5'), 6).toFixed(0),
    ).toBe('1500000');
  });

  it('throws when XRP has more fractional digits than decimals allow', () => {
    expect(() =>
      toLedgerSendAmount(nativeId, new BigNumber('1.1234567'), 6),
    ).toThrow(/integer number of smallest units/u);
  });

  it('keeps an IOU amount in currency units', () => {
    const amount = toLedgerSendAmount(iouId, new BigNumber('1.5'), 6);

    expect(amount.toFixed()).toBe('1.5');
  });

  it('keeps a small IOU amount out of scientific notation', () => {
    const amount = toLedgerSendAmount(iouId, new BigNumber('0.00000001'), 15);

    expect(amount.toFixed()).toBe('0.00000001');
  });
});

describe('formatIouAmount', () => {
  it('removes trailing zeros', () => {
    expect(formatIouAmount(new BigNumber('5.100000000000000'))).toBe('5.1');
  });

  it('keeps up to IOU_DECIMAL_PLACES fractional digits', () => {
    const amount = new BigNumber('0.123456789012345');

    expect(formatIouAmount(amount)).toBe('0.123456789012345');
    expect(ValidIouAmountStruct.is(formatIouAmount(amount))).toBe(true);
  });

  it('rounds higher-precision balances down to IOU_DECIMAL_PLACES', () => {
    // 16 fractional digits would fail ValidIouAmountStruct if returned unchanged.
    // Half-up would yield 0.123456789012346 and overstate spendable Max.
    const amount = new BigNumber('0.1234567890123456');
    const formatted = formatIouAmount(amount);

    expect(formatted).toBe('0.123456789012345');
    expect(new BigNumber(formatted).decimalPlaces()).toBeLessThanOrEqual(
      IOU_DECIMAL_PLACES,
    );
    expect(ValidIouAmountStruct.is(formatted)).toBe(true);
  });
});
