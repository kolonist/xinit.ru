import "./project.js";

const codec = globalThis.paintProjectCodec;
const { isFillableShape } = codec;
const defaults = {
  view: { x: 0, y: 0, zoom: 1 }, color: "#59caff", backgroundColor: "#0b2943",
  fillEnabled: false, fillTransparency: 0, strokeWeights: { stroke: 3, marker: 16 },
  lineStyle: "solid", lineEnds: 0,
};
const lineTypes = ["line", "arrow", "polyline"];
const fields = new Set(("id type x y width height color fill fillTransparency scaleX scaleY angle shear weight " +
  "groupId lineStyle lineEnds shapeAdjustments points from to label labelColor text data source " +
  "startConnectionDirection endConnectionDirection connectionOffset startConnectionAnchor endConnectionAnchor").split(" "));

function check(condition, message) {
  if (!condition) throw new TypeError(message);
}

function number(value, min = -1e6, max = 1e6) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function identifier(value) {
  return typeof value === "string" && value.trim() && value.length <= 128;
}

function normalize(scene) {
  check(scene && (scene.version ?? 1) === 1 && Array.isArray(scene.objects), "Expected v1 {objects: [...]}");
  for (const key of Object.keys(scene)) check(["version", "objects", "view", "fitOnOpen"].includes(key), "Invalid scene field: " + key);
  check(scene.objects.length <= 5000, "Too many objects");
  const objects = structuredClone(scene.objects);
  const ids = new Map();
  let pointCount = 0;
  let bytes = 0;
  for (const item of objects) {
    const { id, type, label, points, data, source } = item;
    check(identifier(id) && !ids.has(id), "Missing or duplicate id: " + id);
    ids.set(id, item);
    const valid = (condition, name) => check(condition, id + ": invalid " + name);
    for (const key of Object.keys(item)) valid(fields.has(key), key);
    valid(codec.types.includes(type), "type");
    item.x ??= 0;
    item.y ??= 0;
    item.color ??= defaults.color;
    item.scaleX ??= 1;
    item.scaleY ??= 1;
    if (isFillableShape(type) || lineTypes.includes(type)) {
      item.width ??= 160;
      item.height ??= isFillableShape(type) ? 96 : 0;
    }
    for (const key of ["x", "y", "width", "height", "angle", "shear", "connectionOffset"]) {
      if (item[key] != null) valid(number(item[key]), key);
    }
    for (const key of ["scaleX", "scaleY"]) valid(number(item[key]) && item[key] !== 0, key);
    for (const key of ["color", "fill", "labelColor"]) {
      if (item[key] != null) valid(typeof item[key] === "string" && /^#[a-f\d]{6}$/i.test(item[key]), key);
    }
    if (item.groupId != null) valid(typeof item.groupId === "string" && item.groupId.length <= 256, "groupId");
    if (item.weight != null) valid(number(item.weight, 1, 64), "weight");
    if (item.fillTransparency != null) valid(number(item.fillTransparency, 0, 100), "fillTransparency");
    if (item.lineStyle != null) valid(["solid", "dashed", "dotted"].includes(item.lineStyle), "lineStyle");
    if (item.shapeAdjustments != null) item.shapeAdjustments = codec.readShapeAdjustments(type, item.shapeAdjustments);
    if (label != null) valid(isFillableShape(type) && typeof label === "string" && label.length <= 10000, "label");
    if (type === "text") valid(typeof item.text === "string" && item.text.length <= 100000, "text");
    if (["polyline", "brush", "marker"].includes(type)) {
      valid(Array.isArray(points) && points.length >= (type === "polyline" ? 2 : 1), "points");
      pointCount += points.length;
      valid(pointCount <= 250000 && points.every(p => number(p.x) && number(p.y)), "points");
      valid(type === "polyline" || (!points[0].x && !points[0].y), "first point");
    } else valid(points == null, "points");
    if (type === "image") {
      valid(typeof data === "string" && /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+=*$/.test(data), "data");
      bytes += data.length;
      valid(bytes <= 32 * 1024 * 1024 && data.split(",")[1].length % 4 === 0, "image size");
      valid(source && number(source.x, 0) && number(source.y, 0) &&
        number(source.width, 1, 32768) && number(source.height, 1, 32768), "source");
    }
    if (item.connectionOffset != null) valid(item.from && item.to, "connectionOffset");
    if (item.lineEnds != null) valid(lineTypes.includes(type) && [0, 1, 2, 3].includes(item.lineEnds), "lineEnds");
    for (const side of ["start", "end"]) {
      const anchor = item[side + "ConnectionAnchor"];
      const direction = item[side + "ConnectionDirection"];
      if (anchor != null) valid(codec.isConnectionAnchor(anchor), "anchor");
      if (direction != null) valid([0, 1, 2, 3].includes(direction), "direction");
    }
  }
  for (const item of objects) {
    for (const target of [item.from, item.to]) {
      if (target != null) check(lineTypes.includes(item.type) && isFillableShape(ids.get(target)?.type),
        item.id + ": invalid connection " + target);
    }
  }
  const view = structuredClone(scene.view ?? defaults.view);
  check(number(view.x) && number(view.y) && number(view.zoom, 0.1, 8), "Invalid view");
  check(scene.fitOnOpen == null || typeof scene.fitOnOpen === "boolean", "Invalid fitOnOpen");
  return { version: 1, objects, view, fitOnOpen: scene.fitOnOpen ?? !scene.view };
}

function imageBlob(data) {
  const [header, encoded] = data.split(",");
  return new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], { type: header.slice(5, -7) });
}

