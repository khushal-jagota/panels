/** What a browser shows at the address of a server that moved. It loads nothing, because nothing else answers here. */
export function moved_page(server_url: string): string {
  // The address is a checked HTTPS origin, so it holds no character that HTML reads.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Regular Staff moved</title>
<style>
:root { color-scheme: light dark; --page: #fbf8f3; --text: #1f1d1a; --muted: #6a645b; }
@media (prefers-color-scheme: dark) { :root { --page: #121212; --text: #ece8e1; --muted: #a59e93; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--page); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 26rem; padding: 24px 16px; }
h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; }
p { margin: 0 0 16px; }
.note { color: var(--muted); font-size: 14px; }
a { display: inline-block; margin-bottom: 20px; padding: 10px 16px; border-radius: 8px; background: var(--text); color: var(--page); text-decoration: none; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>Regular Staff moved</h1>
<p>It is now at a new address.</p>
<a href="${server_url}">Open ${new URL(server_url).host}</a>
<p class="note">Text that you wrote in this browser and did not send stays at the old address. The new address does not have it.</p>
</main>
<script>
const link = document.querySelector('a');
link.href = new URL(link.href).origin + location.pathname + location.search + location.hash;
</script>
</body>
</html>
`;
}
