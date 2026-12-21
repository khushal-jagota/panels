// Private proof helper. Prints each session Login Item and the path that it resolves to.
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
int main(void) {
  @autoreleasepool {
    LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListSessionLoginItems, NULL);
    NSArray *items = CFBridgingRelease(LSSharedFileListCopySnapshot(list, NULL));
    NSMutableArray *rows = [NSMutableArray array];
    for (id item in items) {
      LSSharedFileListItemRef ref = (__bridge LSSharedFileListItemRef)item;
      NSURL *url = CFBridgingRelease(LSSharedFileListItemCopyResolvedURL(ref,
        kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes, NULL));
      NSString *name = CFBridgingRelease(LSSharedFileListItemCopyDisplayName(ref));
      [rows addObject:@{ @"name": name ?: @"", @"resolved": url.path ?: @"" }];
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:rows options:0 error:NULL];
    printf("%s\n", [[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] UTF8String]);
  }
  return 0;
}
