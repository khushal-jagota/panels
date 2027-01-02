// The app preloads details on hover. Only embedded avatar artwork needs a fetch in this frame.
const read = window.fetch.bind(window);
window.fetch = (url, options) =>
  String(url).startsWith("data:") ? read(url, options) : Promise.resolve(new Response("{}", { status: 404 }));
