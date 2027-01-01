// SPDX-License-Identifier: MPL-2.0
import Foundation

/** Where a request may go: the car's addresses, its two ports and the /v1/ routes. */
struct Target {
  let ip: String
  let port: UInt16
  let desk: Bool
}

struct LinkError: Error {
  let code: String
  /** Why, for the phone's log (src/car/nativeLink.ts `joinCause`): one word, never a name. */
  let cause: String?
  init(_ code: String, cause: String? = nil) {
    self.code = code
    self.cause = cause
  }
  /** The code stays the last word: it is what the app reads. */
  var text: String { cause.map { "\($0) \(code)" } ?? code }

  /** iOS's own error of a join: its domain's short name and number. */
  static func join(domain: String, code: Int) -> LinkError {
    let known = ["NEHotspotConfigurationErrorDomain": "hotspot", "NSPOSIXErrorDomain": "posix", "NSCocoaErrorDomain": "cocoa"]
    return LinkError("join-failed", cause: "ios-\(known[domain] ?? "other")-\(code.magnitude % 100_000)")
  }
}

enum RouteGuard {
  static let workerPort: UInt16 = 8080
  static let doorPort: UInt16 = 8081
  /** Wi-Fi Direct (or the NBT's access point), the CarPlay hotspot, the EntryNav2's access point. */
  static let carAddresses = ["172.16.222.1", "172.16.224.1", "172.16.222.49"]
  /** The host worker's listener in a debug build; mapped to the workstation. */
  static let deskListener = "127.0.0.1"

  private static let methods: [String: String] = [
    "/v1/nonce": "GET", "/v1/apps": "GET", "/v1/apps/icon": "POST", "/v1/status": "GET",
    "/v1/settings/read": "POST", "/v1/settings/set": "POST", "/v1/wake": "POST",
    "/v1/pair": "POST", "/v1/upload": "POST", "/v1/remove": "POST",
    "/v1/logs/app": "POST", "/v1/logs/system": "POST", "/v1/logs/clear": "POST",
    "/v1/logs/manager": "POST", "/v1/files/list": "POST", "/v1/files/put": "POST",
    "/v1/files/data": "POST", "/v1/files/remove": "POST", "/v1/autostart": "POST",
    "/v1/manager": "GET", "/v1/crashes": "POST", "/v1/crashes/read": "POST",
    "/v1/crashes/clear": "POST", "/v1/keys": "GET", "/v1/keys/add": "POST",
    "/v1/keys/remove": "POST", "/v1/companion": "POST", "/v1/companion/event": "POST",
    "/v1/selftest": "GET", "/v1/theme": "GET",
  ]
  /** Routes whose body is a file, sent as `application/octet-stream`; every other body is text. */
  static let fileRoutes: Set<String> = ["/v1/upload", "/v1/files/data"]
  private static let door: Set<String> = ["/v1/nonce", "/v1/apps", "/v1/settings/read", "/v1/settings/set",
    "/v1/apps/icon", "/v1/wake", "/v1/logs/app", "/v1/logs/system", "/v1/logs/clear", "/v1/logs/manager", "/v1/autostart",
    "/v1/manager", "/v1/crashes", "/v1/crashes/read", "/v1/crashes/clear", "/v1/keys", "/v1/companion",
    "/v1/companion/event", "/v1/selftest", "/v1/theme"]
  private static let worker = Set(methods.keys).subtracting(["/v1/wake"])

  static func isUsbTarget(_ host: String) -> Bool {
    let bytes = Array(host.utf8)
    return bytes.count == 43 && host.hasPrefix("usb:") && host.hasSuffix(":worker") &&
      bytes[4..<36].allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
  static func checkUsb(host: String, method: String, route: String) throws {
    // /v1/wake too: with App Manager closed, the car's door has the cable (NBT Manager 0.37.0).
    guard isUsbTarget(host), methods[route] == method else { throw LinkError("not-allowed") }
  }

  /** Four decimal parts 0-255 without leading zeros, as the Kotlin pattern accepts. */
  static func ipv4(_ ip: String) -> [UInt32]? {
    let parts = ip.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return nil }
    var out: [UInt32] = []
    for p in parts {
      guard (1...3).contains(p.count), p.allSatisfy({ $0.isASCII && $0.isNumber }),
            p.count == 1 || p.first != "0", let v = UInt32(p), v <= 255 else { return nil }
      out.append(v)
    }
    return out
  }

  static func isPrivateIpv4(_ ip: String) -> Bool {
    guard let p = ipv4(ip) else { return false }
    return p[0] == 10 || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 192 && p[1] == 168)
  }

  /** Whether car address `ip` is on the phone's IPv4 link `local` / `prefix`, and is not `local`. */
  static func onCarLink(local: UInt32, prefix: Int, ip: String) -> Bool {
    guard (1...30).contains(prefix), let p = ipv4(ip) else { return false }
    let car = p.reduce(UInt32(0)) { ($0 << 8) | $1 }
    let mask = UInt32.max << UInt32(32 - prefix)
    return local != car && (local & mask) == (car & mask)
  }

  /** Throws `not-allowed` unless host, method and route are a permitted car request. */
  static func check(host: String, method: String, route: String, deskIp: String?) throws -> Target {
    guard let colon = host.lastIndex(of: ":"), colon > host.startIndex,
          let port = UInt16(host[host.index(after: colon)...]) else { throw LinkError("not-allowed") }
    let ip = String(host[..<colon])
    guard methods[route] == method else { throw LinkError("not-allowed") }
    // Debug desk car: the host worker and door on a workstation, on any unprivileged port.
    if ip == deskListener, let deskIp, isPrivateIpv4(deskIp), port >= 1024 {
      return Target(ip: deskIp, port: port, desk: true)
    }
    let routes: Set<String>
    switch port {
    case workerPort: routes = worker
    case doorPort: routes = door
    default: throw LinkError("not-allowed")
    }
    guard routes.contains(route), carAddresses.contains(ip) else { throw LinkError("not-allowed") }
    return Target(ip: ip, port: port, desk: false)
  }
}