async function imageData(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let encoded = "";
  for (let i = 0; i < bytes.length; i += 24576) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  }
  return "data:" + blob.type + ";base64," + encoded;
}

function toSavedScene(scene) {
  const objects = [];
  for (const item of scene.objects) {
    const { id, type, width, height, from, to, label, labelColor, data, ...props } = item;
    const object = { ...props, type, apiId: id };
    objects.push(object);
    if (isFillableShape(type)) object.shapeId = id;
    if (lineTypes.includes(type)) {
      object.startShapeId = from;
      object.endShapeId = to;
      if (type === "arrow") {
        object.type = "line";
        object.lineEnds = 2;
      }
    }
    if (type === "image") object.blob = imageBlob(data);
    else if (!object.points && type !== "text") object.end = { x: width, y: height };
    if (label) {
      object.groupId ??= "label:" + id;
      // The editor refines the fallback metrics with its own font and Path2D.
      const lines = label.split("\n");
      const w = Math.max(...lines.map(line => line.length)) * 14.4;
      const h = lines.length * 34;
      const scale = Math.min(1, Math.abs(width) * 0.8 / (w || 1), Math.abs(height) * 0.8 / h) || 1;
      objects.push({ type: "text", text: label, color: labelColor ?? "#ffffff",
        x: item.x + (width - w * scale) / 2, y: item.y + (height - h * scale) / 2,
        scaleX: scale, scaleY: scale, groupId: object.groupId, labelShapeId: id, autoLabel: true });
    }
  }
  return { ...structuredClone(defaults), view: scene.view, fitOnOpen: scene.fitOnOpen, objects };
}

async function fromSavedScene(saved) {
  const shapes = new Map();
  const labels = new Map();
  const reserved = new Set(saved.objects.map(item => item.apiId));
  const ids = new Set();
  const names = new Map();
  for (const [index, object] of saved.objects.entries()) {
    let id = object.apiId ?? "object-" + (index + 1);
    while (ids.has(id) || (!object.apiId && reserved.has(id))) id = crypto.randomUUID();
    ids.add(id);
    names.set(object, id);
    if (object.shapeId) shapes.set(object.shapeId, id);
    if (object.labelShapeId) labels.set(object.labelShapeId, object);
  }
  const objects = [];
  for (const object of saved.objects) {
    const id = names.get(object);
    if (object.labelShapeId && shapes.has(object.labelShapeId)) continue;
    const item = { id };
    for (const key of fields) if (object[key] != null) item[key] = object[key];
    if (object.end) Object.assign(item, { width: object.end.x, height: object.end.y });
    if (object.blob) item.data = await imageData(object.blob);
    if (object.startShapeId) item.from = shapes.get(object.startShapeId);
    if (object.endShapeId) item.to = shapes.get(object.endShapeId);
    if (item.type === "line" && item.lineEnds === 2) item.type = "arrow";
    const label = labels.get(object.shapeId);
    if (label) {
      item.label = label.text;
      item.labelColor = label.color;
      if (item.groupId === "label:" + id) delete item.groupId;
    }
    objects.push(item);
  }
  return new Board({ objects, view: saved.view, fitOnOpen: saved.fitOnOpen });
}

const operations = ["add", "update", "remove", "move", "resize", "rotate", "duplicate",
  "connect", "disconnect", "group", "ungroup", "reorder"];

