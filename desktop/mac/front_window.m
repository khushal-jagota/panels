// What the app must know about other apps' windows. No titles or pixels leave this helper.
//
//   front-window                 the first ordinary window of the front app
//   front-window permission      the Screen Recording permission, and the windows that macOS shows for it.
//                                A running app can keep an old answer, a new process reads the true one.
//   front-window follow PID ID   streams changes to one known window until the guide closes
//   front-window keys LETTER MODIFIERS   says if another app or macOS itself takes these keys away
//   front-window raise PID ID    brings that window to the front, and fails if it is closed
#include <poll.h>
#import <Carbon/Carbon.h>
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

static NSArray<NSDictionary *> *windowsOnScreen(void) {
  return CFBridgingRelease(CGWindowListCopyWindowInfo(
    kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID)) ?: @[];
}
static pid_t owner(NSDictionary *window) { return [window[(__bridge NSString *)kCGWindowOwnerPID] intValue]; }
static CGWindowID number(NSDictionary *window) { return [window[(__bridge NSString *)kCGWindowNumber] unsignedIntValue]; }
static BOOL ordinary(NSDictionary *window) { return [window[(__bridge NSString *)kCGWindowLayer] intValue] == 0; }

static NSMutableDictionary *described(NSDictionary *window) {
  CGRect bounds;
  if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds], &bounds)
      || CGRectIsEmpty(bounds)) return nil;
  return [@{ @"id": @(number(window)), @"pid": @(owner(window)), @"x": @(lround(bounds.origin.x)), @"y": @(lround(bounds.origin.y)),
    @"width": @(lround(bounds.size.width)), @"height": @(lround(bounds.size.height)) } mutableCopy];
}
static int print(id value) {
  if (!value) return 1;
  NSData *json = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  return 0;
}
static pid_t frontApp(void) { return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier; }

static int front(void) {
  pid_t pid = frontApp();
  if (pid <= 0) return 1;
  for (NSDictionary *window in windowsOnScreen()) if (owner(window) == pid && ordinary(window)) return print(described(window));
  return 1;
}

static int permission(void) {
  NSRunningApplication *settingsApp = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.systempreferences"].firstObject;
  pid_t settings = settingsApp.processIdentifier;
  NSMutableDictionary *found = [@{ @"allowed": @(CGPreflightScreenCaptureAccess()), @"settingsInFront": @(settings > 0 && frontApp() == settings),
    // It can need seconds from its start to its window.
    @"settingsOpening": @(settingsApp.launchDate && settingsApp.launchDate.timeIntervalSinceNow > -15) } mutableCopy];
  // The page of System Settings is its largest window. A question on it is a smaller one.
  NSDictionary *page = nil, *dialog = nil;
  for (NSDictionary *window in windowsOnScreen()) {
    NSString *name = window[(__bridge NSString *)kCGWindowOwnerName];
    // The first question, and the later one that macOS puts in front of a picture.
    if ([name isEqualToString:@"universalAccessAuthWarn"]) found[@"question"] = found[@"question"] ?: described(window);
    if ([name isEqualToString:@"UserNotificationCenter"]) found[@"allowQuestion"] = found[@"allowQuestion"] ?: described(window);
    if (settings <= 0 || owner(window) != settings || !ordinary(window)) continue;
    NSDictionary *next = described(window);
    if (!next) continue;
    if (!page) page = next;
    else if ([next[@"width"] intValue] > [page[@"width"] intValue]) { dialog = page; page = next; }
    else if (!dialog) dialog = next;
  }
  if (page) found[@"settings"] = page;
  if (dialog) found[@"dialog"] = dialog;
  return print(found);
}

// The parent closes stdin when the guide changes windows or goes away.
static int follow(pid_t pid, CGWindowID wanted) {
  struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
  NSDictionary *last = nil;
  do {
    @autoreleasepool {
      NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wanted));
      NSDictionary *window = windows.firstObject;
      if (!window || number(window) != wanted || owner(window) != pid) return 0;
      NSDictionary *next = described(window);
      if (!next) return 0;
      if (![last isEqual:next]) {
        print(next);
        putchar('\n');
        fflush(stdout);
        last = next;
      }
    }
  } while (poll(&input, 1, 16) == 0);
  return 0;
}

static int bringForward(pid_t pid, CGWindowID wanted) {
  NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if (!app) return 1;
  [app activateWithOptions:0];
  for (int tries = 0; tries < 20; tries++) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.1]];
    if (frontApp() != pid) {
      // macOS can refuse the request of a process that is not in front itself.
      if (tries == 4 && app.bundleURL) [NSWorkspace.sharedWorkspace openApplicationAtURL:app.bundleURL
        configuration:NSWorkspaceOpenConfiguration.configuration completionHandler:nil];
      continue;
    }
    for (NSDictionary *window in windowsOnScreen()) if (number(window) == wanted && owner(window) == pid) return print(described(window));
  }
  return 1;
}

// RegisterEventHotKey also succeeds when another app holds the keys alone and gets every press. Only an exclusive try fails then.
static int keysFree(char letter, UInt32 modifiers) {
  static const char codes[] = "ASDFHGZXCV#BQWERYT123465=97-80]OU[IP\rLJ'K;\\,/NM";
  const char *place = strchr(codes, letter);
  if (!letter || !place) return 2;
  UInt32 code = (UInt32)(place - codes);
  [NSApplication sharedApplication];
  EventHotKeyRef key = NULL;
  EventHotKeyID name = { 'free', 1 };
  BOOL free = RegisterEventHotKey(code, modifiers, name, GetApplicationEventTarget(), kEventHotKeyExclusive, &key) == noErr;
  CFArrayRef system = NULL;
  if (CopySymbolicHotKeys(&system) == noErr) for (NSDictionary *one in CFBridgingRelease(system)) {
    if ([one[(__bridge NSString *)kHISymbolicHotKeyEnabled] boolValue] && [one[(__bridge NSString *)kHISymbolicHotKeyCode] unsignedIntValue] == code
        && [one[(__bridge NSString *)kHISymbolicHotKeyModifiers] unsignedIntValue] == modifiers) free = NO;
  }
  return print(@{ @"free": @(free) });
}

int main(int count, char **words) {
  @autoreleasepool {
    if (count == 1) return front();
    if (count == 2 && !strcmp(words[1], "permission")) return permission();
    if (count == 4 && !strcmp(words[1], "keys")) return keysFree(words[2][0], (UInt32)atoi(words[3]));
    if (count == 4 && !strcmp(words[1], "follow")) return follow(atoi(words[2]), (CGWindowID)strtoul(words[3], NULL, 10));
    if (count == 4 && !strcmp(words[1], "raise")) return bringForward(atoi(words[2]), (CGWindowID)strtoul(words[3], NULL, 10));
    return 2;
  }
}
