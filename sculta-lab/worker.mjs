// SPDX-License-Identifier: GPL-3.0-or-later
import { loadSculta } from "./vendor/edge.mjs";

let engine;
let model;

self.onmessage = async ({ data: { action, code, view, format, interactive } }) => {
  try {
    if (action === "generate") {
      model?.free();
      model = null;
      if (!engine) {
        const response = await fetch(new URL("./vendor/sculta.wasm", import.meta.url));
        if (!response.ok) throw new Error(`Engine download failed (HTTP ${response.status}).`);
        engine = await loadSculta(await response.arrayBuffer());
      }

      const session = engine.createSession();
      try {
        const result = session.eval(code, { strict: true });
        if (!result.ok) throw new Error(result.text || "Model generation failed.");
        const parts = Object.keys(result.parts).length;
        if (!parts) throw new Error("Assign geometry to a named part before exporting a model.");

        model = session;
        let bytes;
        if (interactive) {
          try {
            bytes = session.exportSceneBytes("glb");
          } catch {
            interactive = false;
          }
        }
        if (!interactive) bytes = session.exportScenePngBytes(512, view);
        self.postMessage({ action, bytes, parts, interactive }, [bytes.buffer]);
      } finally {
        if (model !== session) session.free();
      }
    }

    if (action === "preview") {
      const bytes = model.exportScenePngBytes(512, view);
      self.postMessage({ action, bytes }, [bytes.buffer]);
    }

    if (action === "export") {
      const bytes = model.exportSceneBytes(format);
      self.postMessage({ action, bytes, format }, [bytes.buffer]);
    }
  } catch (error) {
    self.postMessage({ action, error: error.message });
  }
};
