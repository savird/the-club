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
                Text("\(delivered.count) \(delivered.count == 1 ? "delivery" : "deliveries")" + (done.count > delivered.count ? " · \(done.count - delivered.count) returned" : ""))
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

                Caps("Deliveries", size: 13, color: Palette.ink).padding(.top, 32)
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
                                    Text("Returned").font(.system(size: 12, weight: .medium)).foregroundStyle(Palette.clay)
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

struct AccountView: View {
    @Environment(Session.self) private var session
    let dash: Dash

    var body: some View {
        let busy = dash.active != nil
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 16) {
                    Avatar(name: dash.driver.name, size: 60)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(dash.driver.name).font(.display(26)).foregroundStyle(Palette.ink)
                        Text("Club delivery agent").font(.system(size: 13)).foregroundStyle(Palette.muted)
                    }
                }
                VStack(spacing: 0) {
                    Hairline()
                    row("Vehicle", dash.driver.vehicle ?? "—")
                    Hairline()
                    row("Plate", dash.driver.plate ?? "—")
                    Hairline()
                    row("Dispatch", session.onfleet ? "Onfleet connected" : "Club board (demo)")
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
                Button { Task { await session.signOut() } } label: {
                    Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .buttonStyle(TextButtonStyle())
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
