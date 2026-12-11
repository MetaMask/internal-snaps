import { bytesToHex } from '@metamask/utils';

import { derivePqSeed } from './hkdf';

const ENTROPY = new Uint8Array(64).fill(5);

describe('crypto/hkdf', () => {
  it('derives deterministically and reproducibly', async () => {
    const first = await derivePqSeed(ENTROPY, 'ml-dsa-44', 32);
    const second = await derivePqSeed(ENTROPY, 'ml-dsa-44', 32);
    expect(bytesToHex(first)).toBe(bytesToHex(second));
  });

  it('separates schemes via the info tag', async () => {
    const mlDsaSeed = await derivePqSeed(ENTROPY, 'ml-dsa-44', 32);
    const slhDsaSeed = await derivePqSeed(ENTROPY, 'slh-dsa-sha2-128s', 48);
    expect(mlDsaSeed).not.toStrictEqual(slhDsaSeed);
  });

  it('produces the requested seed length', async () => {
    expect(await derivePqSeed(ENTROPY, 'ml-dsa-44', 32)).toHaveLength(32);
    expect(await derivePqSeed(ENTROPY, 'slh-dsa-sha2-128s', 48)).toHaveLength(
      48,
    );
  });

  it('rejects short input keying material', async () => {
    await expect(
      derivePqSeed(new Uint8Array(16), 'ml-dsa-44', 32),
    ).rejects.toThrow('Unsafe input keying material length');
  });
});
