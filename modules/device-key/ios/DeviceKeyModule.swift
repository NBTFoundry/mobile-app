// SPDX-License-Identifier: MPL-2.0
import ExpoModulesCore
import Foundation
import Security

/**
 * One P-256 signing key per car in the Secure Enclave (a software key in the Keychain where
 * there is none: the simulator), usable only while the phone is unlocked and never leaving
 * this device. The module signs only the Wi-Fi and USB request domains. Errors are fixed codes.
 */
public class DeviceKeyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("create") { (alias: String) -> [String: Any] in
      let tag = try Self.tag(alias)
      Self.delete(tag)
      let protection = try Self.generate(tag)
      return ["publicKey": try Self.publicKeyHex(try Self.privateKey(tag)), "protection": protection]
    }

    AsyncFunction("publicKey") { (alias: String) -> String? in
      let tag = try Self.tag(alias)
      guard let key = Self.find(tag) else { return nil }
      return try Self.publicKeyHex(key)
    }

    AsyncFunction("sign") { (alias: String, text: String) -> String in
      guard RequestText.valid(text) else { throw Self.fail("ERR_KEY_TEXT") }
      let key = try Self.privateKey(try Self.tag(alias))
      var error: Unmanaged<CFError>?
      guard let data = text.data(using: .ascii),
            let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error)
      else { throw Self.fail("ERR_KEY_LOCKED") }
      // DER, as Android's SHA256withECDSA gives it and the car checks it.
      return Hex.encode(signature as Data)
    }

    AsyncFunction("remove") { (alias: String) in
      Self.delete(try Self.tag(alias))
    }

    AsyncFunction("removeAll") {
      Self.deleteAll()
    }
  }

  static func fail(_ code: String) -> Exception {
    Exception(name: code, description: code, code: code)
  }

  private static func tag(_ alias: String) throws -> Data {
    guard RequestText.validAlias(alias) else { throw fail("ERR_KEY_ALIAS") }
    return Data("nbtmgr-\(alias)".utf8)
  }

  private static func query(_ tag: Data) -> [CFString: Any] {
    [kSecClass: kSecClassKey, kSecAttrApplicationTag: tag, kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
     kSecAttrKeyClass: kSecAttrKeyClassPrivate]
  }

  private static func find(_ tag: Data) -> SecKey? {
    var q = query(tag)
    q[kSecReturnRef] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let item,
          CFGetTypeID(item) == SecKeyGetTypeID() else { return nil }
    return (item as! SecKey)
  }

  private static func privateKey(_ tag: Data) throws -> SecKey {
    guard let key = find(tag) else { throw fail("ERR_KEY_MISSING") }
    return key
  }

  private static func delete(_ tag: Data) {
    SecItemDelete(query(tag) as CFDictionary)
  }

  private static func deleteAll() {
    let q: [CFString: Any] = [
      kSecClass: kSecClassKey,
      kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeyClass: kSecAttrKeyClassPrivate,
      kSecMatchLimit: kSecMatchLimitAll,
      kSecReturnAttributes: true,
    ]
    var items: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &items) == errSecSuccess,
          let list = items as? [[String: Any]] else { return }
    let prefix = Data("nbtmgr-".utf8)
    for entry in list {
      if let tag = entry[kSecAttrApplicationTag as String] as? Data, tag.starts(with: prefix) {
        delete(tag)
      }
    }
  }

  /** The Secure Enclave first; a software key only where it is missing. */
  private static func generate(_ tag: Data) throws -> String {
    for enclave in [true, false] {
      var error: Unmanaged<CFError>?
      guard let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, enclave ? .privateKeyUsage : [], &error) else { continue }
      var attributes: [CFString: Any] = [
        kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits: 256,
        kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag,
                              kSecAttrAccessControl: access] as [CFString: Any],
      ]
      if enclave { attributes[kSecAttrTokenID] = kSecAttrTokenIDSecureEnclave }
      // The Secure Enclave is a separate secure processor: StrongBox's counterpart.
      if SecKeyCreateRandomKey(attributes as CFDictionary, &error) != nil { return enclave ? "strongbox" : "software" }
    }
    throw fail("ERR_KEY_CREATE")
  }

  /** 04 || X || Y, 65 bytes, as Android reports it. */
  private static func publicKeyHex(_ key: SecKey) throws -> String {
    var error: Unmanaged<CFError>?
    guard let pub = SecKeyCopyPublicKey(key),
          let raw = SecKeyCopyExternalRepresentation(pub, &error) as Data?,
          raw.count == 65, raw.first == 4 else { throw fail("ERR_KEY_MISSING") }
    return Hex.encode(raw)
  }
}
