# Dot-y for iPhone

One app around dot-y.co: a single web view that opens the home page, with every tool's real site
inside it. Sign in once at dot-y.co and each tool signs in through `/handoff`, as in Safari (all the
sites share the app's one data store). Web changes show up on the next load: no app release needed.

What the app adds to the sites:
- Family sites (`dot-y.co`, `*.dot-y.co`, sign-in at `auth.dot-y.co`) stay in the app; a tapped link
  anywhere else opens in Safari; `tel:`/`sms:`/`mailto:` go to their apps (`Doty/LinkPolicy.swift`).
- Swipe back and forward, pull to refresh, the pages' `alert`/`confirm`/`prompt` as iOS alerts.
- Downloads (CSV exports, Archive files sent as attachments) open the share sheet; the camera for the
  pages' file pickers (Dot, Health's food log, the Archive).
- A “Can’t reach dot-y.co” page with Try again when offline.

## Build

```sh
cd apps/ios
xcodegen                     # makes Doty.xcodeproj from project.yml (gitignored)
xcodebuild test -project Doty.xcodeproj -scheme Doty -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath .build
open Doty.xcodeproj          # run on the simulator or a phone
```

For a phone or TestFlight, sign in to Xcode with the developer account (Settings ▸ Accounts) and put
the team id in `Config/Local.xcconfig` (gitignored): `DEVELOPMENT_TEAM = ABCDE12345`.

## TestFlight (the family's install path)

1. Create the app once in App Store Connect: bundle id `co.dot-y.app`, name “Dot-y”.
2. Bump `CURRENT_PROJECT_VERSION` in `project.yml`, `xcodegen`, then in Xcode Product ▸ Archive ▸
   Distribute ▸ TestFlight & App Store.
3. Add family members as App Store Connect users and internal testers; they install TestFlight and
   accept. Builds expire after 90 days: upload a new one before then.

Not the public App Store: a login-only app that shows websites tends to fail review (minimum
functionality), and the family doesn't need it.

The icon is `icon.svg` (the favicon, full-bleed, as iOS masks the corners) rendered to
`Doty/Assets.xcassets/AppIcon.appiconset/icon-1024.png`.
