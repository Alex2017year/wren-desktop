// macctl: a small helper that gives Wren mouse, keyboard and Accessibility access on macOS.
//
// Protocol: one JSON object per line on stdin, {"id": 1, "cmd": "click", "args": {...}},
// and one JSON object per line on stdout, {"id": 1, "ok": true, "result": ...} or
// {"id": 1, "ok": false, "error": "..."}. After `watch_input`, unrequested lines without an id
// also arrive: {"event": "user_input", "kind": "move"|"click"|"key"|"scroll"} and {"event": "kill"}.
//
// Background mode (bg_* commands): act inside an app without moving the real pointer, through
// Accessibility first (press, focus, insert text) and else CGEventPostToPid to that one process.
// Every event macctl posts carries WREN_TAG, so the input watch can tell the user's input from ours.
//
// Coordinates are global display points with the origin at the top-left of the main display,
// the same space as Electron's `screen` module and CGEvent.
//
// Permissions: posting events and reading other apps' UI need Accessibility; Wren's screenshots
// need Screen Recording. macOS grants both to the "responsible" app: Wren.app when packaged,
// or the terminal / editor that started `npm run dev`.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MARK: - Output

let outLock = NSLock()

func emit(_ obj: [String: Any]) {
    outLock.lock()
    defer { outLock.unlock() }
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else {
        FileHandle.standardOutput.write("{\"id\":0,\"ok\":false,\"error\":\"encode failed\"}\n".data(using: .utf8)!)
        return
    }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

struct CtlError: Error, CustomStringConvertible {
    let description: String
    init(_ s: String) { description = s }
}

// MARK: - Argument helpers

func num(_ args: [String: Any], _ key: String) -> Double? {
    if let d = args[key] as? Double { return d }
    if let i = args[key] as? Int { return Double(i) }
    if let n = args[key] as? NSNumber { return n.doubleValue }
    return nil
}

func str(_ args: [String: Any], _ key: String) -> String? { args[key] as? String }

func point(_ v: Any?) -> CGPoint? {
    guard let d = v as? [String: Any], let x = num(d, "x"), let y = num(d, "y") else { return nil }
    return CGPoint(x: x, y: y)
}

func requireAccessibility() throws {
    if !AXIsProcessTrusted() {
        throw CtlError("Accessibility permission is not granted. Open System Settings > Privacy & Security > Accessibility, allow the app that runs Wren, then restart Wren.")
    }
}

// MARK: - Keys

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
    "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
    "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
    "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
    ".": 47, "`": 50,
    "return": 36, "enter": 36, "kp_enter": 76, "tab": 48, "space": 49, "backspace": 51, "delete": 51,
    "forwarddelete": 117, "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
    "home": 115, "end": 119, "pageup": 116, "page_up": 116, "pagedown": 121, "page_down": 121,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111, "capslock": 57, "help": 114, "insert": 114,
    "volumeup": 72, "volumedown": 73, "mute": 74,
    "plus": 24, "minus": 27, "equal": 24, "comma": 43, "period": 47, "slash": 44, "semicolon": 41,
    "apostrophe": 39, "quote": 39, "bracketleft": 33, "bracketright": 30, "backslash": 42, "grave": 50
]

// xdotool-style aliases the model tends to use.
let keyAliases: [String: String] = [
    "ret": "return", "bksp": "backspace", "back_space": "backspace", "del": "forwarddelete",
    "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down",
    "pgup": "pageup", "pgdn": "pagedown", "prior": "pageup", "next": "pagedown", "escape_key": "escape"
]

func modifierFlag(_ name: String) -> CGEventFlags? {
    switch name {
    case "cmd", "command", "super", "meta", "win", "windows": return .maskCommand
    case "ctrl", "control": return .maskControl
    case "alt", "option", "opt": return .maskAlternate
    case "shift": return .maskShift
    case "fn": return .maskSecondaryFn
    default: return nil
    }
}

func modifierKeyCode(_ flag: CGEventFlags) -> CGKeyCode {
    switch flag {
    case .maskCommand: return 55
    case .maskControl: return 59
    case .maskAlternate: return 58
    case .maskShift: return 56
    default: return 63 // fn
    }
}

