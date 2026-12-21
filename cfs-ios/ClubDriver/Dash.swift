import Foundation
import Observation
import UIKit

/// The driver's shift: online or not, the board (offers, the active order, today's finished ones),
/// the offer timer, and each delivery step sent to the backend.
@MainActor
@Observable
final class Dash {
    static let offerSeconds = 45
    static let pollSeconds = 2.5

    let driver: Driver
    private let session: Session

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
            try? await Task.sleep(for: .seconds(Self.pollSeconds))
        }
    }

    /// Ticks once a second for the timers.
    func tick() async {
        while !Task.isCancelled {
            now = Date()
            if let o = offer {
                if offerShownAt[o.id] == nil {
                    offerShownAt[o.id] = now
                    UINotificationFeedbackGenerator().notificationOccurred(.warning)
                } else if secondsLeft == 0 {
                    declined.insert(o.id)
                    show("Offer expired.")
                }
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    func refresh() async {
        do {
            board = try await session.api.board(driver: driver.id)
            // A delivery in progress means the driver is on shift, even after the app was reinstalled.
            if active != nil, !online { goOnline(true) }
        } catch let e as APIError where e.signedOut {
            session.expired()
        } catch {
            // Keep the last board; the next poll tries again.
        }
    }

    // MARK: - Actions

    func goOnline(_ on: Bool) {
        if !on, active != nil { Haptics.warning(); return show("Finish your delivery before going offline.") }
        if on != online { Haptics.tap(.medium) }
        since = Date()
        online = on
        declined = []
        if on { UserDefaults.standard.set(since.timeIntervalSince1970, forKey: Session.Keys.online) }
        else { UserDefaults.standard.removeObject(forKey: Session.Keys.online) }
    }

    func decline(_ o: Order) { Haptics.tap(); declined.insert(o.id) }

    func accept(_ o: Order) async {
        await act(o, ["action": "accept"], ok: "Order accepted. Head to the Club.")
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
