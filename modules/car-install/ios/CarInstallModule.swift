// SPDX-License-Identifier: MPL-2.0
import ExpoModulesCore
import Foundation

struct ConnectSettings: Record {
  @Field var host: String = ""
  @Field var port: Int = 0
  @Field var user: String = ""
  @Field var password: String = ""
  @Field var gateway: String? = nil
  @Field var networkOrder: [String]? = nil
  @Field var ethernetInterfacePrefixes: [String]? = nil
}

private final class EventBridge: Listener, @unchecked Sendable {
  private let handler: (InstallerEvent) -> Void
  init(_ handler: @escaping (InstallerEvent) -> Void) { self.handler = handler }
  func onEvent(event: InstallerEvent) { handler(event) }
}

/**
 * Installs NBT Manager from an iPhone over a Wi-Fi ENET adapter or USB Ethernet cable
 * through the Rust installer core (`nbt_installerFFI.xcframework` + UniFFI Swift binding).
 */
public class CarInstallModule: Module {
  private let lock = NSLock()
  private var session: Session?
  private lazy var actions = InstallActions(current: { [weak self] in self?.current() }, ownFile: { [weak self] uri in
    guard let self else { throw InstallError(code: "invalid") }
    return try self.ownFile(uri)
  })
  private let cores = CorePackages()
  private let networks = InstallNetworks()

  private func current() -> Session? {
    lock.lock()
    defer { lock.unlock() }
    return session
  }

  private static func fail(_ error: InstallError) -> Exception {
    Exception(name: "ERR_INSTALL", description: error.code, code: "ERR_INSTALL")
  }

  private static func reject(_ promise: Promise, _ error: Error) {
    promise.reject(fail(error as? InstallError ?? InstallError(code: "invalid")))
  }

  private func ownFile(_ uri: String) throws -> String {
    let url = try ownFileUrl(uri)
    return url.path
  }