/// "cmd+shift+t" -> (modifiers, key code or nil when only modifiers are named)
func parseCombo(_ combo: String) throws -> (CGEventFlags, [CGEventFlags], CGKeyCode?) {
    var flags: CGEventFlags = []
    var order: [CGEventFlags] = []
    var key: CGKeyCode? = nil
    let trimmed = combo.trimmingCharacters(in: .whitespaces)
    // A bare "+" or a combo ending in "++" means the plus key.
    var parts = trimmed.split(separator: "+", omittingEmptySubsequences: true).map { String($0) }
    if trimmed.hasSuffix("++") || trimmed == "+" { parts.append("plus") }
    for raw in parts {
        let p = raw.trimmingCharacters(in: .whitespaces).lowercased()
        if p.isEmpty { continue }
        if let f = modifierFlag(p) {
            if !flags.contains(f) { order.append(f) }
            flags.insert(f)
            continue
        }
        let name = keyAliases[p] ?? p
        guard let code = keyCodes[name] else { throw CtlError("Unknown key: \(raw)") }
        key = code
    }
    return (flags, order, key)
}

// MARK: - Events

let src = CGEventSource(stateID: .hidSystemState)

/// Marks events macctl posts (kCGEventSourceUserData), so the input watch ignores them. "WRN1".
let WREN_TAG: Int64 = 0x57524E31

/// When set, events go to this process only (background mode) and the real pointer stays put.
var postPid: pid_t? = nil

func post(_ e: CGEvent?) {
    guard let e = e else { return }
    e.setIntegerValueField(.eventSourceUserData, value: WREN_TAG)
    if let pid = postPid { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) }
}

func withPid<T>(_ pid: pid_t, _ f: () throws -> T) rethrows -> T {
    let old = postPid
    postPid = pid
    defer { postPid = old }
    return try f()
}

func cursor() -> CGPoint {
    CGEvent(source: nil)?.location ?? .zero
}

func modifiers(from s: String?) throws -> CGEventFlags {
    guard let s = s, !s.isEmpty else { return [] }
    let (flags, _, key) = try parseCombo(s)
    if key != nil { throw CtlError("Expected only modifier keys, got: \(s)") }
    return flags
}

func pressModifiers(_ order: [CGEventFlags], down: Bool) {
    var acc: CGEventFlags = []
    let seq = down ? order : order.reversed()
    for f in seq {
        if down { acc.insert(f) } else { acc.remove(f) }
        let e = CGEvent(keyboardEventSource: src, virtualKey: modifierKeyCode(f), keyDown: down)
        e?.flags = acc
        post(e)
    }
}

func flagOrder(_ flags: CGEventFlags) -> [CGEventFlags] {
    [CGEventFlags.maskCommand, .maskControl, .maskAlternate, .maskShift, .maskSecondaryFn].filter { flags.contains($0) }
}

func move(to p: CGPoint) {
    post(CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
    usleep(15_000)
}

func click(at p: CGPoint, button: String, count: Int, flags: CGEventFlags) {
    let (down, up, btn): (CGEventType, CGEventType, CGMouseButton) = {
        switch button {
        case "right": return (.rightMouseDown, .rightMouseUp, .right)
        case "middle": return (.otherMouseDown, .otherMouseUp, .center)
        default: return (.leftMouseDown, .leftMouseUp, .left)
        }
    }()
    pressModifiers(flagOrder(flags), down: true)
    for i in 1...max(1, count) {
        let d = CGEvent(mouseEventSource: src, mouseType: down, mouseCursorPosition: p, mouseButton: btn)
        d?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        d?.flags = flags
        post(d)
        usleep(12_000)
        let u = CGEvent(mouseEventSource: src, mouseType: up, mouseCursorPosition: p, mouseButton: btn)
        u?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        u?.flags = flags
        post(u)
        usleep(40_000)
    }
    pressModifiers(flagOrder(flags), down: false)
}

func drag(from a: CGPoint, to b: CGPoint, flags: CGEventFlags) {
    move(to: a)
    pressModifiers(flagOrder(flags), down: true)
    let d = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left)
    d?.flags = flags
    post(d)
    usleep(60_000)
    let steps = 20
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        let e = CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left)
        e?.flags = flags
        post(e)
        usleep(12_000)
    }
    let u = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left)
    u?.flags = flags
    post(u)
    pressModifiers(flagOrder(flags), down: false)
}

