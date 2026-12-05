// SPDX-License-Identifier: MPL-2.0
import Foundation

/** The only text the device key signs: NBT-REQ-1 and NBT-REQ-USB-1 (PROTOCOL.md, request signatures). */
enum RequestText {
  private static let request = "(GET|POST)\\n/v1/[a-z/]{1,24}\\n"
  private static let pattern = try! NSRegularExpression(pattern:
    "\\A(?:NBT-REQ-1\\n" + request + "[0-9]{1,3}(\\.[0-9]{1,3}){3}:[0-9]{1,5}\\n|" +
    "NBT-REQ-USB-1\\n" + request + "usb:[0-9a-f]{32}:worker\\n)" +
    "[0-9a-f]{64}\\n(0|[1-9][0-9]{0,19})\\n[0-9a-f]{64}\\n\\z")
  private static let alias = try! NSRegularExpression(pattern: "\\Acar-[0-9a-f]{16}\\z")

  static func valid(_ text: String) -> Bool {
    text.utf8.count <= 512 && whole(pattern, text)
  }

  static func validAlias(_ text: String) -> Bool { whole(alias, text) }

  private static func whole(_ regex: NSRegularExpression, _ text: String) -> Bool {
    let range = NSRange(text.startIndex..., in: text)
    return regex.firstMatch(in: text, range: range)?.range == range
  }
}

enum Hex {
  static func encode(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }
}
