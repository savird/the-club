import Foundation

struct Driver: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    var vehicle: String?
    var plate: String?
}

struct Roster: Codable {
    var drivers: [Driver]
    var onfleet: Bool?
}

struct Item: Codable, Identifiable, Hashable {
    let id: String
    let qty: Int
    let name: String
    var brand: String?
    var category: String?
}

struct Pickup: Codable, Hashable {
    let name: String
    let address: String
    let location: [Double]?
}

struct Pay: Codable, Hashable {
    let base: Double
    let distance: Double
    let tip: Double
    let total: Double
}

struct Problem: Codable, Hashable {
    var text: String?
}

/// Unix times (seconds) for each step the driver has done on this order.
struct Steps: Codable, Hashable {
    var accepted: Double?
    var at_store: Double?
    var picked_up: Double?
    var arrived: Double?
    var id_checked: Double?
    var returned: Double?
}

enum OrderStatus: String, Codable {
    case confirmed, packed, out, delivered, canceled
}

struct Order: Codable, Identifiable, Hashable {
    let id: String
    let status: OrderStatus
    let steps: Steps
    let customer: String
    let customer_full: String
    let address_label: String
    let address_line: String
    let location: [Double]?
    let pickup: Pickup
    let day: String?
    let slot: String
    let items: [Item]
    let units: Int
    let miles: Double
    let minutes: Int
    let pay: Pay
    var problem: Problem?
    var finished_at: Double?
    var unread: Int? // the member's messages this driver hasn't read (missing from servers without messages)
    var last_message: String?

    enum Stage { case toStore, atStore, toCustomer, atDoor }

    var stage: Stage {
        if status == .out { return steps.arrived != nil ? .atDoor : .toCustomer }
        return steps.at_store != nil ? .atStore : .toStore
    }

    /// "6:00 – 8:00 PM" -> "8:00 PM"
    var deliverBy: String {
        let end = slot.split(whereSeparator: { $0 == "–" || $0 == "-" }).last.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        return end.isEmpty ? "ASAP" : end
    }

    var city: String {
        let parts = address_line.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        return parts.count >= 2 ? parts[parts.count - 2] : address_line
    }

    var itemsText: String { "\(units) \(units == 1 ? "item" : "items")" }
}

struct Board: Codable {
    let at: Double
    let driver: Driver
    let offers: [Order]
    let active: [Order]
    let done: [Order]
    var week: [DayPay]? // the last 7 days, today last (missing from servers older than this app)
}

struct DayPay: Codable, Hashable, Identifiable {
    let day: String // YYYY-MM-DD, Phoenix time
    let deliveries: Int
    let total: Double
    var id: String { day }

    var weekday: String {
        guard let d = try? Date(day, strategy: .iso8601.year().month().day()) else { return day }
        return d.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated))
    }
}

/// One message between the driver and the member, and the whole conversation about an order.
struct ChatMessage: Codable, Hashable, Identifiable {
    let id: String
    let from: String // "driver" or "member"
    let name: String
    let text: String
    let at: Double
    var mine: Bool { from == "driver" }
}

struct Chat: Codable, Hashable {
    var messages: [ChatMessage]
    var open: Bool // closed once the order is delivered or returned
}

struct OrderReply: Codable {
    let order: Order
}

/// What the driver confirmed at the door. Same fields the web portal sent.
struct IdCheck: Codable {
    let valid_id: Bool
    let name_match: Bool
    let age_21: Bool
    let dob: String
}

enum Format {
    static func money(_ n: Double) -> String {
        n.formatted(.currency(code: "USD"))
    }

    static func clock(_ unix: Double) -> String {
        Date(timeIntervalSince1970: unix).formatted(date: .omitted, time: .shortened)
    }

    static func initials(_ name: String) -> String {
        name.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined().uppercased()
    }

    static func firstName(_ name: String) -> String {
        String(name.split(separator: " ").first ?? Substring(name))
    }

    static func miles(_ m: Double) -> String {
        m.formatted(.number.precision(.fractionLength(0...1)))
    }
}

/// Why an order couldn't be handed over (the backend's `reason` values).
enum ProblemReasons {
    static let all = [
        ("no_id", "No valid ID"),
        ("under_21", "Under 21"),
        ("name_mismatch", "Name doesn’t match the order"),
        ("no_answer", "No one answered"),
        ("refused", "Member refused the order"),
    ]
}
