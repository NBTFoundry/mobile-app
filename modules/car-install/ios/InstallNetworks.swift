// SPDX-License-Identifier: MPL-2.0
import Darwin
import Foundation
import Network

struct HeldInstallNetwork {
  let carIndex: UInt64
  let addresses: [(String, UInt8)]
  let mobileData: Bool
  let cable: Bool
}

/** Discovers the iOS car interface (USB Ethernet adapter or Wi-Fi ENET) and internet status. */
final class InstallNetworks {
  private static let retryLimit = 12
  private static let retryDelay: TimeInterval = 0.25

  func acquire(networkOrder: [String]?, detail: (String) -> Void) throws -> HeldInstallNetwork {
    detail("Checking iOS car network interfaces.")
    for attempt in 0..<Self.retryLimit {
      let path = snapshotPath()
      let interfaces = snapshotInterfaces()
      switch selectInstallNetwork(interfaces: interfaces, path: path, networkOrder: networkOrder) {
      case .success(let selected):
        detail("Selected car network: \(selected.cable ? "ethernet" : "wifi").")
        return HeldInstallNetwork(
          carIndex: UInt64(selected.index),
          addresses: selected.addresses.map { ($0.ip, $0.prefix) },
          mobileData: selected.mobileData,
          cable: selected.cable
        )
      case .failure(let code):
        if code == "no-address" && attempt + 1 < Self.retryLimit {
          Thread.sleep(forTimeInterval: Self.retryDelay)
          continue
        }
        detail(code == "no-address" ? "Car interface has no IPv4 address." : "No car network interface was available.")
        throw InstallError(code: code)
      }
    }
    throw InstallError(code: "no-wifi")
  }

  private func snapshotPath() -> PathSnapshot {
    let monitor = NWPathMonitor()
    let semaphore = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var snapshot = PathSnapshot(wiredNames: [], wifiNames: [], cellularSatisfied: false, wifiSatisfied: false)
    var done = false

    monitor.pathUpdateHandler = { path in
      let wired = Set(path.availableInterfaces.filter { $0.type == .wiredEthernet }.map(\.name))
      let wifi = Set(path.availableInterfaces.filter { $0.type == .wifi }.map(\.name))
      let cellular = path.availableInterfaces.contains { $0.type == .cellular } && path.status == .satisfied
      let wifiSat = path.usesInterfaceType(.wifi) && path.status == .satisfied
      lock.lock()
      let shouldSignal = !done
      if shouldSignal {
        snapshot = PathSnapshot(wiredNames: wired, wifiNames: wifi, cellularSatisfied: cellular, wifiSatisfied: wifiSat)
        done = true
      }
      lock.unlock()
      if shouldSignal { semaphore.signal() }
    }

    let queue = DispatchQueue(label: "carinstall.path")
    monitor.start(queue: queue)
    _ = semaphore.wait(timeout: .now() + 0.3)
    monitor.cancel()
    return lock.withLock { snapshot }
  }

  private func snapshotInterfaces() -> [InterfaceSnapshot] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0, let first else { return [] }
    defer { freeifaddrs(first) }

    var order: [String] = []
    var indexes: [String: UInt32] = [:]
    var addresses: [String: [InterfaceAddress]] = [:]

    for entry in sequence(first: first, next: { $0.pointee.ifa_next }) {
      let item = entry.pointee
      let flags = Int32(item.ifa_flags)
      guard (flags & IFF_UP) != 0, (flags & IFF_RUNNING) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
      let name = String(cString: item.ifa_name)
      let index = if_nametoindex(name)
      guard index > 0 else { continue }
      if indexes[name] == nil {
        order.append(name)
        indexes[name] = index
        addresses[name] = []
      }
      guard let addr = item.ifa_addr, let mask = item.ifa_netmask,
            addr.pointee.sa_family == sa_family_t(AF_INET) else { continue }
      var sinAddr = addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
      var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
      guard inet_ntop(AF_INET, &sinAddr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil else { continue }
      let ip = String(cString: buf)
      let netmask = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
      let prefix = UInt8(netmask.nonzeroBitCount)
      addresses[name]?.append(InterfaceAddress(ip: ip, prefix: prefix))
    }

    return order.compactMap { name in
      guard let index = indexes[name] else { return nil }
      return InterfaceSnapshot(name: name, index: index, addresses: addresses[name] ?? [])
    }
  }
}

private extension NSLock {
  func withLock<T>(_ body: () -> T) -> T {
    lock()
    defer { unlock() }
    return body()
  }
}
