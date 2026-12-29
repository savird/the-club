import Foundation

/// A failed call, with the message to show the driver.
struct APIError: Error {
    let status: Int
    let message: String
    var signedOut: Bool { status == 401 }
}

/// The calls the app makes. Sign-in is a code Val texts to an approved number (/api/driver/login), which
/// sets an httpOnly cookie; URLSession keeps it in the shared cookie store and sends it with each call.
protocol DriverAPI {
    /// Has Val text a code. Returns the request's id, which goes back with the code.
    func sendCode(phone: String) async throws -> String
    func signIn(phone: String, request: String, code: String) async throws
    func signOut() async
    func roster() async throws -> Roster
    func board(driver: String) async throws -> Board
    func act(driver: String, order: String, body: [String: Any]) async throws -> Order
    func sendLocation(driver: String, lat: Double, lng: Double, accuracy: Double) async throws
    func endShift(driver: String) async
    func chat(driver: String, order: String) async throws -> Chat
    /// The conversation each time it changes, over a WebSocket, until it ends or the connection drops.
    func liveChat(driver: String, order: String) -> AsyncThrowingStream<Chat, Error>
    /// `key` is this message's own mark, so sending it again after a lost connection sends it once.
    func say(driver: String, order: String, text: String, key: String) async throws -> Chat
}

final class LiveAPI: DriverAPI {
    private let base: URL
    private let session: URLSession

    init(base: URL = Config.apiBase) {
        self.base = base
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared
        config.httpShouldSetCookies = true
        config.httpCookieAcceptPolicy = .always
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 20
        session = URLSession(configuration: config)
    }

    func sendCode(phone: String) async throws -> String {
        struct Reply: Decodable { let request: String }
        return try decode(Reply.self, try await send("api/driver/login/code", body: ["phone": phone])).request
    }

    func signIn(phone: String, request: String, code: String) async throws {
        _ = try await send("api/driver/login/verify", body: ["phone": phone, "request": request, "code": code])
    }

    func signOut() async {
        _ = try? await send("api/admin/logout", body: [:])
        if let cookies = HTTPCookieStorage.shared.cookies(for: base) {
            cookies.forEach(HTTPCookieStorage.shared.deleteCookie)
        }
    }

    func roster() async throws -> Roster {
        try decode(Roster.self, try await send("api/driver/roster"))
    }

    func board(driver: String) async throws -> Board {
        try decode(Board.self, try await send("api/driver/\(path(driver))/board"))
    }

    func act(driver: String, order: String, body: [String: Any]) async throws -> Order {
        try decode(OrderReply.self, try await send("api/driver/\(path(driver))/orders/\(path(order))", body: body)).order
    }

    func sendLocation(driver: String, lat: Double, lng: Double, accuracy: Double) async throws {
        _ = try await send("api/driver/\(path(driver))/location", body: ["lat": lat, "lng": lng, "accuracy": accuracy])
    }

    /// Offline: the server forgets where this driver was.
    func endShift(driver: String) async {
        _ = try? await send("api/driver/\(path(driver))/offline", body: [:])
    }

    func chat(driver: String, order: String) async throws -> Chat {
        try decode(Chat.self, try await send("api/driver/\(path(driver))/orders/\(path(order))/messages"))
    }

    func liveChat(driver: String, order: String) -> AsyncThrowingStream<Chat, Error> {
        let page = base.appending(path: "api/live/driver/\(path(driver))/orders/\(path(order))")
        var parts = URLComponents(url: page, resolvingAgainstBaseURL: false)!
        parts.scheme = base.scheme == "http" ? "ws" : "wss"
        var req = URLRequest(url: parts.url!)
        req.httpShouldHandleCookies = false // set here: the sign-in cookie was stored for https, not wss
        HTTPCookie.requestHeaderFields(with: HTTPCookieStorage.shared.cookies(for: base) ?? []).forEach { req.setValue($1, forHTTPHeaderField: $0) }
        let task = session.webSocketTask(with: req)
        return AsyncThrowingStream { out in
            let reading = Task {
                do {
                    while true {
                        guard case .string(let s) = try await task.receive() else { continue }
                        out.yield(try JSONDecoder().decode(Chat.self, from: Data(s.utf8)))
                    }
                } catch {
                    out.finish(throwing: error)
                }
            }
            out.onTermination = { _ in
                reading.cancel()
                task.cancel(with: .goingAway, reason: nil)
            }
            task.resume()
        }
    }

    func say(driver: String, order: String, text: String, key: String) async throws -> Chat {
        try decode(Chat.self, try await send("api/driver/\(path(driver))/orders/\(path(order))/messages", body: ["text": text, "key": key]))
    }

    // MARK: -

    private func path(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? s
    }

    private func send(_ path: String, body: [String: Any]? = nil) async throws -> Data {
        var req = URLRequest(url: base.appending(path: path))
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw APIError(status: 0, message: "No connection. Check your signal and try again.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["message"] as? String
            throw APIError(status: status, message: msg ?? (status == 401 ? "Sign in again." : "That didn’t go through. Try again."))
        }
        return data
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw APIError(status: 0, message: "Got an unexpected reply from Val. Update the app or try again.")
        }
    }
}
