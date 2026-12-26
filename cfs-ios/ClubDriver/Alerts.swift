import UIKit
import UserNotifications

/// Alerts for a driver who is in another app (usually Maps). They're sent by this app itself, which
/// keeps running while online because it's following the location. Nothing arrives once it's closed.
@MainActor
enum Alerts {
    static func ask() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// Only when the app isn't on screen: on screen the same news is already in front of the driver.
    static func send(_ id: String, _ title: String, _ body: String) {
        guard UIApplication.shared.applicationState != .active else { return }
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil))
    }

    static func clear(_ id: String) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
    }
}
