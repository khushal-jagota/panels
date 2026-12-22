# The `panels` command

`node server/cli/main.ts` runs the `panels` command from source. `commands.ts` declares the command tree.

On a machine, `executor credential --file FILE` installs a private machine credential without an HTTP or IPC request. `executor permissions` previews folder scopes, and accesses the folders only with `--check`.

The HTTP client honors `SSL_CERT_FILE`, `SSL_CERT_DIR` and `NODE_EXTRA_CA_CERTS`. `SSL_CERT_DIR` needs `openssl`.
