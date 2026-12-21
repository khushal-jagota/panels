// A manually added Open at Login item is a bookmark, not an SMAppService
// registration. Resolve it while its old URL still exists.
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>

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

static void updatePin(NSURL *source, NSURL *destination) {
    NSUserDefaults *dock = [[NSUserDefaults alloc] initWithSuiteName:@"com.apple.dock"];
    NSMutableArray *pins = [[dock arrayForKey:@"persistent-apps"] mutableCopy];
    for (NSUInteger i = 0; i < pins.count; i++) {
        NSMutableDictionary *tile = [pins[i] mutableCopy];
        NSMutableDictionary *data = [tile[@"tile-data"] mutableCopy];
        if (![data[@"bundle-identifier"] isEqual:@"com.khushaljagota.panels.desktop"]) continue;
        NSString *location = data[@"file-data"][@"_CFURLString"];
        if (!location || ![[NSURL URLWithString:location].path isEqual:source.path]) continue;
        data[@"file-data"] = @{@"_CFURLString":destination.absoluteString, @"_CFURLStringType":@15};
        data[@"file-label"] = @"Personnel";
        [data removeObjectForKey:@"book"];
        tile[@"tile-data"] = data;
        pins[i] = tile;
        CFPreferencesSetValue(CFSTR("persistent-apps"), (__bridge CFArrayRef)pins, CFSTR("com.apple.dock"),
                              kCFPreferencesCurrentUser, kCFPreferencesAnyHost);
        if (CFPreferencesSynchronize(CFSTR("com.apple.dock"), kCFPreferencesCurrentUser, kCFPreferencesAnyHost)) {
            for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
                if ([app.bundleIdentifier isEqualToString:@"com.apple.dock"]) {
                    NSLog(@"Refreshed pinned item %d", [app terminate]);
                    break;
                }
            }
        }
        break;
    }
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSURL *source = [NSURL fileURLWithPath:@(argv[1]) isDirectory:YES];
        if (![source.lastPathComponent isEqualToString:@"Panels.app"]) return 1;
        NSURL *destination = [source.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"Personnel.app" isDirectory:YES];
        LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListSessionLoginItems, NULL);
        LSSharedFileListItemRef old = list ? loginItem(list, source) : NULL;
        NSError *error = nil;
        if (![NSFileManager.defaultManager moveItemAtURL:source toURL:destination error:&error]) {
            NSLog(@"Could not rename the app: %@", error);
            return 1;
        }
        if (old) {
            id hidden = CFBridgingRelease(LSSharedFileListItemCopyProperty(old, kLSSharedFileListLoginItemHidden));
            NSDictionary *properties = @{(__bridge NSString *)kLSSharedFileListLoginItemHidden: hidden ?: @NO};
            NSLog(@"remove status %d",LSSharedFileListItemRemove(list, old));
            LSSharedFileListItemRef replacement = LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast,
                NULL, NULL, (__bridge CFURLRef)destination, (__bridge CFDictionaryRef)properties, NULL);
            if (!replacement) {
                if (replacement) LSSharedFileListItemRemove(list, replacement);
                [NSFileManager.defaultManager moveItemAtURL:destination toURL:source error:&error];
                NSLog(@"Could not transfer the login item: %@", error);
                return 1;
            }
        }
        updatePin(source,destination);
        return 0;
    }
}
