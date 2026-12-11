import { bytesToHex } from "@metamask/utils";

import {
  deriveMlDsa44Keys,
  derivePqSeed,
  deriveSlhDsaSha2_128sKeys,
  ML_DSA_44_SEED_LENGTH,
  signMlDsa44,
  signSlhDsaSha2_128s,
  SLH_DSA_SHA2_128S_SEED_LENGTH,
  verifyMlDsa44,
  verifySlhDsaSha2_128s,
} from "./pq";

const ENTROPY = new Uint8Array(64).fill(5);
const MESSAGE = new TextEncoder().encode("WPN-2717 spike message");

/**
 * Golden public key for {@link ENTROPY} with @noble/post-quantum 0.8.0,
 * derived via HKDF-SHA256. The vector was generated with @noble/hashes HKDF;
 * since the derivation now runs through @metamask/cryptography (WebCrypto),
 * this also proves the two HKDF implementations agree byte for byte. A noble
 * upgrade that changes keygen output fails here loudly.
 */
const ML_DSA_44_GOLDEN_PUBLIC_KEY =
  "0eabe16ff229b39aa501e4a4155dc3910a4cefe9d12f719092e7d0d86205fa58b5bc0fcdbfde53e4f2eaadf3d00d5606c252000a5355154999f8609574eed96180647692009d2fbacadcecc71ad43f198aa1751b6c7c2f3f6adeb0116b174421f9d795cdcdf09dfe766017c40929ef9914828fe9ca93418c9dabc12a8840924dbe7d5f92b60f888baa36c0ac7e479bda735eaade085e72229e99d0e986e544cc554631b7f1b3e5287ec445fd7207c23f38b8cf2c144ee92e56c4a04412f3d87f1c9ccc156c7bd623a2b063305fdd6eacb3991616f62cc62216e72b1778bcd4ed14f31df10f5c347792602081d280f4ec87cde4970c8453e86a70bb8cf635af1015a672ee4be5bf1d5ecbb3adb285f6a044fa8cbbe33060ccb18928140e1031be9340577683932bb0d8bacda613345bd4aadb88d0bce970332d23e77877933cd89ecb1f3f7cb071796ba30b4252b3aeda7b7d610cde57dd269632bf0e8b1c246758ca55acac2ecea7f314dd9b8f3455ff3cd198ca8e1f0d17e70e10948f0809f7abc8a9d6bb7678cf49a6cecccd4e11bd5d3221cdc311aa11dc08da027ea6cf5e80bfb57724ad34e0157a6f5e0b5fed30a22f67ed7748d7dd2707ceb4dd8eb5d272a2349facd4dcaf10356ec2d18e61d62916d2a7497c13ae4db65cd182b11b509ff61589e7704c7dea5003697863abd41353bce2c4a3702347932d0a69650ef052b4892b55253dce53f00881105b161d3e33edb44b720a4a691fe03b302a2c8d8689532479ee60feabf3b1dea2d6e3b1c41b5a1d25edc2d30e12b29842c263d5b220a5a97b58493a15c3900722a92e1ddbeb7264051489636e43d9a09027d301d1bd543ba53e1433dfd0d4562391356deca0d3ea4e850e18b9c57c2221a1ea130f16f79d33b7786919a08576e2814005374d2db5b0c3d426ac67e8b9d98455ef7906962fe76aa8862f46fde7bf359e4bedc4ca1e0e0ab5b3a191836fa26e3ba55128b89759a88e0f9e368e0f7d13803a809eb1e6d3ccd42938ba156712199a63c33c96bf894ed88aa8335643160a782a15b47a6f4c72ed9b69bb37f69e2bd7d5c81f4cd92dfa106f887771417d838cc15ab0a7201bd3055b65fcf5ac22d1261e2c155d77209094fd5e7dfc0e50d5e32938711229b3c2e501f2f0d7c38acda8347c37d13553d92fe09d715a2cb1f9ff7d5905a451cfea7797eba1c7ab84c29108eb54035d8f555b543b077486158326ff87d7a623177fc4f399a211d56507e517454b6ddcf87cc3f442c650aa52890884ae7933bc28492b2793a97fae1f7fb95cece083d45cd08fd33d806e17977c483a15d5c9a2a688ae4b64a889d56889a3cdd2234faa9a471cc3b44ee44c7e438662929b83424e98ddf350a496718fd923d064eed55bd718967579408e8da63d6b1fd96f72c18c93d7c8e8f6a4eee5d8d58f80698965e8eaf9b2a669f9ad5d3e4cadafe4fdd5c016e3c1b94dfe966d760907935903154329d89016a9ef15c0c8bb236485ac60a2a38056138b482833c9c87397df7e5a11c6aadcf22a6d3de2f7741d44657937606dba53536991069d44f8be282bb8858048dc10a71c676e4f4521cb25775d1fe992bd12dc661917dac7652dc70f3da890338efd62761b806c54b7442348facd14b222d34bc09accd06ff5955741a8e9ffb7aa0be23a2a52d2784781c26689eb51ada591150316f4c15b3012824a8e45140b1e734f52089e90405844d18cb6272355dc30027a173a96f6186c9aa93b352fc7c8710368195014741fd67997fe299a3c8632b7fab0d55acd864b3f77fd6161a9a97c5b6a3185b647f3746944a182baf55f62f3d66edacb72b985";

