// SPDX-License-Identifier: MPL-2.0
import Foundation

enum Body {
  case text(String)
  case upload(URL, Int64)
}
