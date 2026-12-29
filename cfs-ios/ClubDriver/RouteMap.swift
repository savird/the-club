import SwiftUI
import MapKit

/// The map of the delivery: where the driver is now, the road to the next stop, Val and the member's
/// address. An overview: turn-by-turn is the Directions button, which opens the driver's maps app.
struct RouteMap: View {
    let order: Order?
    let online: Bool
    let here: CLLocation?
    let route: LiveRoute
    let now: Date

    @State private var camera: MapCameraPosition = .automatic

    private var label: String {
        guard let o = order else { return online ? (here == nil ? "Finding you…" : "You’re online") : "Val" }
        let left = route.minutes(now).map { m in " · \(m) min" + (route.miles.map { " · \(Format.miles($0)) mi" } ?? "") } ?? ""
        switch o.stage {
        case .toStore: return "Heading to Val" + left
        case .atStore: return "At Val"
        case .toCustomer: return "Driving to \(o.customer)" + left
        case .atDoor: return "At \(o.customer)’s door"
        }
    }

    var body: some View {
        let stage = order?.stage
        let onRoute = stage == .toCustomer || stage == .atDoor
        Map(position: $camera, bounds: MapCameraBounds(minimumDistance: 1500), interactionModes: [.pan, .zoom]) {
            if order != nil, let after = route.after {
                MapPolyline(after)
                    .stroke(Palette.ink.opacity(0.35), style: StrokeStyle(lineWidth: 3.5, lineCap: .round, dash: [2, 7]))
            }
            if order != nil, let leg = route.leg {
                MapPolyline(leg)
                    .stroke(Palette.copper, style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
            }
            if !onRoute {
                Annotation("Val", coordinate: LiveRoute.club(order), anchor: .center) { ClubPin() }
            }
            if let member = route.member, let o = order {
                Annotation(o.customer, coordinate: member, anchor: .center) { HomePin(at: stage == .atDoor) }
            }
            if let here {
                Annotation("You", coordinate: here.coordinate, anchor: .center) { Car() }
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll, showsTraffic: order != nil))
        .mapControlVisibility(.hidden)
        .overlay { if !online && order == nil { Palette.canvas.opacity(0.35).allowsHitTesting(false) } }
        .overlay(alignment: .topLeading) {
            Text(label).font(.system(size: 12, weight: .medium)).monospacedDigit().foregroundStyle(Palette.ink)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Palette.canvas.opacity(0.9))
                .padding(12)
        }
        .overlay(alignment: .topTrailing) {
            if camera.positionedByUser {
                Button { withAnimation { camera = .automatic } } label: {
                    Image(systemName: "location.viewfinder").font(.system(size: 18)).foregroundStyle(Palette.ink)
                        .frame(width: 44, height: 44).background(Palette.canvas.opacity(0.95))
                }
                .accessibilityLabel("Show the whole route")
                .padding(8)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Map. \(label)")
        .onChange(of: stage) { withAnimation { camera = .automatic } }
    }
}

private struct ClubPin: View {
    var body: some View {
        Text("V").font(.system(size: 13, design: .serif)).foregroundStyle(Palette.canvas)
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
            Circle().fill(Palette.canvas).frame(width: 16, height: 16).overlay(Circle().stroke(Palette.ink, lineWidth: 2))
            Circle().fill(Palette.ink).frame(width: 7, height: 7)
        }
        .onAppear { withAnimation(.easeOut(duration: 1.4).repeatForever(autoreverses: false)) { ping = true } }
        .accessibilityHidden(true)
    }
}
