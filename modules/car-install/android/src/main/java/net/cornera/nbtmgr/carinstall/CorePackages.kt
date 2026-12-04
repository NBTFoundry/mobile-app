// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import android.content.Context
import android.util.AtomicFile
import expo.modules.kotlin.exception.CodedException
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest

/** Atomically persists verified code and its rollback floor in the same file. */
class CorePackages(private val context: Context) {
  private val cache = AtomicFile(File(context.filesDir, "installer-core.nbtc"))
  private val publicKey by lazy { context.resources.openRawResource(R.raw.installer_core_public).bufferedReader().use { it.readText() } }
  private fun bounded(file: File): ByteArray = file.inputStream().use { input ->
    val out = ByteArrayOutputStream()
    val block = ByteArray(16384)
    while (true) {
      val n = input.read(block)
      if (n < 0) break
      require(out.size() + n <= CoreEnvelope.MAX)
      out.write(block, 0, n)
    }
    out.toByteArray()
  }
  private fun saved(): CoreEnvelope? {
    if (!cache.baseFile.exists() && !File(cache.baseFile.path + ".bak").exists()) return null
    // openRead performs AtomicFile's crash recovery before the bounded read.
    cache.openRead().close()
    return CoreEnvelope.read(bounded(cache.baseFile), publicKey, 0, 1)
  }
  private fun cached(): CoreEnvelope? {
    val saved = saved()
    val embedded = try {
      context.assets.open("installer-core.nbtc").use { input ->
        val out = ByteArrayOutputStream()
        val block = ByteArray(16384)
        while (true) { val n = input.read(block); if (n < 0) break; require(out.size() + n <= CoreEnvelope.MAX); out.write(block, 0, n) }
        CoreEnvelope.read(out.toByteArray(), publicKey, 0, 1)
      }
    } catch (_: java.io.FileNotFoundException) { null }
    return listOfNotNull(saved, embedded).maxByOrNull { it.sequence }
  }
  private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
  @Synchronized fun inspect(file: File?): Map<String, Any> = checked {
    val previous = cached()
    val core = if (file == null) previous ?: throw IllegalArgumentException()
      else CoreEnvelope.read(bounded(file), publicKey, previous?.sequence ?: 0, 1)
    mapOf("source" to core.source, "version" to core.version, "sequence" to core.sequence.toDouble(), "host" to core.host, "sha256" to digest(core.bytes))
  }
  @Synchronized fun accept(file: File, expected: String) = checked {
    val previous = cached()
    val next = CoreEnvelope.read(bounded(file), publicKey, previous?.sequence ?: 0, 1)
    require(expected == digest(next.bytes))
    val stream = cache.startWrite()
    try { stream.write(next.bytes); cache.finishWrite(stream) }
    catch (e: Exception) { cache.failWrite(stream); throw e }
  }
  private fun <T> checked(action: () -> T): T {
    try { return action() } catch (_: Exception) { throw CodedException("ERR_INSTALL", "core", null) }
  }
}
