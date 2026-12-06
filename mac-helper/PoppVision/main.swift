// Popp Vision: a small Mac helper for the Popp Chains try-on in Chrome.
//
// It films with the iPhone (Continuity Camera) or another camera, cuts the
// person out with Apple's Vision person segmentation (runs on the Neural
// Engine; much cleaner hair and edges than the browser's 256 px model), and
// streams each picture together with its cut-out to Chrome over a local
// WebSocket (ws://localhost:5190). Because both come from the same frame, the
// cut-out always lines up with the picture.
//
// Message (binary): 4-byte big-endian header length, JSON header
// {"w","h","mw","mh","t","jpeg"}, then the JPEG picture, then the cut-out
// (mw*mh bytes, 0..255, row 0 = top, same view as the picture).
//
// Usage: PoppVision [--camera <part of name>] [--quality fast|balanced|accurate] [--port 5190]
import AVFoundation
import CoreImage
import Foundation
import Network
import Vision

// MARK: - Settings

var cameraWant = "PRO17|iPhone"
var qualityName = "balanced"
var port: UInt16 = 5190
var maskWidth = 640
var args = CommandLine.arguments.dropFirst()
while let a = args.popFirst() {
  switch a {
  case "--camera": cameraWant = args.popFirst() ?? cameraWant
  case "--quality": qualityName = args.popFirst() ?? qualityName
  case "--port": port = UInt16(args.popFirst() ?? "") ?? port
  case "--mask-width": maskWidth = Int(args.popFirst() ?? "") ?? maskWidth
  default: break
  }
}

func log(_ s: String) {
  FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
}

// MARK: - WebSocket server

final class Server {
  private let listener: NWListener
  private var clients: [ObjectIdentifier: (conn: NWConnection, busy: Bool)] = [:]
  private let q = DispatchQueue(label: "server")

  init(port: UInt16) throws {
    let params = NWParameters.tcp
    let ws = NWProtocolWebSocket.Options()
    ws.autoReplyPing = true
    ws.maximumMessageSize = 64 << 20
    params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
    params.allowLocalEndpointReuse = true
    params.requiredInterfaceType = .loopback
    listener = try NWListener(using: params, on: NWEndpoint.Port(rawValue: port)!)
    listener.newConnectionHandler = { [weak self] c in self?.add(c) }
    listener.stateUpdateHandler = { s in log("server: \(s)") }
    listener.start(queue: q)
  }

  var hasClients: Bool { q.sync { !clients.isEmpty } }

  private func add(_ c: NWConnection) {
    let id = ObjectIdentifier(c)
    c.stateUpdateHandler = { [weak self] s in
      switch s {
      case .failed, .cancelled: self?.q.async { self?.clients[id] = nil }
      default: break
      }
    }
    c.start(queue: q)
    clients[id] = (c, false)
    receive(c)
    log("client connected (\(clients.count))")
  }

  private func receive(_ c: NWConnection) {
    c.receiveMessage { [weak self] _, _, _, err in
      if err == nil { self?.receive(c) } else { c.cancel() }
    }
  }

  /** Sends to every client that isn't still busy with the previous frame (drops frames for slow clients). */
  func send(_ data: Data) {
    q.async {
      for (id, entry) in self.clients where !entry.busy {
        self.clients[id]?.busy = true
        let meta = NWProtocolWebSocket.Metadata(opcode: .binary)
        let ctx = NWConnection.ContentContext(identifier: "frame", metadata: [meta])
        entry.conn.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { [weak self] err in
          self?.q.async {
            if err != nil { entry.conn.cancel(); self?.clients[id] = nil } else { self?.clients[id]?.busy = false }
          }
        })
      }
    }
  }
}

// MARK: - Camera + Vision

