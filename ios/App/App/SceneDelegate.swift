import UIKit
import Capacitor
import LocalAuthentication
import EventKit
import EventKitUI

// Small app-only plugin: Face ID lock and "add to Calendar". The web page calls it as Capacitor.Plugins.GFENative.
@objc(GFENativePlugin)
public class GFENativePlugin: CAPPlugin, CAPBridgedPlugin, EKEventEditViewDelegate {
    public let identifier = "GFENativePlugin"
    public let jsName = "GFENative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "biometryType", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addEvents", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "glassSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "glassLens", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "a11y", returnType: CAPPluginReturnPromise)
    ]
    private let store = EKEventStore()
    private var editCall: CAPPluginCall?

    // Accessibility display settings that Liquid Glass must honor (Reduce Transparency, Increase Contrast, Bold Text).
    // The web view does not report Reduce Transparency, so the page asks here and listens for changes.
    public override func load() {
        let names: [NSNotification.Name] = [
            UIAccessibility.reduceTransparencyStatusDidChangeNotification,
            UIAccessibility.darkerSystemColorsStatusDidChangeNotification,
            UIAccessibility.boldTextStatusDidChangeNotification
        ]
        for name in names {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self = self else { return }
                self.notifyListeners("a11yChanged", data: self.a11yFlags())
            }
        }
    }

    private func a11yFlags() -> [String: Any] {
        return [
            "reduceTransparency": UIAccessibility.isReduceTransparencyEnabled,
            "increaseContrast": UIAccessibility.isDarkerSystemColorsEnabled,
            "boldText": UIAccessibility.isBoldTextEnabled
        ]
    }

    @objc func a11y(_ call: CAPPluginCall) {
        call.resolve(a11yFlags())
    }

    @objc func biometryType(_ call: CAPPluginCall) {
        let ctx = LAContext()
        var error: NSError?
        // .deviceOwnerAuthentication falls back to the phone passcode, so nobody gets locked out
        let ok = ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        let name = ctx.biometryType == .faceID ? "Face ID" : (ctx.biometryType == .touchID ? "Touch ID" : "Passcode")
        call.resolve(["available": ok, "name": name])
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Gina Fuchs Elite") { ok, _ in
            call.resolve(["ok": ok])
        }
    }

    // events: [{ title, start, end, location, notes }], times as 20261222T180000 (New York) or with a trailing Z
    @objc func addEvents(_ call: CAPPluginCall) {
        let events = (call.getArray("events", JSObject.self) ?? []).compactMap { makeEvent($0) }
        if events.isEmpty { call.reject("no events"); return }
        DispatchQueue.main.async {
            if events.count == 1 {
                // one lesson: Apple's own "new event" sheet, so the person picks the calendar and taps Add
                let show = {
                    let editor = EKEventEditViewController()
                    editor.eventStore = self.store
                    editor.event = events[0]
                    editor.editViewDelegate = self
                    self.editCall = call
                    self.bridge?.viewController?.present(editor, animated: true)
                }
                if #available(iOS 17.0, *) { show() } else {
                    self.store.requestAccess(to: .event) { ok, _ in
                        DispatchQueue.main.async { ok ? show() : call.resolve(["added": 0, "denied": true]) }
                    }
                }
                return
            }
            let save: (Bool, Error?) -> Void = { ok, _ in
                if !ok { call.resolve(["added": 0, "denied": true]); return }
                var added = 0
                for event in events {
                    event.calendar = self.store.defaultCalendarForNewEvents
                    if (try? self.store.save(event, span: .thisEvent, commit: false)) != nil { added += 1 }
                }
                do { try self.store.commit() } catch { added = 0 }
                call.resolve(["added": added])
            }
            if #available(iOS 17.0, *) { self.store.requestWriteOnlyAccessToEvents(completion: save) }
            else { self.store.requestAccess(to: .event, completion: save) }
        }
    }

    // Liquid Glass lens (iOS 26+): the web bottom bar tells us where the selected tab is, and a real UIGlassEffect view
    // floats there, bending the bar's icons beneath it like Apple's own tab bar. Older iOS or an older Xcode: unsupported,
    // and the web page keeps its own CSS glass.
    private var lens: UIView?

    @objc func glassSupported(_ call: CAPPluginCall) {
        var ok = false
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) { ok = true }
        #endif
        // art: the lens can show the selected tab's icon and label (sent as a transparent picture) on top of the glass
        call.resolve(["supported": ok, "art": true])
    }

    // x, y, w, h in points (same as CSS px, the web view fills the screen); visible; dark; animate
    @objc func glassLens(_ call: CAPPluginCall) {
        let rect = CGRect(x: call.getDouble("x") ?? 0, y: call.getDouble("y") ?? 0, width: call.getDouble("w") ?? 0, height: call.getDouble("h") ?? 0)
        let visible = call.getBool("visible") ?? false
        let dark = call.getBool("dark") ?? false
        let animate = call.getBool("animate") ?? false
        // base64 PNG (transparent) of the selected tab's icon and label, drawn above the glass so they stay sharp and visible
        var art: UIImage? = nil
        if let text = call.getString("art"), let comma = text.firstIndex(of: ","),
           let data = Data(base64Encoded: String(text[text.index(after: comma)...])) {
            art = UIImage(data: data, scale: CGFloat(call.getDouble("scale") ?? 3))
        }
        DispatchQueue.main.async {
            #if compiler(>=6.2)
            if #available(iOS 26.0, *) { self.moveLens(rect, visible: visible, dark: dark, animate: animate, art: art) }
            #endif
            call.resolve()
        }
    }

    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    private func moveLens(_ rect: CGRect, visible: Bool, dark: Bool, animate: Bool, art: UIImage?) {
        guard let host = bridge?.viewController?.view, rect.width > 1, rect.height > 1 else { return }
        let lensView: UIVisualEffectView
        if let existing = lens as? UIVisualEffectView {
            lensView = existing
        } else {
            let effect = UIGlassEffect()
            effect.isInteractive = false
            lensView = UIVisualEffectView(effect: effect)
            lensView.isUserInteractionEnabled = false
            lensView.clipsToBounds = true
            lensView.alpha = 0
            lensView.bounds = CGRect(origin: .zero, size: rect.size)
            lensView.center = CGPoint(x: rect.midX, y: rect.midY)
            host.addSubview(lensView)
            lens = lensView
        }
        let artView: UIImageView
        if let existing = lensView.contentView.viewWithTag(77) as? UIImageView {
            artView = existing
        } else {
            artView = UIImageView()
            artView.tag = 77
            artView.contentMode = .scaleToFill
            lensView.contentView.addSubview(artView)
        }
        if let art = art { artView.image = art }
        lensView.overrideUserInterfaceStyle = dark ? .dark : .light
        lensView.layer.cornerRadius = rect.height / 2
        host.bringSubviewToFront(lensView)
        let place = {
            lensView.bounds = CGRect(origin: .zero, size: rect.size)
            lensView.center = CGPoint(x: rect.midX, y: rect.midY)
            lensView.alpha = visible ? 1 : 0
            artView.frame = CGRect(origin: .zero, size: rect.size)
        }
        if animate && lensView.alpha > 0 {
            // springy travel, with a swell (taller and a touch wider) on the way, like the web lens
            UIView.animate(withDuration: 0.65, delay: 0, usingSpringWithDamping: 0.62, initialSpringVelocity: 0.5, options: [.beginFromCurrentState, .allowUserInteraction], animations: place)
            UIView.animateKeyframes(withDuration: 0.65, delay: 0, options: [.allowUserInteraction], animations: {
                UIView.addKeyframe(withRelativeStartTime: 0, relativeDuration: 0.28) { lensView.transform = CGAffineTransform(scaleX: 1.06, y: 1.28) }
                UIView.addKeyframe(withRelativeStartTime: 0.28, relativeDuration: 0.72) { lensView.transform = .identity }
            })
        } else {
            UIView.animate(withDuration: 0.2, animations: place)
        }
    }
    #endif

    private func makeEvent(_ item: JSObject) -> EKEvent? {
        guard let start = date(item["start"] as? String), let end = date(item["end"] as? String) else { return nil }
        let event = EKEvent(eventStore: store)
        event.title = item["title"] as? String ?? "Fastpitch lesson"
        event.startDate = start
        event.endDate = end
        event.location = item["location"] as? String
        event.notes = item["notes"] as? String
        return event
    }

    private func date(_ text: String?) -> Date? {
        guard let text = text else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd'T'HHmmss"
        f.timeZone = TimeZone(identifier: text.hasSuffix("Z") ? "UTC" : "America/New_York")
        return f.date(from: String(text.prefix(15)))
    }

    public func eventEditViewController(_ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction) {
        controller.dismiss(animated: true)
        editCall?.resolve(["added": action == .saved ? 1 : 0])
        editCall = nil
    }
}

class GFEViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(GFENativePlugin())
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = GFEViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
