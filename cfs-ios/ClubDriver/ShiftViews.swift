import SwiftUI

/// Before iOS's own question: what the location is for. Continue always leads to that question.
struct LocationIntro: View {
    let onContinue: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image(systemName: "location.fill").font(.system(size: 26)).foregroundStyle(Palette.copper)
                .accessibilityHidden(true)
            Text("Your location, while you drive").font(.display(32)).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 16)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 14) {
                point("Shows your route and arrival time to Val and to the member.")
                point("Tells the member how many minutes away you are. They don’t see your location.")
                point("Carries on while you’re in a maps app. It stops when you go offline.")
            }
            .padding(.top, 20)
            Spacer(minLength: 24)
            Text("On the next screen, choose Allow While Using App.")
                .font(.system(size: 14)).foregroundStyle(Palette.muted)
            Button("Continue", action: onContinue).buttonStyle(PrimaryButtonStyle()).padding(.top, 12)
        }
        .padding(.horizontal, 24).padding(.top, 36).padding(.bottom, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Palette.canvas)
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "checkmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.sage).padding(.top, 3)
            Text(text).font(.system(size: 16)).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Something the driver should fix, above the step they're on.
struct Notice: View {
    let icon: String
    let text: String
    var button: String?
    var action: () -> Void = {}

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.system(size: 15)).accessibilityHidden(true)
            Text(text).font(.system(size: 13.5)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let button {
                Button(button, action: action).font(.system(size: 13.5, weight: .semibold)).underline().frame(minHeight: 44)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16).padding(.vertical, button == nil ? 10 : 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.clay)
    }
}

/// The shift that just ended.
struct Shift: Identifiable {
    let id = UUID()
    let minutes: Int
    let deliveries: Int
    let earned: Double
}

struct ShiftView: View {
    let shift: Shift
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Caps("Shift ended")
            Text(Format.money(shift.earned)).font(.display(52)).monospacedDigit().foregroundStyle(Palette.ink).padding(.top, 8)
            VStack(spacing: 0) {
                Hairline()
                row("Time online", shift.minutes >= 60 ? "\(shift.minutes / 60) h \(shift.minutes % 60) min" : "\(shift.minutes) min")
                Hairline()
                row("Deliveries", "\(shift.deliveries)")
                Hairline()
            }
            .padding(.top, 20)
            Spacer(minLength: 20)
            Button("Done") { dismiss() }.buttonStyle(PrimaryButtonStyle(tint: Palette.ink))
        }
        .padding(.horizontal, 24).padding(.top, 32).padding(.bottom, 16)
        .background(Palette.canvas)
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).foregroundStyle(Palette.muted)
            Spacer()
            Text(v).fontWeight(.medium).monospacedDigit().foregroundStyle(Palette.ink)
        }
        .font(.system(size: 15)).padding(.vertical, 12)
    }
}

/// Where the Directions button goes.
enum MapsApp: String, CaseIterable, Identifiable {
    case apple = "Apple Maps", google = "Google Maps", waze = "Waze"
    static let key = "club-driver-maps"
    var id: String { rawValue }

    /// Web links that open the app when it's installed and its website when it isn't.
    func url(location: [Double]?, address: String) -> URL? {
        let point = location.flatMap { $0.count == 2 ? "\($0[1]),\($0[0])" : nil } // [longitude, latitude]
        let to = point ?? address
        var c: URLComponents
        switch self {
        case .apple:
            c = URLComponents(string: "https://maps.apple.com/")!
            c.queryItems = [URLQueryItem(name: "daddr", value: to), URLQueryItem(name: "dirflg", value: "d")]
        case .google:
            c = URLComponents(string: "https://www.google.com/maps/dir/")!
            c.queryItems = [URLQueryItem(name: "api", value: "1"), URLQueryItem(name: "destination", value: to),
                            URLQueryItem(name: "travelmode", value: "driving")]
        case .waze:
            c = URLComponents(string: "https://waze.com/ul")!
            c.queryItems = [URLQueryItem(name: point == nil ? "q" : "ll", value: to), URLQueryItem(name: "navigate", value: "yes")]
        }
        return c.url
    }
}
