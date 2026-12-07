// SPDX-License-Identifier: MPL-2.0
import Foundation

/**
 * Atomically persists verified installer action code and its rollback floor in the same file,
 * in Application Support (private to the app, like Android's filesDir), excluded from backup.
 * As CorePackages.kt: a saved or embedded copy that fails verification is refused ("core"),
 * never skipped, so the floor cannot silently drop back.
 */
final class CorePackages {
  private let lock = NSLock()
  private let directory: URL?
  private let legacy: URL?
  private let bundles: [Bundle]

  /** `directory` holds the accepted copy; `legacy` is where builds before this kept it (Documents). */
  init(directory: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
       legacy: URL? = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
       bundles: [Bundle]? = nil) {
    self.directory = directory
    self.legacy = legacy
    if let bundles {
      self.bundles = bundles
    } else {
      let module = Bundle(for: CorePackages.self)
      let resources = module.url(forResource: "CarInstallResources", withExtension: "bundle").flatMap(Bundle.init(url:))
      self.bundles = [resources, module, Bundle.main].compactMap { $0 }
    }
  }

  private var cacheUrl: URL? { directory?.appendingPathComponent("installer-core.nbtc") }

  private func publicKeyPem() throws -> String {
    for bundle in bundles {
      if let url = bundle.url(forResource: "installer_core_public", withExtension: "pem"),
         let text = try? String(contentsOf: url, encoding: .utf8), !text.isEmpty {
        return text
      }
    }
    throw InstallError(code: "core")
  }

  private func bounded(_ url: URL) throws -> Data {
    let input = try FileHandle(forReadingFrom: url)
    defer { try? input.close() }
    var out = Data()
    while true {
      let chunk = try input.read(upToCount: 16 * 1024) ?? Data()
      if chunk.isEmpty { break }
      guard out.count + chunk.count <= CoreEnvelope.maxBytes else { throw InstallError(code: "core") }
      out.append(chunk)
    }
    return out
  }

  /** The copy accepted by builds that kept it in Documents moves here once, unchanged. */
  private func migrate() {
    guard let cacheUrl, let old = legacy?.appendingPathComponent("installer-core.nbtc"),
          FileManager.default.fileExists(atPath: old.path) else { return }
    if FileManager.default.fileExists(atPath: cacheUrl.path) {
      try? FileManager.default.removeItem(at: old)
      return
    }
    try? FileManager.default.createDirectory(at: cacheUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? FileManager.default.moveItem(at: old, to: cacheUrl)
  }

  private func cached(_ pem: String) throws -> CoreEnvelope? {
    migrate()
    var found: [CoreEnvelope] = []
    if let url = cacheUrl, FileManager.default.fileExists(atPath: url.path) {
      found.append(try CoreEnvelope.read(bytes: try bounded(url), pem: pem, floor: 0, hostVersion: 1))
    }
    for bundle in bundles {
      if let url = bundle.url(forResource: "installer-core", withExtension: "nbtc") {
        found.append(try CoreEnvelope.read(bytes: try bounded(url), pem: pem, floor: 0, hostVersion: 1))
        break
      }
    }
    return found.max { $0.sequence < $1.sequence }
  }

  func inspect(_ file: URL?) throws -> [String: Any] {
    try checked {
      let pem = try publicKeyPem()
      let previous = try cached(pem)
      let envelope: CoreEnvelope
      if let file {
        envelope = try CoreEnvelope.read(bytes: try bounded(file), pem: pem, floor: previous?.sequence ?? 0, hostVersion: 1)
      } else if let previous {
        envelope = previous
      } else {
        throw InstallError(code: "core")
      }
      return [
        "source": envelope.source,
        "version": envelope.version,
        "sequence": Double(envelope.sequence),
        "host": envelope.host,
        "sha256": CoreEnvelope.sha256Hex(envelope.bytes),
      ]
    }
  }

  func accept(_ file: URL, expected: String) throws {
    try checked {
      let pem = try publicKeyPem()
      let previous = try cached(pem)
      let next = try CoreEnvelope.read(bytes: try bounded(file), pem: pem, floor: previous?.sequence ?? 0, hostVersion: 1)
      guard expected == CoreEnvelope.sha256Hex(next.bytes), var target = cacheUrl else {
        throw InstallError(code: "core")
      }
      try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      try next.bytes.write(to: target, options: .atomic)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? target.setResourceValues(values)
    }
  }

  private func checked<T>(_ action: () throws -> T) throws -> T {
    lock.lock()
    defer { lock.unlock() }
    do { return try action() } catch { throw InstallError(code: "core") }
  }
}