function applyOperation(scene, command) {
  const { op, id, ids, ...args } = command;
  check(operations.includes(op), "Unknown operation: " + op);
  const items = scene.objects;
  const find = name => {
    const item = items.find(value => value.id === name);
    check(item, "Unknown id: " + name);
    return item;
  };
  if (op === "add") {
    items.push({ x: 0, y: 0, ...args.object });
    return;
  }
  if (op === "connect") {
    items.push({ id: id ?? crypto.randomUUID(), type: "arrow", ...args });
    return;
  }
  if (op === "group" || op === "ungroup") {
    check(Array.isArray(ids) && ids.length, "Expected ids");
    const group = args.groupId ?? crypto.randomUUID();
    for (const name of ids) {
      const item = find(name);
      if (op === "group") item.groupId = group;
      else delete item.groupId;
    }
    return;
  }
  const item = find(id);
  const index = items.indexOf(item);
  switch (op) {
    case "update":
      items[index] = { ...item, ...(args.changes ?? args), id };
      break;
    case "move":
      item.x += args.dx ?? 0;
      item.y += args.dy ?? 0;
      break;
    case "resize":
      check(number(args.width) && number(args.height), "Expected width and height");
      Object.assign(item, { width: args.width, height: args.height });
      break;
    case "rotate":
      check(number(args.angle), "Expected angle in radians");
      item.angle = args.angle;
      break;
    case "duplicate":
      items.push({ ...item, id: args.newId, groupId: undefined,
        x: item.x + (args.dx ?? 24), y: item.y + (args.dy ?? 24) });
      break;
    case "reorder":
      check(Number.isInteger(args.index) && args.index >= 0 && args.index < items.length, "Invalid layer");
      items.splice(index, 1);
      items.splice(args.index, 0, item);
      break;
    case "disconnect":
      check(lineTypes.includes(item.type), "Expected a line");
      for (const key of ["from", "to", "startConnectionDirection", "endConnectionDirection",
        "startConnectionAnchor", "endConnectionAnchor", "connectionOffset"]) delete item[key];
      break;
    case "remove":
      scene.objects = items.filter(value => value !== item && value.from !== id && value.to !== id);
      break;
  }
}

class Board {
  #scene;
  constructor(scene) { this.#scene = normalize(scene); }
  toJSON() { return structuredClone(this.#scene); }
  toScene() { return toSavedScene(this.toJSON()); }
  validate() {
    const warnings = [];
    for (const item of this.#scene.objects) {
      if (isFillableShape(item.type) && (!item.width || !item.height)) {
        warnings.push({ code: "EMPTY_SHAPE", objectId: item.id });
      }
    }
    return { valid: true, warnings };
  }
  apply(batch) {
    const commands = Array.isArray(batch) ? batch : batch?.operations;
    check(Array.isArray(commands) && commands.length && commands.length <= 1000, "Expected 1–1000 operations");
    const next = this.toJSON();
    for (const command of commands) applyOperation(next, command);
    this.#scene = normalize(next);
    return this;
  }
  add(item, options) {
    const object = typeof item === "string" ? { ...options, type: item } : item;
    return this.apply([{ op: "add", object }]);
  }
  update(id, changes) {
    return this.apply([{ op: "update", id, changes }]);
  }
  connect(from, to, options = {}) {
    return this.add({ id: crypto.randomUUID(), type: "arrow", ...options, from, to });
  }
  exportProject() { return codec.packPaintProject(this.toScene()); }
  share(origin) { return codec.makePaintShareUrl(this.toScene(), origin); }
  async publish(origin) {
    const url = await this.share(origin);
    return url ? { url } : { file: this.exportProject() };
  }
}

export const XPaint = Object.freeze({
  types: codec.types, operations: Object.freeze(operations),
  create: (scene = { objects: [] }) => new Board(scene),
  fromJSON: scene => new Board(typeof scene === "string" ? JSON.parse(scene) : scene),
  fromScene: fromSavedScene,
  async fromURL(url) {
    const hash = new URL(url, "https://xinit.ru").hash;
    check(hash.startsWith(codec.paintSharePrefix), "Expected #paint= link");
    return fromSavedScene(await codec.readPaintShare(hash));
  },
  async fromProject(file) {
    return fromSavedScene(await codec.unpackPaintProject(file instanceof Blob ? file : new Blob([file])));
  },
});
