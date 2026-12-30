#import <AppKit/AppKit.h>
#import <Contacts/Contacts.h>
#import <JavaScriptCore/JavaScriptCore.h>
#import "outbox.h"
#import <sys/socket.h>
#import <sys/un.h>
#import <unistd.h>
#import <fcntl.h>
#import <errno.h>
#import <CoreServices/CoreServices.h>

static NSString *resource(NSString *name) {
    return [NSString stringWithContentsOfFile:[NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:name]
                                    encoding:NSUTF8StringEncoding error:nil];
}

// A typed stream contains the UTF-8 bytes after NSString and the length. Never
// instantiate objects from a message archive.
static NSString *bodyText(NSData *data) {
    NSData *tag = [@"NSString" dataUsingEncoding:NSASCIIStringEncoding];
    NSRange found = [data rangeOfData:tag options:0 range:NSMakeRange(0, data.length)];
    if (found.location == NSNotFound) return @"";
    const unsigned char *p = data.bytes;
    NSUInteger i = NSMaxRange(found);
    while (i < data.length && p[i] != '+') i++;
    if (++i >= data.length) return @"";
    NSUInteger n = p[i++];
    if (n == 0x81 || n == 0x82) {
        NSUInteger width = n == 0x81 ? 2 : 4;
        if (width > data.length - i) return @"";
        n = 0;
        for (NSUInteger j=0; j<width; ++j) n |= (NSUInteger)p[i++] << (j*8);
    }
    if (n > data.length - i) return @"";
    return [[NSString alloc] initWithBytes:p+i length:n encoding:NSUTF8StringEncoding] ?: @"";
}

static NSArray *rows(sqlite3 *db, NSString *sql, NSArray *args) {
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql.UTF8String, -1, &stmt, NULL) != SQLITE_OK) return nil;
    for (int i=0; i<args.count; ++i) {
        id v = args[i];
        if ([v isKindOfClass:NSString.class]) sqlite3_bind_text(stmt,i+1,[v UTF8String],-1,SQLITE_TRANSIENT);
        else sqlite3_bind_int64(stmt,i+1,[v longLongValue]);
    }
    NSMutableArray *out = [NSMutableArray array];
    int status;
    while ((status = sqlite3_step(stmt)) == SQLITE_ROW) {
        @autoreleasepool {
            NSMutableDictionary *row = [NSMutableDictionary dictionary];
            for (int i=0; i<sqlite3_column_count(stmt); ++i) {
                NSString *key = @(sqlite3_column_name(stmt,i));
                switch (sqlite3_column_type(stmt,i)) {
                    case SQLITE_TEXT: row[key]=@((const char *)sqlite3_column_text(stmt,i)); break;
                    case SQLITE_INTEGER: row[key]=@(sqlite3_column_int64(stmt,i)); break;
                    case SQLITE_BLOB: row[key]=bodyText([NSData dataWithBytes:sqlite3_column_blob(stmt,i) length:sqlite3_column_bytes(stmt,i)]); break;
                }
            }
            [out addObject:row];
        }
    }
    sqlite3_finalize(stmt);
    return status == SQLITE_DONE ? out : nil;
}

static NSArray *people(CNContactStore *store) {
    NSMutableArray *names = [NSMutableArray array];
    CNContactFetchRequest *request = [[CNContactFetchRequest alloc] initWithKeysToFetch:@[
        CNContactPhoneNumbersKey, CNContactEmailAddressesKey, CNContactOrganizationNameKey,
        [CNContactFormatter descriptorForRequiredKeysForStyle:CNContactFormatterStyleFullName]]];
    [store enumerateContactsWithFetchRequest:request error:nil usingBlock:^(CNContact *contact, BOOL *stop) {
        NSString *name = [CNContactFormatter stringFromContact:contact style:CNContactFormatterStyleFullName] ?: contact.organizationName;
        if (!name.length) return;
        for (CNLabeledValue<CNPhoneNumber *> *v in contact.phoneNumbers) [names addObject:@[v.value.stringValue,name]];
        for (CNLabeledValue<NSString *> *v in contact.emailAddresses) [names addObject:@[v.value,name]];
    }];
    return names;
}

