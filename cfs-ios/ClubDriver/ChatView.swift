import SwiftUI

/// Opens the messages with an order's member. Shows how many are new.
struct MessageRow: View {
    let order: Order
    let open: () -> Void
    private var unread: Int { order.unread ?? 0 }

    var body: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                Image(systemName: unread > 0 ? "message.fill" : "message").foregroundStyle(unread > 0 ? Palette.copper : Palette.muted)
                Text(unread > 0 ? "\(Format.firstName(order.customer)): \(order.last_message ?? "New message")" : "Message \(Format.firstName(order.customer))")
                    .font(.system(size: 15, weight: unread > 0 ? .medium : .regular)).foregroundStyle(Palette.ink).lineLimit(1)
                Spacer(minLength: 8)
                if unread > 0 {
                    Text("\(unread)").font(.system(size: 12, weight: .semibold)).monospacedDigit().foregroundStyle(.white)
                        .frame(minWidth: 22, minHeight: 22).background(Capsule().fill(Palette.copperFill))
                } else {
                    Image(systemName: "chevron.right").font(.system(size: 13)).foregroundStyle(Palette.faint)
                }
            }
            .padding(.horizontal, 14).frame(minHeight: 48)
            .background(Palette.plate).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Message \(Format.firstName(order.customer))" + (unread > 0 ? ", \(unread) new" : ""))
    }
}

/// The conversation with the member. They read it on their order page, or as a text from Val.
struct ChatView: View {
    let order: Order
    let dash: Dash
    @State private var chat: Chat?
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?
    @State private var tried = (text: "", key: "")
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    private static let quick = ["I’m on my way.", "I’m outside.", "I can’t find the address.", "Please have your ID ready."]
    private var who: String { Format.firstName(order.customer) }
    private var typed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(who).font(.system(size: 18, weight: .medium)).foregroundStyle(Palette.ink)
                    Caps("Order \(order.id)", size: 11)
                }
                Spacer()
                Button("Done") { dismiss() }.font(.system(size: 16, weight: .medium)).foregroundStyle(Palette.copper).frame(minWidth: 44, minHeight: 44)
            }
            .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 8)
            Hairline()
            messages
            Hairline()
            if chat?.open == false {
                Text("This order is finished, so messages are closed.").font(.system(size: 14)).foregroundStyle(Palette.muted).padding(20)
            } else {
                compose
            }
        }
        .background(Palette.canvas)
        .task(id: scene == .background) { if scene != .background { await follow() } }
    }

    private var messages: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                if chat?.messages.isEmpty == true {
                    Text("Val texts \(who) your message with a link to answer. You won’t see each other’s phone numbers.")
                        .font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center).padding(.top, 24)
                }
                ForEach(chat?.messages ?? []) { m in
                    VStack(alignment: m.mine ? .trailing : .leading, spacing: 4) {
                        Text(m.text).font(.system(size: 16)).foregroundStyle(m.mine ? Palette.canvas : Palette.ink)
                            .padding(.horizontal, 14).padding(.vertical, 10)
                            .background(m.mine ? Palette.ink : Palette.plate)
                        Text(Format.clock(m.at)).font(.system(size: 11)).foregroundStyle(Palette.muted)
                    }
                    .frame(maxWidth: 290, alignment: m.mine ? .trailing : .leading)
                    .frame(maxWidth: .infinity, alignment: m.mine ? .trailing : .leading)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(m.mine ? "You" : m.name): \(m.text), \(Format.clock(m.at))")
                }
            }
            .padding(20)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .frame(maxHeight: .infinity)
    }

    private var compose: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let error { Text(error).font(.system(size: 13)).foregroundStyle(Palette.clay).padding(.horizontal, 20) }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Self.quick, id: \.self) { q in
                        Button(q) { Task { await send(q) } }
                            .font(.system(size: 14)).foregroundStyle(Palette.ink)
                            .padding(.horizontal, 14).frame(minHeight: 44)
                            .overlay(Rectangle().stroke(Palette.hairlineStrong))
                            .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 20)
            }
            .disabled(sending)
            HStack(alignment: .bottom, spacing: 10) {
                TextField("Message \(who)", text: $text, prompt: Text("Message \(who)").foregroundStyle(Palette.muted), axis: .vertical).lineLimit(1...4)
                    .font(.system(size: 16)).padding(.horizontal, 14).padding(.vertical, 12).background(Palette.plate)
                    .onChange(of: text) { if text.count > 500 { text = String(text.prefix(500)) } }
                Button { Task { await send(typed) } } label: {
                    Image(systemName: "arrow.up").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.canvas)
                        .frame(width: 44, height: 44).background(Circle().fill(typed.isEmpty || sending ? Palette.faint : Palette.ink))
                }
                .disabled(typed.isEmpty || sending)
                .accessibilityLabel("Send")
            }
            .padding(.horizontal, 20)
        }
        .padding(.vertical, 12)
    }

    /// Connected while this is on screen, and not behind Maps: being connected marks messages as seen.
    /// If the connection drops it reads once the ordinary way, then connects again after 1 second, 2, 4, up to 30.
    private func follow() async {
        var wait = 1.0
        while !Task.isCancelled, chat?.open != false {
            do {
                for try await fresh in dash.liveChat(order.id) {
                    show(fresh)
                    wait = 1
                }
            } catch {
                if let fresh = try? await dash.readChat(order.id) { show(fresh) }
            }
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 2, 30)
        }
    }

    /// Messages are only ever added, so of two answers that crossed on the way, the longer one is newer.
    private func show(_ fresh: Chat) {
        guard !Task.isCancelled else { return }
        let had = chat?.messages.count ?? 0
        if chat != nil, fresh.messages.count > had, fresh.messages.last?.mine == false { Haptics.tap() }
        chat = fresh.messages.count >= had ? fresh : Chat(messages: chat?.messages ?? [], open: fresh.open)
    }

    private func send(_ said: String) async {
        guard !said.isEmpty, !sending else { return }
        sending = true
        defer { sending = false }
        if tried.text != said { tried = (said, UUID().uuidString) }
        do {
            show(try await dash.say(order.id, said, key: tried.key))
            if said == typed { text = "" }
            tried = ("", "")
            error = nil
            Haptics.tap()
        } catch {
            self.error = (error as? APIError)?.message ?? "That didn’t send. Try again."
            Haptics.error()
        }
    }
}
