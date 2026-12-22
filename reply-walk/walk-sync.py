"""Copies the committed app into the walk copy and adds the walk-only delivery changes."""
import pathlib, subprocess, shutil
T=pathlib.Path(__file__).resolve().parents[1]; W=T/'worktree'; S=T/'build-cache/walk/src'
walk=(T/'build-cache/walk/BatchWalkTests.swift')
if not walk.exists(): shutil.copy(S/'ios/PanelsReviewUITests/BatchWalkTests.swift', walk)
subprocess.run(['rm','-rf',str(S)]); S.mkdir(); subprocess.run(f'git archive HEAD ios web/src/lib/avatars/felt web/src/lib/storybook | tar -x -C "{S}"',shell=True,cwd=W,check=True)
def sub(p,a,b):
    f=S/p; s=f.read_text(); assert s.count(a)==1,(p,a); f.write_text(s.replace(a,b))
sub('ios/Panels/Info.plist','<dict><key>CFBundleURLSchemes</key><array><string>panels</string></array></dict>','<dict><key>CFBundleURLSchemes</key><array><string>panels</string></array></dict><dict><key>CFBundleURLName</key><string>walk</string><key>CFBundleURLSchemes</key><array><string>panels-walk</string></array></dict>')
sub('ios/Panels/App/PanelsApp.swift','.onOpenURL { url in','''.onOpenURL { delivered in
                    // WALK COPY ONLY: iOS delivers this scheme to the running app; the text is the connect link.
                    let url = delivered.scheme == "panels-walk" ? URL(string: "https" + delivered.absoluteString.dropFirst("panels-walk".count))! : delivered''')
sub('ios/Panels/Core/Networking/ServerConnection.swift','nonisolated static var tunnelUp: Bool? { state','nonisolated static var tunnelUp: Bool? { ProcessInfo.processInfo.arguments.contains("--walk-tunnel-off") ? false : state')
sub('ios/Panels/Features/Notifications/NotificationController.swift','        NotificationController.shared.registrationFailed(error)','        NotificationController.shared.receivedDeviceToken(Data([0xFE, 0x12])) // WALK COPY ONLY: an unsigned app gets no token.')
sub('ios/Panels/Features/Notifications/NotificationController.swift','             await UNUserNotificationCenter.current().notificationSettings().authorizationStatus','             if ProcessInfo.processInfo.arguments.contains("--walk-notifications") { return .authorized } // WALK COPY ONLY\n             return await UNUserNotificationCenter.current().notificationSettings().authorizationStatus')
sub('ios/MessageSending/MessageTransport.swift','nonisolated static let minimumHomeLevel = 1','nonisolated static let minimumHomeLevel = ProcessInfo.processInfo.arguments.contains("--walk-needs-newer-home") ? 2 : 1 // WALK COPY ONLY')
sub('ios/Panels/Features/Notifications/NotificationController.swift','requestAuthorization(options: [.alert, .sound, .badge])','requestAuthorization(options: [.alert, .sound, .badge, .provisional])')
shutil.copy(walk,S/'ios/PanelsReviewUITests/BatchWalkTests.swift')
subprocess.run(['bash','ios/scripts/generate-project.sh'],cwd=S,check=True,stdout=subprocess.DEVNULL)
