// Backlight: the real backlight of the MacBook's own screen, for the Laptop knob. Part of streamdeck-mac-brightness
// (MIT license). Reads one command per line on stdin, answers one line each, and ends when stdin closes:
//   get          -> 0.4512
//   set 0.42     -> 0.4200   (0 = backlight off, 1 = the top of the macOS slider)
//   on           -> 0.4512   switches the laptop's screen back on when something disconnected it. Remote-desktop
//                   apps can do that: some disconnect both screens during a session and afterwards reconnect them
//                   only as a pair, so with the monitor off the laptop stays off too.
//                   Refused with the lid closed or while a remote session is using the screens.
//   wake         -> 1 if the screens were asleep and were woken, 0 if they were awake
//   external     -> the name of the first screen that isn't the laptop's, or nothing
//   idle         -> seconds since the last key press or mouse move (macOS's HIDIdleTime), like 12.5
// Errors answer "error ...". DisplayServices is the framework macOS's own slider and brightness keys use. It is
// private, so a macOS update could change it; the knob then shows "Off" and the log says why.
import AppKit
import CoreGraphics
import Foundation
import IOKit
import IOKit.pwr_mgt

setvbuf(stdout, nil, _IOLBF, 0)
typealias GetFn = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
typealias SetFn = @convention(c) (CGDirectDisplayID, Float) -> Int32
let lib = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", RTLD_NOW)
let getSym = dlsym(lib, "DisplayServicesGetBrightness"), setSym = dlsym(lib, "DisplayServicesSetBrightness")

// Looked up every time: the built-in screen goes away when the lid closes.
func builtIn() -> CGDirectDisplayID? {
  var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
  guard CGGetOnlineDisplayList(16, &ids, &n) == .success else { return nil }
  let id = ids.prefix(Int(n)).first { CGDisplayIsBuiltin($0) != 0 }
  if let id { lastSeen = id }
  return id
}
// With both screens disconnected macOS leaves the laptop out of every list (only a placeholder screen is left), so its
// number has to be known. It is usually 1; any later sighting wins.
var lastSeen: CGDirectDisplayID = 1

typealias ListFn = @convention(c) (UInt32, UnsafeMutablePointer<CGDirectDisplayID>, UnsafeMutablePointer<UInt32>) -> Int32
typealias EnableFn = @convention(c) (CGDisplayConfigRef?, CGDirectDisplayID, Bool) -> Int32
let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)

func lidClosed() -> Bool {
  let root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
  defer { IOObjectRelease(root) }
  return IORegistryEntryCreateCFProperty(root, "AppleClamshellState" as CFString, nil, 0)?.takeRetainedValue() as? Bool ?? false
}
func remoteSession() -> Bool {
  var all: Unmanaged<CFDictionary>?
  guard IOPMCopyAssertionsByProcess(&all) == kIOReturnSuccess, let d = all?.takeRetainedValue() as? [AnyHashable: [[String: Any]]] else { return false }
  // By type too: some remote-desktop apps leave old "UserIsActive" markers with the same name behind after a session.
  return d.values.joined().contains { ($0["AssertName"] as? String ?? "").contains("virtual display active") && ($0["AssertType"] as? String ?? "") == "PreventUserIdleDisplaySleep" }
}
func switchOn() -> String? { // nil = it is on
  if builtIn() != nil { return nil }
  if lidClosed() { return "the lid is closed" }
  if remoteSession() { return "a remote session is using the screens" }
  guard let l = dlsym(sky, "SLSGetDisplayList"), let e = dlsym(sky, "SLSConfigureDisplayEnabled") else { return "SkyLight is not available" }
  var ids = [CGDirectDisplayID](repeating: 0, count: 32), n: UInt32 = 0
  let rc = unsafeBitCast(l, to: ListFn.self)(32, &ids, &n)
  let listed = rc == 0 && getenv("BACKLIGHT_TEST_UNLISTED") == nil ? Array(ids.prefix(Int(n))) : []
  let id: CGDirectDisplayID = listed.first(where: { CGDisplayIsBuiltin($0) != 0 }) ?? lastSeen
  if listed.contains(id) && CGDisplayIsBuiltin(id) == 0 { return "the laptop screen was not found (\(rc), \(n))" }
  var cfg: CGDisplayConfigRef?
  guard CGBeginDisplayConfiguration(&cfg) == .success else { return "could not change the screens" }
  let ec = unsafeBitCast(e, to: EnableFn.self)(cfg, id, true)
  guard ec == 0 else { CGCancelDisplayConfiguration(cfg); return "switching on failed (\(ec))" }
  let done = CGCompleteDisplayConfiguration(cfg, .forSession)
  guard done == .success else { return "switching on failed (\(done.rawValue))" }
  for _ in 0..<40 { if builtIn() != nil { return nil }; usleep(100_000) }
  return "the laptop screen did not come back"
}
func wake() -> String {
  var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
  guard CGGetOnlineDisplayList(16, &ids, &n) == .success, ids.prefix(Int(n)).contains(where: { CGDisplayIsAsleep($0) != 0 }) else { return "0" }
  var id = IOPMAssertionID(0)
  IOPMAssertionDeclareUserActivity("Brightness knob" as CFString, kIOPMUserActiveLocal, &id)
  return "1"
}

func external() -> String {
  for screen in NSScreen.screens {
    if let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID, CGDisplayIsBuiltin(id) == 0 { return screen.localizedName }
  }
  return ""
}

func idle() -> String {
  let hid = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
  defer { IOObjectRelease(hid) }
  guard hid != 0, let ns = IORegistryEntryCreateCFProperty(hid, "HIDIdleTime" as CFString, nil, 0)?.takeRetainedValue() as? NSNumber else { return "error idle time not available" }
  return String(format: "%.1f", ns.doubleValue / 1e9)
}

func answer(_ line: String) -> String {
  if line == "wake" { return wake() }
  if line == "idle" { return idle() }
  if line == "external" { return external() }
  if line == "on", let problem = switchOn() { return "error \(problem)" }
  guard let getSym, let setSym else { return "error DisplayServices is not available" }
  guard let id = builtIn() else { return "error the laptop screen is off" }
  let parts = line.split(separator: " ")
  if parts.first == "set" {
    guard parts.count == 2, let v = Float(parts[1]), v.isFinite else { return "error bad level" }
    let rc = unsafeBitCast(setSym, to: SetFn.self)(id, min(1, max(0, v)))
    if rc != 0 { return "error set failed (\(rc))" }
  } else if parts.first != "get" && parts.first != "on" { return "error unknown command" }
  var now: Float = -1
  let rc = unsafeBitCast(getSym, to: GetFn.self)(id, &now)
  return rc == 0 ? String(format: "%.4f", now) : "error read failed (\(rc))"
}

while let line = readLine() { print(answer(line)) }