static NSDictionary *deliver(NSDictionary *request, NSData *bytes) {
    NSString *file = request[@"filename"], *path = @"";
    if (file) {
        NSString *identifier = NSUUID.UUID.UUIDString;
        NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
        NSString *home = NSHomeDirectory();
        if (![file isEqual:file.lastPathComponent] || [file lengthOfBytesUsingEncoding:NSUTF8StringEncoding] != strlen(file.UTF8String) ||
            !stageFile(home.fileSystemRepresentation,bundle.UTF8String,identifier.UTF8String,
                       file.fileSystemRepresentation,bytes.bytes,bytes.length))
            return @{@"error":@"The Mac could not prepare the file."};
        path = [NSString pathWithComponents:@[home,@"Library",@"Messages",@"Attachments",bundle,identifier,file]];
    }
    NSAppleScript *script = [[NSAppleScript alloc] initWithSource:resource(@"send.applescript")];
    if (![script compileAndReturnError:nil]) return @{@"error":@"The Mac could not start the Messages sender."};
    NSAppleEventDescriptor *args = [NSAppleEventDescriptor listDescriptor];
    NSArray *values = @[request[@"account"], request[@"chat"], request[@"to"], request[@"route"], request[@"text"], path];
    for (NSString *v in values) [args insertDescriptor:[NSAppleEventDescriptor descriptorWithString:v] atIndex:0];
    NSDate *deadline = [NSDate dateWithTimeIntervalSince1970:[request[@"expires"] doubleValue]/1000];
    [args insertDescriptor:[NSAppleEventDescriptor descriptorWithDate:deadline] atIndex:0];
    NSAppleEventDescriptor *call = [NSAppleEventDescriptor appleEventWithEventClass:'ascr' eventID:'psbr'
        targetDescriptor:nil returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    [call setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:@"deliver"] forKeyword:'snam'];
    [call setParamDescriptor:args forKeyword:keyDirectObject];
    if (deadline.timeIntervalSinceNow <= 0) return @{@"error":@"The request expired on the Mac."};
    NSString *result = [script executeAppleEvent:call error:nil].stringValue;
    if ([result isEqual:@"changed"] || [result isEqual:@"expired"])
        return @{@"error":@"The chat changed or the request expired. Check the chat."};
    return @{@"outcome":[result isEqual:@"sent"] ? @"sent" : @"unknown"};
}

