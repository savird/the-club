import Foundation
import Observation

/// Who's signed in. The server says which driver that is; the app never chooses.
@MainActor
@Observable
final class Session {
    enum Auth { case checking, signedOut, signedIn }

    let api: DriverAPI
    let location = LocationService()
    var auth: Auth = .checking
    var driver: Driver?
    var onfleet = false
    var loadError: String?
    var notice: String? // why they were signed out, when it wasn't their doing

    enum Keys {
        static let online = "club-driver-online"
        static let username = "club-driver-username" // the last one that signed in, filled in next time
    }

    init(api: DriverAPI) { self.api = api }

    func load() async {
        do {
            let r = try await api.roster()
            driver = r.drivers.first
            onfleet = r.onfleet ?? false
            loadError = nil
            auth = driver == nil ? .signedOut : .signedIn
        } catch let e as APIError where e.signedOut {
            forget() // cut off while the app was closed: whoever signs in next starts offline
        } catch let e as APIError {
            loadError = e.message
            if auth == .checking { auth = .signedOut }
        } catch {
            auth = .signedOut
        }
    }

    func signIn(username: String, password: String) async throws {
        try await api.signIn(username: username, password: password)
        notice = nil
        await load()
    }

    func signOut() async {
        location.stop()
        if let driver { await api.endShift(driver: driver.id) } // while still signed in
        await api.signOut()
        forget()
    }

    /// The server no longer accepts this sign-in: disabled, a new password, or signed out elsewhere.
    func expired() {
        location.stop()
        notice = "You were signed out. Sign in again, or ask the Val team for help."
        forget()
    }

    private func forget() {
        UserDefaults.standard.removeObject(forKey: Keys.online)
        driver = nil
        auth = .signedOut
    }
}
