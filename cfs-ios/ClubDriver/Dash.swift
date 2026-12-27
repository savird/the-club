import Foundation
import Observation
import UIKit

/// The driver's shift: online or not, the board (offers, the active order, today's finished ones),
/// the offer timer, the driver's position while online, and each delivery step sent to the backend.
@MainActor
@Observable
final class Dash {
    static let offerSeconds = 45
    static let pollSeconds = 2.5

    let driver: Driver
    private let session: Session
    let route = LiveRoute()
    var location: LocationService { session.location }

    var askingLocation = false // the explanation before iOS's question
    var shift: Shift? // just ended
    var gone: String? // an order that left this driver without them doing it
    private(set) var disconnected = false
    private var failures = 0
    private var sentAt = Date.distantPast
    private var sending = false
    private var wantsOnline = false
    private var mine: Order? // the active order at the last refresh
    var chat: Order? // the order whose messages are open
    private var unread: [String: Int] = [:] // per order, at the last refresh
    private var settled: Set<String> = [] // orders this driver finished or gave back in the app
    private var near = "" // the stop the "you're here" alert was sent for

    var board: Board?
    var online = false
    var since = Date()
    var declined: Set<String> = []
    var busy = false
    var toast: String?
    var finished: Order?
    var now = Date()
    private var offerShownAt: [String: Date] = [:]
    private var toastTask: Task<Void, Never>?

    init(driver: Driver, session: Session) {
        self.driver = driver
        self.session = session
        let saved = UserDefaults.standard.double(forKey: Session.Keys.online)
        if saved > 0 {
            online = true
            since = Date(timeIntervalSince1970: saved)
        }
    }

    var active: Order? { board?.active.first }
    var done: [Order] { board?.done ?? [] }
    var earned: Double { done.filter { $0.status == .delivered }.reduce(0) { $0 + $1.pay.total } }
    var waiting: Int { (board?.offers ?? []).filter { !declined.contains($0.id) }.count }

    var offer: Order? {
        guard online, active == nil, finished == nil else { return nil }
        return board?.offers.first { !declined.contains($0.id) }
    }

    var secondsLeft: Int {
        guard let o = offer, let at = offerShownAt[o.id] else { return Self.offerSeconds }
        return max(0, Self.offerSeconds - Int(now.timeIntervalSince(at)))
    }

    var onlineMinutes: Int { max(0, Int(now.timeIntervalSince(since) / 60)) }

    // MARK: - Loops

    /// Polls the board while the screen is up. Cancelled with the view's task.
    func poll() async {
        while !Task.isCancelled {
            await refresh()
            follow()
            try? await Task.sleep(for: .seconds(Self.pollSeconds))
        }
    }

