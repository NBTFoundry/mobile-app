// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.security.interfaces.RSAPublicKey
import java.util.Base64

/** A verified snapshot of code; no caller-supplied key or unchecked source reaches evaluation. */
data class CoreEnvelope(val bytes: ByteArray, val source: String, val version: String, val sequence: Long, val host: Int) {
  companion object {
    const val MAX = 2 * 1024 * 1024
    fun read(bytes: ByteArray, pem: String, floor: Long, hostVersion: Int): CoreEnvelope {
      require(bytes.size in 401..MAX)
      require(bytes.copyOfRange(0, 8).contentEquals("NBTCORE1".toByteArray(Charsets.US_ASCII)))
      val lengths = ByteBuffer.wrap(bytes, 8, 8)
      val manifestSize = lengths.int
      val signatureSize = lengths.int
      require(manifestSize in 1..4096 && signatureSize == 384)
      val end = 16 + manifestSize
      val payload = end + signatureSize
      require(payload < bytes.size)
      val der = Base64.getDecoder().decode(pem.replace("-----BEGIN PUBLIC KEY-----", "")
        .replace("-----END PUBLIC KEY-----", "").replace(Regex("\\s"), ""))
      val key = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(der)) as RSAPublicKey
      require(key.modulus.bitLength() == 3072)
      val verify = Signature.getInstance("SHA256withRSA")
      verify.initVerify(key)
      verify.update(bytes, 0, end)
      require(verify.verify(bytes.copyOfRange(end, payload)))
      val manifest = bytes.copyOfRange(16, end).toString(Charsets.US_ASCII)
      require(manifest.all { it == '\n' || it.code in 32..126 } && manifest.endsWith("\n"))
      val lines = manifest.dropLast(1).split('\n')
      val names = listOf("version", "sequence", "platform", "host", "size", "sha256")
      require(lines.size == names.size)
      val fields = names.mapIndexed { i, name -> require(lines[i].startsWith("$name=")); lines[i].substring(name.length + 1) }
      require(Regex("(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})").matches(fields[0]))
      require(Regex("[1-9][0-9]{0,8}").matches(fields[1]))
      val sequence = fields[1].toLong()
      val versionParts = fields[0].split('.').map { it.toLong() }
      require(sequence == versionParts[0]*1000000 + versionParts[1]*1000 + versionParts[2] && sequence >= floor)
      require(fields[2] == "phone-js" && fields[3] == hostVersion.toString())
      require(fields[4] == (bytes.size - payload).toString())
      val digest = MessageDigest.getInstance("SHA-256").digest(bytes.copyOfRange(payload, bytes.size))
        .joinToString("") { "%02x".format(it) }
      require(fields[5] == digest)
      val source = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes, payload, bytes.size - payload)).toString()
      require(!source.contains('\u0000'))
      return CoreEnvelope(bytes, source, fields[0], sequence, hostVersion)
    }
  }
}