final class Pipeline: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  let session = AVCaptureSession()
  let server: Server
  private let ci = CIContext(options: [.cacheIntermediates: false])
  private let request = VNGeneratePersonSegmentationRequest()
  private let queue = DispatchQueue(label: "camera")
  private var frames = 0
  private var lastLog = Date()
  private var visionMs = 0.0
  private var gotFirst = false

  init(server: Server) {
    self.server = server
    super.init()
    switch qualityName {
    case "fast": request.qualityLevel = .fast
    case "accurate": request.qualityLevel = .accurate
    default: request.qualityLevel = .balanced
    }
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
  }

  func start() throws {
    let types: [AVCaptureDevice.DeviceType] = [.continuityCamera, .external, .builtInWideAngleCamera]
    let devices = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: .unspecified).devices
    log("cameras: " + devices.map(\.localizedName).joined(separator: ", "))
    let wants = cameraWant.lowercased().split(separator: "|").map(String.init)
    let device = wants.lazy.compactMap { w in devices.first { $0.localizedName.lowercased().contains(w) } }.first
      ?? devices.first { $0.deviceType == .continuityCamera } ?? devices.first
    guard let device else { throw NSError(domain: "PoppVision", code: 1, userInfo: [NSLocalizedDescriptionKey: "No camera found"]) }
    log("using: \(device.localizedName)")

    session.beginConfiguration()
    let input = try AVCaptureDeviceInput(device: device)
    session.addInput(input)
    // Largest picture (prefer the iPhone's full 4:3 1920x1440) at 30+ fps.
    let formats = device.formats.filter { f in f.videoSupportedFrameRateRanges.contains { $0.maxFrameRate >= 30 } }
    if let best = formats.max(by: { a, b in
      let da = CMVideoFormatDescriptionGetDimensions(a.formatDescription)
      let db = CMVideoFormatDescriptionGetDimensions(b.formatDescription)
      let pa = Int(da.width) * Int(da.height) - (da.width > 1920 ? 10_000_000 : 0)
      let pb = Int(db.width) * Int(db.height) - (db.width > 1920 ? 10_000_000 : 0)
      return pa < pb
    }) {
      try device.lockForConfiguration()
      device.activeFormat = best
      device.activeVideoMinFrameDuration = CMTime(value: 1, timescale: 30)
      device.activeVideoMaxFrameDuration = CMTime(value: 1, timescale: 30)
      device.unlockForConfiguration()
      let d = CMVideoFormatDescriptionGetDimensions(best.formatDescription)
      log("format: \(d.width)x\(d.height) @30")
    }
    let output = AVCaptureVideoDataOutput()
    output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    output.alwaysDiscardsLateVideoFrames = true
    output.setSampleBufferDelegate(self, queue: queue)
    session.addOutput(output)
    session.commitConfiguration()
    session.startRunning()
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    if !gotFirst { gotFirst = true; log("first camera frame") }
    guard server.hasClients, let px = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let t0 = Date()
    let handler = VNImageRequestHandler(cvPixelBuffer: px, orientation: .up)
    do { try handler.perform([request]) } catch { log("vision: \(error)"); return }
    guard let maskPx = request.results?.first?.pixelBuffer else { return }
    visionMs += Date().timeIntervalSince(t0) * 1000

    let w = CVPixelBufferGetWidth(px)
    let h = CVPixelBufferGetHeight(px)
    // Cut-out scaled to maskWidth (same shape as the picture).
    let mw = maskWidth
    let mh = Int((Double(mw) * Double(h) / Double(w)).rounded())
    var mask = CIImage(cvPixelBuffer: maskPx)
    mask = mask.transformed(by: CGAffineTransform(scaleX: CGFloat(mw) / mask.extent.width, y: CGFloat(mh) / mask.extent.height))
    var maskBytes = Data(count: mw * mh)
    maskBytes.withUnsafeMutableBytes { buf in
      ci.render(mask, toBitmap: buf.baseAddress!, rowBytes: mw, bounds: CGRect(x: 0, y: 0, width: mw, height: mh), format: .L8, colorSpace: nil)
    }
    guard let jpeg = ci.jpegRepresentation(of: CIImage(cvPixelBuffer: px), colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.82]) else { return }

    let t = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
    let header = try! JSONSerialization.data(withJSONObject: ["w": w, "h": h, "mw": mw, "mh": mh, "t": t, "jpeg": jpeg.count])
    var msg = Data()
    var len = UInt32(header.count).bigEndian
    msg.append(Data(bytes: &len, count: 4))
    msg.append(header)
    msg.append(jpeg)
    msg.append(maskBytes)
    server.send(msg)

    frames += 1
    if Date().timeIntervalSince(lastLog) > 5 {
      log(String(format: "%.1f fps, vision %.1f ms, %d KB/frame", Double(frames) / Date().timeIntervalSince(lastLog), visionMs / Double(max(frames, 1)), msg.count / 1024))
      frames = 0
      visionMs = 0
      lastLog = Date()
    }
  }
}

// MARK: - Main

log("camera permission: \(AVCaptureDevice.authorizationStatus(for: .video).rawValue) (0 not asked, 1 restricted, 2 denied, 3 allowed)")
AVCaptureDevice.requestAccess(for: .video) { ok in
  if !ok { log("Camera access was not allowed. System Settings > Privacy & Security > Camera > Popp Vision.") }
}
do {
  let server = try Server(port: port)
  let pipeline = Pipeline(server: server)
  try pipeline.start()
  log("Popp Vision ready on ws://localhost:\(port) (quality \(qualityName))")
  withExtendedLifetime([server, pipeline] as [AnyObject]) { RunLoop.main.run() }
} catch {
  log("Popp Vision failed: \(error)")
  exit(1)
}
