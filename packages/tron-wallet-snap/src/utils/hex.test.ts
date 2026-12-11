import { hexToString } from './hex';

describe('hex utilities', () => {
  describe('hexToString', () => {
    it('decodes hex string to UTF-8', () => {
      expect(hexToString('5452433230416473434f4d')).toBe('TRC20AdsCOM');
    });

    it('decodes another hex string', () => {
      expect(hexToString('42657374416473436f696e')).toBe('BestAdsCoin');
    });

    it('handles lowercase hex', () => {
      expect(hexToString('5452433230416473434f4d'.toLowerCase())).toBe(
        'TRC20AdsCOM',
      );
    });

    it('handles 0x prefix', () => {
      expect(hexToString('0x5452433230416473434f4d')).toBe('TRC20AdsCOM');
    });

    it('decodes numeric string from hex', () => {
      expect(hexToString('31303035313139')).toBe('1005119');
    });

    it('returns an empty string for empty input', () => {
      expect(hexToString('')).toBe('');
      expect(hexToString('0x')).toBe('');
    });

    it('throws for an odd-length hex string', () => {
      expect(() => hexToString('abc')).toThrow(
        'Invalid hex string: odd length',
      );
    });

    it('throws when the input contains non-hex characters', () => {
      expect(() => hexToString('zz')).toThrow(
        'Invalid hex string: contains non-hex characters',
      );
    });
  });
});
