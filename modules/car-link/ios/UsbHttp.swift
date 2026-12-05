// SPDX-License-Identifier: MPL-2.0
import Foundation

/** Existing HTTP and signatures over a framed stream, without an IP destination. */
enum UsbHttp {
  static func send(_ channel: UsbWire, host: String, method: String, route: String,
                   headers: [String: String], body: Body?, save: URL?,
                   progress: (Int64, Int64) throws -> Void) throws -> CarResponse {
    try RouteGuard.checkUsb(host: host, method: method, route: route)
    let text: Data?
    let length: Int64
    switch body {
    case .text(let s): text = Data(s.utf8); length = Int64(text!.count)
    case .upload(_, let size): text = nil; length = size
    case nil: text = nil; length = 0
    }
    do {
      try channel.open()
      try channel.data(HttpWire.head(method: method, route: route, host: host, headers: headers, length: length))
      if let text { try channel.data(text) }
      if case .upload(let file, let size) = body {
        guard let input = try? FileHandle(forReadingFrom: file) else { throw LinkError("file") }
        defer { try? input.close() }
        var sent: Int64 = 0
        while sent < size && !channel.earlyReply {
          try progress(sent, size)
          let chunk: Data
          do { chunk = try input.read(upToCount: Int(min(4096, size - sent))) ?? Data() }
          catch { throw LinkError("file") }
          if chunk.isEmpty { throw LinkError("file") }
          try channel.data(chunk); sent += Int64(chunk.count)
        }
        try progress(sent, size)
        if sent == size {
          do { if let extra = try input.read(upToCount: 1), !extra.isEmpty { throw LinkError("file") } }
          catch { throw LinkError("file") }
        }
      }
      try channel.end()
      let result = try HttpWire.readResponse(channel, save: save,
        savedLimit: route == "/v1/apps/icon" ? 128 * 1024 : HttpWire.savedMax)
      if !(try channel.read(max: 1)).isEmpty { throw LinkError("bad-reply") }
      return result
    } catch { channel.close(); throw error }
  }
}
