import CoreLocation
import Observation
import UIKit

/// The driver's real position, only while they're online. The permission is "While Using the App":
/// started on screen, it carries on while the driver is in a maps app (iOS shows its location
/// indicator) and stops when they go offline, sign out or close the app.
@MainActor
@Observable
final class LocationService: NSObject {
    enum Access { case notAsked, allowed, denied }

    private(set) var access: Access = .notAsked
    /// False when the driver allowed only an approximate spot, which is miles off: no use for a route.
    private(set) var precise = true
    private(set) var here: CLLocation?
    private(set) var running = false

    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.activityType = .automotiveNavigation
        manager.pausesLocationUpdatesAutomatically = false
        read()
    }

    /// Shows iOS's own question. It appears once; after that only Settings can change the answer.
    func ask() { manager.requestWhenInUseAuthorization() }

    /// Follows the driver: closely on a delivery, more loosely (easier on the battery) between orders.
    func start(delivering: Bool) {
        guard access == .allowed else { return }
        manager.desiredAccuracy = delivering ? kCLLocationAccuracyBest : kCLLocationAccuracyNearestTenMeters
        manager.distanceFilter = delivering ? 10 : 25
        guard !running else { return }
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.startUpdatingLocation()
        running = true
    }

    func stop() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        running = false
        here = nil
    }

    /// Meters from the driver to a [longitude, latitude] point, less what the GPS may be off by.
    func meters(to l: [Double]?) -> Double? {
        guard let here, let l, l.count == 2 else { return nil }
        return max(0, here.distance(from: CLLocation(latitude: l[1], longitude: l[0])) - here.horizontalAccuracy)
    }

    static func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    private func read() {
        switch manager.authorizationStatus {
        case .notDetermined: access = .notAsked
        case .authorizedWhenInUse, .authorizedAlways: access = .allowed
        default: access = .denied
        }
        precise = manager.accuracyAuthorization == .fullAccuracy
        if access == .denied, running { stop() }
        if !precise { here = nil }
    }
}

// CLLocationManager calls its delegate on the thread that made it: the main one.
extension LocationService: CLLocationManagerDelegate {
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated { read() }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            // Old or very rough fixes (indoors, just after starting) would put the car in the wrong street.
            guard running, precise, let l = locations.last, l.horizontalAccuracy >= 0, l.horizontalAccuracy <= 200,
                  l.timestamp.timeIntervalSinceNow > -60 else { return }
            here = l
        }
    }

    // A fix can fail for a moment (a tunnel, a garage). Updates carry on by themselves.
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
