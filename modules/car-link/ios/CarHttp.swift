// SPDX-License-Identifier: MPL-2.0
import Darwin
import Foundation

enum Body {
  case text(String)
  case upload(URL, Int64)
}

/** IP_BOUND_IF (netinet/in.h): the socket leaves through this interface only. */
private let ipBoundIf: Int32 = 25

/**
 * A TCP connection to the car on a BSD socket bound to the car network's interface, so that
 * iOS cannot route it over mobile data (the car's Wi-Fi has no internet, and iOS keeps the
 * default route elsewhere). Desk requests (debug) are not bound.
 */
final class CarSocket: ByteSource {
  private let fd: Int32

  init(ip: String, port: UInt16, interface: UInt32?, connectMs: Int32, replyMs: Int) throws {
    fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    if fd < 0 { throw LinkError("io") }
    do {
      var one: Int32 = 1
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
      setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
      if var index = interface,
         setsockopt(fd, IPPROTO_IP, ipBoundIf, &index, socklen_t(MemoryLayout<UInt32>.size)) != 0 {
        throw LinkError("no-network")
      }
      var timeout = timeval(tv_sec: replyMs / 1000, tv_usec: Int32((replyMs % 1000) * 1000))
      setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
      setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
      try connect(ip: ip, port: port, timeoutMs: connectMs)
    } catch {
      Darwin.close(fd)
      throw error
    }
  }

  deinit { Darwin.close(fd) }

  private func connect(ip: String, port: UInt16, timeoutMs: Int32) throws {
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    guard inet_pton(AF_INET, ip, &address.sin_addr) == 1 else { throw LinkError("not-allowed") }
    let flags = fcntl(fd, F_GETFL)
    _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)
    let started = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    if started != 0 {
      if errno != EINPROGRESS { throw Self.error(errno) }
      var poller = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
      let ready = poll(&poller, 1, timeoutMs)
      if ready == 0 { throw LinkError("timeout") }
      if ready < 0 { throw Self.error(errno) }
      var failure: Int32 = 0
      var size = socklen_t(MemoryLayout<Int32>.size)
      getsockopt(fd, SOL_SOCKET, SO_ERROR, &failure, &size)
      if failure != 0 { throw Self.error(failure) }
    }
    _ = fcntl(fd, F_SETFL, flags)
  }

  static func error(_ code: Int32) -> LinkError {
    switch code {
    case ECONNREFUSED: return LinkError("refused")
    case EHOSTUNREACH, ENETUNREACH, ENETDOWN, EHOSTDOWN, EADDRNOTAVAIL: return LinkError("no-route")
    case ETIMEDOUT, EAGAIN: return LinkError("timeout")
    default: return LinkError("io")
    }
  }

  func write(_ data: Data) throws {
    try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      var offset = 0
      while offset < raw.count {
        let n = send(fd, raw.baseAddress! + offset, raw.count - offset, 0)
        if n < 0 { if errno == EINTR { continue }; throw Self.error(errno) }
        offset += n
      }
    }
  }

  func read(max: Int) throws -> Data {
    var buffer = Data(count: max)
    while true {
      let n = buffer.withUnsafeMutableBytes { recv(fd, $0.baseAddress!, max, 0) }
      if n >= 0 { return buffer.prefix(n) }
      if errno == EINTR { continue }
      throw Self.error(errno)
    }
  }
}

/** One request per connection. */
enum CarHttp {
  static let connectMs: Int32 = 5_000
  static let replyMs = 15_000
  static let uploadReplyMs = 120_000
  static let progressStep: Int64 = 256 * 1024

  static func send(target: Target, interface: UInt32?, host: String, method: String, route: String,
                   headers: [String: String], body: Body?, save: URL?,
                   progress: (Int64, Int64) throws -> Void) throws -> CarResponse {
    // UTF-8, as the signature's digest was taken.
    var text: Data?
    var length: Int64 = 0
    switch body {
    case .text(let s): text = Data(s.utf8); length = Int64(text!.count)
    case .upload(_, let size): length = size
    case nil: break
    }
    let head = try HttpWire.head(method: method, route: route, host: host, headers: headers, length: length)
    var uploading = false
    if case .upload = body { uploading = true }
    let socket = try CarSocket(ip: target.ip, port: target.port, interface: interface, connectMs: connectMs,
                               replyMs: uploading ? uploadReplyMs : replyMs)
    var written: LinkError?
    do {
      try socket.write(head)
      if let text { try socket.write(text) }
      if case .upload(let file, let size) = body { try stream(file, size, socket, progress) }
    } catch let e as LinkError where e.code != "file" && e.code != "stopped" {
      written = e
    }
    do {
      return try HttpWire.readResponse(socket, save: save, savedLimit: route == "/v1/apps/icon" ? 128 * 1024 : HttpWire.savedMax)
    } catch let e as LinkError {
      // The car may refuse an upload before reading it; without its reply the write error stands.
      throw written ?? e
    }
  }

  private static func stream(_ file: URL, _ size: Int64, _ socket: CarSocket,
                             _ progress: (Int64, Int64) throws -> Void) throws {
    guard let input = try? FileHandle(forReadingFrom: file) else { throw LinkError("file") }
    defer { try? input.close() }
    var sent: Int64 = 0
    var reported: Int64 = 0
    while sent < size {
      let chunk: Data
      do { chunk = try input.read(upToCount: Int(min(64 * 1024, size - sent))) ?? Data() } catch { throw LinkError("file") }
      if chunk.isEmpty { throw LinkError("file") }
      try socket.write(chunk)
      sent += Int64(chunk.count)
      if sent - reported >= progressStep || sent == size {
        reported = sent
        try progress(sent, size)
      }
    }
    if let extra = try? input.read(upToCount: 1), !extra.isEmpty { throw LinkError("file") }
  }
}
