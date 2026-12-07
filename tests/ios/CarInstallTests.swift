// SPDX-License-Identifier: MPL-2.0
import Foundation
import Security

private func check(_ condition: @autoclosure () -> Bool, _ message: String) {
  if !condition() {
    fputs("FAIL: \(message)\n", stderr)
    exit(1)
  }
}

private func tlv(_ tag: UInt8, _ content: Data) -> Data {
  var out = Data([tag])
  let len = content.count
  if len < 0x80 {
    out.append(UInt8(len))
  } else {
    var bytes: [UInt8] = []
    var rem = len
    while rem > 0 {
      bytes.insert(UInt8(rem & 0xff), at: 0)
      rem >>= 8
    }
    out.append(UInt8(0x80 | bytes.count))
    out.append(contentsOf: bytes)
  }
  out.append(content)
  return out
}

private func spkiPem(fromPublicKey key: SecKey) -> String {
  var err: Unmanaged<CFError>?
  let pkcs1 = SecKeyCopyExternalRepresentation(key, &err)! as Data
  let algId = Data([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00])
  var bitContent = Data([0x00])
  bitContent.append(pkcs1)
  let spki = tlv(0x30, algId + tlv(0x03, bitContent))
  let b64 = spki.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
  return "-----BEGIN PUBLIC KEY-----\n\(b64)\n-----END PUBLIC KEY-----\n"
}

private func pkcs1Pem(fromPublicKey key: SecKey) -> String {
  var err: Unmanaged<CFError>?
  let pkcs1 = SecKeyCopyExternalRepresentation(key, &err)! as Data
  let b64 = pkcs1.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
  return "-----BEGIN RSA PUBLIC KEY-----\n\(b64)\n-----END RSA PUBLIC KEY-----\n"
}

private func generateRsa3072() -> (privateKey: SecKey, publicKey: SecKey) {
  let attrs: [CFString: Any] = [
    kSecAttrKeyType: kSecAttrKeyTypeRSA,
    kSecAttrKeySizeInBits: 3072,
    kSecPrivateKeyAttrs: [kSecAttrIsPermanent: false],
  ]
  var err: Unmanaged<CFError>?
  let priv = SecKeyCreateRandomKey(attrs as CFDictionary, &err)!
  let pub = SecKeyCopyPublicKey(priv)!
  return (priv, pub)
}

private func pack(
  privateKey: SecKey,
  host: Int = 1,
  version: String = "0.6.1",
  sequence: String = "6001",
  platform: String = "phone-js",
  extra: String = "",
  payloadData: Data = Data("return {host:1};\n".utf8)
) -> Data {
  let hash = CoreEnvelope.sha256Hex(payloadData)
  let manifest = "version=\(version)\nsequence=\(sequence)\nplatform=\(platform)\nhost=\(host)\nsize=\(payloadData.count)\nsha256=\(hash)\n\(extra)"
  let manifestBytes = Data(manifest.utf8)
  var header = Data("NBTCORE1".utf8)
  var mLen = UInt32(manifestBytes.count).bigEndian
  var sLen = UInt32(384).bigEndian
  withUnsafeBytes(of: &mLen) { header.append(contentsOf: $0) }
  withUnsafeBytes(of: &sLen) { header.append(contentsOf: $0) }
  let signed = header + manifestBytes
  var err: Unmanaged<CFError>?
  let signature = SecKeyCreateSignature(privateKey, .rsaSignatureMessagePKCS1v15SHA256, signed as CFData, &err)! as Data
  check(signature.count == 384, "RSA-3072 signature must be 384 bytes")
  return signed + signature + payloadData
}

