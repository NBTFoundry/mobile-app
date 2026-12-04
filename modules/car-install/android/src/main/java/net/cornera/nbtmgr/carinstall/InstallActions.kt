// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import expo.modules.kotlin.exception.CodedException
import net.cornera.nbtmgr.install.core.*
import java.util.concurrent.locks.ReentrantLock

/** Owns the current verified release while one JS action streams it. */
class InstallActions(private val current: () -> Session?, private val ownFile: (String) -> String) {
  private val lock = ReentrantLock()
  private var prepared: PreparedRelease? = null

  fun prepare(uri: String?): Map<String, Any> = locked {
    clear()
    val next = PreparedRelease.open(uri?.let(ownFile))
    prepared = next
    val info = next.info()
    mapOf("version" to info.version, "sequence" to info.sequence.toDouble(),
      "compatibility" to info.compatibility, "sha256" to info.sha256,
      "size" to info.size.toDouble(), "launcherSize" to info.launcherSize.toDouble(), "keySize" to info.keySize.toDouble())
  }

  fun clear() = locked { prepared?.close(); prepared = null }

  fun execute(command: String, stdin: String, source: String, limit: Int, seconds: Int): Map<String, Any?> = locked {
    if (limit !in 0..16*1024*1024 || seconds !in 1..600 || stdin.length > 65536) throw fail("invalid")
    val session = current() ?: throw fail("closed")
    val result = session.execute(command, stdin.toByteArray(Charsets.UTF_8), source, prepared, limit.toUInt(), seconds.toUInt())
    mapOf("stdout" to result.stdout.toString(Charsets.UTF_8), "stderr" to result.stderr.toString(Charsets.UTF_8),
      "exit" to result.exit?.toDouble(), "signal" to result.signal, "truncated" to result.truncated)
  }

  private fun <T> locked(action: () -> T): T {
    if (!lock.tryLock()) throw fail("busy")
    try { return action() }
    catch (e: InstallerException) {
      val code = when (e) { is InstallerException.Invalid -> e.reason }
      throw fail(code.takeIf { it in setOf("transport-started", "transport", "coding", "release", "closed") } ?: "invalid")
    }
    finally { lock.unlock() }
  }

  private fun fail(code: String) = CodedException("ERR_INSTALL", code, null)
}
