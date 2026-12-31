import { eitherName } from "../../../../../server/shared/renamedHeaders";
import { serverError } from "../../serverError";
import { clientFetch, withUpdateWritePause } from "../../clientIdentity";
import { mutationHeaders } from "../../releaseMonitor";
import { ATTACHMENT_COPY_LIMIT_MS } from "../../requestLimit/config";
import type { AttachmentUploadAdapter, AttachmentUploadStatus } from "./contracts";
const ROOT = "/api/conversation/attachment-uploads";
async function responseBody(response: Response): Promise<AttachmentUploadStatus> {
  const raw = await response.text();
  if (response.ok) return JSON.parse(raw) as AttachmentUploadStatus;
  const { message, plain } = serverError(raw);
  const words = message ?? "File upload failed.";
  throw new Error(plain && words.length > 200 ? words.slice(0, 200).trimEnd() + "…" : words);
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
        const proof = eitherName(name => request.getResponseHeader(name), "x-regular-staff-write-admitted");
        resolve(new Response(request.responseText, { status: request.status,
          headers: proof == null ? {} : { "X-Regular-Staff-Write-Admitted": proof } }));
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