func scroll(at p: CGPoint?, direction: String, amount: Int, flags: CGEventFlags) {
    // In background mode the wheel event carries the point instead of moving the pointer there.
    if let p = p, postPid == nil { move(to: p) }
    pressModifiers(flagOrder(flags), down: true)
    // Line units: one "click" of a mouse wheel is a few lines.
    for _ in 0..<max(1, amount) {
        var dy: Int32 = 0
        var dx: Int32 = 0
        switch direction {
        case "up": dy = 3
        case "down": dy = -3
        case "left": dx = 3
        case "right": dx = -3
        default: break
        }
        let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)
        e?.flags = flags
        if let p = p { e?.location = p }
        post(e)
        usleep(20_000)
    }
    pressModifiers(flagOrder(flags), down: false)
}

func typeText(_ text: String) {
    // Unicode string events type any character, including CJK, independent of keyboard layout.
    // Newlines and tabs go as real key presses so editors handle them.
    var buffer: [UniChar] = []
    func flush() {
        var i = 0
        while i < buffer.count {
            let chunk = Array(buffer[i..<min(i + 16, buffer.count)])
            let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
            d?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(d)
            let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
            u?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(u)
            usleep(8_000)
            i += 16
        }
        buffer.removeAll()
    }
    for ch in text {
        if ch == "\n" || ch == "\r\n" || ch == "\t" {
            flush()
            let code: CGKeyCode = ch == "\t" ? 48 : 36
            post(CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true))
            post(CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false))
            usleep(8_000)
        } else {
            buffer.append(contentsOf: Array(String(ch).utf16))
        }
    }
    flush()
}

func pressCombo(_ combo: String, repeatCount: Int, holdSeconds: Double = 0) throws {
    let (flags, order, key) = try parseCombo(combo)
    for _ in 0..<max(1, repeatCount) {
        pressModifiers(order, down: true)
        if let k = key {
            let d = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true)
            d?.flags = flags
            post(d)
            if holdSeconds > 0 { usleep(useconds_t(holdSeconds * 1_000_000)) } else { usleep(10_000) }
            let u = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false)
            u?.flags = flags
            post(u)
        } else if holdSeconds > 0 {
            usleep(useconds_t(holdSeconds * 1_000_000))
        }
        pressModifiers(order, down: false)
        usleep(20_000)
    }
}

// MARK: - Apps

func appInfo(_ a: NSRunningApplication) -> [String: Any] {
    [
        "name": a.localizedName ?? "",
        "pid": Int(a.processIdentifier),
        "bundleId": a.bundleIdentifier ?? "",
        "active": a.isActive,
        "hidden": a.isHidden
    ]
}

func findApp(_ q: String) -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    if let pid = Int32(q) { return NSRunningApplication(processIdentifier: pid) }
    let lq = q.lowercased()
    // The bundle's file name is the English name ("Finder"), even when the shown name is 访达.
    let fileName = { (a: NSRunningApplication) in (a.bundleURL?.deletingPathExtension().lastPathComponent ?? "").lowercased() }
    return apps.first { ($0.bundleIdentifier ?? "").lowercased() == lq }
        ?? apps.first { ($0.localizedName ?? "").lowercased() == lq }
        ?? apps.first { fileName($0) == lq }
        ?? apps.first { ($0.bundleIdentifier ?? "").lowercased().hasSuffix("." + lq) }
        ?? apps.first { ($0.localizedName ?? "").lowercased().contains(lq) }
}

