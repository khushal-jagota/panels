# Files that last

A kept file belongs to the home. A page links to its id. Removing the last link leaves the file in place. Each new version gets a new id. The home keeps the bytes in `files/kept/<id>`, outside the folders that a Worker clears. Only the bin can forget a file.

`kept_files(database, uploads, () => things, children)` in `server/kept_files/index.ts` gives the file kind and writer. Register each under `file` in Things. The home has no screen or command wired to this module yet.

- A screen uses the chat upload service. An agent on another machine can use the same transfer as a message with `upload_message_files`. Only an explicit call to `keep(request_identity, {upload_id}, name)` takes the completed upload. Each file can hold up to 250 MiB. The caller must be the uploader.
- The home copies the bytes and reads the text before the database write. The writer claims the upload and saves the file in the transaction that records the change. The change holds the id alone. To move a file to the bin, set `saw` to the id and `wants` to null. To bring it back, reverse those values.
- `open(viewer, id, range?)` gives the metadata and a byte stream, or null if the file is absent or in the bin. The optional range has an inclusive start and end in bytes. Use the media type for pictures, sound, video and PDFs. Other files appear as a row. Things supplies incoming links.
- The kind gives search the name, text and time in seconds. Text comes from text files, Word documents and the text layer of PDFs. Word and PDF readers run in separate processes with a 60-second timeout and a 512 MiB JavaScript heap limit each. A document that cannot be read still opens and has its name in search. There is no image recognition.

Backups do not yet include the bytes.
