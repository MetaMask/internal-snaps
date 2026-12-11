import { deriveSeed } from './derivation';
import {
  generateSlhDsaSha2_128sKeyPair,
  signSlhDsaSha2_128s,
  SLH_DSA_SHA2_128S_PUBLIC_KEY_LENGTH,
  SLH_DSA_SHA2_128S_SEED_LENGTH,
  SLH_DSA_SHA2_128S_SECRET_KEY_LENGTH,
  SLH_DSA_SHA2_128S_SIGNATURE_LENGTH,
  verifySlhDsaSha2_128s,
} from './slh-dsa';

const ENTROPY = new Uint8Array(64).fill(5);
const MESSAGE = new TextEncoder().encode('test message');

describe('crypto/slh-dsa', () => {
  it('exposes the FIPS 205 parameter-set sizes', () => {
    expect(SLH_DSA_SHA2_128S_SEED_LENGTH).toBe(48);
    expect(SLH_DSA_SHA2_128S_PUBLIC_KEY_LENGTH).toBe(32);
    expect(SLH_DSA_SHA2_128S_SECRET_KEY_LENGTH).toBe(64);
    expect(SLH_DSA_SHA2_128S_SIGNATURE_LENGTH).toBe(7856);
  });

  it('signs and verifies a message', async () => {
    const seed = await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s');
    const { publicKey, secretKey } = generateSlhDsaSha2_128sKeyPair(seed);
    const signature = signSlhDsaSha2_128s(MESSAGE, secretKey);
    expect(signature).toHaveLength(SLH_DSA_SHA2_128S_SIGNATURE_LENGTH);
    expect(verifySlhDsaSha2_128s(signature, MESSAGE, publicKey)).toBe(true);
    expect(
      verifySlhDsaSha2_128s(
        signature,
        new TextEncoder().encode('other'),
        publicKey,
      ),
    ).toBe(false);
  });

  it('derives keys reproducibly', async () => {
    const first = await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s');
    const second = await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s');
    expect(generateSlhDsaSha2_128sKeyPair(first).publicKey).toStrictEqual(
      generateSlhDsaSha2_128sKeyPair(second).publicKey,
    );
  });

  it('rejects wrong-length inputs', async () => {
    expect(() => generateSlhDsaSha2_128sKeyPair(new Uint8Array(32))).toThrow(
      'Invalid seed length',
    );
    const seed = await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s');
    const { publicKey, secretKey } = generateSlhDsaSha2_128sKeyPair(seed);
    expect(() => signSlhDsaSha2_128s(MESSAGE, secretKey.slice(0, 63))).toThrow(
      'Invalid secret key length',
    );
    const signature = signSlhDsaSha2_128s(MESSAGE, secretKey);
    expect(() =>
      verifySlhDsaSha2_128s(signature.slice(0, 7855), MESSAGE, publicKey),
    ).toThrow('Invalid signature length');
    expect(() =>
      verifySlhDsaSha2_128s(signature, MESSAGE, publicKey.slice(0, 31)),
    ).toThrow('Invalid public key length');
  });
});