func openApp(_ q: String) throws -> [String: Any] {
    if let running = findApp(q) {
        running.unhide()
        running.activate(options: [.activateAllWindows])
        usleep(300_000)
        return appInfo(running)
    }
    let ws = NSWorkspace.shared
    var url: URL? = ws.urlForApplication(withBundleIdentifier: q)
    if url == nil {
        for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities",
                    NSHomeDirectory() + "/Applications", "/System/Library/CoreServices"] {
            let candidate = URL(fileURLWithPath: dir).appendingPathComponent(q.hasSuffix(".app") ? q : q + ".app")
            if FileManager.default.fileExists(atPath: candidate.path) { url = candidate; break }
        }
    }
    guard let appURL = url else { throw CtlError("App not found: \(q)") }
    let sem = DispatchSemaphore(value: 0)
    var launched: NSRunningApplication?
    var launchError: Error?
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = true
    ws.openApplication(at: appURL, configuration: cfg) { app, err in
        launched = app
        launchError = err
        sem.signal()
    }
    _ = sem.wait(timeout: .now() + 15)
    if let e = launchError { throw CtlError("Could not open \(q): \(e.localizedDescription)") }
    guard let app = launched else { throw CtlError("Timed out opening \(q)") }
    usleep(800_000)
    return appInfo(app)
}

// MARK: - Accessibility tree

var axGeneration = 0
var axRefs: [String: AXUIElement] = [:]

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, name as CFString, &v)
    return err == .success ? v : nil
}

func axString(_ el: AXUIElement, _ name: String) -> String? {
    guard let v = axAttr(el, name) else { return nil }
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    if let u = v as? URL { return u.absoluteString }
    return nil
}

func axBool(_ el: AXUIElement, _ name: String) -> Bool? {
    (axAttr(el, name) as? NSNumber)?.boolValue
}