  private func ownFileUrl(_ uri: String) throws -> URL {
    guard uri.hasPrefix("file://"),
          let url = URL(string: uri),
          url.isFileURL,
          let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
      throw InstallError(code: "invalid")
    }
    let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
    let root = docs.standardizedFileURL.resolvingSymlinksInPath().path + "/"
    guard resolved.path.hasPrefix(root) else { throw InstallError(code: "invalid") }
    return resolved
  }

  public func definition() -> ModuleDefinition {
    Name("CarInstall")
    Events("onEvent")

    Function("actionHostVersion") { Int(actionHostVersion()) }
    Function("nonce") { stagingNonce() }
    Function("testApp") { () -> [String: Any]? in
      guard let info = testAppInfo() else { return nil }
      return [
        "compatibility": info.compatibility,
        "size": Double(info.size),
        "keySize": Double(info.keySize),
        "sha256": info.sha256,
      ]
    }
    Function("parseCoding") { (output: String, fields: [String]) -> [[String: String]] in
      do {
        return try parseCoding(output: output, fields: fields).map {
          ["function": $0.function, "target": $0.target, "value": $0.value]
        }
      } catch {
        throw Self.fail(InstallError(code: "coding"))
      }
    }
    Function("codingScript") { (values: [[String: String]], save: Bool) -> String in
      do {
        let converted = values.map {
          CodingValue(function: $0["function"] ?? "", target: $0["target"] ?? "", value: $0["value"] ?? "")
        }
        return try codingScript(values: converted, save: save)
      } catch {
        throw Self.fail(InstallError(code: "coding"))
      }
    }
    AsyncFunction("prepareRelease") { (uri: String?, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do { promise.resolve(try self.actions.prepare(uri)) } catch { Self.reject(promise, error) }
      }
    }
    Function("releasePrepared") { (handle: Int) in self.actions.clear(handle) }
    AsyncFunction("execute") { (command: String, stdin: String, source: String, limit: Int, seconds: Int, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          promise.resolve(try self.actions.execute(command: command, stdin: stdin, source: source, limit: limit, seconds: seconds))
        } catch {
          Self.reject(promise, error)
        }
      }
    }
    AsyncFunction("corePackage") { (uri: String?, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let file = try uri.map { try self.ownFileUrl($0) }
          promise.resolve(try self.cores.inspect(file))
        } catch {
          Self.reject(promise, error)
        }
      }
    }
    AsyncFunction("acceptCore") { (uri: String, expected: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          try self.cores.accept(try self.ownFileUrl(uri), expected: expected)
          promise.resolve(nil)
        } catch {
          Self.reject(promise, error)
        }
      }
    }
    AsyncFunction("saveLog") { (kind: String, text: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        guard ["debug", "system", "collection"].contains(kind), text.utf8.count <= 24 * 1024 * 1024 else {
          Self.reject(promise, InstallError(code: "invalid"))
          return
        }
        promise.resolve(self.saveLog(kind: kind, prefix: kind, ext: kind == "collection" ? "txt" : "log", data: Data(text.utf8)))
      }
    }

    Function("bundled") { () -> [String: Any] in
      let release = bundledRelease()
      return [
        "available": release.available,
        "version": release.version,
        "sequence": Double(release.sequence),
        "message": release.message,
        "testApp": release.testApp,
        "controllerExample": controllerConfigExample(),
        "files": takesReleaseFiles(),
        "formats": releaseFormats(),
        "installerVersion": coreVersion(),
        "platform": release.platform,
      ]
    }

    Function("release") { (uri: String) -> [String: Any] in
      do {
        let path = try self.ownFile(uri)
        let release = releaseFile(path: path)
        return [
          "available": release.available,
          "version": release.version,
          "sequence": Double(release.sequence),
          "platform": release.platform,
        ]
      } catch let error as InstallError {
        throw Self.fail(error)
      } catch {
        throw Self.fail(InstallError(code: "invalid"))
      }
    }

    Function("defaults") { () -> [String: Any] in
      let c = defaultConnection()
      return ["host": c.host, "port": Int(c.port), "user": c.user, "password": c.password]
    }

    AsyncFunction("connect") { (s: ConnectSettings, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          guard self.current() == nil else { throw InstallError(code: "busy") }
          guard (1...65535).contains(s.port) else { throw InstallError(code: "invalid") }
          let held = try self.networks.acquire(networkOrder: s.networkOrder) { detail in
            self.sendEvent("onEvent", ["type": "detail", "text": detail])
          }
          let connection = Connection(host: s.host, port: UInt16(s.port), user: s.user, password: s.password, gateway: s.gateway)
          let chosen = Networks(
            car: held.carIndex,
            carAddresses: held.addresses.map { Address(ip: $0.0, prefix: $0.1) },
            internet: nil
          )
          let listener = EventBridge { [weak self] event in self?.handleEvent(event) }
          self.lock.lock()
          defer { self.lock.unlock() }
          guard self.session == nil else { throw InstallError(code: "busy") }
          self.session = try Session.connect(connection: connection, networks: chosen, listener: listener)
          promise.resolve([
            "addresses": held.addresses.map { "\($0.0)/\($0.1)" },
            "mobileData": held.mobileData,
            "cable": held.cable,
          ])
        } catch {
          Self.reject(promise, error)
        }
      }
    }

    Function("confirmActivation") { (approve: Bool) in _ = self.current()?.confirmActivation(approve: approve) }
    Function("disconnect") { _ = self.current()?.disconnect() }
    OnDestroy { _ = self.current()?.disconnect() }
  }

  private func handleEvent(_ event: InstallerEvent) {
    sendEvent("onEvent", describe(event))
    if case .finished = event {
      lock.lock()
      session = nil
      lock.unlock()
    }
  }

  private func describe(_ event: InstallerEvent) -> [String: Any] {
    switch event {
    case .message(let text), .note(let text):
      return ["type": "message", "text": text]
    case .detail(let text):
      return ["type": "detail", "text": text]
    case .confirmActivation(let host, let hint):
      let hintValue: Any = hint ?? NSNull()
      return ["type": "confirmActivation", "host": host, "hint": hintValue]
    case .phase(let index, let count, let label, let bytes):
      return ["type": "phase", "index": Int(index), "count": Int(count), "label": label, "bytes": Double(bytes)]
    case .connected:
      return ["type": "connected"]
    case .target(let ok, let platform):
      let platformValue: Any = platform ?? NSNull()
      return ["type": "target", "ok": ok, "platform": platformValue]
    case .progress(let sent, let total):
      return ["type": "progress", "sent": Double(sent), "total": Double(total)]
    case .installFinished(let ok):
      return ["type": "installFinished", "ok": ok]
    case .updateFinished(let ok):
      return ["type": "updateFinished", "ok": ok]
    case .restartNeeded:
      return ["type": "restartNeeded"]
    case .coding(let known, let coded, let codable, let restorable):
      return ["type": "coding", "known": known, "coded": coded, "codable": codable, "restorable": restorable]
    case .toolFinished(let ok, let message):
      return ["type": "toolFinished", "ok": ok, "text": message]
    case .logFetched(let system, let data):
      return system
        ? saveLog(kind: "system", prefix: "slog", ext: "log", data: data)
        : saveLog(kind: "debug", prefix: "debug", ext: "log", data: data)
    case .collected(let data):
      return saveLog(kind: "collection", prefix: "collect", ext: "txt", data: data)
    case .finished(let message):
      return ["type": "finished", "text": message]
    }
  }

  private func saveLog(kind: String, prefix: String, ext: String, data: Data) -> [String: Any] {
    guard let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
      return ["type": "log", "kind": kind, "uri": NSNull(), "size": Double(data.count)]
    }
    let folder = cache.appendingPathComponent("installer-logs", isDirectory: true)
    let file = folder.appendingPathComponent("\(prefix)-\(Int(Date().timeIntervalSince1970)).\(ext)")
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try data.write(to: file)
      return ["type": "log", "kind": kind, "uri": file.absoluteString, "size": Double(data.count)]
    } catch {
      return ["type": "log", "kind": kind, "uri": NSNull(), "size": Double(data.count)]
    }
  }
}
