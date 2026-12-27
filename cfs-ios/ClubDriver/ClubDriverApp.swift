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

struct SignInView: View {
    @Environment(Session.self) private var session
    @State private var email = ""
    @State private var password = ""
    @State private var showPassword = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?
    enum Field { case email, password }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Monogram(size: 44)
                Caps("Val · Driver").padding(.top, 40)
                Text("Ready to drive?").font(.display(40)).foregroundStyle(Palette.ink).padding(.top, 10)
                Text("Demo: sign in with the team sign-in, then choose your driver.")
                    .font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.top, 10)

                VStack(alignment: .leading, spacing: 20) {
                    field("Email") {
                        TextField("", text: $email)
                            .textContentType(.username).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .email).submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field("Password") {
                        HStack(spacing: 12) {
                            Group {
                                if showPassword {
                                    TextField("", text: $password)
                                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                                } else {
                                    SecureField("", text: $password)
                                }
                            }
                            .textContentType(.password)
                            .focused($focus, equals: .password).submitLabel(.go)
                            .onSubmit { Task { await submit() } }
                            Button {
                                let typing = focus == .password
                                showPassword.toggle()
                                if typing { Task { focus = .password } } // swapping the field drops the keyboard
                            } label: {
                                Image(systemName: showPassword ? "eye.slash" : "eye")
                                    .font(.system(size: 17)).foregroundStyle(Palette.muted)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .padding(.vertical, -12)
                            .accessibilityLabel(showPassword ? "Hide password" : "Show password")
                        }
                    }
                    if let error {
                        Text(error).font(.system(size: 13)).foregroundStyle(Palette.clay)
                            .accessibilityAddTraits(.isStaticText)
                    }
                }
                .padding(.top, 40)
                .onChange(of: email) { error = nil }
                .onChange(of: password) { error = nil }

                Button { Task { await submit() } } label: { Text(busy ? "Signing in…" : "Sign in") }
                    .buttonStyle(PrimaryButtonStyle(tint: Palette.ink))
                    .disabled(busy || email.isEmpty || password.isEmpty)
                    .padding(.top, 40)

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

    private func submit() async {
        guard !email.isEmpty, !password.isEmpty, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await session.signIn(email: email, password: password)
            password = ""
        } catch let e as APIError {
            error = e.message
        } catch {
            self.error = "Couldn’t sign in. Try again."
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
