// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import net.cornera.nbtmgr.install.core.Address
import net.cornera.nbtmgr.install.core.Connection
import net.cornera.nbtmgr.install.core.InstallerEvent
import net.cornera.nbtmgr.install.core.InstallerException
import net.cornera.nbtmgr.install.core.Listener
import net.cornera.nbtmgr.install.core.Networks
import net.cornera.nbtmgr.install.core.Session
import net.cornera.nbtmgr.install.core.bundledRelease
import net.cornera.nbtmgr.install.core.controllerConfigExample
import net.cornera.nbtmgr.install.core.coreVersion
import net.cornera.nbtmgr.install.core.defaultConnection
import net.cornera.nbtmgr.install.core.releaseFile
import net.cornera.nbtmgr.install.core.releaseFormats
import net.cornera.nbtmgr.install.core.takesReleaseFiles
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.cornera.nbtmgr.install.core.actionHostVersion
import net.cornera.nbtmgr.install.core.stagingNonce
import net.cornera.nbtmgr.install.core.parseCoding
import net.cornera.nbtmgr.install.core.codingScript
import net.cornera.nbtmgr.install.core.CodingValue
import net.cornera.nbtmgr.install.core.testAppInfo

class ConnectSettings : Record {
  @Field val host: String = ""
  @Field val port: Int = 0
  @Field val user: String = ""
  @Field val password: String = ""
  @Field val gateway: String? = null
  @Field val networkOrder: List<String>? = null
  @Field val ethernetInterfacePrefixes: List<String>? = null
}

/**
 * Installs NBT Manager from the phone, over a Wi-Fi ENET adapter: the Rust
 * installer core (NBTFoundry/installer: mobile/) through its
 * UniFFI binding. One session at a time; its events reach JavaScript as
 * "onEvent". Errors are fixed codes.
 */
class CarInstallModule : Module() {
  private val lock = Any()
  private var session: Session? = null
  private val actions by lazy { InstallActions(::current, ::ownFile) }
  private val cores by lazy { CorePackages(context()) }
  private val networks by lazy { InstallNetworks(context()) }

  private fun context() =
    appContext.reactContext ?: throw CodedException("ERR_INSTALL", "no-context", null)

  private fun fail(code: String) = CodedException("ERR_INSTALL", code, null)

  private fun current(): Session? = synchronized(lock) { session }

  /** A file of the app's own storage, as a path for the installer core; nothing else is read. */
  private fun ownFile(uri: String): String {
    val path = android.net.Uri.parse(uri).takeIf { it.scheme == "file" }?.path ?: throw fail("invalid")
    val file = File(path).canonicalFile
    if (!file.path.startsWith(context().filesDir.canonicalPath + File.separator)) throw fail("invalid")
    return file.path
  }

  override fun definition() = ModuleDefinition {
    Name("CarInstall")
    Events("onEvent")

    Function("actionHostVersion") { actionHostVersion().toInt() }
    Function("nonce") { stagingNonce() }
    Function("testApp") {
      testAppInfo()?.let { mapOf("compatibility" to it.compatibility, "size" to it.size.toDouble(),
        "keySize" to it.keySize.toDouble(), "sha256" to it.sha256) }
    }
    Function("parseCoding") { output: String, fields: List<String> ->
      try { parseCoding(output, fields).map { mapOf("function" to it.function, "target" to it.target, "value" to it.value) } }
      catch (_: InstallerException) { throw fail("coding") }
    }
    Function("codingScript") { values: List<Map<String, String>>, save: Boolean ->
      try { codingScript(values.map { CodingValue(it["function"] ?: "", it["target"] ?: "", it["value"] ?: "") }, save) }
      catch (_: InstallerException) { throw fail("coding") }
    }
    AsyncFunction("prepareRelease") Coroutine { uri: String? -> withContext(Dispatchers.IO) { actions.prepare(uri) } }
    Function("releasePrepared") { handle: Int -> actions.clear(handle) }
    AsyncFunction("execute") Coroutine { command: String, stdin: String, source: String, limit: Int, seconds: Int ->
      withContext(Dispatchers.IO) { actions.execute(command, stdin, source, limit, seconds) }
    }
    AsyncFunction("corePackage") Coroutine { uri: String? ->
      withContext(Dispatchers.IO) { cores.inspect(uri?.let { File(ownFile(it)) }) }
    }
    AsyncFunction("acceptCore") Coroutine { uri: String, expected: String ->
      withContext(Dispatchers.IO) { cores.accept(File(ownFile(uri)), expected) }
    }
    AsyncFunction("saveLog") Coroutine { kind: String, text: String ->
      withContext(Dispatchers.IO) {
        if (kind !in setOf("debug", "system", "collection") || text.length > 24*1024*1024) throw fail("invalid")
        saveLog(kind, kind, if (kind == "collection") "txt" else "log", text.toByteArray(Charsets.UTF_8))
      }
    }

    Function("bundled") {
      val release = bundledRelease()
      mapOf(
        "available" to release.available,
        "version" to release.version,
        "sequence" to release.sequence.toDouble(),
        "message" to release.message,
        "testApp" to release.testApp,
        "controllerExample" to controllerConfigExample(),
        "files" to takesReleaseFiles(),
        "formats" to releaseFormats(),
        "installerVersion" to coreVersion(),
        "platform" to release.platform,
      )
    }

    Function("release") { uri: String ->
      val release = releaseFile(ownFile(uri))
      mapOf(
        "available" to release.available,
        "version" to release.version,
        "sequence" to release.sequence.toDouble(),
        "platform" to release.platform,
      )
    }

    Function("defaults") {
      val c = defaultConnection()
      mapOf("host" to c.host, "port" to c.port.toInt(), "user" to c.user, "password" to c.password)
    }

    AsyncFunction("connect") Coroutine { s: ConnectSettings ->
      if (current() != null) throw fail("busy")
      if (s.port !in 1..65535) throw fail("invalid")
      val held = try {
        networks.acquire(InstallNetworkPolicy(s.networkOrder, s.ethernetInterfacePrefixes)) { detail ->
          sendEvent("onEvent", mapOf("type" to "detail", "text" to detail))
        }
      } catch (e: InstallException) {
        throw fail(e.code)
      }
      val connection = Connection(s.host, s.port.toUShort(), s.user, s.password, s.gateway)
      val chosen = Networks(
        held.car?.networkHandle?.toULong(),
        held.addresses.map { (ip, prefix) -> Address(ip, prefix.toUByte()) },
        held.internet?.networkHandle?.toULong(),
      )
      synchronized(lock) {
        session = try {
          Session.connect(connection, chosen, listener)
        } catch (e: InstallerException) {
          networks.release()
          throw fail("invalid")
        }
      }
      mapOf(
        "addresses" to held.addresses.map { (ip, prefix) -> "$ip/$prefix" },
        "mobileData" to (held.internet != null),
        "cable" to held.cable,
      )
    }

    Function("confirmActivation") { approve: Boolean -> current()?.confirmActivation(approve) }
    Function("disconnect") { current()?.disconnect() }

    OnDestroy {
      current()?.disconnect()
      networks.release()
    }
  }

