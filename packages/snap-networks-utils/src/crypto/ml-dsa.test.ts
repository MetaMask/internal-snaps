import { bytesToHex } from '@metamask/utils';

import { deriveSeed } from './derivation';
import {
  generateMlDsa44KeyPair,
  ML_DSA_44_PUBLIC_KEY_LENGTH,
  ML_DSA_44_SEED_LENGTH,
  ML_DSA_44_SECRET_KEY_LENGTH,
  ML_DSA_44_SIGNATURE_LENGTH,
  signMlDsa44,
  verifyMlDsa44,
} from './ml-dsa';

const ENTROPY = new Uint8Array(64).fill(5);
const MESSAGE = new TextEncoder().encode('test message');

/**
 * Golden public key for {@link ENTROPY} and the current
 * {@link PQ_SEED_DERIVATION_SALT} with @noble/post-quantum 0.8.0. A noble
 * upgrade that changes ML-DSA-44 keygen output, or any change to the
 * derivation labels, fails here loudly.
 */
const GOLDEN_PUBLIC_KEY =
  'e80f1ba2d5cd908a96d4f981606e9cb2566a1c4645dd6c6f7ff0a36acb9c277cba70ef62f69f04ddd574cd2da56800e8510630105ee6f2a8d6a4808359448629e37c5ad33b8304f4f20613b12d2dab761a520659341eda9b67f421cf196ff7ce13f35fd1c72bc2eab676a19fdc6493dab62cdfb759c0e32f181e2975b2b042f374a51aeb9037adf0ae385f2871e2bd154c8a6f332c01352ffac366fdb5bf18d8c0ae35c4c405c4dab7ff77e85a8132440719d877cd0548e59b68db9de6c2919728e8512d2a961f1469e5ea3a67f80d05e476bab37d43c236f9406b82d047fc424a838ad4803627d7ea28b610612f98228e58a6d9ef429cb0b93d289324369bdfa3552e8846fd0c2a43b002abfd20b821bb77fa9c3fd49fcf6bf9c2616dca15b2385b1a87d4da9de007deb42521439132f8cc011d6cefd3ea3bf3f45c0df64848d12137ec8ea2c0640003a7a89af3467417c15fe427fe4b7a44114e0f95d094e453fb78cfa3e3f3e332846a23739a8f8ad99e82c05665b5615ddc21b1e4c3a25abcb04a2b181484bcdc3ae689386490582becd6d463085ad88e2cbe45433cd825fc1e1fc9e58dde4658735370a65495dd6438391e018a178f6613efc174dcbdb707533c68b8e7eb6a0ada3df86f2d7de3ce63f3c740b8c4f2f359ce2fbda45a2164db2c20553e7a39a0308250e71fe43f142883b145e25ae5a3aa0b5c7b00b597376edf2f4c979f7f0645f84453d181e61df74e756638a46eb3cf67557545dfa2a838b66e3227a2a6420b9646c07900155718b71e986caa6ebba19cb3ffbc6a0649171e5caac96533b414613b67f7d48ac865a02ec7e06e5092370b822d38624e2c1af01a718b3d3ceded6c1afbd4310910564ceb603262c8afb12150b1b5496e28fd651e9ba9f8b8ad02edbe19f4637eb10d6206666d5777322dfc4e303a9819562bf018c2f642b852a7a9bb98115062ec855349a9b35c4d02033cd279df1906b7b41b520ceecbbf856d954d4da079d8c80957cca07610d38565428718e2113e2aa6af92d94aab528f8b601d313506061953cdb8ebd4bcd50f51aa70698f55784bc3662d964521e66b7ea86b0355043a64da0627282436053e15a19f5a6c81d4ac0c5e25ddf1c7fcaa5c7705999fa3f170c976ba36346f8a92a42356adcf75ad3c9f012a3ae7fe25a183c13aef4b3be9a11f4a175c2ce149ccf7df2751eceef85837806d80aea46c2475e841460d01cc87ae58c4f64bc8cdbf227e90d5c69927eba913431bc82b597266e8412f5413f3807c1e489632b41a77f48221d6102353d4a0e6b097fa3714a0054133d3163893995ea37e8ae97c8409cc14b32387aba8228fa36dd468e9032dc1b2510b9c9937462b47658d77cbe6ae1715642e292ac63dd16ee71fef57ba20837c8130bbb69f95b95e7156c72ab717944544d08ab1e7d805bcb030c346c478289e08fcf9819cb400b47bfc4662150693c7e1e79469959209629ea86586207e51ec8bcfeccbadb23c666443d63c1178c8cc4e4431a3448cb76a410389897291ccc4c86b62f815f97db9f21d41e19c483b4265c9b9b201a48919e25f678199e17cff6b32c844beb1bd5566f8398ac6c229738618543c7a6e8f159f5cd1a319d2017d679cc50e26ccb44e760371f7f9403379abb96e6cdb4ca2de708c56fd6941a7dc02f81905295d0ef9b8d8d5c4d1bd07743e5c05830c7695e6303cf6783c13488e2f2b6330a9a006d28634a27f9c3ac16f43f46f14ab4aa933d6f89ead549c6298625e6e132c00b10fcd0de18a1370c871ae0924506ddd67f5676f2f6f1dcce2373b6f88eb44a515e57d8492ef98d13c9c2c94b47ef9';

