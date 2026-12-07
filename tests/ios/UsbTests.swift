// SPDX-License-Identifier: MPL-2.0
import Foundation

/** A fragmented duplex peer. Platform sockets are tested separately on iOS. */
final class Peer: CableStream {
  let condition = NSCondition()
  var bytes = Data()
  var closed = false
  var requests: [Data] = []
  var current = Data()
  var id: UInt32 = 0
  var early = false
  var answered = false
  var replyAcks = 0
  var corrupt = false
  var silent = false
  var refuse = false, refused = false
  let target = "usb:0123456789abcdef0123456789abcdef:worker"
  func shutdown() {
    condition.lock(); closed = true; condition.broadcast(); condition.unlock()
  }
  func enqueue(_ frame: UsbWire.Frame) throws {
    bytes.append(try UsbWire.encode(frame)); condition.broadcast()
  }
  /// What the car still had under way for an older request.
  func enqueueStale() throws {
    condition.lock(); defer { condition.unlock() }
    try enqueue(.init(kind: 3, id: id, data: Data("stale".utf8)))
    try enqueue(.init(kind: 4, id: id))
  }
  func response() throws {
    answered = true
    let response = "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nOK\n"
    try enqueue(.init(kind: 3, id: id, data: Data(response.utf8)))
    try enqueue(.init(kind: 4, id: id))
  }
  func write(_ data: Data) throws {
    condition.lock(); defer { condition.unlock() }
    if closed { throw LinkError("usb-lost") }
    let head = [UInt8](data.prefix(12))
    precondition(head.count == 12)
    let frameId = head[8..<12].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    switch head[4] {
    case 1:
      if silent { break }
      try enqueue(.init(kind: 1, id: 0, data: Data(target.utf8)))
      if corrupt { bytes[0] = 0 }
    case 2:
      precondition(frameId == id + 1)
      id = frameId; current = Data(); answered = false
      if refuse { refuse = false; refused = true; try enqueue(.init(kind: 5, id: id)) } else { refused = false }
    case 3:
      if refused { break }
      current.append(data.dropFirst(12))
      try enqueue(.init(kind: 6, id: id))
      if early && !answered { try response() }
    case 4:
      if refused { break }
      requests.append(current)
      if !answered { try response() }
    case 6: replyAcks += 1
    case 7: break
    default: preconditionFailure("unexpected frame")
    }
  }
  func read(max: Int) throws -> Data {
    condition.lock(); defer { condition.unlock() }
    let deadline = Date(timeIntervalSinceNow: 3)
    while bytes.isEmpty && !closed {
      if !condition.wait(until: deadline) { throw LinkError("timeout") }
    }
    let n = min(max, min(bytes.count, 3))
    let out = Data(bytes.prefix(n)); bytes.removeFirst(n)
    return out
  }
}

@main struct UsbTests {
  static func main() throws {
    precondition(RouteGuard.isUsbTarget("usb:0123456789abcdef0123456789abcdef:worker"))
    precondition(!RouteGuard.isUsbTarget("usb:0123456789abcdef0123456789ABCDEF:worker"))
    do { try RouteGuard.checkUsb(host: "usb:0123456789abcdef0123456789abcdef:worker", method: "POST", route: "/v1/wake"); preconditionFailure() }
    catch let error as LinkError { precondition(error.code == "not-allowed") }
    let canonical = "NBT-REQ-USB-1\nGET\n/v1/apps\nusb:0123456789abcdef0123456789abcdef:worker\n" +
      String(repeating: "a", count: 64) + "\n0\n" + String(repeating: "b", count: 64) + "\n"
    precondition(RequestText.valid(canonical))
    precondition(!RequestText.valid(canonical.replacingOccurrences(of: "NBT-REQ-USB-1", with: "NBT-REQ-1")))
    precondition(!RequestText.valid(canonical.replacingOccurrences(of: "usb:0123456789abcdef0123456789abcdef:worker", with: "172.16.222.1:8080")))
    precondition(RequestText.valid(canonical.replacingOccurrences(of: "NBT-REQ-USB-1", with: "NBT-REQ-1")
      .replacingOccurrences(of: "usb:0123456789abcdef0123456789abcdef:worker", with: "172.16.222.1:8080")))
    let peer = Peer(), wire: UsbWire
    wire = UsbWire(peer)
    defer { wire.close() }
    let target = try wire.hello()
    precondition(target == peer.target)
    for _ in 0..<2 {
      let response = try UsbHttp.send(wire, host: target, method: "GET", route: "/v1/nonce",
                                     headers: [:], body: nil, save: nil) { _, _ in }
      precondition(response.status == 200 && response.body == "OK\n")
    }
    precondition(peer.requests.count == 2 && peer.replyAcks == 2)
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    try Data(repeating: 65, count: 12288).write(to: file)
    let headers = ["X-NBT-Key": String(repeating: "a", count: 64),
                   "X-NBT-Nonce": String(repeating: "b", count: 64),
                   "X-NBT-Signature": String(repeating: "c", count: 128)]
    var sent: Int64 = 0
    _ = try UsbHttp.send(wire, host: target, method: "POST", route: "/v1/upload", headers: headers,
                        body: .upload(file, 12288), save: nil) { n, _ in sent = n }
    precondition(sent == 12288 && peer.requests.last!.suffix(12288) == Data(repeating: 65, count: 12288))
    // Early car refusal stops reading/sending the file and still drains END.
    peer.early = true
    _ = try UsbHttp.send(wire, host: target, method: "POST", route: "/v1/upload", headers: headers,
                        body: .upload(file, 12288), save: nil) { _, _ in }
    precondition(peer.requests.last!.count < 12288)
    // A session ended here starts again on the same stream; nothing is sent without one.
    peer.early = false
    wire.reset()
    precondition(!wire.ready && !wire.isClosed)
    do { try wire.open(); preconditionFailure() }
    catch let error as LinkError { precondition(error.code == "usb-lost") }
    try peer.enqueueStale()
    let renewed = try wire.hello()
    precondition(renewed == target && wire.ready)
    let again = try UsbHttp.send(wire, host: target, method: "GET", route: "/v1/nonce",
                                 headers: [:], body: nil, save: nil) { _, _ in }
    precondition(again.status == 200)
    // A car that started over answers RESET: one new handshake, then the request is served.
    peer.refuse = true
    let served = try UsbHttp.send(wire, host: target, method: "GET", route: "/v1/nonce",
                                  headers: [:], body: nil, save: nil) { _, _ in }
    precondition(served.status == 200 && !peer.refuse && wire.ready)
    wire.close()
    precondition(wire.isClosed)
    do { try wire.open(); preconditionFailure() }
    catch let error as LinkError { precondition(error.code == "usb-lost") }
    let malformed = Peer(); malformed.corrupt = true
    let bad = UsbWire(malformed)
    do { _ = try bad.hello(); preconditionFailure() }
    catch let error as LinkError { precondition(error.code == "usb-lost") }
    precondition(bad.isClosed)
    // App Manager closed: the car's USB side never answers the handshake.
    let closedCar = Peer(); closedCar.silent = true
    let waiting = UsbWire(closedCar, helloSeconds: 0.2)
    do { _ = try waiting.hello(); preconditionFailure() }
    catch let error as LinkError { precondition(error.code == "usb-cable") }
    waiting.close()
    print("iOS USB framing/HTTP: OK")
  }
}
