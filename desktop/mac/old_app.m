// The last package under the old app ID. An installed app accepts an update only with its own ID.
// This program is that update. It holds the complete app with the new ID and puts it in its place.
#import "installed_place.h"
#import <AVFoundation/AVFoundation.h>
#import <Security/Security.h>
#import <UserNotifications/UserNotifications.h>
#include <copyfile.h>
#include <sys/stdio.h>

static NSURL *outer, *nested, *hidden;

// macOS gives permissions to an app ID. Only a program with the old ID can read what the person allowed.
static NSDictionary *permissions(void) {
    NSMutableDictionary *found = [NSMutableDictionary dictionary];
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    __block NSString *notifications = nil;
    [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *now) {
        if (now.authorizationStatus == UNAuthorizationStatusAuthorized) {
            BOOL asMacOSGaveIt = now.alertStyle == UNAlertStyleBanner && now.soundSetting == UNNotificationSettingEnabled &&
                now.badgeSetting == UNNotificationSettingEnabled && now.lockScreenSetting == UNNotificationSettingEnabled &&
                now.notificationCenterSetting == UNNotificationSettingEnabled;
            notifications = asMacOSGaveIt ? @"on" : @"changed";
        }
        dispatch_semaphore_signal(answered);
    }];
    if (dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) == 0 && notifications)
        found[@"notifications"] = notifications;
    if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] == AVAuthorizationStatusAuthorized)
        found[@"microphone"] = @YES;
    if (CGPreflightScreenCaptureAccess()) found[@"screen"] = @YES;
    return found;
}

// One time only: a start from inside this package must not ask the person again.
static void copyPreferences(NSString *from, NSString *to) {
    CFStringRef key = CFSTR("PermissionsBeforeMove"), domain = (__bridge CFStringRef)to;
    id earlier = CFBridgingRelease(CFPreferencesCopyAppValue(key, domain));
    if (earlier) return;
    NSMutableDictionary *values = [CFBridgingRelease(CFPreferencesCopyMultiple(NULL, (__bridge CFStringRef)from,
        kCFPreferencesCurrentUser, kCFPreferencesAnyHost)) mutableCopy] ?: [NSMutableDictionary dictionary];
    values[(__bridge NSString *)key] = permissions();
    CFPreferencesSetMultiple((__bridge CFDictionaryRef)values, NULL, domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost);
    CFPreferencesSynchronize(domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost);
}

// An app stands at the installed path at every moment, also if the power fails.
static BOOL swapApps(void) {
    [NSFileManager.defaultManager removeItemAtURL:hidden error:NULL];
    if (copyfile(nested.fileSystemRepresentation, hidden.fileSystemRepresentation, NULL,
                 COPYFILE_ALL | COPYFILE_RECURSIVE | COPYFILE_CLONE) == 0 &&
        renamex_np(hidden.fileSystemRepresentation, outer.fileSystemRepresentation, RENAME_SWAP) == 0) return YES;
    NSLog(@"Could not put the new app in its place: %s", strerror(errno));
    [NSFileManager.defaultManager removeItemAtURL:hidden error:NULL];
    return NO;
}

// The updater of macOS asks the same question before it writes to a folder of another account.
static BOOL runAsAdministrator(AuthorizationRef authorization, NSString *step, NSString *program) {
    char *arguments[] = {(char *)step.UTF8String, NULL};
    FILE *output = NULL;
    if (AuthorizationExecuteWithPrivileges(authorization, program.fileSystemRepresentation,
            kAuthorizationFlagDefaults, arguments, &output) != errAuthorizationSuccess) return NO;
    // The end of its output is the end of the program.
    char result[8] = "";
    BOOL good = fgets(result, sizeof result, output) && strncmp(result, "good", 4) == 0;
    fclose(output);
    return good;
}

// macOS asks for the password one time. After that, only the Update button brings the question back.
static BOOL mayAsk(BOOL pressed) {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    BOOL asked = [defaults boolForKey:@"AskedForPassword"];
    [defaults setBool:YES forKey:@"AskedForPassword"];
    [defaults synchronize];
    return pressed || !asked;
}

static BOOL openApp(NSURL *app) {
    dispatch_semaphore_t opened = dispatch_semaphore_create(0);
    __block BOOL good = NO;
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    configuration.createsNewApplicationInstance = YES;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:app configuration:configuration
        completionHandler:^(NSRunningApplication *running, NSError *error) {
            if (error) NSLog(@"Could not open %@: %@", app.path, error);
            good = running != nil;
            dispatch_semaphore_signal(opened);
        }];
    dispatch_semaphore_wait(opened, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC));
    return good;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        NSBundle *bundle = NSBundle.mainBundle;
        NSString *app = [bundle.infoDictionary[@"CFBundleName"] stringByAppendingPathExtension:@"app"];
        outer = bundle.bundleURL;
        nested = [outer URLByAppendingPathComponent:[@"Contents/Helpers" stringByAppendingPathComponent:app]];
        hidden = [outer.URLByDeletingLastPathComponent URLByAppendingPathComponent:
            [NSString stringWithFormat:@".%@.moving.app", bundle.infoDictionary[@"CFBundleName"]]];
        if (argc > 1 && strcmp(argv[1], "--swap") == 0) {
            if (swapApps()) puts("good");
            return 0;
        }
        if (argc > 1 && strcmp(argv[1], "--remove-old") == 0) {
            // After the swap, this program runs from the hidden bundle.
            if ([outer.lastPathComponent isEqual:hidden.lastPathComponent] &&
                [NSFileManager.defaultManager removeItemAtURL:outer error:NULL]) puts("good");
            return 0;
        }

        NSString *identifier = [NSBundle bundleWithURL:nested].bundleIdentifier;
        NSString *program = bundle.executablePath.lastPathComponent;
        copyPreferences(bundle.bundleIdentifier, identifier);
        LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListSessionLoginItems, NULL);
        LSSharedFileListItemRef old = list ? loginItem(list, outer) : NULL;

        AuthorizationRef authorization = NULL;
        BOOL swapped = NO;
        if (access(outer.URLByDeletingLastPathComponent.fileSystemRepresentation, W_OK) == 0) swapped = swapApps();
        else if (mayAsk(argc > 1 && strcmp(argv[1], "--ask-again") == 0) &&
                 AuthorizationCreate(NULL, kAuthorizationEmptyEnvironment, kAuthorizationFlagDefaults, &authorization) == errAuthorizationSuccess)
            swapped = runAsAdministrator(authorization, @"--swap", bundle.executablePath);
        // The app inside works too. Its Update button starts this program with --ask-again.
        if (!swapped) return openApp(nested) ? 0 : 1;

        if (old) {
            NSDictionary *properties = removeLoginItem(list, old);
            if (properties) addLoginItem(list, outer, properties);
        }
        updatePin(outer, outer, identifier);
        BOOL opened = openApp(outer);
        if (authorization) runAsAdministrator(authorization, @"--remove-old",
            [[hidden.path stringByAppendingPathComponent:@"Contents/MacOS"] stringByAppendingPathComponent:program]);
        else [NSFileManager.defaultManager removeItemAtURL:hidden error:NULL];
        return opened ? 0 : 1;
    }
}
