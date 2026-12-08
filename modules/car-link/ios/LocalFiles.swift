// SPDX-License-Identifier: MPL-2.0
import CommonCrypto
import Foundation

/** Package files the link may read: only regular files inside the app's own storage. */
enum LocalFiles {
  /** Header, manifest, signature and the 64 MiB payload limit. */
  static let maxFile: Int64 = 1024 * 1024 * 1024 // a file for an application's folder; packages stay within 64 MiB (the car checks)

  /** Documents, Library (Caches among it) and tmp: where the app and the file picker put files. */
  private static var roots: [String] {
    let home = URL(fileURLWithPath: NSHomeDirectory())
    return ["Documents", "Library", "tmp"].map { home.appendingPathComponent($0).resolvingSymlinksInPath().path + "/" }
  }

  static func resolve(_ uri: String) throws -> URL {
    guard uri.hasPrefix("file://"), let url = URL(string: uri), url.isFileURL else { throw LinkError("file") }
    let file = url.standardizedFileURL.resolvingSymlinksInPath()
    var directory: ObjCBool = false
    guard roots.contains(where: { file.path.hasPrefix($0) }),
          FileManager.default.fileExists(atPath: file.path, isDirectory: &directory), !directory.boolValue,
          (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { throw LinkError("file") }
    return file
  }

  /** Marks an existing file or directory inside the app's Documents or Library folders as
   * excluded from iCloud and device backups. */
  static func excludeFromBackup(_ uri: String) throws {
    guard uri.hasPrefix("file://"), let url = URL(string: uri), url.isFileURL else { throw LinkError("file") }
    let target = url.standardizedFileURL.resolvingSymlinksInPath()
    let home = URL(fileURLWithPath: NSHomeDirectory())
    let allowed = ["Documents", "Library"].map { home.appendingPathComponent($0).resolvingSymlinksInPath().path }
    guard allowed.contains(where: { target.path == $0 || target.path.hasPrefix($0 + "/") }),
          FileManager.default.fileExists(atPath: target.path) else { throw LinkError("file") }
    var mutable = target
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    do { try mutable.setResourceValues(values) } catch { throw LinkError("file") }
  }

  static func size(_ file: URL) -> Int64 {
    ((try? FileManager.default.attributesOfItem(atPath: file.path)[.size]) as? NSNumber)?.int64Value ?? -1
  }

  static func readRange(_ uri: String, offset: Int64, length: Int) throws -> Data {
    let file = try resolve(uri)
    let count = size(file)
    guard offset >= 0, length > 0, length <= 65536, count <= maxFile,
          offset <= count, Int64(length) <= count - offset else { throw LinkError("file") }
    do {
      let input = try FileHandle(forReadingFrom: file)
      defer { try? input.close() }
      try input.seek(toOffset: UInt64(offset))
      let data = try input.read(upToCount: length) ?? Data()
      guard data.count == length else { throw LinkError("file") }
      return data
    } catch { throw LinkError("file") }
  }

  /** Size, SHA-256 and the first bytes, read in one pass. */
  static func inspect(_ uri: String, headSize: Int) throws -> (Int64, String, Data) {
    let file = try resolve(uri)
    let size = size(file)
    if size <= 0 || size > maxFile { throw LinkError("file") }
    guard let input = try? FileHandle(forReadingFrom: file) else { throw LinkError("file") }
    defer { try? input.close() }
    var context = CC_SHA256_CTX()
    CC_SHA256_Init(&context)
    var head = Data()
    var total: Int64 = 0
    while true {
      let chunk: Data
      do { chunk = try input.read(upToCount: 64 * 1024) ?? Data() } catch { throw LinkError("file") }
      if chunk.isEmpty { break }
      if head.count < headSize { head.append(chunk.prefix(headSize - head.count)) }
      chunk.withUnsafeBytes { _ = CC_SHA256_Update(&context, $0.baseAddress, CC_LONG(chunk.count)) }
      total += Int64(chunk.count)
      if total > maxFile { throw LinkError("file") }
    }
    if total != size { throw LinkError("file") }
    var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    CC_SHA256_Final(&digest, &context)
    return (size, hex(Data(digest)), head)
  }

  static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}

/**
 * Logs and crash reports read from the car (PROTOCOL.md, Logs, Crash reports), saved in the
 * app's cache as they came, and their end as printable text. src/protocol/logTail.ts does the same.
 */
enum CarLog {
  static let tailBytes = 16 * 1024
  static let routes: Set<String> = ["/v1/logs/app", "/v1/logs/system", "/v1/logs/manager", "/v1/crashes/read", "/v1/apps/icon"]

  private static func validName(_ s: String) -> Bool {
    let bytes = Array(s.utf8)
    func ok(_ c: UInt8, first: Bool) -> Bool {
      (97...122).contains(c) || (48...57).contains(c) || (!first && (c == 46 || c == 95 || c == 45))
    }
    guard let first = bytes.first, bytes.count <= 64, ok(first, first: true) else { return false }
    return bytes.dropFirst().allSatisfy { ok($0, first: false) }
  }

  /** `<cache>/car-logs/<saveAs>.log`; the name is checked, never a path. */
  static func file(_ saveAs: String) throws -> URL {
    guard validName(saveAs) else { throw LinkError("bad-request") }
    guard let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
      throw LinkError("file")
    }
    let folder = cache.appendingPathComponent("car-logs", isDirectory: true)
    do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) } catch {
      throw LinkError("file")
    }
    return folder.appendingPathComponent("\(saveAs).log")
  }

  /** The last tailBytes from a whole line; tabs and newlines kept, CR dropped, other bytes `?`. */
  static func tail(_ file: URL) -> String {
    guard let input = try? FileHandle(forReadingFrom: file) else { return "" }
    defer { try? input.close() }
    let size = LocalFiles.size(file)
    let start = max(0, size - Int64(tailBytes))
    try? input.seek(toOffset: UInt64(start))
    var bytes = (try? input.readToEnd()) ?? Data()
    if size > Int64(tailBytes), let newline = bytes.firstIndex(of: 0x0a) {
      bytes = bytes[bytes.index(after: newline)...]
    }
    var out = String.UnicodeScalarView()
    for b in bytes where b != 0x0d {
      out.append(b == 0x0a || b == 0x09 || (0x20...0x7e).contains(b) ? Unicode.Scalar(b) : "?")
    }
    return String(out)
  }
}
