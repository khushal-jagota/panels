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
            LSSharedFileListItemRef replacement = LSSharedFileListInsertItemURL(list, old,
                NULL, NULL, (__bridge CFURLRef)destination, (__bridge CFDictionaryRef)properties, NULL);
            if (!replacement || LSSharedFileListItemRemove(list, old) != noErr) {
                if (replacement) LSSharedFileListItemRemove(list, replacement);
                [NSFileManager.defaultManager moveItemAtURL:destination toURL:source error:&error];
                NSLog(@"Could not transfer the login item: %@", error);
                return 1;
            }
        }
        return 0;
    }
}
