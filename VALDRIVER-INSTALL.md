# Install Val Driver on a test iPhone

For testers. There is no App Store or TestFlight version yet: the app is copied from a Mac to the
iPhone with a cable. **It stops opening after 7 days** (an Apple limit on free accounts). When that
happens, repeat steps 6 to 8.

> The app works on the live Val site. Any order you accept is a real order on the team's board, and
> its customer is texted when you confirm pickup, complete the delivery or return it. **Accept only
> the order number the Val team gave you for testing.** Tap **Decline** on every other offer.

## What you need

- An iPhone on iOS 17 or later, and its cable
- A Mac with Xcode (free in the Mac App Store; 26.2 is the version this was checked with)
- An Apple Account (the one you use for the App Store is fine)
- From the Val team: a username and password (they add you at `/admin/drivers`), and your test order number

## Get the app onto the iPhone

1. **Get the project.** On the Mac, open Terminal and run these two lines:

   ```bash
   git clone --branch main --single-branch https://github.com/savird/the-club.git
   open the-club/cfs-ios/ClubDriver.xcodeproj
   ```

   Use only the `main` branch. If macOS offers to install the command line tools, accept, then run
   the lines again. If Xcode asks to install iOS support, accept.
2. **Add your Apple Account to Xcode.** In the menu bar: Xcode > Settings > Accounts (called Apple
   Accounts in some versions) > **+** > Apple Account, then sign in.
3. **Choose who signs the app.** In the left column click the blue **ClubDriver** icon at the top,
   then **ClubDriver** under Targets, then the **Signing & Capabilities** tab.
   - Keep **Automatically manage signing** ticked.
   - **Team:** choose your own name, marked "(Personal Team)".
   - **Bundle Identifier:** add your name to the end, for example `club.copperstate.driver.maria`.
     The original belongs to another Apple account, so Xcode refuses it for yours.

   *(Using the Val team's own Mac? Skip steps 1 to 3: open the project there and change nothing.)*
4. **Connect the iPhone** with the cable, unlock it and tap **Trust** if asked.
5. **Turn on Developer Mode** on the iPhone: Settings > Privacy & Security > Developer Mode. Turn it
   on, let the iPhone restart, then confirm. (It appears only after the iPhone has been connected to
   a Mac with Xcode open.)
6. **Choose the iPhone** in the bar at the top of the Xcode window, next to "ClubDriver".
7. **Press the Run button (▶).** The first time takes a few minutes. If the Mac asks for a password
   to use a key, enter the Mac's own password and choose Always Allow.
8. **Trust the app** the first time: on the iPhone, Settings > General > VPN & Device Management >
   your Apple Account > Trust. Then open **Val Driver** from the Home Screen. You can unplug it.

## If the old app is already on the iPhone

The old app (version 1.0) stops working when the new site goes live. It asks for a mobile number, and no code comes.
Finish any delivery first, then:

1. Get the new project. If the `the-club` folder is still on the Mac, run `git -C the-club pull` in the folder that holds it. Otherwise do step 1 above.
2. Use the **same Team and Bundle Identifier** as before (step 3). The new app then takes the old one's place. With a
   different one you'd have two Val Driver icons: delete the old one.
3. Do steps 6 to 8. The sign-in page now asks for a **username and password**, and Account shows **Version 1.1**.

## Sign in

The Val team adds each driver at `/admin/drivers` first, with a username and password. They can set a new password there but can't look up the current one.


1. Enter the username and password the Val team gave you, then tap **Sign in**. The eye shows what you typed.
2. Choose light or dark with the button at the top right, or leave it on Automatic to follow the iPhone.
3. You're in when you see the driver's screen. Go online only when the team says your test order is
   ready.
4. The first time you go online, tap **Continue**, then **Allow While Using App** for location and
   **Allow** for notifications. You can't go online without location.

## If something goes wrong

| You see | Do this |
|---|---|
| "Failed Registering Bundle Identifier" or "No profiles for…" | Pick a different ending for the Bundle Identifier (step 3), then Run again |
| "Untrusted Developer" | Step 8 |
| "Developer Mode disabled" | Step 5 |
| "Maximum number of apps for free development profiles" | A free account allows 3 such apps on an iPhone. Delete one, then Run again |
| "Val Driver is no longer available", or it closes at once | The 7 days are up: steps 6 to 8 |
| "That username and password don't match" | Tap the eye and check the password. If it's right, ask the Val team to set a new one |
| "You were signed out" | The Val team set a new password or turned your account off. Ask them |
| It asks for a mobile number | That's the old app, which can't sign in any more. Do steps 1 and 6 to 8 again |
| "Going online needs your location" | Tap Open Settings > Location > While Using the App, with Precise Location on |
| "No connection" | Check that the iPhone is online |

Don't commit the changes Xcode makes in step 3; they're for your Mac only.

## For the Val team: ending the 7-day limit

TestFlight (install from a link, 90 days a build) needs a paid Apple Developer Program membership.
The project is signed with a free personal team (`MH9S3HD5WY`), which can't use it.
