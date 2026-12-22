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
        CAPPluginMethod(name: "addEvents", returnType: CAPPluginReturnPromise)
    ]
    private let store = EKEventStore()
    private var editCall: CAPPluginCall?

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
