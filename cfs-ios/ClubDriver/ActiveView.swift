import SwiftUI

/// The order in progress: head to Val, check the bag, drive, then check ID at the door.
struct ActiveView: View {
    let order: Order
    let dash: Dash
    @State private var checked: Set<String> = []
    @State private var sealed = false
    @State private var problem = false
    @State private var farAway: Double?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var pickupDone: Bool { order.stage == .toCustomer || order.stage == .atDoor }
    private var eta: Int? {
        guard order.stage == .toCustomer else { return nil }
        if let live = dash.route.minutes(dash.now) { return live }
        guard let p = order.steps.picked_up else { return nil }
        return max(1, Int((Double(order.minutes - 4) - (dash.now.timeIntervalSince1970 - p) / 60).rounded()))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            progress.padding(.bottom, 20)
            if let n = dash.board?.active.count, n > 1 {
                Text("\(n - 1) more \(n == 2 ? "order" : "orders") after this one").font(.system(size: 13)).foregroundStyle(Palette.muted)
                    .padding(.bottom, 12)
            }
            ForEach(dash.board?.active.filter { $0.id == order.id ? $0.unread != nil : ($0.unread ?? 0) > 0 } ?? []) { o in
                MessageRow(order: o) { dash.openChat(o) }.padding(.bottom, 16)
            }
            switch order.stage {
            case .toStore: toStore
            case .atStore: atStore
            case .toCustomer: toCustomer
            case .atDoor:
                if problem {
                    ProblemView(busy: dash.busy, onBack: { withAnimation(.step) { problem = false } }) { reason in
                        Task { await dash.act(order, ["action": "undeliverable", "reason": reason]) }
                    }
                    .transition(.step(reduceMotion: reduceMotion))
                } else {
                    IdStepView(order: order, busy: dash.busy, onProblem: { Haptics.tap(); withAnimation(.step) { problem = true } }) { check in
                        Task {
                            await dash.act(order, ["action": "delivered", "id_check": [
                                "valid_id": check.valid_id, "name_match": check.name_match, "age_21": check.age_21, "dob": check.dob,
                            ]])
                        }
                    }
                    .transition(.step(reduceMotion: reduceMotion))
                }
            }
        }
    }

    /// Marks the stop reached, or asks first when the GPS says the driver is somewhere else.
    private func arrive() {
        if farAway == nil, let away = dash.milesAway { farAway = away; Haptics.warning(); return }
        farAway = nil
        Task {
            if order.stage == .toStore { await dash.act(order, ["action": "at_store"]) }
            else { await dash.act(order, ["action": "arrived"], ok: "Marked as arrived. Check the ID before you hand over the bag.") }
        }
    }

    private var arriveQuestion: Binding<Bool> { Binding(get: { farAway != nil }, set: { if !$0 { farAway = nil } }) }

    private var progress: some View {
        HStack(spacing: 8) {
            ForEach(["Pick up", "Deliver"], id: \.self) { s in
                let on = (s == "Pick up") != pickupDone
                let done = s == "Pick up" && pickupDone
                VStack(alignment: .leading, spacing: 6) {
                    Rectangle().fill(done ? Palette.ink : on ? Palette.copper : Palette.hairlineStrong).frame(height: 4)
                    Caps(s, size: 11, color: on ? Palette.ink : Palette.faint)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(pickupDone ? "Step 2 of 2, deliver" : "Step 1 of 2, pick up")
    }

    @ViewBuilder private var toStore: some View {
        Head(icon: "storefront", kicker: "Order \(order.id) · for \(order.customer)", title: "Head to Val", sub: order.pickup.address)
        DirectionsButton(location: order.pickup.location, address: order.pickup.address)
        Hint(text: "Park in the driver bay and show your driver card at the pickup window.")
        Button(action: arrive) { Text(dash.busy ? "One moment…" : "Arrived at Val") }
            .buttonStyle(PrimaryButtonStyle()).disabled(dash.busy).padding(.top, 24)
            .modifier(ArriveCheck(asking: arriveQuestion, miles: farAway, place: "Val", confirm: arrive))
        Button("Can’t make it? Unassign this order") {
            Task { await dash.act(order, ["action": "drop"], ok: "Order unassigned. It goes back to the team.") }
        }
        .buttonStyle(TextButtonStyle()).disabled(dash.busy)
        .frame(maxWidth: .infinity).padding(.top, 8)
    }

    @ViewBuilder private var atStore: some View {
        Head(icon: "shippingbox", kicker: "Order \(order.id)", title: "Pick up for \(order.customer)", sub: "\(order.itemsText): check each one against the bag")
        VStack(spacing: 0) {
            Hairline()
            ForEach(order.items) { i in
                let on = checked.contains(i.id)
                CheckRow(on: on) {
                    if on { checked.remove(i.id) } else { checked.insert(i.id) }
                } label: {
                    HStack(spacing: 10) {
                        Text("\(i.qty)×").font(.system(size: 15, weight: .semibold)).monospacedDigit().frame(width: 30, alignment: .leading)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(i.name).font(.system(size: 15)).lineLimit(1)
                            Text([i.brand, i.category].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(.system(size: 12)).foregroundStyle(Palette.muted).lineLimit(1)
                        }
                    }
                }
                Hairline()
            }
            CheckRow(on: sealed) { sealed.toggle() } label: {
                Text("Bag is sealed and goes in the locked compartment").font(.system(size: 15))
            }
            Hairline()
        }
        .padding(.top, 16)
        SlideToConfirm(title: "Slide to confirm pickup", busy: dash.busy) {
            Task { await dash.act(order, ["action": "picked_up"], ok: "Picked up. \(Format.firstName(order.customer)) has been told you’re on the way.") }
        }
        .disabled(checked.count < order.items.count || !sealed)
        .padding(.top, 24)
    }

    @ViewBuilder private var toCustomer: some View {
        Head(icon: "mappin.and.ellipse", iconColor: Palette.copper,
             kicker: "Deliver by \(order.deliverBy)" + (eta.map { " · about \($0) min away" } ?? ""),
             title: "Deliver to \(order.customer)", sub: order.address_line)
        DirectionsButton(location: order.location, address: order.address_line)
        Hint(text: "Hand to the member only. Check a valid ID at the door: 21+, name must match the order.", icon: "person.text.rectangle", strong: true)
        Button(action: arrive) { Text(dash.busy ? "One moment…" : "Arrived at \(order.address_label.isEmpty ? "the door" : order.address_label)") }
            .buttonStyle(PrimaryButtonStyle()).disabled(dash.busy).padding(.top, 24)
            .modifier(ArriveCheck(asking: arriveQuestion, miles: farAway, place: order.address_line, confirm: arrive))
    }
}

/// "You look 2.1 mi away": so a tap by mistake doesn't tell everyone the driver has arrived.
private struct ArriveCheck: ViewModifier {
    @Binding var asking: Bool
    let miles: Double?
    let place: String
    let confirm: () -> Void

    func body(content: Content) -> some View {
        content.alert("Not there yet?", isPresented: $asking) {
            Button("I’m here", action: confirm)
            Button("Not yet", role: .cancel) {}
        } message: {
            Text("Your location is about \(Format.miles(miles ?? 0)) mi from \(place).")
        }
    }
}

// MARK: - ID check (same rules as the web portal had: valid ID, name matches, 21+ by the date of birth)

struct IdStepView: View {
    let order: Order
    let busy: Bool
    let onProblem: () -> Void
    let onDone: (IdCheck) -> Void
    @State private var validId = false
    @State private var nameMatch = false
    @State private var dob: Date?
    @State private var picking = false

    private var age: Int? {
        guard let dob else { return nil }
        let a = Calendar.current.dateComponents([.year], from: dob, to: Date()).year ?? -1
        return (0..<130).contains(a) ? a : nil
    }
    private var old: Bool { (age ?? 0) >= 21 }
    private var dobText: String {
        guard let dob else { return "" }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: dob)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Head(icon: "person.text.rectangle", kicker: "Order \(order.id) · \(order.itemsText)", title: "Check ID", sub: "Look at the ID in person before you hand over the bag.")
            VStack(alignment: .leading, spacing: 2) {
                Caps("Name on the order", size: 11)
                Text(order.customer_full).font(.system(size: 20, weight: .medium)).foregroundStyle(Palette.ink)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(Palette.plate)
            .padding(.top, 16)

            VStack(alignment: .leading, spacing: 6) {
                Caps("Date of birth on the ID", size: 11)
                Button { picking = true } label: {
                    HStack {
                        Text(dob.map { $0.formatted(date: .long, time: .omitted) } ?? "Enter date of birth")
                            .foregroundStyle(dob == nil ? Palette.faint : Palette.ink)
                        Spacer()
                        Image(systemName: "calendar").foregroundStyle(Palette.muted)
                    }
                    .font(.system(size: 17))
                    .padding(.vertical, 10)
                    .overlay(alignment: .bottom) { Rectangle().fill(Palette.hairlineStrong).frame(height: 1) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Text(age == nil ? "Enter it to check the age." : old ? "\(age!) years old: OK" : "\(age!) years old: under 21. Don’t hand it over.")
                    .font(.system(size: 13))
                    .foregroundStyle(age == nil ? Palette.muted : old ? Palette.sage : Palette.clay)
                    .contentTransition(.opacity)
                    .animation(.easeOut(duration: 0.2), value: age)
                    .onChange(of: age) { _, a in
                        guard let a else { return }
                        a >= 21 ? Haptics.tap() : Haptics.warning()
                    }
            }
            .padding(.top, 16)

            VStack(spacing: 0) {
                Hairline()
                CheckRow(on: validId) { validId.toggle() } label: {
                    Text("Valid government photo ID, not expired, photo matches").font(.system(size: 15))
                }
                Hairline()
                CheckRow(on: nameMatch) { nameMatch.toggle() } label: {
                    Text("Name on the ID is \(order.customer_full)").font(.system(size: 15))
                }
                Hairline()
            }
            .padding(.top, 12)

            SlideToConfirm(title: "Slide to complete delivery", busy: busy) {
                onDone(IdCheck(valid_id: validId, name_match: nameMatch, age_21: old, dob: dobText))
            }
            .disabled(!(validId && nameMatch && old))
            .padding(.top, 24)
            Button("Problem with this delivery", action: onProblem)
                .buttonStyle(TextButtonStyle(color: Palette.clay)).disabled(busy)
                .frame(maxWidth: .infinity).padding(.top, 8)
        }
        .sheet(isPresented: $picking) {
            DobPicker(initial: dob) { dob = $0 }
                .presentationDetents([.height(360)])
        }
    }
}

private struct DobPicker: View {
    let onPick: (Date) -> Void
    @State private var value: Date
    @Environment(\.dismiss) private var dismiss

    init(initial: Date?, onPick: @escaping (Date) -> Void) {
        self.onPick = onPick
        _value = State(initialValue: initial ?? Calendar.current.date(byAdding: .year, value: -30, to: Date()) ?? Date())
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Cancel") { dismiss() }
                Spacer()
                Text("Date of birth").font(.system(size: 16, weight: .semibold))
                Spacer()
                Button("Done") { onPick(value); dismiss() }.fontWeight(.semibold)
            }
            .padding(16)
            DatePicker("Date of birth", selection: $value, in: ...Date(), displayedComponents: .date)
                .datePickerStyle(.wheel)
                .labelsHidden()
            Spacer()
        }
        .tint(Palette.copper)
    }
}

// MARK: - Can't hand it over

struct ProblemView: View {
    let busy: Bool
    let onBack: () -> Void
    let onPick: (String) -> Void
    @State private var reason = ""


    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Head(icon: "xmark", iconColor: Palette.clay, kicker: "Can’t hand it over", title: "Return to Val",
                 sub: "Never leave the order unattended or with someone else. Bring it back sealed.")
            VStack(spacing: 0) {
                Hairline()
                ForEach(ProblemReasons.all, id: \.0) { k, text in
                    Button { if reason != k { Haptics.tick() }; reason = k } label: {
                        HStack(spacing: 12) {
                            Image(systemName: reason == k ? "largecircle.fill.circle" : "circle")
                                .font(.system(size: 18)).foregroundStyle(Palette.ink)
                            Text(text).font(.system(size: 15)).foregroundStyle(Palette.ink)
                            Spacer()
                        }
                        .padding(.vertical, 12).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(reason == k ? .isSelected : [])
                    Hairline()
                }
            }
            .padding(.top, 16)
            SlideToConfirm(title: "Slide to return to Val", tint: Palette.ink, on: Palette.canvas, busy: busy) { onPick(reason) }
                .disabled(reason.isEmpty).padding(.top, 24)
            Button("Back to ID check", action: onBack)
                .buttonStyle(TextButtonStyle()).disabled(busy)
                .frame(maxWidth: .infinity).padding(.top, 8)
        }
    }
}

