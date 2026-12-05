// SPDX-License-Identifier: MPL-2.0
import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/** Host-only established stream. Uses the production Swift framing and HTTP. */
final class ContractStream: CableStream {
  let fd: Int32
  init(_ fd: Int32) { self.fd = fd }
  func shutdown() {
    #if canImport(Darwin)
    _ = Darwin.shutdown(fd, SHUT_RDWR)
    #else
    _ = Glibc.shutdown(fd, Int32(SHUT_RDWR))
    #endif
  }
  func read(max: Int) throws -> Data {
    var out = Data(count: max)
    let n = out.withUnsafeMutableBytes { recv(fd, $0.baseAddress!, max, 0) }
    if n < 0 { throw LinkError("usb-lost") }
    return out.prefix(n)
  }
  func write(_ data: Data) throws {
    try data.withUnsafeBytes { bytes in
      var offset = 0
      while offset < bytes.count {
        let n = send(fd, bytes.baseAddress! + offset, bytes.count - offset, 0)
        if n <= 0 { throw LinkError("usb-lost") }
        offset += n
      }
    }
  }
}

@main struct UsbContract {
  static func main() throws {
    let wire = UsbWire(ContractStream(Int32(CommandLine.arguments[1])!))
    defer { wire.close() }
    let target = try wire.hello()
    print(target); fflush(stdout)
    while let line = readLine() {
      let request = try JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
      let method = request["method"] as! String, route = request["route"] as! String
      let bytes = Data(base64Encoded: request["body"] as! String)!
      let body: Body? = method == "POST" ? .text(String(data: bytes, encoding: .utf8)!) : nil
      let reply = try UsbHttp.send(wire, host: target, method: method, route: route,
        headers: request["headers"] as! [String: String], body: body, save: nil) { _, _ in }
      let data = try JSONSerialization.data(withJSONObject: ["status": reply.status,
        "nonce": reply.nonce ?? "", "body": Data(reply.body.utf8).base64EncodedString()])
      print(String(data: data, encoding: .utf8)!); fflush(stdout)
    }
  }
}
