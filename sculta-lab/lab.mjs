// SPDX-License-Identifier: GPL-3.0-or-later
const program = document.querySelector("#program");
const generate = document.querySelector("#generate");
const format = document.querySelector("#format");
const download = document.querySelector("#download");
const preview = document.querySelector("#preview");
const status = document.querySelector("#status");
const canvas = document.querySelector("#model-view");
const reset = document.querySelector("#reset-view");
const viewHelp = document.querySelector("#view-help");

let worker;
let busy = false;
let generatedCode;
let pendingCode;
let previewUrl;
let viewer;
let viewerUnavailable = false;

function updateControls() {
  const current = !busy && generatedCode === program.value;
  generate.disabled = busy || !program.value.trim();
  format.disabled = !current;
  download.disabled = !current;
  reset.hidden = canvas.hidden;
  reset.disabled = !current;
  viewHelp.hidden = canvas.hidden;
}

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  preview.hidden = true;
  preview.removeAttribute("src");
}

async function onWorkerResult({ data: { action, bytes, parts, format, error, interactive } }) {
  if (action === "generate" && !error) {
    generatedCode = pendingCode;
    if (interactive) {
      try {
        await viewer.show(bytes);
      } catch {
        viewer.clear();
        request({ action: "preview" }, "Loading image preview…");
        return;
      }
    }
  }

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
    if (!interactive) {
      clearPreview();
      previewUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      preview.src = previewUrl;
      preview.hidden = false;
    }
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
      worker = new Worker(new URL("./worker.mjs?v=3", import.meta.url), { type: "module" });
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

generate.addEventListener("click", async () => {
  pendingCode = program.value;
  generatedCode = undefined;
  clearPreview();
  viewer?.clear();
  busy = true;
  status.textContent = "Generating model…";
  updateControls();

  if (!viewer && !viewerUnavailable) {
    try {
      const { createViewer } = await import("./viewer.mjs?v=3");
      viewer = createViewer(canvas);
    } catch {
      viewerUnavailable = true;
    }
  }
  request({ action: "generate", code: pendingCode, interactive: Boolean(viewer) }, "Generating model…");
});
program.addEventListener("input", updateControls);
reset.addEventListener("click", () => viewer.resetView());
download.addEventListener("click", () => {
  request({ action: "export", format: format.value }, "Preparing download…");
});
