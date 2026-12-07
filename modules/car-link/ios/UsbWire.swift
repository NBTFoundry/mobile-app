// SPDX-License-Identifier: MPL-2.0
import Foundation

/** An established stream; USB enumeration and platform lifecycle stay outside framing. */
protocol CableStream: ByteSource {
  func write(_ data: Data) throws
  func shutdown()
}

/** Lives as long as its stream. Ending a session (`reset`) keeps the stream, and the next one
 * starts with a new handshake on it (`hello`): the car keeps its link instead of opening the
 * cable again. Only a stream that failed is closed. */
final class UsbWire: ByteSource {
  struct Frame {
    let kind: UInt8
    let id: UInt32
    var data = Data()
  }
  private let stream: CableStream
  private let condition = NSCondition()
  private let writes = NSLock()
  private var closed = false
  /// A handshake stands: requests may be sent.
  private var session = false
  /// A handshake was sent: everything before the car's answer belongs to an older session.
  private var syncing = false
  /// The session was ended here; whatever waits on it gives up.
  private var aborted = false
  /// The car answered RESET: it holds no session for this request and served nothing of it.
  private var refused = false
  private var frames: [Frame] = []
  private var credit = false
  private var awaiting = false
  private var request: UInt32 = 0
  private var early = false
  private var pending = Data()
  private var ended = false
  private var heartbeat: DispatchSourceTimer?
  private let helloSeconds: TimeInterval

