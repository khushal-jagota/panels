/** macOS asks the person nothing for this look. Only a new process gets the state of this moment. */
import { native_library } from '../../core/locks/flock.ts';

const UTF8 = 0x08000100;
const foundation = native_library(
  '/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation',
);
const text = foundation.func('void *CFStringCreateWithCString(void *, const char *, uint32_t)');
const rights = native_library('/System/Library/PrivateFrameworks/TCC.framework/TCC');
const state = rights.func('int TCCAccessPreflight(void *, void *)');
process.exitCode = state(text(null, 'kTCCServiceSystemPolicyAllFiles', UTF8), null) === 0 ? 0 : 1;
