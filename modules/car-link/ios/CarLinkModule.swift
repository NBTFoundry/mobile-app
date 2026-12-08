// SPDX-License-Identifier: MPL-2.0
import ExpoModulesCore
import Foundation
import Security

struct LinkRequest: Record {
  @Field var host: String = ""
  @Field var method: String = ""
  @Field var route: String = ""
  @Field var headers: [String: String] = [:]
  @Field var text: String? = nil
  @Field var fileUri: String? = nil
  @Field var size: Double = 0
  @Field var progressId: String? = nil
  /** A log route: a 200 reply is saved under this name (CarLog). */
  @Field var saveAs: String? = nil
}

/**
 * Sends allow-listed requests through bound car Wi-Fi sockets or a USB stream.
 * Errors reach JavaScript as fixed codes only; nothing here logs.
 */
public class CarLinkModule: Module {
  /** One request at a time: nonces are single use. */
  private let requests = DispatchQueue(label: "carlink.request")
  private let joins = DispatchQueue(label: "carlink.join")
  private let lock = NSLock()
  private var deskIp: String?
  /** Uploads to stop, by progress id: the next progress step ends the request ("stopped"). */
  private var stopped = Set<String>()
  private var made: CarNetwork?
  private let usb = UsbListener()
  /** Made on first use, under the lock: join, release and requests reach it from different queues. */
  private var network: CarNetwork {
    lock.lock()
    defer { lock.unlock() }
    if let made { return made }
    let n = CarNetwork()
    n.onState = { [weak self] state in self?.sendEvent("onNetwork", ["state": state]) }
    made = n
    return n
  }

  private static func fail(_ e: LinkError) -> Exception {
    Exception(name: "ERR_LINK", description: e.code, code: "ERR_LINK")
  }

  private static func reject(_ promise: Promise, _ error: Error) {
    promise.reject(fail(error as? LinkError ?? LinkError("io")))
  }

  /** Development-signed builds only (get-task-allow): store and TestFlight builds never are. The
   * simulator has no provisioning profile; nothing built for it reaches a phone. */
  private static let debuggable: Bool = {
    #if targetEnvironment(simulator)
    return true
    #else
    guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
          let data = FileManager.default.contents(atPath: path) else { return false }
    let text = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\\s", with: "", options: .regularExpression)
    return text.contains("<key>get-task-allow</key><true/>")
    #endif
  }()

  public func definition() -> ModuleDefinition {
    Name("CarLink")
    Events("onProgress", "onNetwork")

    OnCreate {
      if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
        try? LocalFiles.excludeFromBackup(docs.absoluteString)
      }
    }

    Function("excludeFromBackup") { (uri: String) in
      try? LocalFiles.excludeFromBackup(uri)
    }

    AsyncFunction("join") { (ssid: String, passphrase: String, promise: Promise) in
      self.joins.async {
        do { promise.resolve(try self.network.join(ssid: ssid, passphrase: passphrase)) } catch { Self.reject(promise, error) }
      }
    }

    Function("usbAvailable") { true }
    // Reads files of any size for the car (the limits are the app's and the car's).
    Function("filesAnySize") { true }
    Function("closeUsb") { self.usb.close() }
    AsyncFunction("openUsb") { (expected: String?, promise: Promise) in
      self.requests.async {
        do { promise.resolve(try self.usb.open(expected)) } catch { Self.reject(promise, error) }
      }
    }
    OnDestroy { self.usb.stop() }

    Function("release") {
      self.network.release()
    }

    /** Debug builds only: the host worker on a workstation stands in for the car. */
    Function("setDeskIp") { (ip: String?) in
      if let ip, !Self.debuggable || !RouteGuard.isPrivateIpv4(ip) { throw Self.fail(LinkError("not-allowed")) }
      self.lock.lock()
      self.deskIp = ip
      self.lock.unlock()
    }

    /** This app as installed: its version name and build number, for About. */
    Function("appVersion") { () -> [String: Any] in
      let info = Bundle.main.infoDictionary ?? [:]
      return ["name": info["CFBundleShortVersionString"] as? String ?? "",
              "code": Double(info["CFBundleVersion"] as? String ?? "") ?? 0]
    }