describe("pq", () => {
  describe("derivePqSeed", () => {
    it("derives deterministically and reproducibly", async () => {
      const first = await derivePqSeed(ENTROPY, "ml-dsa-44", 32);
      const second = await derivePqSeed(ENTROPY, "ml-dsa-44", 32);
      expect(bytesToHex(first)).toBe(bytesToHex(second));
    });

    it("separates schemes via the info tag", async () => {
      const mlDsaSeed = await derivePqSeed(ENTROPY, "ml-dsa-44", 32);
      const slhDsaSeed = await derivePqSeed(ENTROPY, "slh-dsa-sha2-128s", 48);
      expect(mlDsaSeed).not.toStrictEqual(slhDsaSeed);
    });

    it("produces the requested seed length", async () => {
      expect(await derivePqSeed(ENTROPY, "ml-dsa-44", 32)).toHaveLength(32);
      expect(await derivePqSeed(ENTROPY, "slh-dsa-sha2-128s", 48)).toHaveLength(
        48,
      );
    });
  });

  describe("ML-DSA-44", () => {
    it("uses a 32-byte seed", async () => {
      expect(ML_DSA_44_SEED_LENGTH).toBe(32);
      expect(
        await derivePqSeed(ENTROPY, "ml-dsa-44", ML_DSA_44_SEED_LENGTH),
      ).toHaveLength(32);
    });

    it("derives the golden public key", async () => {
      const { publicKey } = await deriveMlDsa44Keys(ENTROPY);
      expect(bytesToHex(publicKey)).toBe(`0x${ML_DSA_44_GOLDEN_PUBLIC_KEY}`);
    });

    it("signs and verifies a message", async () => {
      const { publicKey, secretKey } = await deriveMlDsa44Keys(ENTROPY);
      const signature = signMlDsa44(MESSAGE, secretKey);
      expect(verifyMlDsa44(signature, MESSAGE, publicKey)).toBe(true);
      expect(
        verifyMlDsa44(
          signature,
          new TextEncoder().encode("other message"),
          publicKey,
        ),
      ).toBe(false);
    });

    it("produces deterministic signatures", async () => {
      const { secretKey } = await deriveMlDsa44Keys(ENTROPY);
      expect(signMlDsa44(MESSAGE, secretKey)).toStrictEqual(
        signMlDsa44(MESSAGE, secretKey),
      );
    });
  });

  describe("SLH-DSA-SHA2-128s", () => {
    it("uses a 48-byte (3n) seed", async () => {
      expect(SLH_DSA_SHA2_128S_SEED_LENGTH).toBe(48);
      expect(
        await derivePqSeed(
          ENTROPY,
          "slh-dsa-sha2-128s",
          SLH_DSA_SHA2_128S_SEED_LENGTH,
        ),
      ).toHaveLength(48);
    });

    it("signs and verifies a message", async () => {
      const { publicKey, secretKey } = await deriveSlhDsaSha2_128sKeys(ENTROPY);
      const signature = signSlhDsaSha2_128s(MESSAGE, secretKey);
      expect(verifySlhDsaSha2_128s(signature, MESSAGE, publicKey)).toBe(true);
      expect(
        verifySlhDsaSha2_128s(
          signature,
          new TextEncoder().encode("other message"),
          publicKey,
        ),
      ).toBe(false);
    });

    it("derives keys reproducibly", async () => {
      expect(
        (await deriveSlhDsaSha2_128sKeys(ENTROPY)).publicKey,
      ).toStrictEqual((await deriveSlhDsaSha2_128sKeys(ENTROPY)).publicKey);
    });
  });
});
