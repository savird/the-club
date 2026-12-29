import SwiftUI

/// A new order, with the pay up front and a ring that runs down. Accept or decline before it ends.
struct OfferView: View {
    let offer: Order
    let dash: Dash

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(0.45).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Caps("New order · \(offer.id)", size: 10.5)
                        Text(Format.money(offer.pay.total))
                            .font(.system(size: 44, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.ink)
                        Text("Guaranteed, includes \(Format.money(offer.pay.tip)) tip")
                            .font(.system(size: 13)).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    Ring(left: dash.secondsLeft, total: Dash.offerSeconds)
                }

                HStack(spacing: 0) {
                    stat("Distance", "\(Format.miles(offer.miles)) mi")
                    Rectangle().fill(Palette.hairline).frame(width: 1)
                    stat("Total time", "~\(offer.minutes) min")
                    Rectangle().fill(Palette.hairline).frame(width: 1)
                    stat("Deliver by", offer.deliverBy)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 12)
                .overlay(alignment: .top) { Hairline() }
                .overlay(alignment: .bottom) { Hairline() }
                .padding(.top, 20)

                VStack(alignment: .leading, spacing: 12) {
                    row("storefront", Palette.ink, "Pick up · Val" + (toVal.map { " · \(Format.miles($0)) mi from you" } ?? ""), offer.pickup.address)
                    row("mappin.and.ellipse", Palette.copper,
                        "Deliver · \(offer.customer)" + (offer.address_label.isEmpty ? "" : " (\(offer.address_label))"),
                        offer.city.isEmpty ? offer.address_line : offer.city)
                    row("person.text.rectangle", Palette.ink, nil, "\(offer.itemsText) · ID check at the door (21+)")
                }
                .padding(.top, 16)

                HStack(spacing: 12) {
                    Button("Decline") { dash.decline(offer) }
                        .buttonStyle(OutlineButtonStyle())
                        .frame(width: 124)
                    Button { Task { await dash.accept(offer) } } label: { Text(dash.busy ? "Accepting…" : "Accept") }
                        .buttonStyle(PrimaryButtonStyle())
                }
                .disabled(dash.busy)
                .padding(.top, 24)
            }
            .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 12)
            .background(Palette.canvas.ignoresSafeArea(edges: .bottom))
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.isModal)
        }
    }

    /// Straight-line miles from the driver to Val.
    private var toVal: Double? { dash.location.meters(to: offer.pickup.location).map { $0 / 1609.34 } }

    private func stat(_ k: String, _ v: String) -> some View {
        VStack(spacing: 2) {
            Text(k).font(.system(size: 11)).foregroundStyle(Palette.muted)
            Text(v).font(.system(size: 16, weight: .medium)).monospacedDigit().foregroundStyle(Palette.ink)
        }
        .frame(maxWidth: .infinity)
    }

    private func row(_ icon: String, _ color: Color, _ title: String?, _ sub: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).font(.system(size: 17)).foregroundStyle(color).frame(width: 22)
            VStack(alignment: .leading, spacing: 1) {
                if let title { Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.ink) }
                Text(sub).font(.system(size: 13)).foregroundStyle(Palette.muted)
            }
        }
    }
}

private struct Ring: View {
    let left: Int
    let total: Int
    var body: some View {
        ZStack {
            Circle().stroke(Palette.hairlineStrong, lineWidth: 4)
            Circle().trim(from: 0, to: CGFloat(left) / CGFloat(total))
                .stroke(Palette.copper, style: StrokeStyle(lineWidth: 4, lineCap: .butt))
                .rotationEffect(.degrees(-90))
                .animation(.linear(duration: 1), value: left)
            Text("\(left)").font(.system(size: 15, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.ink)
        }
        .frame(width: 52, height: 52)
        .accessibilityElement()
        .accessibilityLabel("\(left) seconds to accept")
    }
}
