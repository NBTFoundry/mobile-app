// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall
import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.util.Base64

class CoreEnvelopeTest {
  companion object {
    private val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()
    private val pem = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(pair.public.encoded) + "\n-----END PUBLIC KEY-----\n"
    private fun pack(host: Int = 1, version: String = "0.6.1", sequence: String = "6001", extra: String = ""): ByteArray {
      val source = "return {host:1};\n".toByteArray()
      val hash = MessageDigest.getInstance("SHA-256").digest(source).joinToString("") { "%02x".format(it) }
      val manifest = "version=$version\nsequence=$sequence\nplatform=phone-js\nhost=$host\nsize=${source.size}\nsha256=$hash\n$extra".toByteArray()
      val signed = "NBTCORE1".toByteArray() + ByteBuffer.allocate(8).putInt(manifest.size).putInt(384).array() + manifest
      val signer = Signature.getInstance("SHA256withRSA").apply { initSign(pair.private); update(signed) }
      return signed + signer.sign() + source
    }
  }
  private fun refused(bytes: ByteArray, floor: Long = 0, host: Int = 1, key: String = pem) {
    try { CoreEnvelope.read(bytes, key, floor, host); fail("accepted invalid package") }
    catch (_: IllegalArgumentException) { }
  }
  @Test fun verifiesSignedSourceAndCompatibility() {
    val core = CoreEnvelope.read(pack(), pem, 6001, 1)
    assertEquals(6001L, core.sequence)
    assertEquals("return {host:1};\n", core.source)
    refused(pack(), 6002)
    refused(pack(), host = 2)
  }
  @Test fun rejectsTamperingAndLengthOverflow() {
    val bytes = pack()
    for (at in listOf(0, 8, 12, 16, bytes.size - 1)) {
      val bad = bytes.copyOf(); bad[at] = (bad[at].toInt() xor 1).toByte(); refused(bad)
    }
    refused(bytes.copyOf(20))
    refused(ByteArray(CoreEnvelope.MAX + 1))
  }
  @Test fun rejectsWrongKeyDuplicateFieldsAndInvalidSequence() {
    val other = KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()
    val wrong = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(other.public.encoded) + "\n-----END PUBLIC KEY-----"
    refused(pack(), key = wrong)
    refused(pack(extra = "host=1\n"))
    refused(pack(sequence = "6002"))
    refused(pack(sequence = "06001"))
  }
}
