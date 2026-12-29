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
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    init() { BrandFont.register() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .tint(Palette.copper)
                .appearance(appearance)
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
                Splash()
            case .signedOut:
                SignInView()
            case .signedIn:
                if let driver = session.driver {
                    DashView(dash: Dash(driver: driver, session: session))
                        .id(driver.id)
                }
            }
        }
        .background(Palette.canvas)
        .task { await session.load() }
    }
}

/// Follows on from the launch screen (LaunchBackground), which can only be light or dark as the phone is. This one is
/// already the way the driver chose.
private struct Splash: View {
    var body: some View {
        Palette.canvas.ignoresSafeArea()
            .overlay {
                VStack(spacing: 28) {
                    Monogram(size: 56, color: Palette.ink)
                    ProgressView().tint(Palette.ink)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Opening Val Driver")
    }
}

// MARK: - Sign in

/// The username and password Val's team gave them.
struct SignInView: View {
    @Environment(Session.self) private var session
    @State private var username = UserDefaults.standard.string(forKey: Session.Keys.username) ?? ""
    @State private var password = ""
    @State private var shown = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?
    enum Field { case username, password }

    private var name: String { username.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Monogram(size: 44)
                    Spacer()
                    AppearanceButton()
                }
                Caps("Val · Driver").padding(.top, 40)
                Text("Ready to drive?").font(.display(40)).foregroundStyle(Palette.ink).padding(.top, 10)
                    .accessibilityAddTraits(.isHeader)
                Text(session.notice ?? "Sign in with the username and password the Val team gave you.")
                    .font(.system(size: 16)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true).padding(.top, 10)

                VStack(alignment: .leading, spacing: 20) {
                    field("Username") {
                        TextField("", text: $username)
                            .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .username).submitLabel(.next).onSubmit { focus = .password }
                            .accessibilityLabel("Username")
                    }
                    field("Password") {
                        HStack(spacing: 0) {
                            Group {
                                if shown { TextField("", text: $password) } else { SecureField("", text: $password) }
                            }
                            .textContentType(.password).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .password).submitLabel(.go).onSubmit { Task { await signIn() } }
                            .accessibilityLabel("Password")
                            Button {
                                let typing = focus == .password
                                shown.toggle()
                                if typing { Task { focus = .password } } // it's a different field now
                            } label: {
                                Image(systemName: shown ? "eye.slash" : "eye").font(.system(size: 17)).foregroundStyle(Palette.muted)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .accessibilityLabel(shown ? "Hide password" : "Show password")
                        }
                    }
                    if let error {
                        Text(error).font(.system(size: 15)).foregroundStyle(Palette.clay).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.top, 40)
                .onChange(of: username) { error = nil }
                .onChange(of: password) { _, new in if !new.isEmpty { error = nil } }

                Button { Task { await signIn() } } label: { Text(busy ? "One moment…" : "Sign in") }
                    .buttonStyle(PrimaryButtonStyle(dark: true))
                    .disabled(busy || name.isEmpty || password.isEmpty)
                    .padding(.top, 40)
                Text("Forgot your password? The Val team can set a new one.")
                    .font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.top, 20)
                if let msg = session.loadError {
                    Text(msg).font(.system(size: 14)).foregroundStyle(Palette.clay).padding(.top, 12)
                }
            }
            .padding(.horizontal, 24).padding(.top, 40).padding(.bottom, 40)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func field<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Caps(label, size: 12)
            content()
                .font(.system(size: 17)).foregroundStyle(Palette.ink)
                .frame(minHeight: 44)
                .overlay(alignment: .bottom) { Rectangle().fill(Palette.hairlineStrong).frame(height: 1) }
        }
    }

    private func signIn() async {
        guard !name.isEmpty, !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await session.signIn(username: name, password: password)
            UserDefaults.standard.set(name, forKey: Session.Keys.username) // never the password
        } catch {
            self.error = (error as? APIError)?.message ?? "Couldn’t sign in. Try again."
        }
    }
}
