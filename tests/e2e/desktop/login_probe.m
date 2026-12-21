#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
int main(int argc, char **argv) {
  @autoreleasepool {
    LSSharedFileListRef list = LSSharedFileListCreate(NULL, kLSSharedFileListSessionLoginItems, NULL);
    NSArray *items = CFBridgingRelease(LSSharedFileListCopySnapshot(list, NULL));
    NSLog(@"login items: %@", items);
    for (id item in items) {
      LSSharedFileListItemRef ref = (__bridge LSSharedFileListItemRef)item;
      NSURL *url = CFBridgingRelease(LSSharedFileListItemCopyResolvedURL(ref,kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes, NULL));
      NSLog(@"login target %@ name %@ hidden %@", url, LSSharedFileListItemCopyDisplayName(ref),LSSharedFileListItemCopyProperty(ref,kLSSharedFileListLoginItemHidden));
      if ([url.path isEqualToString:@"/Applications/Panels.app"] && argc > 1) {
         NSURL *newURL = [NSURL fileURLWithPath:@"/Applications/Regular Staff.app"];
         LSSharedFileListItemRef added = LSSharedFileListInsertItemURL(list, ref, NULL, NULL, (__bridge CFURLRef)newURL, NULL, NULL);
         NSLog(@"replaced %@ %d",added, added ? LSSharedFileListItemRemove(list,ref) : -1);
      }
    }
  }
}
