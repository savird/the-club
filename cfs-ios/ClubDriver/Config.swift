import Foundation
import CoreLocation

/// Where the app sends its requests: the deployed site (Vercel), which signs the driver in and passes
/// each call on to the backend's /driver API. The app never talks to the backend directly (that would
/// need the backend's secret inside the app) and never to a local machine.
///
/// The address comes from the `API_BASE_URL` build setting (Info.plist key `ClubAPIBaseURL`).
/// Only https addresses on a public host are accepted; anything else falls back to production.
enum Config {
    static let production = URL(string: "https://the-club-8lz9.vercel.app")!

    /// Val's spot on the map (the Onfleet hub, same as the website's src/lib/geo.ts), for when no order says.
    static let clubAt = CLLocationCoordinate2D(latitude: 33.4373, longitude: -112.024)

    static let apiBase: URL = {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "ClubAPIBaseURL") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard let url = URL(string: raw), isAllowed(url) else { return production }
        return url
    }()

    static func isAllowed(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased(), !host.isEmpty else { return false }
        let local = ["localhost", "127.0.0.1", "::1", "0.0.0.0"]
        if local.contains(host) || host.hasSuffix(".localhost") || host.hasSuffix(".local") { return false }
        // Private network ranges (a laptop on the same Wi-Fi) are not allowed either.
        let privateRanges = ["10.", "192.168.", "169.254."]
        if privateRanges.contains(where: host.hasPrefix) { return false }
        if host.hasPrefix("172."), let second = Int(host.split(separator: ".").dropFirst().first ?? ""), (16...31).contains(second) {
            return false
        }
        return true
    }
}
