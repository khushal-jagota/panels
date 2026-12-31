#import "installed_place.h"

// Do not attempt the same move again on the recovery launch.
static int reopenOriginal(NSURL *source, NSError *error) {
    NSLog(@"Could not rename the app or transfer the login item: %@", error);
    NSDictionary *options = @{NSWorkspaceLaunchConfigurationArguments: @[@"--keep-install-name"]};
    return [NSWorkspace.sharedWorkspace launchApplicationAtURL:source options:NSWorkspaceLaunchAsync
        configuration:options error:NULL] ? 0 : 1;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        NSURL *source = [NSURL fileURLWithPath:@(argv[0])].URLByDeletingLastPathComponent
            .URLByDeletingLastPathComponent.URLByDeletingLastPathComponent;
        NSBundle *bundle = [NSBundle bundleWithURL:source];
        if (!bundle.bundleIdentifier) return 1;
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

        // Restore the old entry if the new bookmark or launch fails.
        NSDictionary *properties = old ? removeLoginItem(list, old) : nil;
        LSSharedFileListItemRef replacement = properties ? addLoginItem(list, destination, properties) : NULL;
        if (!old || replacement) {
            updatePin(source, destination, bundle.bundleIdentifier);
            if ([NSWorkspace.sharedWorkspace launchApplicationAtURL:destination options:NSWorkspaceLaunchAsync
                    configuration:@{} error:&error]) return 0;
        }

        if (replacement) LSSharedFileListItemRemove(list, replacement);
        if (![files moveItemAtURL:destination toURL:source error:&error]) return 1;
        if (properties) addLoginItem(list, source, properties);
        if (!old || replacement) updatePin(destination, source, bundle.bundleIdentifier);
        return reopenOriginal(source, error);
    }
}
