// The page's side of the MuPDF worker (#738): each call is a promise for
// the worker's answer. A worker that fails rejects every call waiting on
// it, so no file is ever read as clean by default.

import { filesText } from "../../../data/redact-pdfs.mjs";

/**
 * Starts the worker and loads MuPDF from `url`. `call(op, args)` resolves
 * to the result or rejects with the worker's error, whose `code` is a
 * RedactError code when there is one.
 */
export function startMupdf(url) {
  const worker = new Worker(new URL("./mupdf.worker.js", import.meta.url), {
    type: "module",
  });
  const pending = new Map();
  let next = 0;
  worker.addEventListener("message", ({ data }) => {
    const waiting = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) {
      waiting?.reject(
        Object.assign(new Error(data.error.message), { code: data.error.code })
      );
    } else {
      waiting?.resolve(data.result);
    }
  });
  worker.addEventListener("error", (event) => {
    for (const waiting of pending.values()) {
      waiting.reject(new Error(event.message || filesText.engineStopped));
    }
    pending.clear();
  });
  const send = (op, args) =>
    new Promise((resolve, reject) => {
      next += 1;
      pending.set(next, { reject, resolve });
      worker.postMessage({ args, id: next, op });
    });
  const ready = send("init", [url]);
  const call = async (op, ...args) => {
    await ready;
    return send(op, args);
  };
  return {
    close: (key) => call("close", key),
    hidden: (sourceKey, key, index) => call("hidden", sourceKey, key, index),
    moved: (before, after, pages) => call("moved", before, after, pages),
    normalize: (bytes) => call("normalize", bytes),
    open: (key, bytes) => call("open", key, bytes),
    read: (key, index) => call("read", key, index),
    redact: (bytes, pages, options) => call("redact", bytes, pages, options),
    render: (key, index, dpi) => call("render", key, index, dpi),
    shifted: (before, after, pages) => call("shifted", before, after, pages),
  };
}
