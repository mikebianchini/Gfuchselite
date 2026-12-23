# iPhone test app (Capacitor)

A thin iPhone shell that loads the live Portal (`https://app.gfuchselite.com`) inside a native WebView. The web app is not copied into it, so every normal release shows up in the app with no App Store update. Test build only; nothing is submitted or changed for families.

## Build and install on your iPhone (Mac)
1. Install Xcode from the Mac App Store (open it once, accept the license).
2. In Terminal: `cd ~/Gfuchselite && git pull && npm install && npx cap sync ios && open "ios/App/Gina Fuchs Elite Portal.xcworkspace"`
3. In Xcode: click the **App** project (left sidebar) > **Signing & Capabilities** > tick *Automatically manage signing* > pick your Team (your developer account).
4. Plug in your iPhone (trust the computer; turn on Developer Mode in Settings > Privacy & Security if asked). Pick it at the top of Xcode, press the Play button.
5. First launch: on the iPhone, Settings > General > VPN & Device Management > trust your developer account.

Splash/loader: native launch screen (still first frame of the in-page loader, built by `node tools/build-splash.js` into `ios/App/App/Assets.xcassets/Splash.imageset`; no spinner), hidden by `index.html` once the page loads (8 s safety timeout).

App-only extras: Face ID lock (Menu), Add to Calendar and alert buttons use the small `GFENative` plugin in `SceneDelegate.swift` and categories in `AppDelegate.swift`. Camera, microphone, Face ID and calendar permission texts are in `Info.plist`. Native changes need a rebuild in Xcode.

## Things to check (likely to behave differently in the wrapper)
- **Apple Pay** (Clover): Apple Pay does not work inside a WebView; the card form should still work. Apple Pay buttons will be hidden/failing.
- **Push alerts**: web push (service worker) does not work in a WebView. Needs native push (APNs plugin + a worker change) as a later step.
- **Sign-in / family links** (`?f=<token>`, staff magic links): tapping a link in email opens Safari, not the app. Needs Universal Links (Associated Domains + an apple-app-site-association file on app.gfuchselite.com).
- **Add to Home Screen / Turn on alerts cards** will still show inside the app; hide them when the user agent contains `GFEiOSApp` (not done yet, would be an app release).
- Haptics, pull-to-refresh, safe areas: verify on device.
- Android later: `npm i @capacitor/android && npx cap add android`.

## Send it to Gina (TestFlight)
One-time, in App Store Connect (appstoreconnect.apple.com):
1. Apps > + > New App: iOS, name "Gina Fuchs Elite", bundle ID `com.gfuchselite.portal`, any SKU.
2. Users and Access > add Gina (her Apple ID email) with role **App Manager** or **Developer**, so she can be an *internal* tester. Internal testers need no Apple review. She accepts the email invite.
3. TestFlight tab > Internal Testing > + group > add Gina.

Each build (Mac):
1. `cd ~/Gfuchselite && git pull && npm install && npx cap sync ios && open "ios/App/Gina Fuchs Elite Portal.xcworkspace"`
2. In Xcode set the run target to **Any iOS Device (arm64)**. Bump **Build** (`CURRENT_PROJECT_VERSION`) every upload; it must be higher than the last one.
3. Product > Archive > Distribute App > App Store Connect > Upload (keep automatic signing).
4. After ~10 min processing, Gina gets it in the TestFlight app. Since the app loads the live site, web releases reach her without a new build; only native changes need a new upload.

Push alerts on TestFlight: they use Apple's production push server. The worker (`cloudflare/push`) already tries production, then sandbox, and the Xcode archive switches the entitlement to production by itself, so the same APNs key works. Gina must open the app, sign in, and allow alerts.
