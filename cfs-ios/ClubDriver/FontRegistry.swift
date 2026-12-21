import CoreText
import SwiftUI
import UIKit

/// The Club's display face, Cormorant Garamond (the site's --font-display), bundled from Fonts/.
/// It ships as one variable font (weights 300–700), so a weight is chosen with the "wght" axis.
/// Licence: SIL Open Font License 1.1 (Fonts/CormorantGaramond-OFL.txt).
enum BrandFont {
    private static let wght = 0x7767_6874 // "wght"
    private static var ready = false

    /// Registers the bundled fonts for this process. Call once at launch, before any view draws.
    static func register() {
        guard !ready else { return }
        ready = true
        for name in ["CormorantGaramond", "CormorantGaramond-Italic"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "ttf") else {
                assertionFailure("Missing font \(name).ttf in the app bundle")
                continue
            }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }

    /// The display face at a size and weight. The site sets it at 500 so it never reads thin.
    /// Falls back to the system serif if the font didn't load.
    static func display(_ size: CGFloat, weight: CGFloat = 500, italic: Bool = false) -> Font {
        let name = italic ? "CormorantGaramond-Italic" : "CormorantGaramond-Regular"
        let base = UIFontDescriptor(fontAttributes: [.name: name])
        let descriptor = base.addingAttributes([
            UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [wght: weight],
        ])
        let font = UIFont(descriptor: descriptor, size: size)
        guard font.familyName.hasPrefix("Cormorant") else {
            return .system(size: size, weight: .regular, design: .serif)
        }
        return Font(font)
    }
}
