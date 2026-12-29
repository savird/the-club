# Val Driver (iOS)

The driver app, in SwiftUI. It replaces the old `/driver` web page and keeps the same flow:
go online → accept an offer → pick up at Val (check items, seal) → drive → arrive →
check ID (valid ID, name matches, 21+ by date of birth) → complete, or return the order.

## Where it sends requests

Only to the deployed site, set by the `API_BASE_URL` build setting (default
`https://the-club-8lz9.vercel.app`). `Config.swift` refuses anything that isn't https on a public
host (no localhost, no private network addresses) and falls back to production.

The app uses these routes:

| Call | Route |
|---|---|
| Sign in / out | `POST /api/driver/login` (username and password, cookie), `POST /api/driver/login/out` |
| Who I am | `GET /api/driver/roster` (only the signed-in driver) |
| Board | `GET /api/driver/{driver}/board` (polled every 2.5 s) |
| Steps | `POST /api/driver/{driver}/orders/{order}` with `action` |
| Location | `POST /api/driver/{driver}/location` while online (every 5 s on a delivery, 30 s between orders) |
| Offline | `POST /api/driver/{driver}/offline`: the server forgets the spot |

On a server without the last two (or the board's `week`), everything else still works.

The site passes these on to the backend's `/driver` API with the backend secret, which never
goes in the app.

## Light and dark

The button at the top of the sign-in page and of every tab, and the same choice on the Account tab: Automatic (the
iPhone's setting), Light or Dark, remembered on the phone. `Appearance.swift` puts it on the window, so sheets and
alerts follow. The launch screen is one fixed color in both. Colors are in `Theme.swift`; after changing one, run
`python3 tools/contrast.py`.

## Location

"While Using the App" permission, asked when the driver goes online (required to go online). It keeps
running while they're in a maps app and stops when they go offline, sign out or close the app. The
server keeps only the latest spot, for 3 minutes, to work out the member's ETA; members never get the
spot itself. If location is turned off mid-delivery the steps still work, with a notice.

Alerts (new order, order canceled or taken back, stop reached) are sent by the app itself, so they
come only while it's online and open, on screen or behind another app. Alerts to a closed app need
Apple push notifications, which need the paid Apple Developer Program.

## Run it

Open `ClubDriver.xcodeproj` in Xcode, pick a simulator or your iPhone, Run. For a phone, choose
your team under Signing & Capabilities. Requires iOS 17.

Debug builds only: launch with `-mockData` to use made-up orders held in memory instead of the
live site (add `-mockSignedIn`, `-club-driver d1`, `-mockStage at_door` to jump to a screen).
