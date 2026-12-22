export type FileOpening =
  | "markdown" | "html" | "table" | "text" | "pdf" | "image" | "video" | "audio" | "download";

/** The one list of file types: the name of each one, and how it opens in place. */
const FILE_TYPES = new Map<string, readonly [name: string, opens: FileOpening]>([
  ["md", ["Markdown", "markdown"]],
  ["markdown", ["Markdown", "markdown"]],
  ["html", ["HTML", "html"]],
  ["htm", ["HTML", "html"]],
  ["pdf", ["PDF", "pdf"]],
  ["csv", ["CSV", "table"]],

  ["txt", ["Text", "text"]],
  ["text", ["Text", "text"]],
  ["log", ["Log", "text"]],
  ["rst", ["Text", "text"]],
  ["tsv", ["TSV", "text"]],
  ["json", ["JSON", "text"]],
  ["jsonl", ["JSON Lines", "text"]],
  ["ndjson", ["JSON Lines", "text"]],
  ["yaml", ["YAML", "text"]],
  ["yml", ["YAML", "text"]],
  ["toml", ["TOML", "text"]],
  ["xml", ["XML", "text"]],
  ["ini", ["Settings", "text"]],
  ["conf", ["Settings", "text"]],
  ["cfg", ["Settings", "text"]],
  ["diff", ["Diff", "text"]],
  ["patch", ["Diff", "text"]],
  ["srt", ["Subtitles", "text"]],
  ["vtt", ["Subtitles", "text"]],

  ["ts", ["TypeScript", "text"]],
  ["tsx", ["TypeScript", "text"]],
  ["js", ["JavaScript", "text"]],
  ["jsx", ["JavaScript", "text"]],
  ["mjs", ["JavaScript", "text"]],
  ["cjs", ["JavaScript", "text"]],
  ["css", ["CSS", "text"]],
  ["svelte", ["Svelte", "text"]],
  ["py", ["Python", "text"]],
  ["swift", ["Swift", "text"]],
  ["go", ["Go", "text"]],
  ["rs", ["Rust", "text"]],
  ["java", ["Java", "text"]],
  ["kt", ["Kotlin", "text"]],
  ["rb", ["Ruby", "text"]],
  ["php", ["PHP", "text"]],
  ["c", ["C", "text"]],
  ["h", ["C", "text"]],
  ["cpp", ["C++", "text"]],
  ["hpp", ["C++", "text"]],
  ["cs", ["C#", "text"]],
  ["sh", ["Shell", "text"]],
  ["bash", ["Shell", "text"]],
  ["zsh", ["Shell", "text"]],
  ["sql", ["SQL", "text"]],

  ["png", ["PNG", "image"]],
  ["jpg", ["JPEG", "image"]],
  ["jpeg", ["JPEG", "image"]],
  ["gif", ["GIF", "image"]],
  ["webp", ["WebP", "image"]],
  ["svg", ["SVG", "image"]],
  ["avif", ["AVIF", "image"]],
  ["bmp", ["BMP", "image"]],
  ["mp4", ["MP4", "video"]],
  ["m4v", ["MP4", "video"]],
  ["mov", ["MOV", "video"]],
  ["webm", ["WebM", "video"]],
  ["ogv", ["Ogg", "video"]],
  ["mp3", ["MP3", "audio"]],
  ["wav", ["WAV", "audio"]],
  ["m4a", ["M4A", "audio"]],
  ["ogg", ["Ogg", "audio"]],
  ["oga", ["Ogg", "audio"]],
  ["flac", ["FLAC", "audio"]],
  ["opus", ["Opus", "audio"]],
  ["aac", ["AAC", "audio"]],

  ["heic", ["HEIC", "download"]],
  ["zip", ["ZIP", "download"]],
  ["gz", ["Gzip", "download"]],
  ["tar", ["Tar", "download"]],
  ["docx", ["Word", "download"]],
  ["xlsx", ["Excel", "download"]],
  ["pptx", ["PowerPoint", "download"]],
  ["key", ["Keynote", "download"]]
]);

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 || dot === fileName.length - 1 ? "" : fileName.slice(dot + 1).toLowerCase();
}

export function fileOpening(fileName: string): FileOpening {
  return FILE_TYPES.get(extensionOf(fileName))?.[1] ?? "download";
}

export function friendlyFileType(fileName: string, mediaType = ""): string {
  const named = FILE_TYPES.get(extensionOf(fileName))?.[0];
  if (named) return named;
  const type = mediaType.toLowerCase().split(";")[0]!.trim();
  if (type === "application/pdf") return "PDF";
  if (type === "application/json") return "JSON";
  if (type === "text/csv") return "CSV";
  if (type === "text/markdown") return "Markdown";
  if (type.startsWith("text/")) return "Text";
  if (type.startsWith("image/")) return "Image";
  if (type.startsWith("video/")) return "Video";
  if (type.startsWith("audio/")) return "Audio";
  return "File";
}
