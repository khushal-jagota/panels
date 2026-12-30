#import <unistd.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc > 1) {
      if (!CGPreflightPostEventAccess()) { puts("blocked"); return 0; }
      CGEventTapLocation tap = !strcmp(argv[1],"session") ? kCGSessionEventTap : kCGHIDEventTap;
      CGKeyCode codes[] = { kVK_Option, kVK_Shift, kVK_ANSI_S, kVK_ANSI_S, kVK_Shift, kVK_Option };
      for(int i=0;i<6;i++) {
        CGEventRef key = CGEventCreateKeyboardEvent(NULL,codes[i],i<3);
        CGEventSetFlags(key,(i<5 ? kCGEventFlagMaskAlternate : 0) | (i>0 && i<4 ? kCGEventFlagMaskShift : 0));
        CGEventPost(tap,key);
        CFRelease(key);
        usleep(65000);
      }
      puts("posted");
      return 0;
    }
    NSApplication *app = NSApplication.sharedApplication;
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
      fprintf(stderr,"SMOKE AppKit received key. Option %d Shift %d S %d\n",
         !!(event.modifierFlags & NSEventModifierFlagOption),!!(event.modifierFlags & NSEventModifierFlagShift),
         event.keyCode==kVK_ANSI_S);
      if(event.keyCode==kVK_ANSI_S && (event.modifierFlags & NSEventModifierFlagOption) &&
          (event.modifierFlags & NSEventModifierFlagShift)) { puts("received"); fflush(stdout); return nil; }
      return event;
    }];
    [app run];
    (void)windows;
  }
}
