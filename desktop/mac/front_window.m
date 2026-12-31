// Identify the front application's first ordinary window in front-to-back order.
// No titles or pixels leave this helper.
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

int main(void) {
  @autoreleasepool {
    pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    if (pid <= 0) return 1;
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *window in windows) {
      if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid ||
          [window[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
      CGRect bounds;
      if (!CGRectMakeWithDictionaryRepresentation(
          (__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds], &bounds)
          || CGRectIsEmpty(bounds)) return 1;
      printf("{\"id\":%u,\"x\":%.0f,\"y\":%.0f,\"width\":%.0f,\"height\":%.0f}\n",
        [window[(__bridge NSString *)kCGWindowNumber] unsignedIntValue],
        bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height);
      return 0;
    }
  }
  return 1;
}
