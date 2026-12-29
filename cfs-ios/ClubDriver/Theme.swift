import SwiftUI
import UIKit

/// Val's colors (cfs-frontend/src/app/globals.css), with the site's dark theme for Dark Mode. Drivers read this in
/// full sun and at night, so words are stronger here than on the site: at least 7:1 against the page for ink, muted
/// and faint, and 4.5:1 for the colors. tools/contrast.py checks it. A color that has white words on it is a "Fill".
enum Palette {
    static let canvas = dynamic(light: 0xFAF9F6, dark: 0x111111)
    static let plate = dynamic(light: 0xECE8E1, dark: 0x1C1C1C)
    static let ink = dynamic(light: 0x111111, dark: 0xF3F0E9)
    static let muted = dynamic(light: 0x4A453D, dark: 0xC4BDB2)
    static let faint = dynamic(light: 0x565047, dark: 0xB0A99E)
    static let copper = dynamic(light: 0xA14722, dark: 0xE8926A)
    static let copperFill = Color(hex: 0xA14722)
    static let copperDeep = Color(hex: 0x7F3618)
    static let sage = dynamic(light: 0x4C5E42, dark: 0xA9BA9D)
    static let sageFill = Color(hex: 0x4C5E42)
    static let clay = dynamic(light: 0x8E3B28, dark: 0xF0A08C)
    static let clayFill = Color(hex: 0x8E3B28)
    static let hairline = ink.opacity(0.16)
    static let hairlineStrong = ink.opacity(0.5)

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension Color {
    init(hex: UInt32) { self.init(uiColor: UIColor(hex: hex)) }
}

extension Font {
    /// The site's display face, Cormorant Garamond at medium weight (bundled, see FontRegistry.swift).
    static func display(_ size: CGFloat) -> Font { BrandFont.display(size) }
}

// MARK: - Haptics

/// One place for the app's taps and buzzes, so every step feels the same.
@MainActor
enum Haptics {
    static func tick() { UISelectionFeedbackGenerator().selectionChanged() }
    static func tap(_ style: UIImpactFeedbackGenerator.FeedbackStyle = .light) { UIImpactFeedbackGenerator(style: style).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func warning() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    static func error() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
}

// MARK: - Motion

extension Animation {
    /// The step-to-step hand-off: quick, settles without bounce.
    static let step = Animation.spring(response: 0.42, dampingFraction: 0.88)
}

extension AnyTransition {
    /// The next step slides in from the right as the last one leaves to the left. Fades only with Reduce Motion.
    static func step(reduceMotion: Bool) -> AnyTransition {
        reduceMotion ? .opacity : .asymmetric(
            insertion: .offset(x: 48).combined(with: .opacity),
            removal: .offset(x: -48).combined(with: .opacity)
        )
    }
}

// MARK: - Slide to confirm

/// For the steps that can't be undone (pickup, hand-off, return): drag the handle to the end to confirm.
/// A tap can't trigger it by accident. VoiceOver users double-tap it like a button.
struct SlideToConfirm: View {
    let title: String
    var tint: Color = Palette.copperFill
    var on: Color = .white // what's written on the tint
    var busy = false
    let action: () -> Void

    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var drag: CGFloat = 0
    @State private var done = false
    @State private var armed = false

    private let height: CGFloat = 58

