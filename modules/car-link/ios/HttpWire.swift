// SPDX-License-Identifier: MPL-2.0
import Foundation

/** `saved`: the size of a log reply written to the file given to readResponse. */
struct CarResponse {
  let status: Int
  let nonce: String?
  let body: String
  var saved: Int64? = nil
}

/** Reads a connection: one byte at a time for the head, in blocks for bodies. */
protocol ByteSource: AnyObject {
  /** Up to `max` bytes; empty at the end of the stream. */
  func read(max: Int) throws -> Data
}

/**
 * HTTP/1.1 as the car's parser accepts it: exact headers, no chunking, compression or
 * Expect, one request per connection. Replies are bounded, printable ASCII and UTF-8 without
 * other controls, except a log reply (PROTOCOL.md, Logs), which is saved to a file as it came.
 */
enum HttpWire {
  static let headerMax = 8192
  static let bodyMax = 4096
  /** The car sends at most 8 MiB of system log; leave room. */
  static let savedMax: Int64 = 16 * 1024 * 1024
  private static let allowed: Set<String> = ["X-NBT-Key", "X-NBT-Nonce", "X-NBT-Signature"]

  static func isHex64(_ s: String) -> Bool { s.utf8.count == 64 && s.utf8.allSatisfy(isHexDigit) }

  private static func isHexDigit(_ c: UInt8) -> Bool { (48...57).contains(c) || (97...102).contains(c) }

  private static func isSignature(_ s: String) -> Bool {
    let n = s.utf8.count
    return n % 2 == 0 && (16...144).contains(n) && s.utf8.allSatisfy(isHexDigit)
  }

  static func head(method: String, route: String, host: String, headers: [String: String], length: Int64) throws -> Data {
    if headers.keys.contains(where: { !allowed.contains($0) }) { throw LinkError("bad-request") }
    let signed = route != "/v1/nonce"
    let key = headers["X-NBT-Key"], nonce = headers["X-NBT-Nonce"], sig = headers["X-NBT-Signature"]
    if signed {
      guard let key, let nonce, let sig, isHex64(key), isHex64(nonce), isSignature(sig) else {
        throw LinkError("bad-request")
      }
    } else if !headers.isEmpty {
      throw LinkError("bad-request")
    }
    if length < 0 || (method == "GET" && length != 0) { throw LinkError("bad-request") }
    var out = "\(method) \(route) HTTP/1.1\r\nHost: \(host)\r\n"
    if method == "POST" {
      out += "Content-Type: \(RouteGuard.fileRoutes.contains(route) ? "application/octet-stream" : "text/plain")\r\n"
      out += "Content-Length: \(length)\r\n"
    }
    if signed, let key, let nonce, let sig {
      out += "X-NBT-Key: \(key)\r\nX-NBT-Nonce: \(nonce)\r\nX-NBT-Signature: \(sig)\r\n"
    }
    out += "Connection: close\r\n\r\n"
    guard let data = out.data(using: .ascii) else { throw LinkError("bad-request") }
    return data
  }

  /** With `save`, a 200 reply's body goes to that file and the response carries its size. */
  static func readResponse(_ input: ByteSource, save: URL? = nil, savedLimit: Int64 = savedMax) throws -> CarResponse {
    var header = Data()
    var tail: UInt32 = 0
    while tail != 0x0d0a0d0a {
      let b = try input.read(max: 1)
      guard let byte = b.first else { throw LinkError(header.isEmpty ? "closed" : "bad-reply") }
      header.append(byte)
      tail = (tail << 8) | UInt32(byte)
      if header.count > headerMax { throw LinkError("bad-reply") }
    }
    guard let text = String(data: header.dropLast(4), encoding: .ascii) else { throw LinkError("bad-reply") }
    let lines = text.components(separatedBy: "\r\n")
    let status = try statusOf(lines[0])
    var length: Int64?
    var nonce: String?
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":"), colon > line.startIndex else { throw LinkError("bad-reply") }
      let name = line[..<colon].lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      switch name {
      case "content-length":
        guard length == nil, value.utf8.count <= 9, value.utf8.allSatisfy({ (48...57).contains($0) }),
              value == "0" || !value.hasPrefix("0"), let v = Int64(value) else { throw LinkError("bad-reply") }
        length = v
      case "x-nbt-nonce":
        guard nonce == nil, isHex64(value) else { throw LinkError("bad-reply") }
        nonce = value
      case "transfer-encoding", "content-encoding":
        throw LinkError("bad-reply")
      default:
        break
      }
    }
    if let save, status == 200 {
      guard let length, length <= savedLimit else { throw LinkError("bad-reply") }
      return CarResponse(status: status, nonce: nonce, body: "", saved: try copy(input, length, save))
    }
    if let length, length > Int64(bodyMax) { throw LinkError("bad-reply") }
    return CarResponse(status: status, nonce: nonce, body: try decode(readBody(input, length.map(Int.init))))
  }

  private static func statusOf(_ line: String) throws -> Int {
    let bytes = Array(line.utf8)
    guard bytes.count >= 12, line.hasPrefix("HTTP/1.0 ") || line.hasPrefix("HTTP/1.1 "),
          (49...53).contains(bytes[9]), (48...57).contains(bytes[10]), (48...57).contains(bytes[11]),
          bytes.count == 12 || (bytes[12] == 32 && bytes[13...].allSatisfy({ (0x20...0x7e).contains($0) })),
          let status = Int(String(decoding: bytes[9..<12], as: UTF8.self)) else { throw LinkError("bad-reply") }
    return status
  }

  /** A reply's text: UTF-8 without control characters but tab and newline. */
  static func decode(_ body: Data) throws -> String {
    if body.contains(where: { ($0 < 0x20 && $0 != 0x0a && $0 != 0x09) || $0 == 0x7f }) { throw LinkError("bad-reply") }
    guard let text = String(data: body, encoding: .utf8),
          !text.unicodeScalars.contains(where: { (0x80...0x9f).contains($0.value) }) else { throw LinkError("bad-reply") }
    return text
  }

  private static func copy(_ input: ByteSource, _ length: Int64, _ file: URL) throws -> Int64 {
    guard FileManager.default.createFile(atPath: file.path, contents: nil),
          let out = try? FileHandle(forWritingTo: file) else { throw LinkError("file") }
    defer { try? out.close() }
    var copied: Int64 = 0
    while copied < length {
      let chunk = try input.read(max: Int(min(64 * 1024, length - copied)))
      if chunk.isEmpty { throw LinkError("bad-reply") }
      do { try out.write(contentsOf: chunk) } catch { throw LinkError("file") }
      copied += Int64(chunk.count)
    }
    return length
  }

  private static func readBody(_ input: ByteSource, _ length: Int?) throws -> Data {
    var out = Data()
    let limit = length ?? bodyMax
    while out.count < limit || length == nil {
      let chunk = try input.read(max: min(1024, limit + 1 - out.count))
      if chunk.isEmpty { break }
      out.append(chunk)
      if out.count > bodyMax { throw LinkError("bad-reply") }
    }
    if let length, out.count != length { throw LinkError("bad-reply") }
    return out
  }
}
