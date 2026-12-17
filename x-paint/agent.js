"use strict";

function fittedPaintView(items) {
  const { left, top, right, bottom } = sceneBounds(items);
  const { clientWidth: width, clientHeight: height } = canvas;
  const header = Math.min(height / 3, actions.offsetHeight + 60);
  const footer = Math.min(height / 4, 60);
  const zoom = Math.max(0.1, Math.min(1, (width - 40) / Math.max(1, right - left),
    (height - header - footer) / Math.max(1, bottom - top)));
  return { zoom, x: (width - (left + right) * zoom) / 2, y: (height + header - footer - (top + bottom) * zoom) / 2 };
}

async function readPaintJSON(file) {
  if (file.size > 48 * 1024 * 1024) throw new RangeError("JSON too large");
  const { XPaint } = await import("./api/v1/xpaint.mjs");
  return XPaint.fromJSON(await file.text()).toScene();
}

function installPaintAPI() {
  let allowedBoard;
  let busy = false;

  async function run(action) {
    await paintReady;
    if (busy || app.inert || gesture || textEdit || crop || polylineDraft || regionExportAction ||
      clearDialog.open || boardsDialog.open || shareLimitDialog.open) throw new Error("EDITOR_BUSY");
    const hadCanvasFocus = document.activeElement === canvas;
    busy = true;
    app.inert = true;
    try {
      const { XPaint } = await import("./api/v1/xpaint.mjs");
      return await action(XPaint);
    } finally {
      app.inert = false;
      if (hadCanvasFocus && document.activeElement === document.body) canvas.focus({ preventScroll: true });
      busy = false;
    }
  }

  function identifyObjects() {
    // IDs assigned to legacy objects must also survive the next manual save and Undo.
    const ids = new Set();
    let assigned = false;
    for (const object of objects) {
      if (object.labelShapeId) continue;
      if (!object.apiId || ids.has(object.apiId)) {
        object.apiId = crypto.randomUUID();
        assigned = true;
      }
      ids.add(object.apiId);
    }
    if (assigned && drawingId) persistScene(false);
  }

  async function readBoard(XPaint) {
    identifyObjects();
    await pendingSceneSave;
    return XPaint.fromScene(currentPaintScene());
  }

  function fit() {
    if (objects.length) {
      Object.assign(view, fittedPaintView(objects));
      updateZoomControls();
      requestSceneDraw();
      persistScene(false);
    }
    return { ...view };
  }

  async function edit(XPaint, commands) {
    const board = await readBoard(XPaint);
    board.apply(commands);
    // Construct all geometry and decode images before touching the live scene.
    const next = await restorePaintObjects(board.toScene(), context);
    resetPaintInteraction();
    sceneGeneration++;
    objects.length = 0;
    for (const item of next) objects.push(item);
    activeTool = objects.length ? "select" : "brush";
    commitSceneEdit({ routesReady: true });
    updateControls();
    await pendingSceneSave;
    return board.toJSON();
  }

  const api = Object.freeze({
    ready: paintReady,
    capabilities: () => run(XPaint => ({ version: 1, types: XPaint.types, operations: XPaint.operations, layouts: XPaint.layouts })),
    create: scene => run(async XPaint => {
      const board = XPaint.fromJSON(scene);
      await pendingSceneSave;
      if (!await openProjectCopy(board.toScene(), true)) throw new Error("CREATE_FAILED");
      allowedBoard = boardSession;
      return board.toJSON();
    }),
    getScene: () => run(async XPaint => (await readBoard(XPaint)).toJSON()),
    apply: commands => run(XPaint => edit(XPaint, commands)),
    layout: (options = "layered") => run(async XPaint => {
      const settings = typeof options === "string" ? { mode: options } : options;
      const scene = await edit(XPaint, [{ ...settings, op: "layout" }]);
      scene.view = fit();
      await pendingSceneSave;
      return scene;
    }),
    fit: () => run(fit),
    undo: () => run(async () => {
      if (!undoHistory.length) return false;
      undoEdit();
      await pendingSceneSave;
      return true;
    }),
    validate: () => run(async XPaint => (await readBoard(XPaint)).validate()),
    share: () => run(() => makePaintShareUrl({ ...currentPaintScene(), fitOnOpen: true })),
    exportProject: () => run(() => packPaintProject(currentPaintScene())),
    exportPNG: () => run(async () => {
      if (!objects.length) throw new Error("EMPTY_SCENE");
      await document.fonts.load(paintFont);
      return capturePng("all");
    }),
    preview: async () => paintDataURL(await api.exportPNG()),
  });
  window.xpaint = api;

  // Only expose the active board. A board created by an agent is already in scope.
  const model = document.modelContext ?? navigator.modelContext;
  if (!model?.registerTool) return;
  function tool(name, description, execute, properties = {}) {
    const inputSchema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
    const register = async () => model.registerTool({
      name: "xpaint_" + name, description, inputSchema,
      async execute(input) {
        await paintReady;
        if (name !== "create_diagram" && name !== "get_capabilities" && allowedBoard !== boardSession) {
          if (!window.confirm(label("agentAccess"))) throw new Error("ACCESS_DENIED");
          allowedBoard = boardSession;
        }
        const result = await execute(input);
        return typeof result === "string" ? result : JSON.stringify(result);
      },
    });
    register().catch(error => console.warn("WebMCP", name, error));
  }
  tool("get_capabilities", "List x-paint shapes and batch operations.", api.capabilities);
  tool("create_diagram", "Create a separate editable board. Use stable ids, type, x, y, label and arrow from/to ids.",
    ({ scene }) => api.create(scene), { scene: { type: "object", properties: {
      objects: { type: "array", items: { type: "object" } },
      nodes: { type: "array", items: { type: "object" } },
      edges: { type: "array", items: { type: "object" } },
      layout: { type: "object" },
    } } });
  tool("get_scene", "Read the active board as editable JSON.", api.getScene);
  tool("edit_diagram", "Apply one undoable batch, e.g. [{op:'update',id:'db',label:'SQL'}].",
    ({ operations }) => api.apply(operations), { operations: { type: "array", items: { type: "object" } } });
  tool("layout", "Arrange connected nodes and fit the board. Use layered for dependency graphs.",
    options => api.layout(options), { mode: { type: "string", enum: ["horizontal", "vertical", "grid", "tree", "layered"] } });
  tool("validate", "Check the diagram for geometry warnings.", api.validate);
  tool("share", "Return an editable copy URL or null if too large.", api.share);
  tool("preview", "Inspect the current drawing as a PNG data URL.", api.preview);
  tool("export_png", "Export the entire board as a PNG data URL.", api.preview);
  tool("export_project", "Export an editable .xpaint data URL.", async () => paintDataURL(await api.exportProject()));
}

function paintDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

installPaintAPI();
