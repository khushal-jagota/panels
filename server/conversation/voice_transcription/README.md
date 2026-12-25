# Voice transcription

`transcribe_conversation_audio` returns words from browser-held audio. It does not
create a conversation or keep an audio file. Configuration supplies the provider
URL, model, and key. `VoiceTranscriptionAdapters` supplies silence trim and one
OpenAI-compatible multipart request. Tests inject both adapters.

The key check precedes trim. Without a key the route answers 501, and the web app
then offers no Retry. Trim reads the recording from a temporary file, not a pipe,
because a long iPhone recording has its index at the end. The file is deleted when
the step ends, also after an error or a cancel. A server that dies during the step
leaves it in the system temporary folder.

A result below 1,024 bytes is silence only if ffmpeg reported no error: then the
transcript is empty and there is no provider request. With an error, the route
answers 400 "The recording could not be read.", and the apps keep the recording
for a Retry. A larger result goes to the provider, also when ffmpeg could read
only part of the recording. A missing, timed-out, or killed trim sends the
original audio with its own type and file name. Whole-transcript silence phrases
are filtered after the provider answers. Real messages that contain those phrases
remain intact. Each empty or unreadable answer logs its reason, size, and length
if known, and never the words or the sound.

The production adapter owns the ffmpeg process group, bounds it to 5 seconds,
and waits for the parent exit after timeout or cancellation. It closes inherited
pipes after exit, so a descendant cannot keep the request open. Timeout preserves
the original clip. Caller or server cancellation stops the group and propagates
the cancellation reason before any provider request. The route gives the whole
transcription 20 seconds after the upload ends. Then it
stops ffmpeg or the provider request and answers 504. The web and Mac apps allow 25 seconds plus
one second per 50,000 bytes of JSON for the upload. Each request owns a new connection, so there is no connection-pool wait.
Caller cancellation closes and joins the request and response. Redirect answers
return to the service without a second request or bearer-header replay. Both
production doors refuse test environments before process or network activity.
Provider errors keep their existing diagnostics.

If the provider answers before the upload ends, a genuine socket or stream write
error does not discard that received HTTP answer. Caller abort and the time limit
still stop the request. Response content uses gzip and deflate decoding,
including raw deflate. Brotli and Zstandard encodings stay undecoded. JSON bytes
select UTF-8, UTF-16, or UTF-32 from their BOM or leading-byte pattern. Malformed
bytes fail JSON parsing instead of replacement-character decoding. Lone surrogate
escapes pass through.

In the multipart body, `model` and `response_format` precede the audio file, and
a content length covers the exact bytes. A fresh random boundary uses a 16-byte
hexadecimal form.
