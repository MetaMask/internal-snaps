import {
  deriveSlhDsaSha2_128sKeys,
  signSlhDsaSha2_128s,
  SLH_DSA_SHA2_128S_SEED_LENGTH,
  verifySlhDsaSha2_128s,
} from './slh-dsa';

const ENTROPY = new Uint8Array(64).fill(5);
const MESSAGE = new TextEncoder().encode('WPN-2717 spike message');

describe('crypto/slh-dsa', () => {
  it('uses a 48-byte (3n) seed', () => {
    expect(SLH_DSA_SHA2_128S_SEED_LENGTH).toBe(48);
  });

  it('signs and verifies a message', async () => {
    const { publicKey, secretKey } = await deriveSlhDsaSha2_128sKeys(ENTROPY);
    const signature = signSlhDsaSha2_128s(MESSAGE, secretKey);
    expect(verifySlhDsaSha2_128s(signature, MESSAGE, publicKey)).toBe(true);
    expect(
      verifySlhDsaSha2_128s(
        signature,
        new TextEncoder().encode('other message'),
        publicKey,
      ),
    ).toBe(false);
  });

  it('derives keys reproducibly', async () => {
    expect((await deriveSlhDsaSha2_128sKeys(ENTROPY)).publicKey).toStrictEqual(
      (await deriveSlhDsaSha2_128sKeys(ENTROPY)).publicKey,
    );
  });
});