  init(_ stream: CableStream, helloSeconds: TimeInterval = 5) {
    self.stream = stream
    self.helloSeconds = helloSeconds
    let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "carlink.usb.heartbeat"))
    timer.schedule(deadline: .now() + 2, repeating: 2)
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      do { try self.write(Frame(kind: 7, id: 0)) } catch { self.close() }
    }
    heartbeat = timer
    timer.resume()
    DispatchQueue(label: "carlink.usb.reader").async { self.readLoop() }
  }

  var isClosed: Bool {
    condition.lock(); defer { condition.unlock() }
    return closed
  }
  /// A session stands on a stream that works.
  var ready: Bool {
    condition.lock(); defer { condition.unlock() }
    return !closed && session && !aborted
  }
  /// Ends the session and whatever waits on it; the stream stays for the next handshake.
  func reset() {
    condition.lock()
    session = false; aborted = true; frames.removeAll()
    condition.broadcast()
    condition.unlock()
  }
  var earlyReply: Bool {
    condition.lock(); defer { condition.unlock() }
    return early
  }

  static func encode(_ frame: Frame) throws -> Data {
    guard (1...7).contains(frame.kind), frame.data.count <= 4096,
          frame.kind == 1 || frame.kind == 3 || frame.data.isEmpty else { throw LinkError("bad-request") }
    let size = frame.data.count
    var out = Data([0x4e, 0x42, 0x55, 0x31, frame.kind, 0, UInt8(size >> 8), UInt8(size & 255)])
    for shift in [24, 16, 8, 0] { out.append(UInt8(truncatingIfNeeded: frame.id >> shift)) }
    out.append(frame.data)
    return out
  }

  private func write(_ frame: Frame) throws {
    writes.lock(); defer { writes.unlock() }
    if isClosed { throw LinkError("usb-lost") }
    try stream.write(Self.encode(frame))
  }

  /// Starts a session, on a new stream or over an older session: the car starts over at HELLO.
  func hello() throws -> String {
    condition.lock()
    session = false; aborted = false; refused = false; syncing = true
    credit = false; awaiting = false; frames.removeAll()
    condition.unlock()
    try write(Frame(kind: 1, id: 0))
    // The car's USB side answers at once while App Manager is open.
    let frame: Frame
    do { frame = try next(seconds: helloSeconds) } catch let error as LinkError where error.code == "timeout" {
      throw LinkError("usb-cable")
    }
    guard frame.kind == 1, let target = String(data: frame.data, encoding: .ascii),
          RouteGuard.isUsbTarget(target) else { throw LinkError("bad-reply") }
    condition.lock()
    let kept = !closed && !aborted
    session = kept
    condition.unlock()
    if !kept { throw LinkError("usb-lost") }
    return target
  }

  func open() throws {
    condition.lock()
    guard !closed, session, !aborted, request < UInt32.max, frames.isEmpty else {
      condition.unlock(); throw LinkError("usb-lost")
    }
    request += 1
    let id = request
    early = false; credit = false; awaiting = false; refused = false
    condition.unlock()
    pending = Data(); ended = false
    try write(Frame(kind: 2, id: id))
  }

  func data(_ bytes: Data) throws {
    var offset = 0
    while offset < bytes.count && !earlyReply {
      let n = min(4096, bytes.count - offset)
      condition.lock(); awaiting = true; let id = request; condition.unlock()
      try write(Frame(kind: 3, id: id, data: bytes.subdata(in: offset..<offset + n)))
      condition.lock()
      let deadline = Date(timeIntervalSinceNow: 120)
      while !closed && !aborted && !refused && !credit {
        if !condition.wait(until: deadline) { condition.unlock(); throw LinkError("timeout") }
      }
      let lost = closed || aborted, again = refused
      credit = false
      condition.unlock()
      if lost { throw LinkError("usb-lost") }
      if again { throw LinkError("usb-reset") }
      offset += n
    }
  }

  func end() throws { try write(Frame(kind: 4, id: request)) }

  func read(max: Int) throws -> Data {
    if max <= 0 || ended { return Data() }
    if pending.isEmpty {
      let frame = try next()
      if frame.kind == 4 { ended = true; return Data() }
      guard frame.kind == 3, !frame.data.isEmpty else { throw LinkError("bad-reply") }
      pending = frame.data
    }
    let out = Data(pending.prefix(max))
    pending.removeFirst(out.count)
    if pending.isEmpty { try write(Frame(kind: 6, id: request)) }
    return out
  }

  func close() {
    condition.lock()
    if closed { condition.unlock(); return }
    closed = true; frames.removeAll(); condition.broadcast()
    condition.unlock()
    heartbeat?.cancel()
    stream.shutdown()
  }

  private func next(seconds: TimeInterval = 120) throws -> Frame {
    condition.lock(); defer { condition.unlock() }
    let deadline = Date(timeIntervalSinceNow: seconds)
    while !closed && !aborted && frames.isEmpty {
      if !condition.wait(until: deadline) { throw LinkError("timeout") }
    }
    if closed || aborted { throw LinkError("usb-lost") }
    let frame = frames.removeFirst()
    if frame.kind == 5 { throw LinkError(refused ? "usb-reset" : "usb-lost") }
    return frame
  }

  private func exact(_ size: Int) throws -> Data {
    var out = Data()
    while out.count < size {
      let bytes = try stream.read(max: size - out.count)
      if bytes.isEmpty || bytes.count > size - out.count { throw LinkError("usb-lost") }
      out.append(bytes)
    }
    return out
  }

  private func readLoop() {
    defer { close() }
    do {
      while !isClosed {
        let head = [UInt8](try exact(12))
        let kind = head[4], size = Int(head[6]) << 8 | Int(head[7])
        let id = head[8..<12].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        guard Array(head.prefix(4)) == [0x4e, 0x42, 0x55, 0x31], head[5] == 0,
              (1...7).contains(kind), size <= 4096,
              kind == 1 || kind == 3 || size == 0 else { throw LinkError("bad-reply") }
        let frame = Frame(kind: kind, id: id, data: try exact(size))
        condition.lock()
        guard (kind == 1) == (id == 0), [1, 3, 4, 5, 6].contains(kind) else {
          condition.unlock(); throw LinkError("bad-reply")
        }
        if syncing || kind == 1 {
          // Until the car answers a handshake, frames are an older session's; an answer
          // nobody waits for is one that came late.
          if syncing && kind == 1 { syncing = false; frames.append(frame) }
          condition.broadcast(); condition.unlock()
          continue
        }
        guard id == request else { condition.unlock(); throw LinkError("bad-reply") }
        if kind == 5 {
          refused = true
          frames = [frame]
        } else if kind == 6 {
          guard awaiting, !credit else { condition.unlock(); throw LinkError("bad-reply") }
          awaiting = false; credit = true
        } else {
          guard frames.count < 4 else { condition.unlock(); throw LinkError("bad-reply") }
          if kind == 3 { early = true }
          frames.append(frame)
        }
        condition.broadcast(); condition.unlock()
      }
    } catch { /* Fixed error only: payloads and native errors never reach logs. */ }
  }
}
