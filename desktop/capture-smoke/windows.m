#import <unistd.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

int main(int argc, char **argv) {
  @autoreleasepool {
    NSApplication *app = NSApplication.sharedApplication;
    if (argc > 1 && !strcmp(argv[1],"press")) {
      if (!CGPreflightPostEventAccess()) { puts("blocked"); return 0; }
      for(int i=0;i<2;i++) {
        CGEventRef key = CGEventCreateKeyboardEvent(NULL,kVK_ANSI_S,i==0);
        CGEventSetFlags(key,kCGEventFlagMaskAlternate | kCGEventFlagMaskShift);
        CGEventPost(kCGHIDEventTap,key);
        CFRelease(key);
      }
      puts("posted");
      return 0;
    }
    if (argc > 1) {
      EventHotKeyRef key = NULL;
      EventHotKeyID id = { 'test', 1 };
      OSStatus status = RegisterEventHotKey(kVK_ANSI_S, optionKey | shiftKey, id,
                                          GetApplicationEventTarget(), kEventHotKeyExclusive, &key);
      if (key) UnregisterEventHotKey(key);
      puts(status == noErr ? "free" : "taken");
      return 0;
    }
    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    [app finishLaunching];
    NSMutableArray *windows = [NSMutableArray array];
    for (int i = 0; i < 2; i++) {
      NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(70+i*90,100+i*30,520,350)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
      win.title = @"Daily sales";
      win.backgroundColor = i ? NSColor.greenColor : NSColor.redColor;
      NSTextField *label = [NSTextField labelWithString:@"94"];
      label.frame = NSMakeRect(90,90,120,60);
      label.font = [NSFont systemFontOfSize:38];
      [win.contentView addSubview:label];
      [windows addObject:win];
      [win orderFront:nil];
    }
    NSWindow *front = windows.lastObject;
    [app activateIgnoringOtherApps:YES];
    [front makeKeyAndOrderFront:nil];
    printf("%ld\n", (long)front.windowNumber);
    fflush(stdout);
    [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
      if (getppid() == 1) [app terminate:nil];
    }];
    [NSFileHandle fileHandleWithStandardInput].readabilityHandler = ^(NSFileHandle *handle) {
      if (!handle.availableData.length) dispatch_async(dispatch_get_main_queue(), ^{ [app terminate:nil]; });
    };
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
      if(event.keyCode==kVK_ANSI_S && (event.modifierFlags & NSEventModifierFlagOption) &&
          (event.modifierFlags & NSEventModifierFlagShift)) { puts("received"); fflush(stdout); return nil; }
      return event;
    }];
    [app run];
    (void)windows;
  }
}
