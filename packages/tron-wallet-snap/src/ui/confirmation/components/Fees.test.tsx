import { FeeType } from '@metamask/keyring-api';

import { KnownCaip19Id } from '../../../constants';
import type { Fee, ResourceUsage } from '../../../services/send/types';
import { FetchStatus } from '../../../types/snap';
import type { Preferences } from '../../../types/snap';
import { formatFiat } from '../../../utils/formatFiat';
import { tokenToFiat } from '../../../utils/tokenToFiat';
import { Fees } from './Fees';

const preferences = {
  locale: 'en',
  currency: 'usd',
} as Preferences;

const trxFee = {
  type: FeeType.Base,
  asset: {
    unit: 'TRX',
    type: KnownCaip19Id.TrxMainnet,
    amount: '1.5',
    fungible: true,
    iconUrl: 'https://icon.example/trx.png',
  },
} as Fee;

const noResources: ResourceUsage = { energy: '0', bandwidth: '0' };

const tokenPrices = {
  [KnownCaip19Id.TrxMainnet]: { price: 0.2 },
} as never;

const fiat = formatFiat(tokenToFiat('1.5', 0.2), 'usd', 'en');

describe('Fees', () => {
  it('renders the fiat value before the TRX fee with its icon', () => {
    const serialized = JSON.stringify(
      Fees({
        fees: [trxFee],
        resources: noResources,
        preferences,
        tokenPrices,
      }),
    );

    expect(serialized).toContain('"children":"1.5 TRX"');
    expect(serialized).toContain('"src":"https://icon.example/trx.png"');
    expect(serialized.indexOf(fiat)).toBeGreaterThan(-1);
    expect(serialized.indexOf(fiat)).toBeLessThan(
      serialized.indexOf('1.5 TRX'),
    );
  });

  it('renders a skeleton instead of the fiat value while prices load', () => {
    const serialized = JSON.stringify(
      Fees({
        fees: [trxFee],
        resources: noResources,
        preferences,
        tokenPrices,
        tokenPricesFetchStatus: FetchStatus.Fetching,
      }),
    );

    expect(serialized).toContain('"type":"Skeleton"');
    expect(serialized).not.toContain(fiat);
  });

  it('renders only the fee when there is no price', () => {
    const serialized = JSON.stringify(
      Fees({ fees: [trxFee], resources: noResources, preferences }),
    );

    expect(serialized).toContain('"children":"1.5 TRX"');
    expect(serialized).not.toContain(fiat);
    expect(serialized).not.toContain('"type":"Skeleton"');
  });

  it('renders resource usage with their icons after the TRX fee', () => {
    const serialized = JSON.stringify(
      Fees({
        fees: [trxFee],
        resources: { energy: '100', bandwidth: '100' },
        preferences,
      }),
    );

    expect(serialized).toContain('"name":"flash"');
    expect(serialized).toContain('"name":"connect"');
    expect(serialized.indexOf('1.5 TRX')).toBeLessThan(
      serialized.indexOf('100 ENERGY'),
    );
    expect(serialized.indexOf('100 ENERGY')).toBeLessThan(
      serialized.indexOf('100 BANDWIDTH'),
    );
    expect(serialized.match(/"type":"Image"/gu)).toHaveLength(1);
  });

  it('hides resource rows whose amount is zero', () => {
    const serialized = JSON.stringify(
      Fees({
        fees: [trxFee],
        resources: { energy: '0', bandwidth: '100' },
        preferences,
      }),
    );

    expect(serialized).not.toContain('"name":"flash"');
    expect(serialized).toContain('"name":"connect"');
    expect(serialized).not.toContain('ENERGY');
    expect(serialized).toContain('100 BANDWIDTH');
  });
});
