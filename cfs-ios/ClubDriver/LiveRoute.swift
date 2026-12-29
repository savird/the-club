import MapKit
import Observation

/// The road ahead: from where the driver is now to the next stop, with the real drive time. Worked out
/// again as the driver moves, but not on every fix (Apple limits how often routes can be asked for).
@MainActor
@Observable
final class LiveRoute {
    private(set) var leg: MKPolyline? // driver -> next stop
    private(set) var after: MKPolyline? // Val -> member, while the bag still has to be picked up
    private(set) var member: CLLocationCoordinate2D?
    private(set) var arrival: Date?
    private(set) var miles: Double?

    private var orderId: String?
    private var pickedUp = false
    private var from: CLLocation?
    private var asked = Date.distantPast
    private var task: Task<Void, Never>?

    static func club(_ order: Order?) -> CLLocationCoordinate2D {
        point(order?.pickup.location) ?? Config.clubAt
    }

    /// [longitude, latitude], as the backend sends it.
    static func point(_ l: [Double]?) -> CLLocationCoordinate2D? {
        guard let l, l.count == 2 else { return nil }
        return CLLocationCoordinate2D(latitude: l[1], longitude: l[0])
    }

    func minutes(_ now: Date) -> Int? {
        arrival.map { max(1, Int(($0.timeIntervalSince(now) / 60).rounded())) }
    }

    /// Called every second; asks for a new route only when there's a reason to.
    func update(order: Order?, here: CLLocation?) {
        guard let order else {
            if orderId != nil { reset(); orderId = nil }
            return
        }
        let out = order.status == .out
        if order.id != orderId || out != pickedUp {
            reset()
            orderId = order.id
            pickedUp = out
        }
        guard task == nil else { return }
        let since = Date().timeIntervalSince(asked)
        let moved = here.map { h in from.map { h.distance(from: $0) } ?? .infinity } ?? 0
        guard asked == .distantPast || (moved > 250 && since > 20) || since > 60 else { return }
        asked = Date()
        task = Task { [weak self] in
            await self?.load(order, here)
            if !Task.isCancelled { self?.task = nil }
        }
    }

    private func reset() {
        task?.cancel()
        task = nil
        (leg, after, member, arrival, miles, from) = (nil, nil, nil, nil, nil, nil)
        asked = .distantPast
    }

    private func load(_ order: Order, _ here: CLLocation?) async {
        let club = Self.club(order), out = order.status == .out
        var spot = member ?? Self.point(order.location)
        if spot == nil, !order.address_line.isEmpty {
            spot = try? await CLGeocoder().geocodeAddressString(order.address_line).first?.location?.coordinate
        }
        let preview: MKPolyline? = if !out, after == nil, let spot { await Self.route(club, spot)?.polyline } else { after }
        var ahead: MKRoute?
        if let here, let stop = out ? spot : club { ahead = await Self.route(here.coordinate, stop) }
        guard !Task.isCancelled else { return }
        member = spot
        after = out ? nil : preview
        // No answer (no signal): keep the last route and arrival time rather than blanking the map.
        if let ahead {
            leg = ahead.polyline
            arrival = Date().addingTimeInterval(ahead.expectedTravelTime)
            miles = ahead.distance / 1609.34
            from = here
        }
    }

    private static func route(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) async -> MKRoute? {
        let req = MKDirections.Request()
        req.source = MKMapItem(placemark: MKPlacemark(coordinate: a))
        req.destination = MKMapItem(placemark: MKPlacemark(coordinate: b))
        req.transportType = .automobile
        return try? await MKDirections(request: req).calculate().routes.first
    }
}
