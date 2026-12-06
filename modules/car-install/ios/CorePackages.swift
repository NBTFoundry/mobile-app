// SPDX-License-Identifier: MPL-2.0
import Foundation

/** Atomically persists verified installer action code and its rollback floor in app Documents. */
final class CorePackages {
  private let lock = NSLock()

  private var cacheUrl: URL? {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
      .appendingPathComponent("installer-core.nbtc")
  }

  private func resourceBundle() -> Bundle? {
    let moduleBundle = Bundle(for: CarInstallModule.self)
    if let nested = moduleBundle.url(forResource: "CarInstallResources", withExtension: "bundle")
        .flatMap(Bundle.init(url:)) {
      return nested
    }
    return moduleBundle
  }

  private func publicKeyPem() throws -> String {
    let candidates = [resourceBundle(), Bundle(for: CarInstallModule.self), Bundle.main].compactMap { $0 }
    for bundle in candidates {
      if let url = bundle.url(forResource: "installer_core_public", withExtension: "pem"),
         let text = try? String(contentsOf: url, encoding: .utf8), !text.isEmpty {
        return text
      }
    }
    throw InstallError(code: "core")
  }

  private func embeddedBytes() -> Data? {
    let candidates = [resourceBundle(), Bundle(for: CarInstallModule.self), Bundle.main].compactMap { $0 }
    for bundle in candidates {
      if let url = bundle.url(forResource: "installer-core", withExtension: "nbtc") {
        return try? bounded(url)
      }
    }
    return nil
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

  private func cached(_ pem: String) -> CoreEnvelope? {
    var best: CoreEnvelope?
    if let url = cacheUrl, FileManager.default.fileExists(atPath: url.path),
       let bytes = try? bounded(url),
       let saved = try? CoreEnvelope.read(bytes: bytes, pem: pem, floor: 0, hostVersion: 1) {
      best = saved
    }
    if let embedded = embeddedBytes(),
       let built = try? CoreEnvelope.read(bytes: embedded, pem: pem, floor: 0, hostVersion: 1) {
      if best == nil || built.sequence >= best!.sequence { best = built }
    }
    return best
  }

  func inspect(_ file: URL?) throws -> [String: Any] {
    try lock.withLock {
      do {
        let pem = try publicKeyPem()
        let previous = cached(pem)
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
      } catch {
        throw InstallError(code: "core")
      }
    }
  }

  func accept(_ file: URL, expected: String) throws {
    try lock.withLock {
      do {
        let pem = try publicKeyPem()
        let previous = cached(pem)
        let next = try CoreEnvelope.read(bytes: try bounded(file), pem: pem, floor: previous?.sequence ?? 0, hostVersion: 1)
        guard expected == CoreEnvelope.sha256Hex(next.bytes), var target = cacheUrl else {
          throw InstallError(code: "core")
        }
        try next.bytes.write(to: target, options: .atomic)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
      } catch {
        throw InstallError(code: "core")
      }
    }
  }
}

private extension NSLock {
  func withLock<T>(_ body: () throws -> T) rethrows -> T {
    lock()
    defer { unlock() }
    return try body()
  }
}