  private val listener = object : Listener {
    override fun onEvent(event: InstallerEvent) {
      sendEvent("onEvent", describe(event))
      if (event is InstallerEvent.Finished) {
        val ended = synchronized(lock) { session.also { session = null } }
        ended?.close()
        networks.release()
      }
    }
  }

  private fun describe(event: InstallerEvent): Map<String, Any?> = when (event) {
    is InstallerEvent.Message -> mapOf("type" to "message", "text" to event.text)
    is InstallerEvent.Note -> mapOf("type" to "message", "text" to event.text)
    is InstallerEvent.Detail -> mapOf("type" to "detail", "text" to event.text)
    is InstallerEvent.ConfirmActivation ->
      mapOf("type" to "confirmActivation", "host" to event.host, "hint" to event.hint)
    is InstallerEvent.Phase -> mapOf(
      "type" to "phase", "index" to event.index.toInt(), "count" to event.count.toInt(),
      "label" to event.label, "bytes" to event.bytes.toDouble(),
    )
    is InstallerEvent.Connected -> mapOf("type" to "connected")
    is InstallerEvent.Target -> mapOf("type" to "target", "ok" to event.ok, "platform" to event.platform)
    is InstallerEvent.Progress ->
      mapOf("type" to "progress", "sent" to event.sent.toDouble(), "total" to event.total.toDouble())
    is InstallerEvent.InstallFinished -> mapOf("type" to "installFinished", "ok" to event.ok)
    is InstallerEvent.UpdateFinished -> mapOf("type" to "updateFinished", "ok" to event.ok)
    is InstallerEvent.RestartNeeded -> mapOf("type" to "restartNeeded")
    is InstallerEvent.Coding -> mapOf(
      "type" to "coding", "known" to event.known, "coded" to event.coded,
      "codable" to event.codable, "restorable" to event.restorable,
    )
    is InstallerEvent.ToolFinished -> mapOf("type" to "toolFinished", "ok" to event.ok, "text" to event.message)
    is InstallerEvent.LogFetched ->
      if (event.system) saveLog("system", "slog", "log", event.data) else saveLog("debug", "debug", "log", event.data)
    is InstallerEvent.Collected -> saveLog("collection", "collect", "txt", event.data)
    is InstallerEvent.Finished -> mapOf("type" to "finished", "text" to event.message)
  }

  /** A log or collection from the head unit, saved in the cache for sharing; JavaScript gets its location. */
  private fun saveLog(kind: String, prefix: String, extension: String, data: ByteArray): Map<String, Any?> {
    val folder = File(context().cacheDir, "installer-logs")
    val file = File(folder, "$prefix-${System.currentTimeMillis() / 1000}.$extension")
    return try {
      folder.mkdirs()
      file.writeBytes(data)
      mapOf("type" to "log", "kind" to kind, "uri" to android.net.Uri.fromFile(file).toString(), "size" to data.size.toDouble())
    } catch (e: java.io.IOException) {
      mapOf("type" to "log", "kind" to kind, "uri" to null, "size" to data.size.toDouble())
    }
  }
}
