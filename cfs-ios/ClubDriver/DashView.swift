import SwiftUI

struct DashView: View {
    @Environment(Session.self) private var session
    @State private var dash: Dash
    @State private var tab: Tab = .dash
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    enum Tab: String, CaseIterable { case dash = "Dash", earnings = "Earnings", account = "Account" }

    init(dash: Dash) { _dash = State(initialValue: dash) }

    var body: some View {
        VStack(spacing: 0) {
            TopBar(dash: dash)
            if dash.disconnected {
                Notice(icon: "wifi.slash", text: "No connection. This is the last update; trying again.")
            } else if dash.online, dash.location.access == .denied {
                Notice(icon: "location.slash", text: "Location is off, so your route and arrival time are missing.", button: "Settings", action: LocationService.openSettings)
            } else if dash.location.access == .allowed, !dash.location.precise {
                Notice(icon: "location.slash", text: "Turn on Precise Location to see your route.", button: "Settings", action: LocationService.openSettings)
            }
            ZStack(alignment: .top) {
                switch tab {
                case .dash: dashTab
                case .earnings: EarningsView(dash: dash)
                case .account: AccountView(dash: dash)
                }
                if let toast = dash.toast {
                    Text(toast)
                        .font(.system(size: 14)).foregroundStyle(Palette.canvas)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Palette.ink)
                        .shadow(color: .black.opacity(0.2), radius: 10, y: 4)
                        .padding(.horizontal, 16).padding(.top, 12)
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .accessibilityAddTraits(.updatesFrequently)
                        .zIndex(5)
                }
            }
            .frame(maxHeight: .infinity)
            .animation(.easeOut(duration: 0.25), value: dash.toast)
            TabBar(tab: $tab)
        }
        .background(Palette.canvas)
        .task { await dash.poll() }
        .task { await dash.tick() }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        .onChange(of: dash.location.access) { dash.locationAnswered() }
        .fullScreenCover(isPresented: $dash.askingLocation) { LocationIntro { dash.askLocation() } }
        .sheet(item: $dash.chat) { ChatView(order: $0, dash: dash) }
        .sheet(item: $dash.shift) { ShiftView(shift: $0).presentationDetents([.medium]) }
        .alert("Order changed", isPresented: Binding(get: { dash.gone != nil }, set: { if !$0 { dash.gone = nil } })) {
            Button("OK") { dash.gone = nil }
        } message: { Text(dash.gone ?? "") }
        .overlay {
            if tab == .dash, let offer = dash.offer {
                OfferView(offer: offer, dash: dash)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: dash.offer?.id)
    }

    /// Which screen the sheet shows. When it changes, the new step slides in over the old one.
    private var step: String {
        if let f = dash.finished { return "finished-\(f.id)" }
        if let a = dash.active { return "\(a.id)-\(a.stage)" }
        return dash.online ? "looking" : "offline"
    }

    @ViewBuilder private var dashTab: some View {
        VStack(spacing: 0) {
            RouteMap(order: dash.active, online: dash.online, here: dash.location.here, route: dash.route, now: dash.now)
                .frame(height: 280)
            ZStack(alignment: .topLeading) {
                Group {
                    if let finished = dash.finished {
                        FinishedView(order: finished) { withAnimation(.step) { dash.finished = nil } }
                    } else if let active = dash.active {
                        ActiveView(order: active, dash: dash)
                    } else if dash.online {
                        looking
                    } else {
                        offline
                    }
                }
                .id(step)
                .transition(.step(reduceMotion: reduceMotion))
            }
            .animation(.step, value: step)
            .sheetStyle()
        }
    }