describe('crypto/ml-dsa', () => {
  it('exposes the FIPS 204 parameter-set sizes', () => {
    expect(ML_DSA_44_SEED_LENGTH).toBe(32);
    expect(ML_DSA_44_PUBLIC_KEY_LENGTH).toBe(1312);
    expect(ML_DSA_44_SECRET_KEY_LENGTH).toBe(2560);
    expect(ML_DSA_44_SIGNATURE_LENGTH).toBe(2420);
  });

  it('derives the golden public key', async () => {
    const seed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const { publicKey } = generateMlDsa44KeyPair(seed);
    expect(bytesToHex(publicKey)).toBe(`0x${GOLDEN_PUBLIC_KEY}`);
  });

  it('generates key pairs of the documented sizes', async () => {
    const seed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const { publicKey, secretKey } = generateMlDsa44KeyPair(seed);
    expect(publicKey).toHaveLength(ML_DSA_44_PUBLIC_KEY_LENGTH);
    expect(secretKey).toHaveLength(ML_DSA_44_SECRET_KEY_LENGTH);
  });

  it('signs and verifies a message', async () => {
    const seed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const { publicKey, secretKey } = generateMlDsa44KeyPair(seed);
    const signature = signMlDsa44(MESSAGE, secretKey);
    expect(signature).toHaveLength(ML_DSA_44_SIGNATURE_LENGTH);
    expect(verifyMlDsa44(signature, MESSAGE, publicKey)).toBe(true);
    expect(
      verifyMlDsa44(signature, new TextEncoder().encode('other'), publicKey),
    ).toBe(false);
  });

  it('produces deterministic signatures', async () => {
    const seed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const { secretKey } = generateMlDsa44KeyPair(seed);
    expect(signMlDsa44(MESSAGE, secretKey)).toStrictEqual(
      signMlDsa44(MESSAGE, secretKey),
    );
  });

  it('rejects wrong-length inputs', async () => {
    expect(() => generateMlDsa44KeyPair(new Uint8Array(31))).toThrow(
      'Invalid seed length',
    );
    const seed = await deriveSeed(ENTROPY, 'ml-dsa-44');
    const { publicKey, secretKey } = generateMlDsa44KeyPair(seed);
    expect(() => signMlDsa44(MESSAGE, secretKey.slice(0, 2559))).toThrow(
      'Invalid secret key length',
    );
    const signature = signMlDsa44(MESSAGE, secretKey);
    expect(() =>
      verifyMlDsa44(signature.slice(0, 2419), MESSAGE, publicKey),
    ).toThrow('Invalid signature length');
    expect(() => verifyMlDsa44(signature, MESSAGE, publicKey.slice(0, 1311)))
      .toThrow('Invalid public key length');
  });
});