/** CorePackages in a temporary folder: accepted copy, Documents leftover, refusal of a bad saved copy. */
private func corePackagesTests(pem: String, privateKey: SecKey) {
  let fm = FileManager.default
  let root = fm.temporaryDirectory.appendingPathComponent("nbt-core-\(UUID().uuidString)", isDirectory: true)
  defer { try? fm.removeItem(at: root) }
  let keys = root.appendingPathComponent("keys", isDirectory: true)
  let support = root.appendingPathComponent("support", isDirectory: true)
  let documents = root.appendingPathComponent("documents", isDirectory: true)
  try! fm.createDirectory(at: keys, withIntermediateDirectories: true)
  try! fm.createDirectory(at: documents, withIntermediateDirectories: true)
  try! pem.write(to: keys.appendingPathComponent("installer_core_public.pem"), atomically: true, encoding: .utf8)
  let bundle = Bundle(url: keys)!
  let store = { CorePackages(directory: support, legacy: documents, bundles: [bundle]) }
  func file(_ name: String, _ bytes: Data) -> URL {
    let url = root.appendingPathComponent(name)
    try! bytes.write(to: url)
    return url
  }
  let v601 = pack(privateKey: privateKey)
  let v600 = pack(privateKey: privateKey, version: "0.6.0", sequence: "6000")
  let v700 = pack(privateKey: privateKey, version: "0.7.0", sequence: "7000")
  let saved = support.appendingPathComponent("installer-core.nbtc")

  check((try? store().inspect(nil)) == nil, "no accepted core must be refused")
  check((try? store().accept(file("a.nbtc", v601), expected: CoreEnvelope.sha256Hex(v601))) != nil, "valid core must be accepted")
  check(fm.fileExists(atPath: saved.path), "accepted core must be kept in Application Support")
  check((try? store().inspect(nil))?["sequence"] as? Double == 6001, "accepted core must be read back")
  check((try? store().inspect(file("b.nbtc", v600))) == nil, "older core must be refused after acceptance")
  check((try? store().accept(file("c.nbtc", v700), expected: "00")) == nil, "wrong digest must be refused")

  var bad = try! Data(contentsOf: saved)
  bad[bad.count - 1] ^= 1
  try! bad.write(to: saved)
  check((try? store().inspect(nil)) == nil, "a saved core failing verification must be refused, not skipped")
  check((try? store().inspect(file("d.nbtc", v600))) == nil, "a bad saved core must not lower the floor")
  check((try? store().accept(file("e.nbtc", v600), expected: CoreEnvelope.sha256Hex(v600))) == nil,
        "a bad saved core must not be replaced by an older one")

  try! fm.removeItem(at: saved)
  try! v700.write(to: documents.appendingPathComponent("installer-core.nbtc"))
  check((try? store().inspect(nil))?["sequence"] as? Double == 7000, "a core left in Documents must be moved and kept")
  check(fm.fileExists(atPath: saved.path) && !fm.fileExists(atPath: documents.appendingPathComponent("installer-core.nbtc").path),
        "the Documents copy must move to Application Support")
  check((try? store().inspect(file("f.nbtc", v601))) == nil, "the moved core keeps its floor")
}

private func refused(_ bytes: Data, pem: String, floor: Int64 = 0, host: Int = 1, _ label: String) {
  do {
    _ = try CoreEnvelope.read(bytes: bytes, pem: pem, floor: floor, hostVersion: host)
    check(false, "accepted invalid package: \(label)")
  } catch {
    // Expected refusal.
  }
}

