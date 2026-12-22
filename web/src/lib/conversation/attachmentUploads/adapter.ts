import { clientFetch, withUpdateWritePause } from "../../clientIdentity";
import { mutationHeaders } from "../../releaseMonitor";
import { ATTACHMENT_COPY_LIMIT_MS } from "../../requestLimit/config";
import { refusalSentence } from "../wire";
import type { AttachmentUploadAdapter, AttachmentUploadStatus } from "./contracts";
const ROOT = "/api/conversation/attachment-uploads";
async function responseBody(response: Response): Promise<AttachmentUploadStatus> {
  const raw = await response.text();
  if (response.ok) return JSON.parse(raw) as AttachmentUploadStatus;
  throw new Error(refusalSentence(raw) ?? plainWords(raw) ?? "File upload failed.");
}
/** The most characters of a plain answer that a file's note shows. */
const PLAIN_WORDS_LIMIT = 200;
/** An answer in plain text. A web page is from a proxy, and unread JSON is not a sentence. */
function plainWords(raw: string): string | null {
  const words = raw.trim();
  if (words === "" || /^[<{["]/.test(words)) return null;
  return words.length > PLAIN_WORDS_LIMIT ? `${words.slice(0, PLAIN_WORDS_LIMIT).trimEnd()}…` : words;
}
export const attachmentUploadAdapter: AttachmentUploadAdapter = {
  reserve: async (destination, file, signal) => clientFetch(ROOT, {
    method: "POST", headers: await mutationHeaders({"Content-Type": "application/json"}), signal,
    body: JSON.stringify({destination, filename: file.name, byte_count: file.size})
  }, undefined, "auto", true).then(responseBody),
  transfer: async (uploadId, file, signal, progress) => {
    const headers = await mutationHeaders({ "Content-Type": "application/octet-stream" });
    const path = `${ROOT}/${encodeURIComponent(uploadId)}/bytes`;
    return withUpdateWritePause(path, { method: "PUT", headers, body: file, signal }, () => new Promise<Response>((resolve, reject) => {
      const request = new XMLHttpRequest();
      const abort = () => request.abort();
      request.open("PUT", path);
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.upload.onprogress = event => progress(event.loaded);
      request.upload.onload = () => progress(file.size);
      request.onload = () => {
        signal.removeEventListener("abort", abort);
        const proof = request.getResponseHeader("X-Panels-Write-Admitted");
        resolve(new Response(request.responseText, { status: request.status,
          headers: proof === null ? {} : { "X-Panels-Write-Admitted": proof } }));
      };
      request.onerror = () => { signal.removeEventListener("abort", abort); reject(new Error("The file upload was interrupted. Retry to upload it again.")); };
      request.onabort = () => { signal.removeEventListener("abort", abort); reject(new Error("The file upload was interrupted.")); };
      signal.addEventListener("abort", abort, {once: true});
      if (signal.aborted) abort();
      else request.send(file);
    }), true).then(responseBody);
  },
  copy: async (destination, stored) => clientFetch(`${ROOT}/copies`, {
    method: "POST", headers: await mutationHeaders({"Content-Type": "application/json"}),
    body: JSON.stringify({destination, filename: stored.fileName, conversation_id: stored.conversationId, stored_file_id: stored.storedFileId})
  }, ATTACHMENT_COPY_LIMIT_MS, "auto", true).then(responseBody),
  status: uploadId => clientFetch(`${ROOT}/${encodeURIComponent(uploadId)}`).then(responseBody),
  cancel: async uploadId => { await clientFetch(`${ROOT}/${encodeURIComponent(uploadId)}`, {method: "DELETE", headers: await mutationHeaders()}); }
};