// MARK: - Done

struct FinishedView: View {
    let order: Order
    let onDone: () -> Void
    @State private var shown = false
    @State private var paid: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let ok = order.status == .delivered
        VStack(spacing: 0) {
            Image(systemName: ok ? "checkmark" : "xmark")
                .font(.system(size: 26, weight: .semibold)).foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .background(Circle().fill(ok ? Palette.sageFill : Palette.clayFill))
                .scaleEffect(shown || reduceMotion ? 1 : 0.4)
                .opacity(shown ? 1 : 0)
            Group {
                Text(ok ? "Delivery complete" : "Order returned").font(.display(30)).foregroundStyle(Palette.ink).padding(.top, 16)
                if ok {
                    // The pay counts up to the total, like a till.
                    Text("+\(Format.money(paid))").font(.system(size: 40, weight: .semibold)).monospacedDigit().padding(.top, 8)
                        .contentTransition(.numericText(value: paid))
                        .accessibilityLabel("Earned \(Format.money(order.pay.total))")
                }
            }
            .opacity(shown ? 1 : 0)
            .offset(y: shown || reduceMotion ? 0 : 10)
            if ok {
                Text("\(Format.money(order.pay.base)) base · \(Format.money(order.pay.distance)) distance · \(Format.money(order.pay.tip)) tip")
                    .font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted).padding(.top, 8)
                Text("\(order.id) delivered to \(order.customer). ID check saved to the trip report.")
                    .font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 16)
            } else {
                Text("\(order.problem?.text ?? "Couldn’t deliver"). Bring \(order.id) back to Val sealed. The team and the member have been told.")
                    .font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 12)
            }
            Button("Back to dashing") { Haptics.tap(); onDone() }
                .buttonStyle(PrimaryButtonStyle(dark: true)).padding(.top, 32)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .onAppear {
            withAnimation(.spring(response: 0.5, dampingFraction: 0.62)) { shown = true }
            guard order.status == .delivered else { return }
            if reduceMotion { paid = order.pay.total; return }
            withAnimation(.easeOut(duration: 0.9).delay(0.25)) { paid = order.pay.total }
        }
    }
}

