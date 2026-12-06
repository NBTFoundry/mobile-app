// SPDX-License-Identifier: MPL-2.0
import Foundation

struct InterfaceAddress: Equatable {
  let ip: String
  let prefix: UInt8
}

struct InterfaceSnapshot: Equatable {
  let name: String
  let index: UInt32
  let addresses: [InterfaceAddress]
}

struct PathSnapshot: Equatable {
  let wiredNames: Set<String>
  let wifiNames: Set<String>
  let cellularSatisfied: Bool
  let wifiSatisfied: Bool
}

struct SelectedCarNetwork: Equatable {
  let name: String
  let index: UInt32
  let addresses: [InterfaceAddress]
  let cable: Bool
  let mobileData: Bool
}

private let excludedPrefixes = ["utun", "pdp_ip", "ipsec", "awdl", "llw", "lo", "anpi", "bridge", "ap", "XHC"]

private func isExcluded(_ name: String) -> Bool {
  excludedPrefixes.contains(where: name.hasPrefix)
}

private func isLocalCarAddress(_ ip: String) -> Bool {
  if ip.hasPrefix("169.254.") || ip.hasPrefix("10.") || ip.hasPrefix("192.168.") { return true }
  let parts = ip.split(separator: ".")
  guard parts.count == 4, parts[0] == "172", let second = Int(parts[1]) else { return false }
  return (16...31).contains(second)
}

enum NetworkSelectionError: String, Error, Equatable {
  case noAddress = "no-address"
  case noWifi = "no-wifi"
}

/** Pure car-interface selection for iOS wired USB Ethernet adapters and Wi-Fi ENET adapters. */
func selectInstallNetwork(
  interfaces: [InterfaceSnapshot],
  path: PathSnapshot,
  networkOrder: [String]? = nil
) -> Result<SelectedCarNetwork, NetworkSelectionError> {
  let valid = interfaces.filter { $0.index > 0 && !isExcluded($0.name) }

  let wiredAll = valid.filter {
    path.wiredNames.contains($0.name)
      || ($0.name.hasPrefix("en") && $0.name != "en0" && !path.wifiNames.contains($0.name))
  }
  let wifiAll = valid.filter {
    path.wifiNames.contains($0.name)
      || ($0.name == "en0" && !path.wiredNames.contains($0.name))
  }

  let usable: (InterfaceSnapshot) -> [InterfaceAddress] = {
    $0.addresses.filter { (8...30).contains($0.prefix) }
  }

  let wiredReady = wiredAll.filter { !usable($0).isEmpty }.sorted { a, b in
    let aPath = path.wiredNames.contains(a.name) ? 0 : 1
    let bPath = path.wiredNames.contains(b.name) ? 0 : 1
    if aPath != bPath { return aPath < bPath }
    let aLocal = usable(a).contains { isLocalCarAddress($0.ip) } ? 0 : 1
    let bLocal = usable(b).contains { isLocalCarAddress($0.ip) } ? 0 : 1
    if aLocal != bLocal { return aLocal < bLocal }
    return a.index < b.index
  }

  let wifiReady = wifiAll.filter { !usable($0).isEmpty }.sorted { a, b in
    let aPath = path.wifiNames.contains(a.name) ? 0 : 1
    let bPath = path.wifiNames.contains(b.name) ? 0 : 1
    if aPath != bPath { return aPath < bPath }
    let aLocal = usable(a).contains { isLocalCarAddress($0.ip) } ? 0 : 1
    let bLocal = usable(b).contains { isLocalCarAddress($0.ip) } ? 0 : 1
    if aLocal != bLocal { return aLocal < bLocal }
    return a.index < b.index
  }

  let order = networkOrder ?? ["tethered", "ethernet", "interface", "wifi"]
  let wifiPos = order.firstIndex(of: "wifi") ?? Int.max
  let wiredPos = order.firstIndex(where: { $0 == "tethered" || $0 == "ethernet" || $0 == "interface" }) ?? Int.max
  let cableFirst = wiredPos <= wifiPos

  let pickWired: () -> SelectedCarNetwork? = {
    guard let chosen = wiredReady.first else { return nil }
    return SelectedCarNetwork(
      name: chosen.name,
      index: chosen.index,
      addresses: usable(chosen),
      cable: true,
      mobileData: path.cellularSatisfied || path.wifiSatisfied
    )
  }

  let pickWifi: () -> SelectedCarNetwork? = {
    guard let chosen = wifiReady.first else { return nil }
    return SelectedCarNetwork(
      name: chosen.name,
      index: chosen.index,
      addresses: usable(chosen),
      cable: false,
      mobileData: path.cellularSatisfied
    )
  }

  if let selected = cableFirst ? (pickWired() ?? pickWifi()) : (pickWifi() ?? pickWired()) {
    return .success(selected)
  }
  if !wiredAll.isEmpty || !wifiAll.isEmpty {
    return .failure(.noAddress)
  }
  return .failure(.noWifi)
}
