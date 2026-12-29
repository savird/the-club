import SwiftUI
import UIKit

/// Light, dark, or whatever the iPhone is set to. Remembered on this phone, signed in or not.
enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    static let key = "club-driver-theme"
    var id: String { rawValue }

    var name: String {
        switch self {
        case .system: "Automatic"
        case .light: "Light"
        case .dark: "Dark"
        }
    }

    var icon: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max"
        case .dark: "moon"
        }
    }

    var style: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    static var saved: Appearance { Appearance(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .system }
}

/// Puts the choice on the window, so every sheet, alert and full-screen cover in it follows too. It's set as the
/// view joins the window, before anything is drawn, so the wrong one never shows.
private struct WindowAppearance: UIViewRepresentable {
    let choice: Appearance

    final class Probe: UIView {
        var choice: Appearance = .saved { didSet { apply() } }
        override func willMove(toWindow window: UIWindow?) {
            super.willMove(toWindow: window)
            window?.overrideUserInterfaceStyle = choice.style
        }
        func apply() { window?.overrideUserInterfaceStyle = choice.style }
    }

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.isUserInteractionEnabled = false
        v.choice = choice
        return v
    }
    func updateUIView(_ v: Probe, context: Context) { if v.choice != choice { v.choice = choice } }
}

extension View {
    func appearance(_ choice: Appearance) -> some View { background(WindowAppearance(choice: choice).accessibilityHidden(true)) }
}

/// Always in reach: at the top of the sign-in page and of every tab.
struct AppearanceButton: View {
    @AppStorage(Appearance.key) private var choice = Appearance.system

    var body: some View {
        Menu {
            Picker("Appearance", selection: $choice) {
                ForEach(Appearance.allCases) { Label($0.name, systemImage: $0.icon).tag($0) }
            }
        } label: {
            Image(systemName: choice.icon).font(.system(size: 18, weight: .medium)).foregroundStyle(Palette.ink)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Light or dark")
        .accessibilityValue(choice.name)
        .accessibilityIdentifier("appearance")
    }
}

/// The same choice spelled out, on the Account tab.
struct AppearanceRow: View {
    @AppStorage(Appearance.key) private var choice = Appearance.system

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Light or dark").font(.system(size: 15)).foregroundStyle(Palette.muted)
            Picker("Light or dark", selection: $choice) { ForEach(Appearance.allCases) { Text($0.name).tag($0) } }
                .pickerStyle(.segmented)
            if choice == .system {
                Text("Follows this iPhone’s setting.").font(.system(size: 13)).foregroundStyle(Palette.muted)
            }
        }
        .padding(.vertical, 12)
    }
}
