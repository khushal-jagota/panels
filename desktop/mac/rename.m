#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>

// Manually added Login Items use file bookmarks, not SMAppService registrations.
// Resolve the bookmark before the move. Match this path only, even for another Panels.app.
static LSSharedFileListItemRef loginItem(LSSharedFileListRef list, NSURL *url) {
    NSArray *items = CFBridgingRelease(LSSharedFileListCopySnapshot(list, NULL));
    for (id item in items) {
        LSSharedFileListItemRef ref = (__bridge LSSharedFileListItemRef)item;
        NSURL *target = CFBridgingRelease(LSSharedFileListItemCopyResolvedURL(ref,
            kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes, NULL));
        if ([target.path isEqualToString:url.path]) return (LSSharedFileListItemRef)CFRetain(ref);
    }
    return NULL;
}

// The Dock keeps the old file label independently of Launch Services. Replace
// the path and label of this pin in place and let the Dock rebuild its bookmark.
static void updatePin(NSURL *source, NSURL *destination) {
    CFStringRef domain = CFSTR("com.apple.dock");
    NSArray *tiles = CFBridgingRelease(CFPreferencesCopyValue(CFSTR("persistent-apps"), domain,
        kCFPreferencesCurrentUser, kCFPreferencesAnyHost));
    for (NSUInteger i = 0; i < tiles.count; i++) {
        NSMutableDictionary *tile = [tiles[i] mutableCopy];
        NSMutableDictionary *data = [tile[@"tile-data"] mutableCopy];
        if (![data[@"bundle-identifier"] isEqual:@"com.khushaljagota.panels.desktop"]) continue;
        NSString *location = data[@"file-data"][@"_CFURLString"];
        if (!location || ![[NSURL URLWithString:location].path isEqual:source.path]) continue;
        data[@"file-data"] = @{@"_CFURLString":destination.absoluteString, @"_CFURLStringType":@15};
        data[@"file-label"] = destination.lastPathComponent.stringByDeletingPathExtension;
        [data removeObjectForKey:@"book"];
        tile[@"tile-data"] = data;
        NSMutableArray *pins = [tiles mutableCopy];
        pins[i] = tile;
        CFPreferencesSetValue(CFSTR("persistent-apps"), (__bridge CFArrayRef)pins, domain,
                              kCFPreferencesCurrentUser, kCFPreferencesAnyHost);
        // The live Dock writes its cached pin back unless it reloads the new list.
        if (CFPreferencesSynchronize(domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost)) {
            for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
                if ([app.bundleIdentifier isEqualToString:@"com.apple.dock"]) {
                    [app terminate];
                    break;
                }
            }
        }
        return;
    }
}

// Do not attempt the same move again on the recovery launch.
static int reopenOriginal(NSURL *source, NSError *error) {
    NSLog(@"Could not rename the app or transfer the login item: %@", error);
    NSDictionary *options = @{NSWorkspaceLaunchConfigurationArguments: @[@"--keep-install-name"]};
    return [NSWorkspace.sharedWorkspace launchApplicationAtURL:source options:NSWorkspaceLaunchAsync
        configuration:options error:NULL] ? 0 : 1;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        // Use the signed product name. The executable and ZIP keep the original updater path.
        NSURL *source = [NSURL fileURLWithPath:@(argv[0])].URLByDeletingLastPathComponent
            .URLByDeletingLastPathComponent.URLByDeletingLastPathComponent;
        NSBundle *bundle = [NSBundle bundleWithURL:source];
        if (![bundle.bundleIdentifier isEqualToString:@"com.khushaljagota.panels.desktop"]) return 1;
        NSString *name = bundle.infoDictionary[@"CFBundleName"];
        NSURL *destination = [source.URLByDeletingLastPathComponent
            URLByAppendingPathComponent:[name stringByAppendingPathExtension:@"app"] isDirectory:YES];
        LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListSessionLoginItems, NULL);
        LSSharedFileListItemRef old = list ? loginItem(list, source) : NULL;
        NSError *error = nil;
        NSFileManager *files = NSFileManager.defaultManager;
        if (![files moveItemAtURL:source toURL:destination error:&error]) {
            return reopenOriginal(source, error);
        }

        // macOS coalesces two entries for the same app. Remove the old entry
        // first and restore it if either the new bookmark or the launch fails.
        NSDictionary *properties = nil;
        LSSharedFileListItemRef replacement = NULL;
        id hidden = old ? CFBridgingRelease(LSSharedFileListItemCopyProperty(old, kLSSharedFileListLoginItemHidden)) : nil;
        if (old && LSSharedFileListItemRemove(list, old) == noErr) {
            properties = @{(__bridge NSString *)kLSSharedFileListLoginItemHidden: hidden ?: @NO};
            replacement = LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast,
                NULL, NULL, (__bridge CFURLRef)destination, (__bridge CFDictionaryRef)properties, NULL);
        }
        if (!old || replacement) {
            updatePin(source, destination);
            if ([NSWorkspace.sharedWorkspace launchApplicationAtURL:destination options:NSWorkspaceLaunchAsync
                    configuration:@{} error:&error]) return 0;
        }

        if (replacement) LSSharedFileListItemRemove(list, replacement);
        if (![files moveItemAtURL:destination toURL:source error:&error]) return 1;
        if (properties) {
            LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast,
                NULL, NULL, (__bridge CFURLRef)source, (__bridge CFDictionaryRef)properties, NULL);
        }
        if (!old || replacement) updatePin(destination, source);
        return reopenOriginal(source, error);
    }
}
