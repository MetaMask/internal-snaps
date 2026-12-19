import { bytesToHex } from '@metamask/utils';

import { deriveSeed, PQ_SEED_DERIVATION_SALT } from './derivation';

const ENTROPY = new Uint8Array(64).fill(5);

describe('crypto/derivation', () => {
  it('derives deterministically and reproducibly', async () => {
    const first = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const second = await deriveSeed(ENTROPY, 'ml-dsa-44');
    expect(bytesToHex(first)).toBe(bytesToHex(second));
  });

  it('separates schemes via the info tag', async () => {
    const mlDsaSeed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const slhDsaSeed = await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s');
    expect(mlDsaSeed).not.toStrictEqual(slhDsaSeed);
  });

  it('separates entropies', async () => {
    const first = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const second = await deriveSeed(new Uint8Array(64).fill(6), 'ml-dsa-44');
    expect(first).not.toStrictEqual(second);
  });

  it('produces the per-scheme seed length', async () => {
    expect(await deriveSeed(ENTROPY, 'ml-dsa-44')).toHaveLength(32);
    expect(await deriveSeed(ENTROPY, 'slh-dsa-sha2-128s')).toHaveLength(48);
  });

  it('rejects short input entropy', async () => {
    await expect(deriveSeed(new Uint8Array(16), 'ml-dsa-44')).rejects.toThrow(
      'Unsafe input keying material length',
    );
  });

  it('versions the domain-separation salt', () => {
    expect(PQ_SEED_DERIVATION_SALT).toMatch(/^metamask\/pq-seed\/v\d+$/u);
  });
});
