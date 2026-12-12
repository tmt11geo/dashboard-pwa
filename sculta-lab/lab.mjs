// SPDX-License-Identifier: GPL-3.0-or-later
const program = document.querySelector("#program");
const generate = document.querySelector("#generate");
const view = document.querySelector("#view");
const format = document.querySelector("#format");
const download = document.querySelector("#download");
const preview = document.querySelector("#preview");
const status = document.querySelector("#status");

let worker;
let busy = false;
let generatedCode;
let pendingCode;
let previewUrl;

function updateControls() {
  const current = !busy && generatedCode === program.value;
  generate.disabled = busy || !program.value.trim();
  view.disabled = !current;
  format.disabled = !current;
  download.disabled = !current;
}

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  preview.hidden = true;
  preview.removeAttribute("src");
}

function onWorkerResult({ data: { action, bytes, parts, format, error } }) {
  busy = false;
  if (error) {
    status.textContent = error;
  } else if (action === "export") {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `sculta-model.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = `${format.toUpperCase()} download ready.`;
  } else {
    clearPreview();
    previewUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    preview.src = previewUrl;
    preview.hidden = false;
    if (action === "generate") generatedCode = pendingCode;
    status.textContent = action === "generate"
      ? `Generated ${parts} ${parts === 1 ? "part" : "parts"}.`
      : "Preview updated.";
  }
  updateControls();
}

function request(message, description) {
  busy = true;
  status.textContent = description;
  updateControls();
  try {
    if (!worker) {
      worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
      worker.onmessage = onWorkerResult;
      worker.onerror = () => {
        worker.terminate();
        worker = undefined;
        generatedCode = undefined;
        onWorkerResult({ data: { error: "Sculta could not start. Reload the page and try again." } });
      };
    }
    worker.postMessage(message);
  } catch (error) {
    onWorkerResult({ data: { error: error.message } });
  }
}

generate.addEventListener("click", () => {
  pendingCode = program.value;
  generatedCode = undefined;
  clearPreview();
  request({ action: "generate", code: pendingCode, view: view.value }, "Generating model…");
});
program.addEventListener("input", updateControls);
view.addEventListener("change", () => {
  request({ action: "preview", view: view.value }, "Rendering preview…");
});
download.addEventListener("click", () => {
  request({ action: "export", format: format.value }, "Preparing download…");
});
