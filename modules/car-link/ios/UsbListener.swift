// SPDX-License-Identifier: MPL-2.0
import Darwin
import Foundation
import UIKit

/** Close the descriptor only when its last operation releases it. shutdown interrupts
 * blocked I/O without allowing descriptor reuse underneath another thread. */
final class CableSocket: CableStream {
  let fd: Int32
  init(_ fd: Int32) {
    self.fd = fd
    var one: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    // Small frames (the answers to DATA) follow one another: none waits for the one before.
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
    // Reads wait for the car as long as the link lives (an idle link is normal; shutdown()
    // ends them). A car that stopped reading fails the write instead of hanging it.
    var timeout = timeval(tv_sec: 5, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
  }
  deinit { Darwin.close(fd) }
  func shutdown() { _ = Darwin.shutdown(fd, SHUT_RDWR) }
  func write(_ data: Data) throws {
    try data.withUnsafeBytes { bytes in
      var offset = 0
      while offset < bytes.count {
        let n = Darwin.send(fd, bytes.baseAddress! + offset, bytes.count - offset, 0)
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { throw LinkError("usb-lost") }
        offset += n
      }
    }
  }
  func read(max: Int) throws -> Data {
    var out = Data(count: max)
    while true {
      let n = out.withUnsafeMutableBytes { Darwin.recv(fd, $0.baseAddress!, max, 0) }
      if n < 0 && errno == EINTR { continue }
      if n < 0 { throw LinkError("usb-lost") }
      return out.prefix(n)
    }
  }
}

/** usbmux connects host -> iPhone app port. The app still initiates HELLO and
 * every signed request. Loopback only: no LAN or Bonjour service is exposed.
 * One foreground listener; no private entitlements or Apple trust credentials.
 * The listener and the car's stream stay while the app is in front: `close` ends a session,
 * the next `open` handshakes again on the same stream. iOS takes both away in the background. */
final class UsbListener {
  static let port: UInt16 = 17651
  private let lock = NSLock()
  private var listener: CableSocket?
  private var wire: UsbWire?
  private var target: String?
  private var generation: UInt64 = 0
  private var observers: [NSObjectProtocol] = []

  init() {
    for event in [UIApplication.didEnterBackgroundNotification, UIApplication.protectedDataWillBecomeUnavailableNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: event, object: nil, queue: nil) { [weak self] _ in self?.stop() })
    }
  }
  deinit {
    stop()
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }
  /** Ends the session and an open in progress; the stream and the listener stay. */
  func close() {
    lock.lock()
    generation &+= 1
    let kept = wire
    target = nil
    lock.unlock()
    kept?.reset()
  }
  /** Closes the stream and the listener: background, locked phone, the module going away. */
  func stop() {
    lock.lock()
    generation &+= 1
    let old = wire, socket = listener
    wire = nil; listener = nil; target = nil
    lock.unlock()
    old?.close(); socket?.shutdown()
  }

  private static func makeListener() throws -> CableSocket {
    let fd = Darwin.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    if fd < 0 { throw LinkError("usb-unavailable") }
    let socket = CableSocket(fd)
    var reuse: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    inet_pton(AF_INET, "127.0.0.1", &address.sin_addr)
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bound == 0, Darwin.listen(fd, 1) == 0 else { throw LinkError("usb-busy") }
    guard fcntl(fd, F_SETFL, O_NONBLOCK) == 0, fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else { throw LinkError("io") }
    return socket
  }

  /** Called on the serial request queue; close() may interrupt it from any queue. */
  func open(_ expected: String?) throws -> String {
    if let expected, !RouteGuard.isUsbTarget(expected) { throw LinkError("not-allowed") }
    lock.lock(); let epoch = generation; lock.unlock()
    let usable = DispatchQueue.main.sync {
      UIApplication.shared.applicationState == .active && UIApplication.shared.isProtectedDataAvailable
    }
    guard usable else { throw LinkError("usb-unlock") }
    lock.lock()
    guard generation == epoch else { lock.unlock(); throw LinkError("cancelled") }
    if let wire, wire.ready, let target {
      lock.unlock()
      if let expected, target != expected { throw LinkError("usb-wrong-car") }
      return target
    }
    target = nil
    if let kept = wire, !kept.isClosed {
      // The car's stream is still there: a new handshake on it, not a new connection.
      lock.unlock()
      do {
        let identity = try kept.hello()
        if let expected, identity != expected { throw LinkError("usb-wrong-car") }
        lock.lock()
        if generation != epoch { lock.unlock(); throw LinkError("cancelled") }
        target = identity
        lock.unlock()
        return identity
      } catch {
        kept.reset()
        if !kept.isClosed { throw error }
      }
      lock.lock()
      guard generation == epoch else { lock.unlock(); throw LinkError("cancelled") }
    }
    wire?.close(); wire = nil
    do { if listener == nil { listener = try Self.makeListener() } }
    catch { lock.unlock(); throw error }
    let socket = listener!
    lock.unlock()
    let deadline = Date(timeIntervalSinceNow: 5)
    while Date() < deadline {
      lock.lock(); let cancelled = generation != epoch; lock.unlock()
      if cancelled { throw LinkError("cancelled") }
      var poller = pollfd(fd: socket.fd, events: Int16(POLLIN), revents: 0)
      let ready = poll(&poller, 1, 100)
      if ready < 0 && errno == EINTR { continue }
      if ready < 0 { throw LinkError("usb-lost") }
      if ready == 0 { continue }
      let fd = Darwin.accept(socket.fd, nil, nil)
      if fd < 0 {
        if errno == EAGAIN || errno == EINTR { continue }
        throw LinkError("usb-lost")
      }
      // BSD accept may inherit O_NONBLOCK; the framing reader requires blocking I/O.
      let flags = fcntl(fd, F_GETFL)
      guard flags >= 0, fcntl(fd, F_SETFL, flags & ~O_NONBLOCK) == 0,
            fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else {
        Darwin.close(fd); throw LinkError("io")
      }
      let channel = UsbWire(CableSocket(fd))
      lock.lock()
      if generation != epoch { lock.unlock(); channel.close(); throw LinkError("cancelled") }
      wire = channel
      lock.unlock()
      do {
        let identity = try channel.hello()
        if let expected, identity != expected { throw LinkError("usb-wrong-car") }
        lock.lock()
        if generation != epoch { lock.unlock(); throw LinkError("cancelled") }
        target = identity
        lock.unlock()
        return identity
      } catch {
        // No answer on a stream that works: App Manager is closed; the stream waits for it.
        if channel.isClosed { lock.lock(); if wire === channel { wire = nil }; lock.unlock() }
        else { channel.reset() }
        throw error
      }
    }
    throw LinkError("usb-cable")
  }

  func channel(_ host: String) throws -> UsbWire {
    lock.lock(); defer { lock.unlock() }
    guard RouteGuard.isUsbTarget(host), host == target else { throw LinkError("usb-wrong-car") }
    guard let wire, wire.ready else { throw LinkError("usb-cable") }
    return wire
  }
}