// MARK: - Pieces

struct Head: View {
    let icon: String
    var iconColor: Color = Palette.ink
    let kicker: String
    let title: String
    let sub: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).font(.system(size: 18)).foregroundStyle(iconColor).frame(width: 22).padding(.top, 4)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(kicker).font(.system(size: 12)).foregroundStyle(Palette.muted)
                Text(title).font(.display(26)).foregroundStyle(Palette.ink).accessibilityAddTraits(.isHeader)
                Text(sub).font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 2)
            }
        }
    }
}

struct Hint: View {
    let text: String
    var icon: String?
    var strong = false
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            if let icon { Image(systemName: icon).font(.system(size: 14)).padding(.top, 1) }
            Text(text).font(.system(size: 13.5))
        }
        .foregroundStyle(strong ? Palette.ink : Palette.muted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(strong ? Palette.copper.opacity(0.08) : .clear)
        .overlay(alignment: .leading) { Rectangle().fill(strong ? Palette.copper : Palette.hairlineStrong).frame(width: 2) }
        .padding(.top, 16)
    }
}

struct DirectionsButton: View {
    let location: [Double]?
    let address: String
    @Environment(\.openURL) private var openURL
    @AppStorage(MapsApp.key) private var maps = MapsApp.apple

    var body: some View {
        Button {
            if let url = maps.url(location: location, address: address) { openURL(url) }
        } label: { Label("Directions", systemImage: "location.north.line") }
            .buttonStyle(OutlineButtonStyle(compact: true))
            .padding(.top, 16)
    }
}

struct CheckRow<L: View>: View {
    let on: Bool
    let toggle: () -> Void
    @ViewBuilder let label: () -> L

    var body: some View {
        Button { Haptics.tick(); withAnimation(.snappy(duration: 0.18)) { toggle() } } label: {
            HStack(spacing: 12) {
                CheckBox(on: on)
                label().foregroundStyle(Palette.ink).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
