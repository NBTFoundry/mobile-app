// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.devicekey

import java.math.BigInteger
import java.security.MessageDigest

/** The only text a pairing key signs: NBT-REQ-1 and NBT-REQ-USB-1 (PROTOCOL.md, request signatures). */
object RequestText {
  private const val request = "(GET|POST)\\n/v1/[a-z/]{1,24}\\n"
  private val pattern = Regex(
    "^(?:NBT-REQ-1\\n" + request + "[0-9]{1,3}(\\.[0-9]{1,3}){3}:[0-9]{1,5}\\n|" +
      "NBT-REQ-USB-1\\n" + request + "usb:[0-9a-f]{32}:worker\\n)" +
      "[0-9a-f]{64}\\n(0|[1-9][0-9]{0,19})\\n[0-9a-f]{64}\\n$"
  )

  fun valid(text: String): Boolean = text.length <= 512 && pattern.matches(text)
}

/**
 * The only text a reader key signs, on Wi-Fi and by cable: `POST /v1/companion` with HA Bridge's id
 * as its body (PROTOCOL.md, "Reader keys"). It signs while the phone is locked, so nothing else
 * may pass here, whatever JavaScript asks for.
 */
object ReaderText {
  private const val BODY = "ha-bridge\n"
  private val digest = Hex.encode(MessageDigest.getInstance("SHA-256").digest(BODY.toByteArray(Charsets.US_ASCII)))

  fun valid(text: String): Boolean {
    if (!RequestText.valid(text)) return false
    // Domain, method, route, host, nonce, body length, body digest.
    val lines = text.split('\n')
    return lines[1] == "POST" && lines[2] == "/v1/companion" && lines[5] == BODY.length.toString() && lines[6] == digest
  }
}

/** The Keystore entries of a car's alias `car-<16 hex>`; null for any other text. */
object KeyNames {
  private val alias = Regex("car-[0-9a-f]{16}")

  /** The pairing key. */
  fun pairing(car: String): String? = if (alias.matches(car)) "nbtmgr-$car" else null

  /** The reader key: no alias gives it as a pairing key, which signs any request. */
  fun reader(car: String): String? = if (alias.matches(car)) "nbtmgr-reader-$car" else null
}

object Hex {
  private const val DIGITS = "0123456789abcdef"

  fun encode(bytes: ByteArray): String {
    val out = StringBuilder(bytes.size * 2)
    for (b in bytes) {
      val v = b.toInt() and 0xff
      out.append(DIGITS[v shr 4]).append(DIGITS[v and 15])
    }
    return out.toString()
  }

  /** Big-endian unsigned value in exactly `size` bytes. */
  fun fixed(value: BigInteger, size: Int): ByteArray {
    val raw = value.toByteArray()
    val trimmed = if (raw.size > size) raw.copyOfRange(raw.size - size, raw.size) else raw
    require(raw.size <= size || raw.copyOfRange(0, raw.size - size).all { it.toInt() == 0 })
    return ByteArray(size - trimmed.size) + trimmed
  }
}
