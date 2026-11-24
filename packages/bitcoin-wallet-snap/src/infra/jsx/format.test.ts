import type { Network } from '@metamask/bitcoindevkit';
import { BdkErrorCode } from '@metamask/bitcoindevkit';
import { localeCatalogs } from '@metamask/snap-networks-utils';

import type { CurrencyRate } from '../../entities';
import { CurrencyUnit } from '../../entities';
import {
  displayAmount,
  displayCaip10,
  displayExchangeAmount,
  displayExplorerUrl,
  displayNetwork,
  displayOrigin,
  errorCodeToLabel,
  exchangeAmount,
  isValidSnapLinkProtocol,
  translate,
} from './format';

describe('errorCodeToLabel', () => {
  it('lowercases the first letter of the BdkErrorCode name', () => {
    expect(errorCodeToLabel(BdkErrorCode.FeeTooLow)).toBe('feeTooLow');
  });

  it('falls back to the unknownError label for unknown codes', () => {
    expect(errorCodeToLabel(999999)).toBe('unknownError');
  });

  it('has an English translation for every BdkErrorCode label', () => {
    const translationKeys = new Set(Object.keys(localeCatalogs.en));
    for (const name of Object.keys(BdkErrorCode).filter((key) =>
      Number.isNaN(Number(key)),
    )) {
      const code = BdkErrorCode[name as keyof typeof BdkErrorCode];
      expect(translationKeys).toContain(errorCodeToLabel(code));
    }
  });
});

describe('displayAmount', () => {
  it('displays one satoshi as a plain decimal', () => {
    expect(displayAmount(1n)).toBe('0.00000001');
  });

  it('preserves the currency suffix', () => {
    expect(displayAmount(77n, CurrencyUnit.Bitcoin)).toBe('0.00000077 BTC');
  });
});

describe('displayOrigin', () => {
  it('returns the known label for the internal "metamask" origin', () => {
    expect(displayOrigin('metamask')).toBe('MetaMask');
  });

  it('returns the known label for the "wallet-connect" origin', () => {
    expect(displayOrigin('wallet-connect')).toBe('WalletConnect');
  });

  it('matches known origins case-insensitively', () => {
    expect(displayOrigin('MetaMask')).toBe('MetaMask');
    expect(displayOrigin('Wallet-Connect')).toBe('WalletConnect');
  });

  it('returns the hostname for a valid https URL', () => {
    expect(displayOrigin('https://app.uniswap.org')).toBe('app.uniswap.org');
  });

  it('returns the hostname for a valid http URL', () => {
    expect(displayOrigin('http://localhost:8080')).toBe('localhost');
  });

  it('returns an empty string for a non-http(s) URL', () => {
    expect(displayOrigin('ftp://example.com')).toBe('');
  });

  it('returns an empty string for a WalletConnect channelId', () => {
    expect(
      displayOrigin(
        'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
      ),
    ).toBe('');
  });

  it('returns an empty string for an invalid origin', () => {
    expect(displayOrigin('not a url')).toBe('');
    expect(displayOrigin('')).toBe('');
  });
});

describe('exchangeAmount', () => {
  const rate: CurrencyRate = {
    conversionRate: 50_000,
    conversionDate: 1,
    currency: 'USD',
  };

  it('returns an empty string without an exchange rate', () => {
    expect(exchangeAmount(100_000_000n)).toBe('');
  });

  it('converts satoshis to a fiat amount', () => {
    expect(exchangeAmount(100_000_000n, rate)).toBe('50000.00');
  });

  it('rounds the converted amount to two decimals', () => {
    expect(exchangeAmount(1n, rate)).toBe('0.00');
  });
});

describe('displayExchangeAmount', () => {
  const rate: CurrencyRate = {
    conversionRate: 50_000,
    conversionDate: 1,
    currency: 'USD',
  };

  it('returns an empty string without an exchange rate', () => {
    expect(displayExchangeAmount(100_000_000n)).toBe('');
  });

  it('appends the exchange currency', () => {
    expect(displayExchangeAmount(100_000_000n, rate)).toBe('50000.00 USD');
  });
});

describe('translate', () => {
  it('returns the message for a known key', () => {
    const translateMessage = translate({ from: { message: 'From' } });

    expect(translateMessage('from')).toBe('From');
  });

  it('returns the key in braces for an unknown key', () => {
    const translateMessage = translate({});

    expect(translateMessage('missing')).toBe('{missing}');
  });

  it('keeps an empty translated message', () => {
    const translateMessage = translate({ empty: { message: '' } });

    expect(translateMessage('empty')).toBe('');
  });
});

describe('displayExplorerUrl', () => {
  it('builds the explorer address URL', () => {
    expect(displayExplorerUrl('https://explorer.example', 'bc1qaddress')).toBe(
      'https://explorer.example/address/bc1qaddress',
    );
  });
});

describe('isValidSnapLinkProtocol', () => {
  it.each([
    ['https://example.com', true],
    ['mailto:support@example.com', true],
    ['metamask://dapp/example.com', true],
    ['http://example.com', false],
    ['ftp://example.com', false],
    ['not a url', false],
  ])('validates %s', (url, expected) => {
    expect(isValidSnapLinkProtocol(url)).toBe(expected);
  });
});

describe('displayCaip10', () => {
  it('builds a CAIP-10 account id', () => {
    expect(displayCaip10('bitcoin', 'bc1qaddress')).toBe(
      'bip122:000000000019d6689c085ae165831e93:bc1qaddress',
    );
  });
});

describe('displayNetwork', () => {
  const networks: [Network, string][] = [
    ['bitcoin', 'Bitcoin'],
    ['testnet', 'Testnet'],
    ['regtest', 'Regtest'],
  ];

  it.each(networks)('capitalizes %s', (network, expected) => {
    expect(displayNetwork(network)).toBe(expected);
  });
});
