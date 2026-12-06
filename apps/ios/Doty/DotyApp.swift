import SwiftUI

extension Color {
    // family.css --bg, so the status bar and any gap around the page match the Daylight theme.
    static let paper = Color(red: 0xfb / 255, green: 0xf9 / 255, blue: 0xf3 / 255)
}

@main
struct DotyApp: App {
    var body: some Scene {
        WindowGroup {
            WebView(start: LinkPolicy.home)
                .ignoresSafeArea(edges: .bottom)
                .background(Color.paper.ignoresSafeArea())
                .preferredColorScheme(.light)
        }
    }
}
