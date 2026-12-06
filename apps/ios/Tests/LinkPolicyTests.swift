import XCTest
@testable import Doty

final class LinkPolicyTests: XCTestCase {
    private func url(_ s: String) -> URL { URL(string: s)! }

    func testFamilySitesStayInTheApp() {
        for s in ["https://dot-y.co/", "https://budget.dot-y.co/", "https://auth.dot-y.co/oauth2/authorize?x=1", "https://dot-y.co/handoff#client=a"] {
            XCTAssertEqual(LinkPolicy.decide(url(s), userTap: true, mainFrame: true), .inApp, s)
        }
    }

    // A look-alike host must not be treated as the family's (it would share the sign-in's window).
    func testLookAlikesAreNotFamily() {
        for s in ["https://evil-dot-y.co/", "https://dot-y.co.evil.com/", "http://dot-y.co/", "https://xdot-y.co/"] {
            XCTAssertFalse(LinkPolicy.isFamily(url(s)), s)
        }
        XCTAssertEqual(LinkPolicy.decide(url("https://dot-y.co.evil.com/"), userTap: true, mainFrame: true), .external)
    }

    func testTappedLinksElsewhereOpenInSafari() {
        XCTAssertEqual(LinkPolicy.decide(url("https://www.zillow.com/homedetails/1"), userTap: true, mainFrame: true), .external)
    }

    // The Archive sends a download to its S3 link with location.href; that's the page, not a tap.
    func testPageRedirectsAndFramesStay() {
        XCTAssertEqual(LinkPolicy.decide(url("https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=1"), userTap: false, mainFrame: true), .inApp)
        XCTAssertEqual(LinkPolicy.decide(url("https://tile.openstreetmap.org/"), userTap: true, mainFrame: false), .inApp)
    }

    func testPhoneSchemesGoToTheirApps() {
        for s in ["tel:+15555550100", "sms:+15555550100", "mailto:a@example.com"] {
            XCTAssertEqual(LinkPolicy.decide(url(s), userTap: true, mainFrame: true), .external, s)
        }
        XCTAssertEqual(LinkPolicy.decide(url("blob:https://dot-y.co/1"), userTap: false, mainFrame: true), .inApp)
    }
}
