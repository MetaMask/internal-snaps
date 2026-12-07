import { getBase64Decoder, getU32Encoder } from '@solana/kit';

import {
  sameCnftCoreCollectionData,
  sameCnftCoreTreeConfigData,
} from './cnft-core-accounts';

const base64 = (bytes: Uint8Array): string => getBase64Decoder().decode(bytes);

function treeConfig(): Uint8Array {
  const data = new Uint8Array(96);
  data.set([122, 245, 175, 248, 171, 34, 0, 207]);
  return data;
}

function collection(name = '', uri = ''): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const uriBytes = new TextEncoder().encode(uri);
  return new Uint8Array([
    5,
    ...new Uint8Array(32),
    ...getU32Encoder().encode(nameBytes.length),
    ...nameBytes,
    ...getU32Encoder().encode(uriBytes.length),
    ...uriBytes,
    ...new Uint8Array(8),
  ]);
}

describe('sameCnftCoreTreeConfigData', () => {
  it('accepts unchanged configuration data', () => {
    const data = base64(treeConfig());

    expect(sameCnftCoreTreeConfigData(data, data)).toBe(true);
  });

  it.each([80, 87])('ignores minted counter byte %i', (offset) => {
    const before = treeConfig();
    const after = before.slice();
    after[offset] = 255;

    expect(sameCnftCoreTreeConfigData(base64(before), base64(after))).toBe(
      true,
    );
  });

  it.each([0, 8, 40, 72, 79, 88, 89, 90, 95])(
    'rejects changed configuration byte %i',
    (offset) => {
      const before = treeConfig();
      const after = before.slice();
      after[offset] = 255;

      expect(sameCnftCoreTreeConfigData(base64(before), base64(after))).toBe(
        false,
      );
    },
  );

  it.each([0, 95, 97])(
    'rejects an original configuration of length %i',
    (length) => {
      const data = new Uint8Array(length);

      expect(sameCnftCoreTreeConfigData(base64(data), base64(data))).toBe(
        false,
      );
    },
  );

  it('rejects an invalid original discriminator', () => {
    const data = treeConfig();
    data[0] = 0;

    expect(sameCnftCoreTreeConfigData(base64(data), base64(data))).toBe(false);
  });

  it('rejects a resized simulated configuration', () => {
    const before = treeConfig();
    const after = before.slice(0, 95);

    expect(sameCnftCoreTreeConfigData(base64(before), base64(after))).toBe(
      false,
    );
  });
});

describe('sameCnftCoreCollectionData', () => {
  it.each([
    ['', ''],
    ['Pokémon', 'https://example.com/collection'],
  ])('locates counters after the UTF-8 name %s and URI %s', (name, uri) => {
    const before = collection(name, uri);
    const after = before.slice();
    after.fill(255, after.length - 8);

    expect(sameCnftCoreCollectionData(base64(before), base64(after))).toBe(
      true,
    );
  });

  it('preserves identical trailing plugin bytes', () => {
    const before = new Uint8Array([...collection(), 3, 42, 17]);
    const after = before.slice();
    after[41] = 1;

    expect(sameCnftCoreCollectionData(base64(before), base64(after))).toBe(
      true,
    );
  });

  it('rejects changed trailing plugin bytes', () => {
    const before = new Uint8Array([...collection(), 3, 42, 17]);
    const after = before.slice();
    after[50] = 0;

    expect(sameCnftCoreCollectionData(base64(before), base64(after))).toBe(
      false,
    );
  });

  it.each([0, 1, 33, 37])(
    'rejects changed collection header byte %i',
    (offset) => {
      const before = collection();
      const after = before.slice();
      after[offset] = 255;

      expect(sameCnftCoreCollectionData(base64(before), base64(after))).toBe(
        false,
      );
    },
  );

  it.each([0, 33, 36, 40, 48])(
    'rejects truncated collection data of length %i',
    (length) => {
      const data = collection().slice(0, length);

      expect(sameCnftCoreCollectionData(base64(data), base64(data))).toBe(
        false,
      );
    },
  );

  it('rejects an unsupported original account key', () => {
    const data = collection();
    data[0] = 1;

    expect(sameCnftCoreCollectionData(base64(data), base64(data))).toBe(false);
  });

  it.each([33, 37])(
    'rejects an out-of-bounds string length at %i',
    (offset) => {
      const data = collection();
      data.set([255, 255, 255, 255], offset);

      expect(sameCnftCoreCollectionData(base64(data), base64(data))).toBe(
        false,
      );
    },
  );

  it('rejects a resized simulated collection', () => {
    const before = collection();
    const after = new Uint8Array([...before, 0]);

    expect(sameCnftCoreCollectionData(base64(before), base64(after))).toBe(
      false,
    );
  });
});