    Function("randomHex") { (bytes: Int) -> String in
      var out = Data(count: min(max(bytes, 1), 32))
      let ok = out.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
      if ok != errSecSuccess { throw Self.fail(LinkError("io")) }
      return LocalFiles.hex(out)
    }

    AsyncFunction("readRange") { (uri: String, offset: Double, length: Int) -> String in
      guard offset.isFinite, offset >= 0, offset <= 9_007_199_254_740_991, offset.rounded() == offset else { throw LinkError("file") }
      return LocalFiles.hex(try LocalFiles.readRange(uri, offset: Int64(offset), length: length))
    }

    AsyncFunction("inspect") { (uri: String, headSize: Int, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let (size, sha256, head) = try LocalFiles.inspect(uri, headSize: min(max(headSize, 0), 4096))
          promise.resolve(["size": Double(size), "sha256": sha256, "head": LocalFiles.hex(head)])
        } catch {
          Self.reject(promise, error)
        }
      }
    }

    Function("cancel") { (progressId: String) in
      self.lock.lock()
      self.stopped.insert(progressId)
      self.lock.unlock()
    }

    AsyncFunction("request") { (r: LinkRequest, promise: Promise) in
      self.requests.async {
        do { promise.resolve(try self.send(r)) } catch { Self.reject(promise, error) }
      }
    }
  }

  private func takeStopped(_ id: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped.remove(id) != nil
  }

  private func send(_ r: LinkRequest) throws -> [String: Any] {
    lock.lock()
    let desk = deskIp
    lock.unlock()
    let cable = RouteGuard.isUsbTarget(r.host)
    if cable { try RouteGuard.checkUsb(host: r.host, method: r.method, route: r.route) }
    let target = cable ? nil : try RouteGuard.check(host: r.host, method: r.method, route: r.route, deskIp: desk)
    var interface: UInt32?
    if let target, !target.desk {
      guard let current = network.current(), current.carIp == target.ip else { throw LinkError("no-network") }
      interface = current.index
    }
    var body: Body?
    if let uri = r.fileUri {
      if !RouteGuard.fileRoutes.contains(r.route) || r.text != nil { throw LinkError("bad-request") }
      let file = try LocalFiles.resolve(uri)
      let size = LocalFiles.size(file)
      if size != Int64(r.size) { throw LinkError("file") }
      body = .upload(file, size)
    } else if let text = r.text {
      if RouteGuard.fileRoutes.contains(r.route) || text.utf16.count > 2048 { throw LinkError("bad-request") }
      body = .text(text)
    }
    if (r.method == "POST") != (body != nil) { throw LinkError("bad-request") }
    if r.saveAs != nil && !CarLog.routes.contains(r.route) { throw LinkError("bad-request") }
    let saved = try r.saveAs.map(CarLog.file)
    let part = saved.map { URL(fileURLWithPath: $0.path + ".part") }
    defer {
      if let part { try? FileManager.default.removeItem(at: part) }
      if let id = r.progressId { _ = takeStopped(id) }
    }
    let progress: (Int64, Int64) throws -> Void = { sent, total in
      guard let id = r.progressId else { return }
      if self.takeStopped(id) { throw LinkError("stopped") }
      self.sendEvent("onProgress", ["id": id, "sent": Double(sent), "total": Double(total)])
    }
    let response: CarResponse
    if cable {
      response = try UsbHttp.send(usb.channel(r.host), host: r.host, method: r.method, route: r.route,
        headers: r.headers, body: body, save: part, progress: progress)
    } else {
      response = try CarHttp.send(target: target!, interface: interface, host: r.host, method: r.method,
                                    route: r.route, headers: r.headers, body: body, save: part, progress: progress)
    }
    let nonce: Any = response.nonce ?? NSNull()
    guard let saved, let part, let size = response.saved else {
      return ["status": response.status, "nonce": nonce, "body": response.body]
    }
    do {
      try? FileManager.default.removeItem(at: saved)
      try FileManager.default.moveItem(at: part, to: saved)
    } catch {
      throw LinkError("file")
    }
    return ["status": response.status, "nonce": nonce, "body": "",
            "saved": ["uri": saved.absoluteString, "size": Double(size), "tail": CarLog.tail(saved)]]
  }
}
