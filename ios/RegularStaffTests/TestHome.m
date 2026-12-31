#import <Foundation/Foundation.h>

// The scheme hides any saved home while the test host launches. Once the unit
// bundle loads, tests must be able to save a different fictional home.
__attribute__((constructor))
static void prepareTestHome(void) {
    @autoreleasepool {
        NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
        NSString *key = @"regularstaff.baseURL";
        [defaults setObject:@"http://127.0.0.1:1" forKey:key];
        NSMutableDictionary *arguments = [[defaults volatileDomainForName:NSArgumentDomain] mutableCopy];
        [arguments removeObjectForKey:key];
        [defaults setVolatileDomain:arguments forName:NSArgumentDomain];
    }
}