    /// Ticks once a second for the timers.
    func tick() async {
        while !Task.isCancelled {
            now = Date()
            route.update(order: active, here: location.here)
            if let o = offer {
                if offerShownAt[o.id] == nil {
                    offerShownAt[o.id] = now
                    UINotificationFeedbackGenerator().notificationOccurred(.warning)
                    Alerts.send("offer-\(o.id)", "New order · \(Format.money(o.pay.total))",
                                "\(Format.miles(o.miles)) mi, deliver by \(o.deliverBy). \(Self.offerSeconds) seconds to accept.")
                } else if secondsLeft == 0 {
                    declined.insert(o.id)
                    Alerts.clear("offer-\(o.id)")
                    show("Offer expired.")
                }
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    func refresh() async {
        do {
            let fresh = try await session.api.board(driver: driver.id)
            let first = board == nil
            board = fresh
            (failures, disconnected) = (0, false)
            noticeChanges(first: first)
            noticeMessages(first: first)
            // A delivery in progress means the driver is on shift, even after the app was reinstalled.
            if active != nil, !online { begin() }
        } catch let e as APIError where e.signedOut {
            session.expired()
        } catch {
            // Keep the last board; the next poll tries again. One miss is nothing; two in a row is a lost signal.
            guard !Task.isCancelled else { return }
            failures += 1
            if failures > 1 { disconnected = true }
        }
    }

    /// The team can assign, take back or cancel an order while the driver has it. They must hear about it.
    private func noticeChanges(first: Bool) {
        let old = mine
        mine = active
        guard !first else { return }
        if let old, !(board?.active.contains { $0.id == old.id } ?? false), !settled.contains(old.id) {
            let done = done.first { $0.id == old.id }
            if done?.status != .delivered {
                let what = done?.status == .canceled ? "was canceled" : "was taken off you by the team"
                let bag = old.status == .out ? " Bring the bag back to Val, sealed." : ""
                gone = "Order \(old.id) for \(old.customer) \(what).\(bag)"
                Haptics.warning()
                Alerts.send("gone-\(old.id)", "Order \(old.id) \(what)", bag.isEmpty ? "Open Val Driver for your next order." : bag.trimmingCharacters(in: .whitespaces))
            }
        }
        if let new = active, new.id != old?.id, new.steps.accepted == nil, !busy {
            settled.remove(new.id)
            show("The team gave you order \(new.id).")
            Haptics.warning()
            Alerts.send("given-\(new.id)", "New order from the team", "\(new.id) for \(new.customer). Head to Val.")
        }
    }

    /// A member wrote about one of this driver's orders.
    private func noticeMessages(first: Bool) {
        for o in board?.active ?? [] {
            let n = o.unread ?? 0
            defer { unread[o.id] = n }
            guard n > (unread[o.id] ?? 0), chat?.id != o.id || UIApplication.shared.applicationState != .active else { continue }
            let who = Format.firstName(o.customer)
            if !first { Haptics.warning() }
            show("\(who): \(o.last_message ?? "New message")")
            Alerts.send("chat-\(o.id)", "Message from \(who)", o.last_message ?? "Open Val Driver to read it.")
        }
        // the order is finished, or isn't this driver's any more
        if let c = chat, !(board?.active.contains { $0.id == c.id } ?? false) { chat = nil }
    }

    func openChat(_ o: Order) {
        Haptics.tap()
        Alerts.clear("chat-\(o.id)")
        chat = o
    }

    func readChat(_ id: String) async throws -> Chat { try await session.api.chat(driver: driver.id, order: id) }
    func liveChat(_ id: String) -> AsyncThrowingStream<Chat, Error> { session.api.liveChat(driver: driver.id, order: id) }
    func say(_ id: String, _ text: String, key: String) async throws -> Chat { try await session.api.say(driver: driver.id, order: id, text: text, key: key) }

    // MARK: - Location

    /// Keeps the location running while online, sends it to Val, and tells the driver when they reach a stop.
    private func follow() {
        guard online else { return }
        switch location.access {
        case .notAsked:
            askingLocation = true
            return
        case .denied:
            // Mid-delivery the steps still work (with a notice); otherwise there's no going on without it.
            if active == nil { end(); show("You’re offline: location is turned off.") }
            return
        case .allowed: break
        }
        if !location.running { Alerts.ask() } // iOS asks once; later calls do nothing
        location.start(delivering: active != nil)
        UIApplication.shared.isIdleTimerDisabled = active != nil // the screen stays on during a delivery
        noticeArrival()
        guard let l = location.here, !sending, Date().timeIntervalSince(sentAt) >= (active != nil ? 5 : 30) else { return }
        sending = true
        sentAt = Date()
        Task {
            // A missed one doesn't matter: the next is seconds away.
            try? await session.api.sendLocation(driver: driver.id, lat: l.coordinate.latitude, lng: l.coordinate.longitude, accuracy: l.horizontalAccuracy)
            sending = false
        }
    }

    private var stop: [Double]? {
        switch active?.stage {
        case .toStore: active?.pickup.location
        case .toCustomer: active?.location ?? route.member.map { [$0.longitude, $0.latitude] }
        default: nil
        }
    }

    /// Miles still to go when the driver taps Arrived somewhere else (over a quarter mile away). Nil when
    /// they're there, or when the position isn't known: the GPS never blocks a step, it only asks.
    var milesAway: Double? {
        guard let m = location.meters(to: stop), m > 400 else { return nil }
        return m / 1609.34
    }

    private func noticeArrival() {
        guard let o = active, let m = location.meters(to: stop), m < 120 else { return }
        let key = "\(o.id)-\(o.stage)"
        guard near != key else { return }
        near = key
        let place = o.stage == .toStore ? "Val" : o.customer
        show(o.stage == .toStore ? "You’re at Val. Tap Arrived." : "You’re at \(place)’s address. Tap Arrived.")
        Haptics.success()
        Alerts.send("near-\(key)", "You’ve reached \(place)", "Open Val Driver and tap Arrived.")
    }

    /// Continue on the explanation: iOS asks, and going online carries on when the answer is yes.
    func askLocation() {
        askingLocation = false
        location.ask()
    }

    func locationAnswered() {
        guard location.access != .notAsked else { return }
        askingLocation = false
        if wantsOnline {
            wantsOnline = false
            if location.access == .allowed { begin() }
        }
    }

    // MARK: - Actions

    func goOnline(_ on: Bool) {
        if !on, active != nil { Haptics.warning(); return show("Finish your delivery before going offline.") }
        if on != online { Haptics.tap(.medium) }
        guard on else { return end(summary: true) }
        switch location.access {
        case .notAsked: wantsOnline = true; askingLocation = true
        case .denied: LocationService.openSettings()
        case .allowed: begin()
        }
    }

    private func begin() {
        since = Date()
        online = true
        declined = []
        UserDefaults.standard.set(since.timeIntervalSince1970, forKey: Session.Keys.online)
        follow()
    }

    private func end(summary: Bool = false) {
        if summary {
            let shift = done.filter { $0.status == .delivered && ($0.finished_at ?? 0) >= since.timeIntervalSince1970 }
            self.shift = Shift(minutes: onlineMinutes, deliveries: shift.count, earned: shift.reduce(0) { $0 + $1.pay.total })
        }
        online = false
        declined = []
        UserDefaults.standard.removeObject(forKey: Session.Keys.online)
        location.stop()
        UIApplication.shared.isIdleTimerDisabled = false
        sentAt = .distantPast
        Task { await session.api.endShift(driver: driver.id) }
    }

    func decline(_ o: Order) { Haptics.tap(); declined.insert(o.id); Alerts.clear("offer-\(o.id)") }

    func accept(_ o: Order) async {
        await act(o, ["action": "accept"], ok: "Order accepted. Head to Val.")
    }

    /// Sends one step. Returns the updated order, or nil if it didn't go through.
    @discardableResult
    func act(_ o: Order, _ body: [String: Any], ok: String? = nil) async -> Order? {
        busy = true
        defer { busy = false }
        do {
            let updated = try await session.api.act(driver: driver.id, order: o.id, body: body)
            if let ok { show(ok) }
            let action = body["action"] as? String
            switch action {
            case "accept": settled.remove(o.id)
            case "drop", "delivered", "undeliverable": settled.insert(o.id)
            default: break
            }
            if action == "drop" { declined.insert(o.id) } // don't offer it straight back
            // Every step that goes through gets a buzz, stronger for the ones that matter.
            switch action {
            case "accept", "picked_up", "delivered": Haptics.success()
            case "undeliverable": Haptics.warning()
            case "arrived", "at_store": Haptics.tap(.medium)
            default: Haptics.tap()
            }
            if action == "delivered" || action == "undeliverable" {
                finished = updated
            }
            await refresh()
            return updated
        } catch let e as APIError {
            if e.signedOut { session.expired(); return nil }
            Haptics.error()
            show(e.message)
            if e.status == 409 { declined.insert(o.id) }
            await refresh()
            return nil
        } catch {
            Haptics.error()
            show("That didn’t go through. Try again.")
            return nil
        }
    }

    func show(_ text: String) {
        toast = text
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3.5))
            if !Task.isCancelled { self?.toast = nil }
        }
    }
}
