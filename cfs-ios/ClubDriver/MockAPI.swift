#if DEBUG
import Foundation

/// Debug builds only, and only when launched with -mockData: made-up orders held in memory, so the
/// screens can be checked in the Simulator without touching the live site's orders. Release builds
/// don't contain this file's code.
final class MockAPI: DriverAPI {
    private var signedIn = ProcessInfo.processInfo.arguments.contains("-mockSignedIn")
    private var orders: [String: Order] = [:]
    private var owner: [String: String] = [:]
    private let drivers = [
        Driver(id: "d1", name: "Marco Alvarez", vehicle: "Gray Toyota Prius", plate: "CLB 1042"),
        Driver(id: "d2", name: "Dana Whitfield", vehicle: "White Honda Civic", plate: "CLB 2210"),
        Driver(id: "d3", name: "Priya Nandakumar", vehicle: "Black Kia Niro", plate: "CLB 3318"),
    ]

    init() {
        let now = Date().timeIntervalSince1970
        for (i, o) in [("VL-25132", "Jordan R.", "Jordan Reyes", "Home", "1420 W Roosevelt St, Phoenix, AZ 85007", 6.5, 6.0),
                       ("VL-51184", "Avery K.", "Avery Kim", "Work", "77 E Washington St, Tempe, AZ 85281", 3.1, 4.0)].enumerated() {
            orders[o.0] = Order(
                id: o.0, status: .confirmed, steps: Steps(), customer: o.1, customer_full: o.2, address_label: o.3,
                address_line: o.4, location: [-112.09, 33.458], pickup: Pickup(name: "Val", address: "2250 E Copper Way", location: [-112.024, 33.4373]),
                day: "Today", slot: "6:00 – 8:00 PM",
                items: [Item(id: "flw-001", qty: 1, name: "Desert Bloom 3.5g", brand: "Copperstate Farms", category: "Flower"),
                        Item(id: "pre-002", qty: 2, name: "Sunset Pre-roll", brand: "Copperstate Farms", category: "Pre-rolls")],
                units: 3, miles: o.5, minutes: Int(o.5 * 2.6 + 6), pay: Pay(base: 5.5, distance: (o.5 * 0.65 * 100).rounded() / 100, tip: o.6,
                                                                       total: ((5.5 + o.5 * 0.65 + o.6) * 100).rounded() / 100),
                finished_at: now - Double(i))
        }
        // -mockStage to_store|at_store|to_customer|at_door: start with VL-25132 already taken by d1 at that step.
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-mockStage"), i + 1 < args.count {
            let stage = args[i + 1]
            let order = ["accept", "at_store", "picked_up", "arrived"]
            let upTo = ["to_store": 1, "at_store": 2, "to_customer": 3, "at_door": 4][stage] ?? 0
            for a in order.prefix(upTo) { _ = try? apply("d1", "VL-25132", ["action": a], at: now - 120) }
        }
    }

    func sendCode(phone: String) async throws -> String { "mock" }

    func signIn(phone: String, request: String, code: String) async throws {
        try await Task.sleep(for: .milliseconds(300))
        signedIn = true
    }
    func signOut() async { signedIn = false }

    func roster() async throws -> Roster {
        guard signedIn else { throw APIError(status: 401, message: "Sign in again.") }
        return Roster(drivers: drivers, onfleet: false)
    }

    func board(driver: String) async throws -> Board {
        guard signedIn else { throw APIError(status: 401, message: "Sign in again.") }
        let all = orders.values.sorted { $0.id < $1.id }
        return Board(
            at: Date().timeIntervalSince1970 * 1000,
            driver: drivers.first { $0.id == driver } ?? drivers[0],
            offers: all.filter { [.confirmed, .packed].contains($0.status) && owner[$0.id] == nil },
            active: all.filter { [.confirmed, .packed, .out].contains($0.status) && owner[$0.id] == driver },
            done: all.filter { [.delivered, .canceled].contains($0.status) && owner[$0.id] == driver },
            week: [("2026-12-20", 6, 92.4), ("2026-12-21", 0, 0), ("2026-12-22", 4, 61.15), ("2026-12-23", 7, 118.9),
                   ("2026-12-24", 3, 47.2), ("2026-12-25", 0, 0), ("2026-12-26", 2, 31.6)].map { DayPay(day: $0.0, deliveries: $0.1, total: $0.2) })
    }

    func sendLocation(driver: String, lat: Double, lng: Double, accuracy: Double) async throws {
        print("mock location \(driver) \(lat),\(lng) ±\(Int(accuracy)) m")
    }
    func endShift(driver: String) async { print("mock offline \(driver)") }

    private var said: [String: [ChatMessage]] = [:]
    func chat(driver: String, order: String) async throws -> Chat {
        Chat(messages: said[order] ?? [ChatMessage(id: "m0", from: "member", name: "Scott", text: "The gate code is 4412.", at: Date().timeIntervalSince1970 - 90)], open: true)
    }
    func liveChat(driver: String, order: String) -> AsyncThrowingStream<Chat, Error> {
        AsyncThrowingStream { out in
            let t = Task { while !Task.isCancelled { if let c = try? await self.chat(driver: driver, order: order) { out.yield(c) }; try? await Task.sleep(for: .seconds(3)) } }
            out.onTermination = { _ in t.cancel() }
        }
    }
    func say(driver: String, order: String, text: String, key: String) async throws -> Chat {
        let now = try await chat(driver: driver, order: order).messages
        said[order] = now + [ChatMessage(id: key, from: "driver", name: "Marco", text: text, at: Date().timeIntervalSince1970)]
        return try await chat(driver: driver, order: order)
    }

    func act(driver: String, order id: String, body: [String: Any]) async throws -> Order {
        try await Task.sleep(for: .milliseconds(250))
        return try apply(driver, id, body, at: Date().timeIntervalSince1970)
    }

    @discardableResult
    private func apply(_ driver: String, _ id: String, _ body: [String: Any], at now: Double) throws -> Order {
        guard var o = orders[id] else { throw APIError(status: 404, message: "That order is gone.") }
        var steps = o.steps
        var status = o.status
        var problem = o.problem
        switch body["action"] as? String {
        case "accept":
            guard owner[id] == nil else { throw APIError(status: 409, message: "Another driver took this order.") }
            owner[id] = driver; steps.accepted = now
        case "drop": owner[id] = nil; steps = Steps()
        case "at_store": steps.at_store = now
        case "picked_up": steps.picked_up = now; status = .out
        case "arrived": steps.arrived = now
        case "delivered": steps.id_checked = now; status = .delivered
        case "undeliverable":
            steps.returned = now; status = .canceled
            problem = Problem(text: ProblemReasons.all.first { $0.0 == body["reason"] as? String }?.1 ?? "Couldn’t deliver")
        default: throw APIError(status: 400, message: "Unknown step.")
        }
        o = Order(id: o.id, status: status, steps: steps, customer: o.customer, customer_full: o.customer_full, address_label: o.address_label,
                  address_line: o.address_line, location: o.location, pickup: o.pickup, day: o.day, slot: o.slot, items: o.items, units: o.units,
                  miles: o.miles, minutes: o.minutes, pay: o.pay, problem: problem, finished_at: now)
        orders[id] = o
        return o
    }
}
#endif
