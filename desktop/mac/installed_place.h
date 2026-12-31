#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>

// Manually added Login Items use file bookmarks, not SMAppService registrations, so resolve the
// bookmark before the app at that path changes.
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

static LSSharedFileListItemRef addLoginItem(LSSharedFileListRef list, NSURL *url, NSDictionary *properties) {
    return LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast, NULL, NULL,
        (__bridge CFURLRef)url, (__bridge CFDictionaryRef)properties, NULL);
}

// macOS coalesces two entries for the same app, so remove the old entry before you add the new one.
// The properties of the old entry, or nil if it could not be removed.
static NSDictionary *removeLoginItem(LSSharedFileListRef list, LSSharedFileListItemRef old) {
    id hidden = CFBridgingRelease(LSSharedFileListItemCopyProperty(old, kLSSharedFileListLoginItemHidden));
    if (LSSharedFileListItemRemove(list, old) != noErr) return nil;
    return @{(__bridge NSString *)kLSSharedFileListLoginItemHidden: hidden ?: @NO};
}

// The Dock keeps the old label and app ID independently of Launch Services, so change this pin in place.
static void updatePin(NSURL *source, NSURL *destination, NSString *identifier) {
    CFStringRef domain = CFSTR("com.apple.dock");
    NSArray *tiles = CFBridgingRelease(CFPreferencesCopyValue(CFSTR("persistent-apps"), domain,
        kCFPreferencesCurrentUser, kCFPreferencesAnyHost));
    for (NSUInteger i = 0; i < tiles.count; i++) {
        NSMutableDictionary *tile = [tiles[i] mutableCopy];
        NSMutableDictionary *data = [tile[@"tile-data"] mutableCopy];
        NSString *location = data[@"file-data"][@"_CFURLString"];
        if (!location || ![[NSURL URLWithString:location].path isEqual:source.path]) continue;
        data[@"file-data"] = @{@"_CFURLString":destination.absoluteString, @"_CFURLStringType":@15};
        data[@"file-label"] = destination.lastPathComponent.stringByDeletingPathExtension;
        data[@"bundle-identifier"] = identifier;
        [data removeObjectForKey:@"book"];
        tile[@"tile-data"] = data;
        NSMutableArray *pins = [tiles mutableCopy];
        pins[i] = tile;
        CFPreferencesSetValue(CFSTR("persistent-apps"), (__bridge CFArrayRef)pins, domain,
                              kCFPreferencesCurrentUser, kCFPreferencesAnyHost);
        // The live Dock writes its cached pin back unless it reloads the new list.
        if (CFPreferencesSynchronize(domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost))
            [[NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.dock"].firstObject terminate];
        return;
    }
}