@main
struct CarInstallTests {
  static func main() {
    if CommandLine.arguments.count > 1 {
      let realPemPath = CommandLine.arguments[1]
      let realPem = try! String(contentsOfFile: realPemPath, encoding: .utf8)
      let realKey = try? CoreEnvelope.parsePublicKey(realPem)
      check(realKey != nil, "real installer_core_public.pem must parse on Apple Security")
    }

    let pair = generateRsa3072()
    let pem = spkiPem(fromPublicKey: pair.publicKey)
    let rawPem = pkcs1Pem(fromPublicKey: pair.publicKey)
    let valid = pack(privateKey: pair.privateKey)

    let env = try? CoreEnvelope.read(bytes: valid, pem: pem, floor: 6001, hostVersion: 1)
    check(env?.sequence == 6001 && env?.source == "return {host:1};\n", "valid SPKI package must verify")
    let envRaw = try? CoreEnvelope.read(bytes: valid, pem: rawPem, floor: 6001, hostVersion: 1)
    check(envRaw?.sequence == 6001, "valid PKCS#1 package must verify")

    refused(valid, pem: pem, floor: 6002, "rollback floor")
    refused(valid, pem: pem, floor: 0, host: 2, "wrong host")
    refused(pack(privateKey: pair.privateKey, platform: "desktop"), pem: pem, "wrong platform")

    for at in [0, 8, 12, 16, valid.count - 1] {
      var bad = valid
      bad[at] ^= 1
      refused(bad, pem: pem, "tamper at \(at)")
    }
    refused(Data(valid.prefix(20)), pem: pem, "truncated")
    refused(Data(count: CoreEnvelope.maxBytes + 1), pem: pem, "oversized")

    let other = generateRsa3072()
    refused(valid, pem: spkiPem(fromPublicKey: other.publicKey), "wrong key")
    refused(pack(privateKey: pair.privateKey, extra: "host=1\n"), pem: pem, "extra manifest line")
    refused(pack(privateKey: pair.privateKey, sequence: "6002"), pem: pem, "mismatched sequence")
    refused(pack(privateKey: pair.privateKey, sequence: "06001"), pem: pem, "leading zero sequence")
    refused(pack(privateKey: pair.privateKey, payloadData: Data([0xff, 0xfe, 0xfd])), pem: pem, "invalid UTF-8")
    refused(pack(privateKey: pair.privateKey, payloadData: Data([0x61, 0x00, 0x62])), pem: pem, "NUL byte")

    corePackagesTests(pem: pem, privateKey: pair.privateKey)

    // Network selection tests.
    let usb = InterfaceSnapshot(name: "en3", index: 7, addresses: [InterfaceAddress(ip: "169.254.12.34", prefix: 16)])
    let wifi = InterfaceSnapshot(name: "en0", index: 4, addresses: [InterfaceAddress(ip: "192.168.16.100", prefix: 24)])
    let vpn = InterfaceSnapshot(name: "utun2", index: 9, addresses: [InterfaceAddress(ip: "10.8.0.2", prefix: 24)])
    let usbDown = InterfaceSnapshot(name: "en3", index: 7, addresses: [])

    let wiredRes = selectInstallNetwork(
      interfaces: [vpn, wifi, usb],
      path: PathSnapshot(wiredNames: ["en3"], wifiNames: ["en0"], cellularSatisfied: false, wifiSatisfied: true)
    )
    check(
      wiredRes == .success(SelectedCarNetwork(
        name: "en3", index: 7, addresses: [InterfaceAddress(ip: "169.254.12.34", prefix: 16)],
        cable: true, mobileData: true
      )),
      "wired USB Ethernet must beat Wi-Fi and keep internet flag"
    )

    let wifiRes = selectInstallNetwork(
      interfaces: [vpn, wifi],
      path: PathSnapshot(wiredNames: [], wifiNames: ["en0"], cellularSatisfied: true, wifiSatisfied: false)
    )
    check(
      wifiRes == .success(SelectedCarNetwork(
        name: "en0", index: 4, addresses: [InterfaceAddress(ip: "192.168.16.100", prefix: 24)],
        cable: false, mobileData: true
      )),
      "Wi-Fi ENET must be picked when no wired interface is up"
    )

    let noAddrRes = selectInstallNetwork(
      interfaces: [vpn, usbDown],
      path: PathSnapshot(wiredNames: ["en3"], wifiNames: [], cellularSatisfied: true, wifiSatisfied: false)
    )
    check(noAddrRes == .failure(.noAddress), "unaddressed wired interface must return no-address")

    let noWifiRes = selectInstallNetwork(
      interfaces: [vpn],
      path: PathSnapshot(wiredNames: [], wifiNames: [], cellularSatisfied: true, wifiSatisfied: false)
    )
    check(noWifiRes == .failure(.noWifi), "only VPN/cellular interfaces must return no-wifi")

    print("CarInstallTests: all passed")
  }
}