    var body: some View {
        GeometryReader { geo in
            let travel = max(1, geo.size.width - height)
            let x = done || busy ? travel : min(max(0, drag), travel)
            let progress = x / travel
            ZStack(alignment: .leading) {
                Rectangle().fill(tint.opacity(0.12))
                Rectangle().fill(tint).frame(width: x + height)
                Text(busy ? "One moment…" : title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(busy ? on : Palette.ink)
                    .opacity(busy ? 1 : Double(max(0, 1 - progress * 1.8)))
                    .frame(maxWidth: .infinity)
                    .padding(.leading, busy ? 0 : height * 0.6)
                    .shimmer(active: enabled && !busy && drag == 0 && !reduceMotion)
                handle
                    .frame(width: height, height: height)
                    .offset(x: x)
                    .gesture(enabled && !busy && !done ? dragGesture(travel: travel) : nil)
            }
            .clipped()
        }
        .frame(height: height)
        .opacity(enabled ? 1 : 0.4)
        .onChange(of: busy) { _, now in
            // The step didn't go through: put the handle back so the driver can try again.
            if !now { withAnimation(.step) { done = false; drag = 0 } }
        }
        .accessibilityElement()
        .accessibilityLabel(busy ? "One moment" : title)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Slide to confirm, or double-tap.")
        .accessibilityAction { if enabled && !busy { confirm() } }
    }

    private var handle: some View {
        ZStack {
            Rectangle().fill(busy || done ? tint : Palette.canvas)
            if busy {
                ProgressView().tint(on)
            } else {
                Image(systemName: done ? "checkmark" : "arrow.right")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(done ? on : Palette.ink)
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .overlay(Rectangle().stroke(tint, lineWidth: 1.5))
    }

    private func dragGesture(travel: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 2)
            .onChanged { v in
                if drag == 0 { Haptics.tap(.soft) }
                drag = max(0, v.translation.width)
                let isArmed = drag > travel * 0.85
                if isArmed != armed { armed = isArmed; Haptics.tick() }
            }
            .onEnded { _ in
                if drag > travel * 0.85 { confirm() }
                else { withAnimation(.spring(response: 0.35, dampingFraction: 0.7)) { drag = 0 }; armed = false }
            }
    }

    private func confirm() {
        withAnimation(.step) { done = true }
        armed = false
        Haptics.tap(.rigid)
        action()
    }
}

private struct Shimmer: ViewModifier {
    let active: Bool
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay {
                if active {
                    GeometryReader { g in
                        LinearGradient(colors: [.clear, Palette.canvas.opacity(0.7), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: g.size.width * 0.35)
                            .offset(x: phase * g.size.width)
                    }
                    .mask(content)
                    .allowsHitTesting(false)
                    .onAppear {
                        phase = -0.4
                        withAnimation(.easeInOut(duration: 1.8).delay(0.6).repeatForever(autoreverses: false)) { phase = 1.1 }
                    }
                }
            }
    }
}

extension View {
    /// A soft light passing over the label, hinting that it slides.
    func shimmer(active: Bool) -> some View { modifier(Shimmer(active: active)) }
}

// MARK: - Buttons

struct PrimaryButtonStyle: ButtonStyle {
    var dark = false // the page's own ink instead of copper
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(dark ? Palette.canvas : .white)
            .background(dark ? Palette.ink.opacity(configuration.isPressed ? 0.8 : 1) : configuration.isPressed ? Palette.copperDeep : Palette.copperFill)
            .opacity(enabled ? 1 : 0.4)
    }
}

struct OutlineButtonStyle: ButtonStyle {
    var compact = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 14 : 16, weight: .medium))
            .padding(.horizontal, compact ? 14 : 0)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 38 : 54)
            .foregroundStyle(Palette.ink)
            .background(configuration.isPressed ? Palette.ink.opacity(0.06) : .clear)
            .overlay(Rectangle().stroke(Palette.hairlineStrong, lineWidth: 1))
            .opacity(enabled ? 1 : 0.4)
    }
}

struct TextButtonStyle: ButtonStyle {
    var color: Color = Palette.ink
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(color)
            .underline()
            .opacity(configuration.isPressed ? 0.6 : 1)
            .frame(minHeight: 44)
    }
}

// MARK: - Shared pieces

struct Monogram: View {
    var size: CGFloat = 44
    var color: Color = Palette.ink
    var body: some View {
        ZStack {
            Circle().stroke(color, lineWidth: 1.2)
            Text("V").font(.display(size * 0.52)).foregroundStyle(color)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct Avatar: View {
    let name: String
    var size: CGFloat = 44
    var body: some View {
        Text(Format.initials(name))
            .font(.system(size: size * 0.36, weight: .medium))
            .foregroundStyle(Palette.canvas)
            .frame(width: size, height: size)
            .background(Circle().fill(Palette.ink))
            .accessibilityHidden(true)
    }
}

struct Caps: View {
    let text: String
    var size: CGFloat = 11
    var color: Color = Palette.muted
    init(_ text: String, size: CGFloat = 11, color: Color = Palette.muted) {
        self.text = text; self.size = size; self.color = color
    }
    var body: some View {
        Text(text.uppercased()).font(.system(size: size, weight: .medium)).tracking(size * 0.12).foregroundStyle(color)
    }
}

struct CheckBox: View {
    let on: Bool
    var body: some View {
        ZStack {
            Rectangle().fill(on ? Palette.ink : .clear)
            Rectangle().stroke(on ? Palette.ink : Palette.hairlineStrong, lineWidth: 1)
            if on { Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Palette.canvas) }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }
}

struct Hairline: View {
    var body: some View { Rectangle().fill(Palette.hairline).frame(height: 1) }
}
