# Club Driver (iOS)

The driver app, in SwiftUI. It replaces the old `/driver` web page and keeps the same flow:
go online → accept an offer → pick up at the Club (check items, seal) → drive → arrive →
check ID (valid ID, name matches, 21+ by date of birth) → complete, or return the order.

## Where it sends requests

Only to the deployed site, set by the `API_BASE_URL` build setting (default
`https://the-club-8lz9.vercel.app`). `Config.swift` refuses anything that isn't https on a public
host (no localhost, no private network addresses) and falls back to production.

The app uses the site's existing routes, so it needs no backend changes:

| Call | Route |
|---|---|
| Sign in / out | `POST /api/admin/login`, `POST /api/admin/logout` (team sign-in, cookie) |
| Drivers | `GET /api/driver/roster` |
| Board | `GET /api/driver/{driver}/board` (polled every 2.5 s) |
| Steps | `POST /api/driver/{driver}/orders/{order}` with `action` |

The site passes these on to the backend's `/driver` API with the backend secret, which never
goes in the app.

## Run it

Open `ClubDriver.xcodeproj` in Xcode, pick a simulator or your iPhone, Run. For a phone, choose
your team under Signing & Capabilities. Requires iOS 17.

Debug builds only: launch with `-mockData` to use made-up orders held in memory instead of the
live site (add `-mockSignedIn`, `-club-driver d1`, `-mockStage at_door` to jump to a screen).
