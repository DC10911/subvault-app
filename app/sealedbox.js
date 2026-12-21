/*
 * libsodium crypto_box_seal, built on TweetNaCl + BLAKE2b — what GitHub requires for
 * writing Actions secrets via the REST API ("encrypt using LibSodium sealed box").
 *   ciphertext = ephemeral_pk(32) || crypto_box(msg, nonce, recipient_pk, ephemeral_sk)
 *   nonce      = BLAKE2b-192(ephemeral_pk || recipient_pk)
 * Verified against libsodium-wrappers in tests/sealedbox.test.js.
 */
(function (root) {
  "use strict";
  function seal(message, recipientPk) {
    const nacl = root.nacl, b2 = root.blake2b;
    const eph = nacl.box.keyPair();
    const nonceIn = new Uint8Array(64);
    nonceIn.set(eph.publicKey, 0);
    nonceIn.set(recipientPk, 32);
    const nonce = b2.blake2b(nonceIn, undefined, 24);
    const boxed = nacl.box(message, nonce, recipientPk, eph.secretKey);
    const out = new Uint8Array(32 + boxed.length);
    out.set(eph.publicKey, 0);
    out.set(boxed, 32);
    eph.secretKey.fill(0);
    return out;
  }
  root.SealedBox = { seal };
})(typeof window !== "undefined" ? window : globalThis);