func axFrame(_ el: AXUIElement) -> [String: Double]? {
    guard let pv = axAttr(el, kAXPositionAttribute as String), let sv = axAttr(el, kAXSizeAttribute as String) else { return nil }
    var p = CGPoint.zero
    var s = CGSize.zero
    // swiftlint:disable force_cast
    guard AXValueGetValue(pv as! AXValue, .cgPoint, &p), AXValueGetValue(sv as! AXValue, .cgSize, &s) else { return nil }
    // swiftlint:enable force_cast
    return ["x": Double(p.x), "y": Double(p.y), "width": Double(s.width), "height": Double(s.height)]
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    (axAttr(el, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let arr = names as? [String] else { return [] }
    return arr
}

/// Apps whose accessibility tree was switched on by us (once per process).
var axEnabledPids = Set<pid_t>()
let chromiumBundles: Set<String> = [
    "com.google.Chrome", "com.google.Chrome.canary", "com.microsoft.edgemac", "com.brave.Browser",
    "com.vivaldi.Vivaldi", "company.thebrowser.Browser", "org.chromium.Chromium", "com.operasoftware.Opera"
]

/// Electron apps (Lark, Slack, VS Code, ...) and Chromium browsers only build their accessibility
/// tree for a screen reader; to anyone else they show an almost empty window. Skydive switches it
/// on before reading (its AXEnablementAssertion). Electron listens to AXManualAccessibility;
/// Chromium to AXEnhancedUserInterface, which can disturb window animations, so that one is only
/// set for known Chromium browsers. Returns true when it was just switched on.
func enableAccessibility(_ root: AXUIElement, _ app: NSRunningApplication) -> Bool {
    let pid = app.processIdentifier
    if axEnabledPids.contains(pid) { return false }
    axEnabledPids.insert(pid)
    var on = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
    if !on, let b = app.bundleIdentifier, chromiumBundles.contains(b) {
        on = AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) == .success
    }
    return on
}

func axTree(appQuery: String, maxDepth: Int, maxNodes: Int, windowOnly: Bool) throws -> [String: Any] {
    try requireAccessibility()
    let app: NSRunningApplication
    if appQuery.isEmpty {
        guard let front = NSWorkspace.shared.frontmostApplication else { throw CtlError("No frontmost app") }
        app = front
    } else {
        guard let a = findApp(appQuery) else { throw CtlError("App is not running: \(appQuery). Open it with mac_open_app first.") }
        app = a
    }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 3.0)
    // The app builds its tree asynchronously after being asked; give it a moment the first time.
    if enableAccessibility(root, app) { Thread.sleep(forTimeInterval: 0.4) }

    axGeneration += 1
    let gen = axGeneration
    // Keep refs from the last few generations only.
    axRefs = axRefs.filter { k, _ in
        guard let dot = k.firstIndex(of: "."), let g = Int(k.dropFirst().prefix(upTo: dot)) else { return false }
        return g > gen - 3
    }

    var nodes: [[String: Any]] = []
    var counter = 0
    var truncated = false

    var starts: [AXUIElement] = []
    if windowOnly {
        if let focused = axAttr(root, kAXFocusedWindowAttribute as String) {
            // swiftlint:disable:next force_cast
            starts.append(focused as! AXUIElement)
        } else if let main = axAttr(root, kAXMainWindowAttribute as String) {
            // swiftlint:disable:next force_cast
            starts.append(main as! AXUIElement)
        }
        // Sheets and dialogs of other windows are rare; fall back to every window when none is focused.
        if starts.isEmpty { starts = (axAttr(root, kAXWindowsAttribute as String) as? [AXUIElement]) ?? [] }
    } else {
        starts = [root]
    }

    func visit(_ el: AXUIElement, depth: Int) {
        if counter >= maxNodes { truncated = true; return }
        let role = axString(el, kAXRoleAttribute as String) ?? "AXUnknown"
        counter += 1
        let ref = "a\(gen).\(counter)"
        axRefs[ref] = el
        var node: [String: Any] = ["ref": ref, "depth": depth, "role": role]
        if let v = axString(el, kAXSubroleAttribute as String) { node["subrole"] = v }
        if let v = axString(el, kAXTitleAttribute as String) { node["title"] = v }
        if let v = axString(el, kAXValueAttribute as String) { node["value"] = String(v.prefix(300)) }
        if let v = axString(el, kAXDescriptionAttribute as String) { node["description"] = v }
        if let v = axString(el, kAXHelpAttribute as String) { node["help"] = String(v.prefix(200)) }
        if let v = axString(el, kAXIdentifierAttribute as String) { node["identifier"] = v }
        if let v = axBool(el, kAXEnabledAttribute as String), !v { node["enabled"] = false }
        if let v = axBool(el, kAXFocusedAttribute as String), v { node["focused"] = true }
        if let v = axBool(el, kAXSelectedAttribute as String), v { node["selected"] = true }
        if let f = axFrame(el) { node["frame"] = f }
        let acts = axActions(el)
        if !acts.isEmpty { node["actions"] = acts }
        nodes.append(node)
        if depth >= maxDepth { return }
        for c in axChildren(el) {
            if counter >= maxNodes { truncated = true; return }
            visit(c, depth: depth + 1)
        }
    }
    for s in starts { visit(s, depth: 0) }

    return [
        "app": ["name": app.localizedName ?? "", "pid": Int(app.processIdentifier), "bundleId": app.bundleIdentifier ?? ""],
        "nodes": nodes,
        "truncated": truncated
    ]
}

func axAction(ref: String, action: String, value: String?) throws -> [String: Any] {
    try requireAccessibility()
    guard let el = axRefs[ref] else { throw CtlError("Unknown or stale ref \(ref). Call mac_ax_tree again.") }
    var err: AXError
    switch action {
    case "press": err = AXUIElementPerformAction(el, kAXPressAction as CFString)
    case "show_menu": err = AXUIElementPerformAction(el, kAXShowMenuAction as CFString)
    case "raise": err = AXUIElementPerformAction(el, kAXRaiseAction as CFString)
    case "increment": err = AXUIElementPerformAction(el, kAXIncrementAction as CFString)
    case "decrement": err = AXUIElementPerformAction(el, kAXDecrementAction as CFString)
    case "confirm": err = AXUIElementPerformAction(el, kAXConfirmAction as CFString)
    case "cancel": err = AXUIElementPerformAction(el, kAXCancelAction as CFString)
    case "focus": err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    case "set_value":
        guard let v = value else { throw CtlError("set_value needs value") }
        err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, v as CFString)
    default: throw CtlError("Unknown action \(action)")
    }
    if err != .success {
        throw CtlError("Accessibility action \(action) failed on \(ref) (AXError \(err.rawValue)). Try another element or a click.")
    }
    return ["message": "OK"]
}