// Opening the parent directory does not prove access to the database.
// Close the descriptor without reading. A missing file proves nothing.
static NSDictionary *preflight(NSString *database) {
    int fd = open(database.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    int status = errno;
    if (fd >= 0) close(fd);
    NSString *disk = fd >= 0 ? @"allowed" : (status == EPERM ? @"not allowed yet" : @"unknown");
    NSAppleEventDescriptor *target = [NSAppleEventDescriptor descriptorWithBundleIdentifier:@"com.apple.MobileSMS"];
    OSStatus automation = AEDeterminePermissionToAutomateTarget(target.aeDesc,typeWildCard,typeWildCard,false);
    return @{@"result":@{
        @"name": [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleName"],
        @"disk":disk,
        @"contacts":[CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts] == CNAuthorizationStatusAuthorized ? @"allowed" : @"not allowed yet",
        @"automation":automation == noErr ? @"allowed" : (automation == procNotFound ? @"not running" :
            (automation == errAEEventWouldRequireUserConsent || automation == errAEEventNotPermitted ? @"not allowed yet" : @"unknown"))
    }};
}

static NSDictionary *handle(NSDictionary *request, NSData *bytes, NSData **output) {
    NSString *action = request[@"action"];
    NSString *base = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Messages"];
    NSString *database = [base stringByAppendingPathComponent:@"chat.db"];
    if ([action isEqual:@"preflight"]) return preflight(database);
    BOOL setup = [@[@"disk",@"contacts",@"automation",@"status"] containsObject:action];
    sqlite3 *db = NULL;
    @try {
        BOOL readable = sqlite3_open_v2(database.fileSystemRepresentation,&db,SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW,NULL) == SQLITE_OK &&
            rows(db,@"SELECT ROWID FROM chat LIMIT 1",@[]) != nil;
        if ([action isEqual:@"cleanup"]) {
            cleanOutbox(NSHomeDirectory().fileSystemRepresentation,NSBundle.mainBundle.bundleIdentifier.UTF8String,
                        readable ? db : NULL,time(NULL));
            return @{@"result":@{}};
        }
        if (!readable) {
            if ([action isEqual:@"disk"]) {
                [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[NSBundle.mainBundle.bundleURL]];
                [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"]];
            }
            return setup ? @{@"step":@"disk"} : @{@"error":@"Check Full Disk Access on the Mac."};
        }
        CNContactStore *store = [CNContactStore new];
        if ([action isEqual:@"contacts"] && [CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts] == CNAuthorizationStatusNotDetermined) {
            __block BOOL done = NO;
            [store requestAccessForEntityType:CNEntityTypeContacts completionHandler:^(BOOL granted,NSError *error) {
                dispatch_async(dispatch_get_main_queue(),^{done=YES;});
            }];
            NSDate *end = [NSDate dateWithTimeIntervalSinceNow:45];
            while (!done && end.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        }
        if ([CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts] != CNAuthorizationStatusAuthorized)
            return setup ? @{@"step":@"contacts"} : @{@"error":@"Check Contacts access on the Mac."};
        if (![NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.MobileSMS"].count &&
            ![NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.iChat"].count)
            return @{@"error":@"Open Messages on the Mac and sign in first."};
        NSAppleEventDescriptor *target = [NSAppleEventDescriptor descriptorWithBundleIdentifier:[NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.MobileSMS"].count ? @"com.apple.MobileSMS" : @"com.apple.iChat"];
        OSStatus permission = AEDeterminePermissionToAutomateTarget(target.aeDesc,typeWildCard,typeWildCard,[action isEqual:@"automation"]);
        if (permission != noErr) return setup ? @{@"step":@"automation"} : @{@"error":@"Allow Automation for Messages on the Mac."};
        NSAppleScript *identity = [[NSAppleScript alloc] initWithSource:@"tell application \"Messages\" to get id of first account whose service type is iMessage and enabled is true"];
        NSString *account = [identity executeAndReturnError:nil].stringValue;
        if (!account.length) return @{@"error":@"Sign in to iMessage on the Mac and check Automation."};
        if (setup) return @{@"step":@"ready",@"account":account};
        if (![request[@"account"] isEqual:account]) return @{@"error":@"The Messages account changed. Connect it again."};

        JSContext *context = [JSContext new];
        JSValue *main = [context evaluateScript:resource(@"messages.js")];
        __block NSData *media = nil;
        __block BOOL failed = NO;
        NSArray *(^query)(NSString *, NSArray *) = ^NSArray *(NSString *sql, NSArray *params) {
            NSArray *value = rows(db,sql,params);
            if (!value) failed = YES;
            return value ?: @[];
        };
        NSArray *(^contacts)(void) = ^{return people(store);};
        BOOL (^readFile)(NSString *) = ^BOOL(NSString *path) {
            NSString *root = [[base stringByAppendingPathComponent:@"Attachments"] stringByResolvingSymlinksInPath];
            NSString *resolved = path.stringByExpandingTildeInPath.stringByResolvingSymlinksInPath;
            if (![resolved hasPrefix:[root stringByAppendingString:@"/"]]) return NO;
            NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:resolved error:nil];
            if (![attrs.fileType isEqual:NSFileTypeRegular] || attrs.fileSize > 100*1024*1024) return NO;
            media = [NSData dataWithContentsOfFile:resolved];
            return media != nil;
        };
        NSDictionary *(^send)(NSString *, NSString *) = ^NSDictionary *(NSString *chat, NSString *route) {
            if (failed || ![chat isEqual:request[@"chat"]] || ![route isEqual:request[@"route"]]) return @{@"error":@"Read the chat again."};
            return deliver(request,bytes);
        };
        NSDictionary *answer = [[main callWithArguments:@[request,query,contacts,readFile,send]] toDictionary];
        *output = media;
        if (failed || !answer) return @{@"error":@"The Mac could not read this Messages database."};
        return answer;
    } @finally {
        if (db) sqlite3_close(db);
    }
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc < 2) return 1;
        struct sockaddr_un addr = {.sun_family=AF_UNIX};
        if (strlcpy(addr.sun_path,argv[argc-1],sizeof(addr.sun_path)) >= sizeof(addr.sun_path)) return 1;
        int fd = socket(AF_UNIX,SOCK_STREAM,0);
        if (fd < 0 || connect(fd,(struct sockaddr *)&addr,sizeof(addr))) return 1;
        NSFileHandle *pipe = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
        NSData *packet = [pipe readDataToEndOfFile];
        NSRange line = [packet rangeOfData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding] options:0 range:NSMakeRange(0,packet.length)];
        if (line.location == NSNotFound) return 1;
        NSDictionary *request = [NSJSONSerialization JSONObjectWithData:[packet subdataWithRange:NSMakeRange(0,line.location)] options:0 error:nil];
        NSData *output = nil;
        NSDictionary *answer = handle(request,[packet subdataWithRange:NSMakeRange(NSMaxRange(line),packet.length-NSMaxRange(line))],&output);
        if (answer[@"step"]) {
            NSMutableDictionary *status = [answer mutableCopy];
            status[@"helper"] = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleName"];
            answer = status;
        }
        [pipe writeData:[NSJSONSerialization dataWithJSONObject:answer options:0 error:nil]];
        [pipe writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
        if (output) [pipe writeData:output];
        [pipe closeFile];
    }
    return 0;
}
