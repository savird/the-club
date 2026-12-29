import SwiftUI

struct EarningsView: View {
    let dash: Dash

    var body: some View {
        let done = dash.done
        let delivered = done.filter { $0.status == .delivered }
        let sum = { (k: KeyPath<Pay, Double>) in delivered.reduce(0) { $0 + $1.pay[keyPath: k] } }
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Caps("Today")
                Text(Format.money(dash.earned)).font(.display(52)).monospacedDigit().foregroundStyle(Palette.ink).padding(.top, 8)
                Text("\(delivered.count) \(delivered.count == 1 ? "delivery" : "deliveries")" + (done.count > delivered.count ? " · \(done.count - delivered.count) not delivered" : ""))
                    .font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 8)

                HStack(spacing: 0) {
                    stat("Base pay", sum(\.base))
                    Rectangle().fill(Palette.hairline).frame(width: 1)
                    stat("Distance", sum(\.distance))
                    Rectangle().fill(Palette.hairline).frame(width: 1)
                    stat("Tips", sum(\.tip))
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 12)
                .overlay(alignment: .top) { Hairline() }
                .overlay(alignment: .bottom) { Hairline() }
                .padding(.top, 24)

                if let week = dash.board?.week, !week.isEmpty { WeekPay(week: week).padding(.top, 32) }

                Caps("Deliveries today", size: 13, color: Palette.ink).padding(.top, 32)
                if done.isEmpty {
                    Text("Nothing yet today. Go online on the Dash tab to get offers.")
                        .font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 12)
                } else {
                    VStack(spacing: 0) {
                        ForEach(done) { o in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(o.customer + (o.address_label.isEmpty ? "" : " · \(o.address_label)"))
                                        .font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.ink)
                                    Text([o.id, o.finished_at.map(Format.clock), "\(Format.miles(o.miles)) mi"].compactMap { $0 }.joined(separator: " · "))
                                        .font(.system(size: 12.5)).monospacedDigit().foregroundStyle(Palette.muted)
                                }
                                Spacer()
                                if o.status == .delivered {
                                    Text(Format.money(o.pay.total)).font(.system(size: 15, weight: .semibold)).monospacedDigit()
                                } else {
                                    Text(o.problem == nil ? "Canceled" : "Returned").font(.system(size: 12, weight: .medium)).foregroundStyle(Palette.clay)
                                }
                            }
                            .padding(.vertical, 14)
                            Hairline()
                        }
                    }
                    .padding(.top, 8)
                }
                Text("Demo pay: \(Format.money(5.5)) base + \(Format.money(0.65)) per mile + the member’s whole tip.")
                    .font(.system(size: 12)).foregroundStyle(Palette.faint).padding(.top, 32)
            }
            .padding(.horizontal, 20).padding(.vertical, 32)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await dash.refresh() }
    }

    private func stat(_ k: String, _ v: Double) -> some View {
        VStack(spacing: 2) {
            Text(k).font(.system(size: 11)).foregroundStyle(Palette.muted)
            Text(Format.money(v)).font(.system(size: 16, weight: .medium)).monospacedDigit().foregroundStyle(Palette.ink)
        }
        .frame(maxWidth: .infinity)
    }
}

/// The last 7 days as bars, with the total.
private struct WeekPay: View {
    let week: [DayPay]

    var body: some View {
        let top = max(week.map(\.total).max() ?? 0, 1)
        let n = week.reduce(0) { $0 + $1.deliveries }
        VStack(alignment: .leading, spacing: 0) {
            Caps("Last 7 days", size: 13, color: Palette.ink)
            Text("\(Format.money(week.reduce(0) { $0 + $1.total })) · \(n) \(n == 1 ? "delivery" : "deliveries")")
                .font(.system(size: 15, weight: .medium)).monospacedDigit().foregroundStyle(Palette.ink).padding(.top, 8)
            HStack(alignment: .bottom, spacing: 8) {
                ForEach(week) { d in
                    VStack(spacing: 6) {
                        Text(d.total > 0 ? "$\(Int(d.total.rounded()))" : " ").font(.system(size: 11)).monospacedDigit().foregroundStyle(Palette.muted)
                        Rectangle().fill(d.total > 0 ? Palette.copper : Palette.hairlineStrong).frame(height: max(2, 72 * d.total / top))
                        Text(d.weekday).font(.system(size: 11)).foregroundStyle(Palette.muted)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement()
                    .accessibilityLabel("\(d.weekday): \(Format.money(d.total)), \(d.deliveries) deliveries")
                }
            }
            .frame(height: 112, alignment: .bottom).padding(.top, 12)
        }
    }
}

struct AccountView: View {
    @Environment(Session.self) private var session
    @AppStorage(MapsApp.key) private var maps = MapsApp.apple
    let dash: Dash

    var body: some View {
        let busy = dash.active != nil
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 16) {
                    Avatar(name: dash.driver.name, size: 60)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(dash.driver.name).font(.display(26)).foregroundStyle(Palette.ink)
                        Text("Val delivery agent").font(.system(size: 13)).foregroundStyle(Palette.muted)
                    }
                }
                VStack(spacing: 0) {
                    Hairline()
                    row("Vehicle", dash.driver.vehicle ?? "—")
                    Hairline()
                    row("Plate", dash.driver.plate ?? "—")
                    Hairline()
                    HStack {
                        Text("Directions open in").foregroundStyle(Palette.muted)
                        Spacer()
                        Picker("Directions open in", selection: $maps) { ForEach(MapsApp.allCases) { Text($0.rawValue).tag($0) } }
                            .labelsHidden()
                    }
                    .font(.system(size: 15)).padding(.vertical, 5)
                    Hairline()
                    row("Location", dash.location.access != .allowed ? "Off" : dash.location.precise ? "While using the app" : "Approximate only")
                    Hairline()
                    row("Dispatch", session.onfleet ? "Onfleet connected" : "Val board (demo)")
                    Hairline()
                    row("Server", Config.apiBase.host ?? "—")
                    Hairline()
                }
                .padding(.top, 32)

                Button("Switch driver") { session.pick(nil) }
                    .buttonStyle(OutlineButtonStyle()).disabled(busy).padding(.top, 32)
                if busy {
                    Text("Finish your delivery first.").font(.system(size: 12)).foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity).padding(.top, 8)
                }
                // Mid-delivery, signing out would leave the member waiting with no one following the order.
                Button { Task { await session.signOut() } } label: {
                    Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .buttonStyle(TextButtonStyle()).disabled(busy)
                .frame(maxWidth: .infinity).padding(.top, 20)

                Text("Version \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0")")
                    .font(.system(size: 11)).foregroundStyle(Palette.faint)
                    .frame(maxWidth: .infinity).padding(.top, 24)
            }
            .padding(.horizontal, 20).padding(.vertical, 32)
        }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).foregroundStyle(Palette.muted)
            Spacer()
            Text(v).fontWeight(.medium).foregroundStyle(Palette.ink).multilineTextAlignment(.trailing)
        }
        .font(.system(size: 15))
        .padding(.vertical, 12)
    }
}