// MARK: - Background mode

/// The app the last background action went to; keys and text follow it.
var bgPid: pid_t? = nil
/// The text element the last background click focused; `bg_type` inserts into it.
var bgFocus: AXUIElement? = nil
let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"]

func elementAt(_ p: CGPoint) -> AXUIElement? {
    var el: AXUIElement?
    let err = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &el)
    return err == .success ? el : nil
}

func pidOf(_ el: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    return AXUIElementGetPid(el, &pid) == .success ? pid : nil
}

func axParent(_ el: AXUIElement) -> AXUIElement? {
    guard let v = axAttr(el, kAXParentAttribute as String), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    // swiftlint:disable:next force_cast
    return (v as! AXUIElement)
}

/// Click at a point without moving the pointer: focus a text field or press the control under it
/// through Accessibility, else post the mouse events to that app's process.
func bgClick(at p: CGPoint, button: String, count: Int, flags: CGEventFlags) throws -> [String: Any] {
    guard let el = elementAt(p), let pid = pidOf(el) else { throw CtlError("Nothing under (\(Int(p.x)), \(Int(p.y))) to act on in the background.") }
    bgPid = pid
    let role = axString(el, kAXRoleAttribute as String) ?? ""
    if button == "left" && count == 1 && flags.isEmpty {
        if textRoles.contains(role), AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
            bgFocus = el
            return ["method": "ax-focus", "role": role, "pid": Int(pid)]
        }
        // The element at a point is often a label or image inside the button: try it and two parents.
        var cur: AXUIElement? = el
        for _ in 0..<3 {
            guard let c = cur else { break }
            if axActions(c).contains(kAXPressAction as String), AXUIElementPerformAction(c, kAXPressAction as CFString) == .success {
                bgFocus = nil
                return ["method": "ax-press", "role": axString(c, kAXRoleAttribute as String) ?? role, "pid": Int(pid)]
            }
            cur = axParent(c)
        }
    }
    withPid(pid) { click(at: p, button: button, count: count, flags: flags) }
    bgFocus = textRoles.contains(role) ? el : nil
    return ["method": "pid", "role": role, "pid": Int(pid)]
}

func bgTargetPid() throws -> pid_t {
    if let pid = bgPid { return pid }
    guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier else { throw CtlError("No app to send input to.") }
    return front
}

/// Type into the focused element of the target app: insert the text through Accessibility when the
/// app allows it, else post Unicode key events to its process.
func bgType(_ text: String) throws -> [String: Any] {
    let pid = try bgTargetPid()
    var target = bgFocus
    if target == nil, let f = axAttr(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute as String), CFGetTypeID(f) == AXUIElementGetTypeID() {
        // swiftlint:disable:next force_cast
        target = (f as! AXUIElement)
    }
    if let el = target, !text.contains("\n"), !text.contains("\t"),
       AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, text as CFString) == .success {
        return ["method": "ax", "pid": Int(pid)]
    }
    withPid(pid) { typeText(text) }
    return ["method": "pid", "pid": Int(pid)]
}

// MARK: - Input watch

var watchTap: CFMachPort?
var lastUserEmit: Double = 0
var lastEsc: Double = 0

