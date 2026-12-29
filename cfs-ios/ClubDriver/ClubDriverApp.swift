import SwiftUI

/*
 * Val’s driver app. The usual delivery-app flow, on Val’s real orders:
 *   go online -> an order is offered (pay, distance, deliver-by; accept or decline before the timer runs out)
 *   -> head to Val -> confirm the items and seal -> drive -> arrive -> check ID (21+, name matches)
 *   -> complete (or return it to Val if the ID fails).
 * Each step goes to the deployed site's /api/driver/... (see Config.swift), so the admin's Deliveries
 * board, the member's tracking page and Onfleet follow along, and Val texts the member as the status moves.
 */
@main
struct ClubDriverApp: App {
    @State private var session = Session(api: ClubDriverApp.makeAPI())

    init() { BrandFont.register() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .tint(Palette.copper)
        }
    }

    static func makeAPI() -> DriverAPI {
        #if DEBUG
        // Screenshots and UI checks without touching real orders: launch with -mockData.
        if ProcessInfo.processInfo.arguments.contains("-mockData") { return MockAPI() }
        #endif
        return LiveAPI()
    }
}

struct RootView: View {
    @Environment(Session.self) private var session

    var body: some View {
        Group {
            switch session.auth {
            case .checking:
                Palette.canvas.overlay(ProgressView())
            case .signedOut:
                SignInView()
            case .signedIn:
                if let driver = session.driver {
                    DashView(dash: Dash(driver: driver, session: session))
                        .id(driver.id)
                } else {
                    PickDriverView()
                }
            }
        }
        .background(Palette.canvas)
        .task { await session.load() }
    }
}

// MARK: - Sign in

/// A mobile number, then the code Val texts to it.
struct SignInView: View {
    @Environment(Session.self) private var session
    @State private var phone = UserDefaults.standard.string(forKey: Session.Keys.phone) ?? ""
    @State private var code = ""
    @State private var request: String? // set once a code has been asked for
    @State private var resendAt = Date.distantPast
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?
    enum Field { case phone, code }

    private var digits: String {
        let d = phone.filter(\.isNumber)
        return d.count == 11 && d.hasPrefix("1") ? String(d.dropFirst()) : d
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Monogram(size: 44)
                Caps("Val · Driver").padding(.top, 40)
                Text(request == nil ? "Ready to drive?" : "Check your texts.")
                    .font(.display(40)).foregroundStyle(Palette.ink).padding(.top, 10)
                Text(request == nil
                     ? "Enter your mobile number and Val will text you a sign-in code."
                     : "If \(phone) is an approved driver number, a 6-digit code is on its way.")
                    .font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.top, 10)

                VStack(alignment: .leading, spacing: 20) {
                    if request == nil {
                        field("Mobile number") {
                            TextField("", text: $phone)
                                .textContentType(.telephoneNumber).keyboardType(.phonePad)
                                .focused($focus, equals: .phone)
                                .accessibilityLabel("Mobile number")
                        }
                    } else {
                        field("Code") {
                            TextField("", text: $code)
                                .textContentType(.oneTimeCode).keyboardType(.numberPad)
                                .focused($focus, equals: .code)
                                .accessibilityLabel("Code")
                        }
                    }
                    if let error {
                        Text(error).font(.system(size: 13)).foregroundStyle(Palette.clay)
                            .accessibilityAddTraits(.isStaticText)
                    }
                }
                .padding(.top, 40)
                .onChange(of: phone) { error = nil }
                .onChange(of: code) { _, new in
                    let clean = String(new.filter(\.isNumber).prefix(6))
                    if clean != new { code = clean; return }
                    if !clean.isEmpty { error = nil }
                    if clean.count == 6 { Task { await verify() } }
                }

                if request == nil {
                    Button { Task { await send() } } label: { Text(busy ? "Sending…" : "Text me a code") }
                        .buttonStyle(PrimaryButtonStyle(tint: Palette.ink))
                        .disabled(busy || digits.count != 10)
                        .padding(.top, 40)
                } else {
                    Button { Task { await verify() } } label: { Text(busy ? "One moment…" : "Sign in") }
                        .buttonStyle(PrimaryButtonStyle(tint: Palette.ink))
                        .disabled(busy || code.count != 6)
                        .padding(.top, 40)
                    HStack {
                        // Val sends one code every 30 seconds at most
                        TimelineView(.periodic(from: .now, by: 1)) { t in
                            let left = Int(resendAt.timeIntervalSince(t.date).rounded(.up))
                            Button(left > 0 ? "New code in \(left)s" : "Send a new code") { Task { await send() } }
                                .disabled(busy || left > 0)
                        }
                        Spacer()
                        Button("Change number") { request = nil; code = ""; error = nil; focus = .phone }
                            .disabled(busy)
                    }
                    .font(.system(size: 14)).padding(.top, 20)
                }

                if let msg = session.loadError {
                    Text(msg).font(.system(size: 12)).foregroundStyle(Palette.muted).padding(.top, 12)
                }
            }
            .padding(.horizontal, 24).padding(.top, 64).padding(.bottom, 40)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func field<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Caps(label, size: 11)
            content()
                .font(.system(size: 17))
                .padding(.vertical, 10)
                .overlay(alignment: .bottom) { Rectangle().fill(Palette.hairlineStrong).frame(height: 1) }
        }
    }

    private func send() async {
        guard digits.count == 10, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await session.api.sendCode(phone: digits)
            code = ""
            error = nil
            request = r
            resendAt = .now + 32
            Task { focus = .code }
        } catch {
            self.error = (error as? APIError)?.message ?? "Couldn’t send a code. Try again."
        }
    }

    private func verify() async {
        guard let request, code.count == 6, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await session.signIn(phone: digits, request: request, code: code)
            UserDefaults.standard.set(phone, forKey: Session.Keys.phone)
        } catch {
            self.error = (error as? APIError)?.message ?? "Couldn’t sign in. Try again."
            code = ""
        }
    }
}

// MARK: - Pick driver

struct PickDriverView: View {
    @Environment(Session.self) private var session

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Monogram(size: 44)
                Text("Who’s driving today?").font(.display(36)).foregroundStyle(Palette.ink).padding(.top, 40)
                Text("Demo: pick a driver. Orders you take show as theirs everywhere.")
                    .font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.top, 10)
                VStack(spacing: 0) {
                    Hairline()
                    ForEach(session.roster) { d in
                        Button { session.pick(d.id) } label: {
                            HStack(spacing: 16) {
                                Avatar(name: d.name)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(d.name).font(.system(size: 16, weight: .medium)).foregroundStyle(Palette.ink)
                                    Text([d.vehicle, d.plate].compactMap { $0 }.joined(separator: " · "))
                                        .font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(1)
                                }
                                Spacer()
                                Image(systemName: "chevron.right").foregroundStyle(Palette.faint)
                            }
                            .padding(.vertical, 14)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        Hairline()
                    }
                }
                .padding(.top, 32)
                if session.roster.isEmpty {
                    Text("No drivers yet.").font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 16)
                }
            }
            .padding(.horizontal, 24).padding(.top, 56).padding(.bottom, 40)
        }
        .refreshable { await session.load() }
    }
}
