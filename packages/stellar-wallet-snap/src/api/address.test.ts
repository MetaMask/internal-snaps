import { assert, StructError } from '@metamask/superstruct';
import { Account, MuxedAccount } from '@stellar/stellar-sdk';

import {
  StellarAddressOrContractStruct,
  StellarAddressStruct,
  StellarDestinationAddressStruct,
  StellarSecretKeyStruct,
  toBaseAddress,
} from './address';

describe('StellarAddressStruct', () => {
  it('accepts a valid Stellar address', () => {
    expect(() =>
      assert(
        'GA7UCNSASSOPQYTRGJ2NC7TDBSXHMWK6JHS7AO6X2ZQAIQSTB5ELNFSO',
        StellarAddressStruct,
      ),
    ).not.toThrow();
  });

  it('rejects an invalid Stellar address', () => {
    const address = 'invalid-address';
    expect(() => assert(address, StellarAddressStruct)).toThrow(StructError);
  });
});

describe('StellarSecretKeyStruct', () => {
  it('accepts a valid Stellar secret seed', () => {
    expect(() =>
      assert(
        'SAKICEVQLYWGSOJS4WW7HZJWAHZVEEBS527LHK5V4MLJALYKICQCJXMW',
        StellarSecretKeyStruct,
      ),
    ).not.toThrow();
  });

  it.each([
    'invalid-secret',
    'GA7UCNSASSOPQYTRGJ2NC7TDBSXHMWK6JHS7AO6X2ZQAIQSTB5ELNFSO',
    '',
  ])('rejects an invalid Stellar secret seed: "%s"', (secret) => {
    expect(() => assert(secret, StellarSecretKeyStruct)).toThrow(StructError);
  });
});

describe('StellarAddressOrContractStruct', () => {
  it('accepts a valid Stellar address', () => {
    expect(() =>
      assert(
        'GA7UCNSASSOPQYTRGJ2NC7TDBSXHMWK6JHS7AO6X2ZQAIQSTB5ELNFSO',
        StellarAddressOrContractStruct,
      ),
    ).not.toThrow();
  });

  it('accepts a valid Stellar contract', () => {
    expect(() =>
      assert(
        'CASUP2OPFVEHCWGP2XLBXOV7DQIQIT42AQISG4MXAZGNLVFFN63X7WRT',
        StellarAddressOrContractStruct,
      ),
    ).not.toThrow();
  });

  it('rejects an invalid Stellar address or contract', () => {
    expect(() =>
      assert('invalid-address', StellarAddressOrContractStruct),
    ).toThrow(StructError);
  });
});

describe('StellarDestinationAddressStruct', () => {
  const base = 'GA7UCNSASSOPQYTRGJ2NC7TDBSXHMWK6JHS7AO6X2ZQAIQSTB5ELNFSO';
  const muxed = new MuxedAccount(new Account(base, '0'), '1234').accountId();

  it('accepts G and M addresses but keeps StellarAddressStruct G-only', () => {
    expect(() => assert(base, StellarDestinationAddressStruct)).not.toThrow();
    expect(() => assert(muxed, StellarDestinationAddressStruct)).not.toThrow();
    expect(() => assert(muxed, StellarAddressStruct)).toThrow(StructError);
  });

  it('rejects an invalid address', () => {
    expect(() => assert('invalid', StellarDestinationAddressStruct)).toThrow(
      StructError,
    );
  });

  it('resolves a muxed address to its base account', () => {
    expect(toBaseAddress(muxed)).toBe(base);
    expect(toBaseAddress(base)).toBe(base);
  });
});
