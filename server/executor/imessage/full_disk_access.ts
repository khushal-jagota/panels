/** macOS asks the person nothing for this look. Only a new process gets the state of this moment. */
import koffi from 'koffi';

const UTF8 = 0x08000100;
const foundation = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
const text = foundation.func('void *CFStringCreateWithCString(void *, const char *, uint32_t)');
const rights = koffi.load('/System/Library/PrivateFrameworks/TCC.framework/TCC');
const state = rights.func('int TCCAccessPreflight(void *, void *)');
process.exitCode = state(text(null, 'kTCCServiceSystemPolicyAllFiles', UTF8), null) === 0 ? 0 : 1;
