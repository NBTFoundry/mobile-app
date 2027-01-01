// SPDX-License-Identifier: MPL-2.0
import Darwin
import Foundation
import Network
import NetworkExtension

/** An interface with an IPv4 address on the link of one of the car's addresses. */
struct CarInterface: Equatable {
  let name: String
  let index: UInt32
  let carIp: String
}

/**
 * The car's Wi-Fi on iOS. When the phone is already on it (joined in Settings, or by another
 * app), it is used as it is. Otherwise the app joins with NEHotspotConfiguration (joinOnce:
 * iOS asks the driver, never saves it, and drops it about 15 s after the app leaves the screen)
 * and removes the configuration when it releases the network. iOS keeps the default route on
 * mobile data, so requests bind their sockets to this interface (CarSocket).
 */
final class CarNetwork {
  /** Long enough for the driver to answer iOS's join question. */
  static let joinMs = 60_000
  /** The address arrives a moment after iOS reports the join. */
  static let addressMs = 20_000
  static let probeMs: Int32 = 1_500

  /** Told "connected", "lost" (iOS dropped it) or "released"; no details. */
  var onState: ((String) -> Void)?
  private let lock = NSLock()
  private var held: (ssid: String, passphrase: String)?
  private var link: CarInterface?
  /** Bumped by release: a join still waiting sees it and fails with `cancelled`. */
  private var generation = 0
  private let monitor = NWPathMonitor()

  init() {
    monitor.pathUpdateHandler = { [weak self] _ in _ = self?.current() }
    monitor.start(queue: DispatchQueue(label: "carlink.path"))
  }

  deinit { monitor.cancel() }

  /** Blocking; returns the car's address on the network's link. */
  func join(ssid: String, passphrase: String) throws -> String {
    guard !ssid.isEmpty, ssid.utf8.count <= 32, (8...63).contains(passphrase.utf8.count),
          (ssid + passphrase).utf8.allSatisfy({ (0x20...0x7e).contains($0) }) else { throw LinkError("bad-request") }
    if let current = current() {
      let same = lock.locked { held.map { $0.ssid == ssid && $0.passphrase == passphrase } ?? true }
      if same { return current.carIp }
    }
    release()
    if let found = Self.interfaces().first(where: Self.answers) {
      set(found, held: nil)
      return found.carIp
    }
    let mine = lock.locked { () -> Int in
      held = (ssid, passphrase)
      return generation
    }
    try apply(ssid: ssid, passphrase: passphrase, generation: mine)
    let deadline = Date().addingTimeInterval(Double(Self.addressMs) / 1000)
    while Date() < deadline {
      if lock.locked({ generation }) != mine { _ = drop(); throw LinkError("cancelled") }
      if let found = Self.interfaces().first {
        set(found, held: (ssid, passphrase))
        return found.carIp
      }
      Thread.sleep(forTimeInterval: 0.25)
    }
    // iOS reports success even when the passphrase is wrong; no address means no join.
    _ = drop()
    throw LinkError("join-failed", cause: Self.addresses().isEmpty ? "no-address" : "other-address")
  }

  private func apply(ssid: String, passphrase: String, generation mine: Int) throws {
    let configuration = NEHotspotConfiguration(ssid: ssid, passphrase: passphrase, isWEP: false)
    configuration.joinOnce = true
    let done = DispatchSemaphore(value: 0)
    var failure: Error?
    NEHotspotConfigurationManager.shared.apply(configuration) { error in
      failure = error
      done.signal()
    }
    let deadline = Date().addingTimeInterval(Double(Self.joinMs) / 1000)
    while done.wait(timeout: .now() + 0.25) == .timedOut {
      if lock.locked({ generation }) != mine { _ = drop(); throw LinkError("cancelled") }
      if Date() > deadline { _ = drop(); throw LinkError("join-failed", cause: "no-answer") }
    }
    guard let failure = failure as NSError? else { return }
    if failure.domain == NEHotspotConfigurationErrorDomain,
       failure.code == NEHotspotConfigurationError.alreadyAssociated.rawValue { return }
    _ = drop()
    if failure.domain == NEHotspotConfigurationErrorDomain,
       failure.code == NEHotspotConfigurationError.userDenied.rawValue { throw LinkError("cancelled") }
    throw LinkError.join(domain: failure.domain, code: failure.code)
  }

  private func set(_ found: CarInterface, held joined: (ssid: String, passphrase: String)?) {
    lock.locked {
      link = found
      held = joined
    }
    onState?("connected")
  }

  /** The car's interface for the next request; one that went away is given up ("lost"). */
  func current() -> CarInterface? {
    guard let known = lock.locked({ link }) else { return nil }
    if Self.interfaces().contains(known) { return known }
    if drop() { onState?("lost") }
    return nil
  }

  /** Lets go of the network; a join still waiting fails with `cancelled`. */
  func release() {
    lock.locked { generation += 1 }
    if drop() { onState?("released") }
  }

  /** Forgets the network and removes the app's join; false when there was none. */
  private func drop() -> Bool {
    let (had, joined) = lock.locked { () -> (Bool, String?) in
      let had = link != nil
      let joined = held?.ssid
      link = nil
      held = nil
      return (had, joined)
    }
    if let joined { NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: joined) }
    return had
  }

  /** The worker or the door accepts a connection there. */
  private static func answers(_ candidate: CarInterface) -> Bool {
    [RouteGuard.workerPort, RouteGuard.doorPort].contains { port in
      (try? CarSocket(ip: candidate.carIp, port: port, interface: candidate.index, connectMs: probeMs,
                      replyMs: Int(probeMs))) != nil
    }
  }

  /** Interfaces (not cellular, VPN or loopback) with an address on a car address's link. */
  static func interfaces() -> [CarInterface] {
    addresses().flatMap { found in
      RouteGuard.carAddresses.filter { RouteGuard.onCarLink(local: found.local, prefix: found.prefix, ip: $0) }
        .map { CarInterface(name: found.name, index: if_nametoindex(found.name), carIp: $0) }
    }
  }

  /** The IPv4 addresses of the phone's interfaces, without cellular, VPN and loopback. */
  private static func addresses() -> [(name: String, local: UInt32, prefix: Int)] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0, let first else { return [] }
    defer { freeifaddrs(first) }
    var out: [(name: String, local: UInt32, prefix: Int)] = []
    for entry in sequence(first: first, next: { $0.pointee.ifa_next }) {
      let item = entry.pointee
      let flags = Int32(item.ifa_flags)
      guard let address = item.ifa_addr, let netmask = item.ifa_netmask,
            address.pointee.sa_family == sa_family_t(AF_INET),
            flags & IFF_UP != 0, flags & IFF_RUNNING != 0, flags & IFF_LOOPBACK == 0 else { continue }
      let name = String(cString: item.ifa_name)
      if ["utun", "pdp_ip", "ipsec", "awdl", "llw", "lo"].contains(where: name.hasPrefix) { continue }
      let local = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
      let mask = netmask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
      out.append((name: name, local: local, prefix: mask.nonzeroBitCount))
    }
    return out
  }
}

private extension NSLock {
  func locked<T>(_ body: () throws -> T) rethrows -> T {
    lock()
    defer { unlock() }
    return try body()
  }
}