    private var looking: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 16) {
                Pulse()
                VStack(alignment: .leading, spacing: 2) {
                    Text("Looking for orders").font(.system(size: 18, weight: .medium)).foregroundStyle(Palette.ink)
                    Text(dash.waiting > 0 ? "New offer coming up…" : "Stay near Val. Orders come in as members check out.")
                        .font(.system(size: 14)).foregroundStyle(Palette.muted)
                }
            }
            Button { dash.goOnline(false) } label: { Label("Go offline", systemImage: "power") }
                .buttonStyle(OutlineButtonStyle()).padding(.top, 24)
        }
    }

    private var offline: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Hi \(Format.firstName(dash.driver.name)).").font(.display(30)).foregroundStyle(Palette.ink)
            let n = dash.board?.offers.count ?? 0
            Text("You’re offline. Go online to get delivery offers from Val." + (n > 0 ? " \(n) \(n == 1 ? "order is" : "orders are") waiting now." : ""))
                .font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.top, 8)
            if dash.location.access == .denied {
                Text("Going online needs your location. In Settings, tap Location and choose While Using the App.")
                    .font(.system(size: 14)).foregroundStyle(Palette.clay)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 16)
            }
            Button(dash.location.access == .denied ? "Open Settings" : "Go online") { dash.goOnline(true) }
                .buttonStyle(PrimaryButtonStyle()).padding(.top, 24)
        }
    }
}

private struct TopBar: View {
    let dash: Dash
    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 10) {
                Monogram(size: 28)
                Text("DRIVER").font(.system(size: 13, weight: .medium)).tracking(2.3).foregroundStyle(Palette.ink)
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                Circle().fill(dash.online ? .white : Palette.muted).frame(width: 6, height: 6)
                Text(dash.online ? "Online · \(dash.onlineMinutes)m" : "Offline")
                    .font(.system(size: 12, weight: .medium)).monospacedDigit().lineLimit(1)
            }
            .foregroundStyle(dash.online ? .white : Palette.ink)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Capsule().fill(dash.online ? Palette.sageFill : Palette.plate))
            Spacer(minLength: 0)
            Text(Format.money(dash.earned))
                .font(.system(size: 14, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.ink)
                .accessibilityLabel("Earned today \(Format.money(dash.earned))")
            AppearanceButton()
        }
        .padding(.leading, 16).padding(.trailing, 6).padding(.vertical, 4)
        .background(Palette.canvas.ignoresSafeArea(edges: .top))
        .overlay(alignment: .bottom) { Hairline() }
    }
}

private struct TabBar: View {
    @Binding var tab: DashView.Tab
    var body: some View {
        VStack(spacing: 0) {
            Hairline()
            HStack {
                ForEach(DashView.Tab.allCases, id: \.self) { t in
                    Button { if tab != t { Haptics.tick() }; tab = t } label: {
                        VStack(spacing: 4) {
                            Image(systemName: icon(t)).font(.system(size: 19))
                            Text(t.rawValue.uppercased()).font(.system(size: 11, weight: .medium)).tracking(0.7)
                        }
                        .frame(maxWidth: .infinity, minHeight: 52)
                        .foregroundStyle(tab == t ? Palette.ink : Palette.faint)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(tab == t ? .isSelected : [])
                }
            }
        }
        .background(Palette.canvas.ignoresSafeArea(edges: .bottom))
    }

    private func icon(_ t: DashView.Tab) -> String {
        switch t {
        case .dash: "location.north.line"
        case .earnings: "wallet.bifold"
        case .account: "person"
        }
    }
}

struct Pulse: View {
    @State private var on = false
    var body: some View {
        ZStack {
            Circle().fill(Palette.sage.opacity(0.6)).scaleEffect(on ? 2.4 : 1).opacity(on ? 0 : 0.6)
            Circle().fill(Palette.sage)
        }
        .frame(width: 12, height: 12)
        .onAppear { withAnimation(.easeOut(duration: 1.2).repeatForever(autoreverses: false)) { on = true } }
        .accessibilityHidden(true)
    }
}

extension View {
    /// The bottom sheet under the map.
    func sheetStyle() -> some View {
        ScrollView {
            self.frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20).padding(.top, 26).padding(.bottom, 24)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Palette.canvas)
        .overlay(alignment: .top) {
            Capsule().fill(Palette.hairlineStrong).frame(width: 40, height: 4).padding(.top, 8)
        }
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 0, topTrailingRadius: 0))
        .shadow(color: .black.opacity(0.18), radius: 14, y: -8)
        .padding(.top, -24)
    }
}