/// Runs on the tap thread. Our own events carry WREN_TAG and are ignored.
func handleTapEvent(_ type: CGEventType, _ e: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let t = watchTap { CGEvent.tapEnable(tap: t, enable: true) }
        return
    }
    if e.getIntegerValueField(.eventSourceUserData) == WREN_TAG { return }
    let now = Date().timeIntervalSince1970
    if type == .keyDown && e.getIntegerValueField(.keyboardEventKeycode) == 53 {
        if now - lastEsc < 0.6 {
            lastEsc = 0
            emit(["event": "kill"])
            return
        }
        lastEsc = now
    }
    if now - lastUserEmit < 0.2 { return }
    lastUserEmit = now
    let kind: String
    switch type {
    case .keyDown: kind = "key"
    case .mouseMoved, .leftMouseDragged: kind = "move"
    case .scrollWheel: kind = "scroll"
    default: kind = "click"
    }
    let at = e.location
    emit(["event": "user_input", "kind": kind, "x": Double(at.x), "y": Double(at.y)])
}

/// Starts a listen-only event tap on its own thread. Returns false when macOS refuses it
/// (Input Monitoring / Accessibility not granted); the caller then falls back to pointer polling.
func startInputWatch() -> Bool {
    if watchTap != nil { return true }
    let types: [CGEventType] = [.mouseMoved, .leftMouseDragged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown, .scrollWheel]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask,
                                      callback: { _, type, event, _ in
                                          handleTapEvent(type, event)
                                          return Unmanaged.passUnretained(event)
                                      }, userInfo: nil) else { return false }
    watchTap = tap
    let thread = Thread {
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        CFRunLoopRun()
    }
    thread.start()
    return true
}

// MARK: - Dispatch

