import SwiftUI
import MapKit

/// A real Apple map of the delivery: the driver (a fixed demo spot near the Club, see Config), the Club and
/// the member's address, with the road route driver -> Club (dashed) -> member (solid). An overview only:
/// turn-by-turn directions stay in the Directions button, which opens Apple Maps.
struct RouteMap: View {
    let order: Order?
    let online: Bool
    let now: Date

    @State private var camera: MapCameraPosition = .automatic
    @State private var dest: CLLocationCoordinate2D?
    @State private var toClub: MKPolyline?
    @State private var toMember: MKPolyline?

    private var club: CLLocationCoordinate2D {
        guard let l = order?.pickup.location, l.count == 2 else { return Config.clubAt }
        return CLLocationCoordinate2D(latitude: l[1], longitude: l[0]) // [longitude, latitude]
    }

    private var label: String {
        guard let o = order else { return online ? "You’re near the Club" : "Map" }
        switch o.stage {
        case .toStore: return "Heading to the Club"
        case .atStore: return "At the Club"
        case .toCustomer: return "Driving to \(o.customer)"
        case .atDoor: return "At \(o.customer)’s door"
        }
    }

    var body: some View {
        let stage = order?.stage
        let onRoute = stage == .toCustomer || stage == .atDoor
        Map(position: $camera, interactionModes: [.pan, .zoom]) {
            if let toClub, order != nil {
                MapPolyline(toClub)
                    .stroke(Palette.copper.opacity(onRoute ? 0.35 : 1), style: StrokeStyle(lineWidth: 4, lineCap: .round, dash: [2, 7]))
            }
            if let toMember {
                MapPolyline(toMember)
                    .stroke(Palette.ink.opacity(onRoute ? 0.9 : 0.4), style: StrokeStyle(lineWidth: onRoute ? 5 : 3.5, lineCap: .round, lineJoin: .round))
            }
            Annotation("The Club", coordinate: club, anchor: .center) { ClubPin() }
            if let dest, let o = order {
                Annotation(o.customer, coordinate: dest, anchor: .center) { HomePin(at: stage == .atDoor) }
            }
            if online || order != nil {
                Annotation("You", coordinate: Config.driverAt, anchor: .center) { Car() }
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
        .mapControlVisibility(.hidden)
        .overlay { if !online && order == nil { Palette.canvas.opacity(0.35).allowsHitTesting(false) } }
        .overlay(alignment: .topLeading) {
            Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(Palette.ink)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Palette.canvas.opacity(0.9))
                .padding(12)
        }
        .overlay(alignment: .topTrailing) {
            Text("Demo: fixed driver spot").font(.system(size: 10)).foregroundStyle(Palette.muted)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Palette.canvas.opacity(0.85))
                .padding(8)
        }
        .accessibilityElement()
        .accessibilityLabel("Map. \(label)")
        .task(id: order?.id) { await load() }
    }

    /// Finds the member's spot (from the order, else from its address) and the two road routes.
    private func load() async {
        let found: CLLocationCoordinate2D?
        if let l = order?.location, l.count == 2 {
            found = CLLocationCoordinate2D(latitude: l[1], longitude: l[0])
        } else if let line = order?.address_line, !line.isEmpty {
            found = try? await CLGeocoder().geocodeAddressString(line).first?.location?.coordinate
        } else {
            found = nil
        }
        dest = found
        toClub = await Self.route(Config.driverAt, club)
        toMember = if let found { await Self.route(club, found) } else { nil }
        withAnimation { camera = .automatic }
    }

    /// The road route between two points from Apple's directions service (a straight line if it can't be reached).
    private static func route(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) async -> MKPolyline {
        let req = MKDirections.Request()
        req.source = MKMapItem(placemark: MKPlacemark(coordinate: a))
        req.destination = MKMapItem(placemark: MKPlacemark(coordinate: b))
        req.transportType = .automobile
        if let r = try? await MKDirections(request: req).calculate().routes.first { return r.polyline }
        var pts = [a, b]
        return MKPolyline(coordinates: &pts, count: 2)
    }
}

private struct ClubPin: View {
    var body: some View {
        Text("C").font(.system(size: 13, design: .serif)).foregroundStyle(Palette.canvas)
            .frame(width: 24, height: 24).background(Palette.ink)
            .accessibilityHidden(true)
    }
}

private struct HomePin: View {
    let at: Bool
    var body: some View {
        Circle().fill(Palette.copper).frame(width: 16, height: 16)
            .overlay(Circle().stroke(.white, lineWidth: 3))
            .background(Circle().fill(Palette.copper.opacity(at ? 0.35 : 0.2)).frame(width: 32, height: 32))
            .accessibilityHidden(true)
    }
}

private struct Car: View {
    @State private var ping = false
    var body: some View {
        ZStack {
            Circle().fill(Palette.sage.opacity(0.25)).frame(width: 30, height: 30).scaleEffect(ping ? 1.6 : 1).opacity(ping ? 0 : 1)
            Circle().fill(.white).frame(width: 16, height: 16).overlay(Circle().stroke(Palette.ink, lineWidth: 2))
            Circle().fill(Palette.ink).frame(width: 7, height: 7)
        }
        .onAppear { withAnimation(.easeOut(duration: 1.4).repeatForever(autoreverses: false)) { ping = true } }
        .accessibilityHidden(true)
    }
}
