// Observe the installer without Accessibility access or a debugging port on the relaunch.
#import <AppKit/AppKit.h>

int main(void) {
    @autoreleasepool {
        NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
        [workspace.notificationCenter addObserverForName:NSWorkspaceDidLaunchApplicationNotification
            object:nil queue:nil usingBlock:^(NSNotification *note) {
                NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
                if ([app.bundleURL.path isEqual:@"/Applications/Regular Staff.app"]) {
                    printf("launch %d %s\n", app.processIdentifier, app.executableURL.path.UTF8String);
                }
            }];
        NSMutableSet *seen = [NSMutableSet set];
        [NSTimer scheduledTimerWithTimeInterval:0.2 repeats:YES block:^(NSTimer *timer) {
            NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
                kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
            for (NSDictionary *window in windows) {
                NSString *owner = window[(id)kCGWindowOwnerName];
                NSNumber *number = window[(id)kCGWindowNumber];
                if (!owner || [seen containsObject:number]) continue;
                [seen addObject:number];
                BOOL prompt = [@[@"SecurityAgent", @"SecurityAgentHelper", @"CoreServicesUIAgent",
                    @"UserNotificationCenter", @"universalAccessAuthWarn", @"LocalAuthenticationRemoteService",
                    @"SecurityAgentViewService", @"authorizationhost"] containsObject:owner];
                printf("%s %s\n", prompt ? "prompt" : "window", owner.UTF8String);
            }
        }];
        setbuf(stdout, NULL);
        puts("ready");
        [NSRunLoop.currentRunLoop run];
    }
}