func handle(_ cmd: String, _ args: [String: Any]) throws -> Any {
    switch cmd {
    case "ping":
        return "pong"
    case "permissions":
        return ["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess()]
    case "request_accessibility":
        // "AXTrustedCheckOptionPrompt" is the value of kAXTrustedCheckOptionPrompt.
        let opts = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        return ["accessibility": AXIsProcessTrustedWithOptions(opts)]
    case "request_screen_recording":
        return ["screenRecording": CGRequestScreenCaptureAccess()]
    case "cursor":
        let p = cursor()
        return ["x": Double(p.x), "y": Double(p.y)]
    case "move":
        try requireAccessibility()
        guard let x = num(args, "x"), let y = num(args, "y") else { throw CtlError("move needs x, y") }
        move(to: CGPoint(x: x, y: y))
        return ["x": x, "y": y]
    case "click":
        try requireAccessibility()
        var p = cursor()
        if let x = num(args, "x"), let y = num(args, "y") {
            p = CGPoint(x: x, y: y)
            move(to: p)
        }
        let flags = try modifiers(from: str(args, "modifiers"))
        click(at: p, button: str(args, "button") ?? "left", count: Int(num(args, "count") ?? 1), flags: flags)
        return ["x": Double(p.x), "y": Double(p.y)]
    case "drag":
        try requireAccessibility()
        guard let a = point(args["from"]), let b = point(args["to"]) else { throw CtlError("drag needs from, to") }
        let flags = try modifiers(from: str(args, "modifiers"))
        drag(from: a, to: b, flags: flags)
        return ["x": Double(b.x), "y": Double(b.y)]
    case "mouse_down", "mouse_up":
        try requireAccessibility()
        let p = cursor()
        let type: CGEventType = cmd == "mouse_down" ? .leftMouseDown : .leftMouseUp
        post(CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: .left))
        return ["x": Double(p.x), "y": Double(p.y)]
    case "scroll":
        try requireAccessibility()
        var p: CGPoint? = nil
        if let x = num(args, "x"), let y = num(args, "y") { p = CGPoint(x: x, y: y) }
        let flags = try modifiers(from: str(args, "modifiers"))
        scroll(at: p, direction: str(args, "direction") ?? "down", amount: Int(num(args, "amount") ?? 3), flags: flags)
        let c = cursor()
        return ["x": Double(c.x), "y": Double(c.y)]
    case "type":
        try requireAccessibility()
        typeText(str(args, "text") ?? "")
        return "OK"
    case "key":
        try requireAccessibility()
        guard let combo = str(args, "combo") else { throw CtlError("key needs combo") }
        try pressCombo(combo, repeatCount: Int(num(args, "repeat") ?? 1))
        return "OK"
    case "hold_key":
        try requireAccessibility()
        guard let combo = str(args, "combo") else { throw CtlError("hold_key needs combo") }
        try pressCombo(combo, repeatCount: 1, holdSeconds: min(300, num(args, "duration") ?? 1))
        return "OK"
    case "bg_click":
        try requireAccessibility()
        guard let x = num(args, "x"), let y = num(args, "y") else { throw CtlError("bg_click needs x, y") }
        let flags = try modifiers(from: str(args, "modifiers"))
        return try bgClick(at: CGPoint(x: x, y: y), button: str(args, "button") ?? "left", count: Int(num(args, "count") ?? 1), flags: flags)
    case "bg_type":
        try requireAccessibility()
        return try bgType(str(args, "text") ?? "")
    case "bg_key":
        try requireAccessibility()
        guard let combo = str(args, "combo") else { throw CtlError("bg_key needs combo") }
        let pid = try bgTargetPid()
        try withPid(pid) { try pressCombo(combo, repeatCount: Int(num(args, "repeat") ?? 1)) }
        return ["method": "pid", "pid": Int(pid)]
    case "bg_scroll":
        try requireAccessibility()
        guard let x = num(args, "x"), let y = num(args, "y") else { throw CtlError("bg_scroll needs x, y") }
        let p = CGPoint(x: x, y: y)
        guard let el = elementAt(p), let pid = pidOf(el) else { throw CtlError("Nothing under that point to scroll in the background.") }
        bgPid = pid
        let flags = try modifiers(from: str(args, "modifiers"))
        withPid(pid) { scroll(at: p, direction: str(args, "direction") ?? "down", amount: Int(num(args, "amount") ?? 3), flags: flags) }
        return ["method": "pid", "pid": Int(pid)]
    case "bg_target":
        // Aim keys and text at an app (by name) or clear the target ("").
        bgFocus = nil
        if let q = str(args, "app"), !q.isEmpty {
            guard let a = findApp(q) else { throw CtlError("App is not running: \(q)") }
            bgPid = a.processIdentifier
        } else {
            bgPid = nil
        }
        if let pid = bgPid { return ["pid": Int(pid)] }
        return ["pid": NSNull()]
    case "watch_input":
        return ["watching": startInputWatch()]
    case "front":
        // The app in front, for the voice planner's frame fence.
        guard let f = NSWorkspace.shared.frontmostApplication else { throw CtlError("No frontmost app") }
        return appInfo(f)
    case "apps":
        return NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map(appInfo)
    case "open_app":
        guard let q = str(args, "app"), !q.isEmpty else { throw CtlError("open_app needs app") }
        return try openApp(q)
    case "ax_tree":
        return try axTree(appQuery: str(args, "app") ?? "", maxDepth: Int(num(args, "maxDepth") ?? 25),
                          maxNodes: Int(num(args, "maxNodes") ?? 600), windowOnly: (args["windowOnly"] as? Bool) ?? true)
    case "ax_action":
        guard let ref = str(args, "ref"), let action = str(args, "action") else { throw CtlError("ax_action needs ref, action") }
        let v = str(args, "value")
        return try axAction(ref: ref, action: action, value: (v?.isEmpty ?? true) && action != "set_value" ? nil : v)
    default:
        throw CtlError("Unknown command \(cmd)")
    }
}

// Requests run one at a time, in order, on the main thread (AppKit and AX are not thread-safe).
while let line = readLine(strippingNewline: true) {
    if line.isEmpty { continue }
    guard let data = line.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        emit(["id": 0, "ok": false, "error": "bad request"])
        continue
    }
    let id = obj["id"] ?? 0
    let cmd = obj["cmd"] as? String ?? ""
    let args = obj["args"] as? [String: Any] ?? [:]
    do {
        let result = try handle(cmd, args)
        emit(["id": id, "ok": true, "result": result])
    } catch let e as CtlError {
        emit(["id": id, "ok": false, "error": e.description])
    } catch {
        emit(["id": id, "ok": false, "error": "\(error)"])
    }
}
