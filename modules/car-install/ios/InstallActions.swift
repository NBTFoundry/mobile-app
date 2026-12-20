// SPDX-License-Identifier: MPL-2.0
import Foundation

/** Owns the current verified release while one downloaded JS action streams it. */
final class InstallActions {
  private static let allowedErrors: Set<String> = ["transport-started", "transport", "coding", "release", "closed"]
  private let current: () -> Session?
  private let ownFile: (String) throws -> String
  private let lock = NSLock()
  private var prepared: PreparedRelease?
  private var handle = 0

  init(current: @escaping () -> Session?, ownFile: @escaping (String) throws -> String) {
    self.current = current
    self.ownFile = ownFile
  }

  func prepare(_ uri: String?) throws -> [String: Any] {
    try locked {
      prepared = nil
      if handle == Int.max { throw InstallError(code: "invalid") }
      let path = try uri.map(ownFile)
      let next = try PreparedRelease.open(path: path)
      prepared = next
      handle += 1
      let info = next.info()
      return [
        "handle": handle,
        "version": info.version,
        "sequence": Double(info.sequence),
        "compatibility": info.compatibility,
        "sha256": info.sha256,
        "size": Double(info.size),
        "launcherSize": Double(info.launcherSize),
        "keySize": Double(info.keySize),
        "platform": info.platform,
      ]
    }
  }

  func clear(_ expected: Int) {
    if !lock.try() { return }
    defer { lock.unlock() }
    if expected == handle { prepared = nil }
  }

  func execute(command: String, stdin: String, source: String, limit: Int, seconds: Int) throws -> [String: Any] {
    try locked {
      guard (0...(16 * 1024 * 1024)).contains(limit),
            (1...600).contains(seconds),
            stdin.utf8.count <= 65536 else {
        throw InstallError(code: "invalid")
      }
      guard let session = current() else { throw InstallError(code: "closed") }
      let result = try session.execute(
        command: command,
        stdin: Data(stdin.utf8),
        source: source,
        release: prepared,
        maxStdout: UInt32(limit),
        seconds: UInt32(seconds)
      )
      let exitValue: Any = result.exit.map { Double($0) as Any } ?? NSNull()
      let signalValue: Any = result.signal ?? NSNull()
      return [
        "stdout": String(decoding: result.stdout, as: UTF8.self),
        "stderr": String(decoding: result.stderr, as: UTF8.self),
        "exit": exitValue,
        "signal": signalValue,
        "truncated": result.truncated,
      ]
    }
  }

  private func locked<T>(_ action: () throws -> T) throws -> T {
    guard lock.try() else { throw InstallError(code: "busy") }
    defer { lock.unlock() }
    do {
      return try action()
    } catch let error as InstallError {
      throw error
    } catch let error as InstallerError {
      switch error {
      case .Invalid(let reason):
        throw InstallError(code: Self.allowedErrors.contains(reason) ? reason : "invalid")
      }
    } catch {
      throw InstallError(code: "invalid")
    }
  }
}
