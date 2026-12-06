// SPDX-License-Identifier: MPL-2.0
import CommonCrypto
import Foundation
import Security

enum CoreEnvelopeError: Error {
  case invalid
}

struct InstallError: Error {
  let code: String
}

/** A verified snapshot of signed action code; refuses invalid keys, signatures, manifests, or encoding. */
struct CoreEnvelope {
  static let maxBytes = 2 * 1024 * 1024
  private static let magic = Data("NBTCORE1".utf8)
  private static let manifestNames = ["version", "sequence", "platform", "host", "size", "sha256"]
  private static let rsaAlgId: [UInt8] = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]

  let bytes: Data
  let source: String
  let version: String
  let sequence: Int64
  let host: Int

  static func read(bytes: Data, pem: String, floor: Int64, hostVersion: Int) throws -> CoreEnvelope {
    guard bytes.count >= 401, bytes.count <= maxBytes, bytes.prefix(8) == magic else {
      throw CoreEnvelopeError.invalid
    }
    let manifestSize = Int(readUInt32BE(bytes, at: 8))
    let signatureSize = Int(readUInt32BE(bytes, at: 12))
    guard (1...4096).contains(manifestSize), signatureSize == 384 else {
      throw CoreEnvelopeError.invalid
    }
    let end = 16 + manifestSize
    let payload = end + signatureSize
    guard payload < bytes.count else { throw CoreEnvelopeError.invalid }

    let key = try parsePublicKey(pem)
    var verifyError: Unmanaged<CFError>?
    let signed = Data(bytes[0..<end]) as CFData
    let signature = Data(bytes[end..<payload]) as CFData
    guard SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256, signed, signature, &verifyError) else {
      throw CoreEnvelopeError.invalid
    }

    let manifestData = bytes[16..<end]
    guard manifestData.last == 0x0a,
          manifestData.allSatisfy({ $0 == 0x0a || (0x20...0x7e).contains($0) }),
          let manifest = String(data: Data(manifestData), encoding: .ascii) else {
      throw CoreEnvelopeError.invalid
    }
    let lines = manifest.dropLast().split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    guard lines.count == manifestNames.count else { throw CoreEnvelopeError.invalid }
    var fields: [String] = []
    for (line, name) in zip(lines, manifestNames) {
      let prefix = "\(name)="
      guard line.hasPrefix(prefix) else { throw CoreEnvelopeError.invalid }
      fields.append(String(line.dropFirst(prefix.count)))
    }

    guard let versionParts = parseVersion(fields[0]),
          let sequence = parseSequence(fields[1]),
          sequence == versionParts[0] * 1_000_000 + versionParts[1] * 1_000 + versionParts[2],
          sequence >= floor,
          fields[2] == "phone-js",
          fields[3] == String(hostVersion) else {
      throw CoreEnvelopeError.invalid
    }

    let payloadData = Data(bytes[payload..<bytes.count])
    guard fields[4] == String(payloadData.count),
          fields[5] == sha256Hex(payloadData),
          let source = String(data: payloadData, encoding: .utf8),
          !source.contains("\0") else {
      throw CoreEnvelopeError.invalid
    }
    return CoreEnvelope(bytes: bytes, source: source, version: fields[0], sequence: sequence, host: hostVersion)
  }

  static func sha256Hex(_ data: Data) -> String {
    var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    data.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG(data.count), &digest) }
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  static func parsePublicKey(_ pem: String) throws -> SecKey {
    let trimmed = pem.trimmingCharacters(in: .whitespacesAndNewlines)
    let isPkcs1 = trimmed.contains("-----BEGIN RSA PUBLIC KEY-----")
    let body = trimmed
      .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
      .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
      .replacingOccurrences(of: "-----BEGIN RSA PUBLIC KEY-----", with: "")
      .replacingOccurrences(of: "-----END RSA PUBLIC KEY-----", with: "")
      .components(separatedBy: .whitespacesAndNewlines)
      .joined()
    guard let der = Data(base64Encoded: body), !der.isEmpty else { throw CoreEnvelopeError.invalid }

    // SecKeyCreateWithData expects PKCS#1 RSAPublicKey DER; unwrap X.509 SPKI when given a PUBLIC KEY PEM.
    let pkcs1 = isPkcs1 ? der : try unwrapSpkiRsa(der)
    let attrs: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic]
    var keyError: Unmanaged<CFError>?
    guard let key = SecKeyCreateWithData(pkcs1 as CFData, attrs as CFDictionary, &keyError),
          SecKeyGetBlockSize(key) == 384,
          let info = SecKeyCopyAttributes(key) as? [CFString: Any],
          (info[kSecAttrKeySizeInBits] as? Int) == 3072 else {
      throw CoreEnvelopeError.invalid
    }
    return key
  }

  private static func unwrapSpkiRsa(_ der: Data) throws -> Data {
    let outer = try readTlv(der, at: 0, tag: 0x30)
    guard outer.end == der.count else { throw CoreEnvelopeError.invalid }
    var cursor = outer.contentStart
    let algEnd = cursor + rsaAlgId.count
    guard algEnd <= outer.end, Array(der[cursor..<algEnd]) == rsaAlgId else {
      throw CoreEnvelopeError.invalid
    }
    cursor = algEnd
    let bitString = try readTlv(der, at: cursor, tag: 0x03)
    guard bitString.end == outer.end,
          bitString.contentStart < bitString.end,
          der[bitString.contentStart] == 0x00 else {
      throw CoreEnvelopeError.invalid
    }
    return Data(der[(bitString.contentStart + 1)..<bitString.end])
  }

  private static func readTlv(_ data: Data, at offset: Int, tag: UInt8) throws -> (contentStart: Int, end: Int) {
    guard offset + 2 <= data.count, data[offset] == tag else { throw CoreEnvelopeError.invalid }
    let lenByte = data[offset + 1]
    if lenByte < 0x80 {
      let start = offset + 2
      let end = start + Int(lenByte)
      guard end <= data.count else { throw CoreEnvelopeError.invalid }
      return (start, end)
    }
    let count = Int(lenByte & 0x7f)
    guard (1...4).contains(count), offset + 2 + count <= data.count else { throw CoreEnvelopeError.invalid }
    var length = 0
    for i in 0..<count {
      let b = data[offset + 2 + i]
      if i == 0 && b == 0 { throw CoreEnvelopeError.invalid }
      length = (length << 8) | Int(b)
    }
    guard length >= 0x80 else { throw CoreEnvelopeError.invalid }
    let start = offset + 2 + count
    let end = start + length
    guard end <= data.count else { throw CoreEnvelopeError.invalid }
    return (start, end)
  }

  private static func readUInt32BE(_ data: Data, at offset: Int) -> UInt32 {
    (UInt32(data[offset]) << 24)
      | (UInt32(data[offset + 1]) << 16)
      | (UInt32(data[offset + 2]) << 8)
      | UInt32(data[offset + 3])
  }

  private static func parseVersion(_ value: String) -> [Int64]? {
    let parts = value.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    guard parts.count == 3 else { return nil }
    var out: [Int64] = []
    for part in parts {
      guard !part.isEmpty, part.count <= 3, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
            part == "0" || !part.hasPrefix("0"), let n = Int64(part) else { return nil }
      out.append(n)
    }
    return out
  }

  private static func parseSequence(_ value: String) -> Int64? {
    guard !value.isEmpty, value.count <= 9, !value.hasPrefix("0"),
          value.allSatisfy(\.isASCII), value.allSatisfy(\.isNumber) else { return nil }
    return Int64(value)
  }
}
