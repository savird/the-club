import Foundation
import Observation

/// Who's signed in and which driver they are. Sign-in is a texted code; then the driver is picked
/// from the roster (demo: any signed-in number may pick any driver).
@MainActor
@Observable
final class Session {
    enum Auth { case checking, signedOut, signedIn }

    let api: DriverAPI
    let location = LocationService()
    var auth: Auth = .checking
    var roster: [Driver] = []
    var onfleet = false
    var driverId: String? {
        didSet { UserDefaults.standard.set(driverId, forKey: Keys.driver) }
    }
    var loadError: String?

    var driver: Driver? { roster.first { $0.id == driverId } }

    enum Keys {
        static let driver = "club-driver"
        static let online = "club-driver-online"
        static let phone = "club-driver-phone" // the last number that signed in, filled in next time
    }

    init(api: DriverAPI) {
        self.api = api
        driverId = UserDefaults.standard.string(forKey: Keys.driver)
    }

    func load() async {
        do {
            let r = try await api.roster()
            roster = r.drivers
            onfleet = r.onfleet ?? false
            loadError = nil
            auth = .signedIn
        } catch let e as APIError where e.signedOut {
            auth = .signedOut
        } catch let e as APIError {
            loadError = e.message
            if auth == .checking { auth = .signedOut }
        } catch {
            auth = .signedOut
        }
    }

    func signIn(phone: String, request: String, code: String) async throws {
        try await api.signIn(phone: phone, request: request, code: code)
        await load()
    }

    func pick(_ id: String?) {
        if let old = driverId, old != id { Task { await api.endShift(driver: old) } }
        location.stop()
        UserDefaults.standard.removeObject(forKey: Keys.online)
        driverId = id
    }

    func signOut() async {
        location.stop()
        if let driverId { await api.endShift(driver: driverId) } // while still signed in
        await api.signOut()
        UserDefaults.standard.removeObject(forKey: Keys.online)
        auth = .signedOut
    }

    func expired() {
        location.stop()
        auth = .signedOut
    }
}
