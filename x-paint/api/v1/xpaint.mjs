// The editor already loaded the same codec as a classic script.
if (!globalThis.paintProjectCodec) await import("./project.js");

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
    if (type !== "image") valid(data == null && source == null, "image fields");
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
      const { width: w, height: h } = textSize(label);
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

const layouts = ["manual", "horizontal", "vertical", "grid", "tree", "layered"];

function graphScene(scene) {
  const { nodes, edges = [], layout = "layered", ...settings } = scene;
  check(!settings.objects && Array.isArray(nodes) && Array.isArray(edges), "Expected nodes and edges");
  check(nodes.length + edges.length <= 5000, "Too many objects");
  const objects = nodes.map(node => ({ type: "roundedRect", ...node }));
  edges.forEach((value, index) => {
    check(!Array.isArray(value) || value.length === 2, "Expected [from, to]");
    const edge = Array.isArray(value) ? { from: value[0], to: value[1] } : value;
    check(edge.from && edge.to, "Invalid edge " + index);
    objects.push({ id: "edge-" + (index + 1), type: "arrow", ...edge });
  });
  return { ...settings, objects, layout };
}

function textSize(text) {
  const lines = text.split("\n");
  // JetBrains Mono NL at 24px. Use conservative estimates without a DOM.
  let columns = 0;
  for (const line of lines) columns = Math.max(columns, Array.from(line).length);
  return { width: Math.ceil(columns * 14.5), height: lines.length * 34 };
}

function worldPointOf(item, x, y) {
  const horizontal = x * item.scaleX + y * (item.shear ?? 0);
  const vertical = y * item.scaleY;
  const cos = Math.cos(item.angle ?? 0);
  const sin = Math.sin(item.angle ?? 0);
  return { x: item.x + horizontal * cos - vertical * sin, y: item.y + vertical * cos + horizontal * sin };
}

function nodeBox(item) {
  const { width, height } = item.type === "text" ? textSize(item.text) : item.source ?? item;
  const points = [worldPointOf(item, 0, 0), worldPointOf(item, width, 0),
    worldPointOf(item, 0, height), worldPointOf(item, width, height)];
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  return { id: item.id, left, top, right, bottom, width: right - left, height: bottom - top,
    center: { x: (left + right) / 2, y: (top + bottom) / 2 } };
}

function isNode(item) {
  return isFillableShape(item.type) || item.type === "image" || item.type === "text";
}

// Rank by dependencies. When a cycle blocks progress, start with the first
// remaining node so the same input always produces the same layout.
function rankedLayers(nodes, edges, tree) {
  const graph = new Map(nodes.map(node => [node.id, { node, incoming: 0, children: [], rank: 0 }]));
  for (const edge of edges) {
    const from = graph.get(edge.from);
    const to = graph.get(edge.to);
    from.children.push(to);
    to.incoming++;
  }
  const remaining = new Set(graph.values());
  const queue = [...remaining].filter(entry => !entry.incoming);
  const layers = [];
  let index = 0;
  while (remaining.size) {
    const current = index < queue.length ? queue[index++] : remaining.values().next().value;
    if (!remaining.delete(current)) continue;
    (layers[current.rank] ??= []).push(current.node);
    for (const child of current.children) {
      if (!remaining.has(child)) continue;
      if (tree && child.rank) continue;
      child.rank = Math.max(child.rank, current.rank + 1);
      if (tree || --child.incoming === 0) queue.push(child);
    }
  }
  return layers;
}

// Sweep in both directions. Keep a new ordering only when it reduces
// inversions between adjacent layers, including the opposite side.
function orderLayers(layers, edges) {
  if (edges.length > 1000 || layers.every(layer => layer.length === 1)) return;
  const rank = new Map();
  const neighbors = new Map();
  layers.forEach((layer, i) => layer.forEach(({ id }) => {
    rank.set(id, i);
    neighbors.set(id, []);
  }));
  const links = layers.map(() => []);
  for (const { from, to } of edges) {
    const i = rank.get(from);
    const j = rank.get(to);
    if (Math.abs(i - j) !== 1) continue;
    links[Math.min(i, j)].push(i < j ? [from, to] : [to, from]);
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }
  const position = new Map();
  function indexLayer(layer) {
    layer.forEach(({ id }, index) => position.set(id, index));
  }
  layers.forEach(indexLayer);
  function crossings(group = []) {
    let count = 0;
    for (const [i, [a, b]] of group.entries()) {
      for (let j = 0; j < i; j++) {
        const [c, d] = group[j];
        if ((position.get(a) - position.get(c)) * (position.get(b) - position.get(d)) < 0) count++;
      }
    }
    return count;
  }
  for (const step of [1, -1]) {
    for (let i = step > 0 ? 1 : layers.length - 2; layers[i]; i += step) {
      if (layers[i].length < 2) continue;
      const before = crossings(links[i - 1]) + crossings(links[i]);
      if (!before) continue;
      const centers = new Map();
      for (const { id } of layers[i]) {
        const adjacent = neighbors.get(id).filter(other => rank.get(other) === i - step);
        centers.set(id, adjacent.length
          ? adjacent.reduce((sum, other) => sum + position.get(other), 0) / adjacent.length
          : position.get(id));
      }
      const ordered = [...layers[i]].sort((a, b) => centers.get(a.id) - centers.get(b.id));
      indexLayer(ordered);
      if (crossings(links[i - 1]) + crossings(links[i]) < before) layers[i] = ordered;
      else indexLayer(layers[i]);
    }
  }
}

function placeNodes(nodes, edges, { mode, direction, gap, columns, autoSize }) {
  const vertical = direction === "TB";
  const boxes = new Map();
  for (const node of nodes) {
    if (autoSize && node.label) {
      const size = textSize(node.label);
      const inset = node.type === "diamond" ? 2 : 1.3;
      node.width = Math.sign(node.width || 1) * Math.max(Math.abs(node.width), Math.ceil(size.width * inset) + 32);
      node.height = Math.sign(node.height || 1) * Math.max(Math.abs(node.height), size.height * inset + 36);
    }
    boxes.set(node, nodeBox(node));
  }
  const layers = [];
  if (mode === "grid") {
    for (let i = 0; i < nodes.length; i += columns) layers.push(nodes.slice(i, i + columns));
  } else if (mode === "horizontal" || mode === "vertical") {
    layers.push(...nodes.map(node => [node]));
  } else {
    layers.push(...rankedLayers(nodes, edges, mode === "tree"));
    orderLayers(layers, edges);
  }
  const across = vertical ? "width" : "height";
  const along = vertical ? "height" : "width";
  const cell = Math.max(...nodes.map(node => boxes.get(node)[across]));
  // Keep matching columns aligned even when a label widens one node.
  const spans = new Map();
  for (let first = 0; first < layers.length;) {
    let end = first + 1;
    while (end < layers.length && layers[end].length === layers[first].length) end++;
    const rows = layers.slice(first, end);
    layers[first].forEach((_, index) => {
      const span = mode === "grid" ? cell : Math.max(...rows.map(row => boxes.get(row[index])[across]));
      for (const row of rows) spans.set(row[index], span);
    });
    first = end;
  }
  const breadth = layer => layer.reduce((sum, node) => sum + spans.get(node) + gap, -gap);
  const maxBreadth = Math.max(...layers.map(breadth));
  let offset = 48;
  for (const layer of layers) {
    const depth = Math.max(...layer.map(node => boxes.get(node)[along]));
    let cross = mode === "grid" ? 48 : 48 + (maxBreadth - breadth(layer)) / 2;
    for (const node of layer) {
      const box = boxes.get(node);
      const span = spans.get(node);
      node.x += (vertical ? cross + span / 2 : offset + depth / 2) - box.center.x;
      node.y += (vertical ? offset + depth / 2 : cross + span / 2) - box.center.y;
      cross += span + gap;
    }
    offset += depth + gap;
  }
}

// Clip a segment to the two coordinate intervals of an obstacle.
function hitsBox(a, b, box, padding = 0) {
  let start = 0;
  let end = 1;
  for (const axis of ["x", "y"]) {
    const min = (axis === "x" ? box.left : box.top) - padding;
    const max = (axis === "x" ? box.right : box.bottom) + padding;
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] < min || a[axis] > max) return false;
      continue;
    }
    const p = (min - a[axis]) / delta;
    const q = (max - a[axis]) / delta;
    start = Math.max(start, Math.min(p, q));
    end = Math.min(end, Math.max(p, q));
    if (start > end) return false;
  }
  return true;
}

// A shared endpoint is fine. A crossing, T-junction or a shared stretch of
// line is ambiguous, even if the overlap starts at a common node.
function segmentsConflict(a, b, c, d, clearance = 0) {
  const overlapX = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
  const overlapY = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
  if (clearance) {
    if (a.x === b.x && c.x === d.x && overlapY > 0 && overlapX > -clearance) return true;
    if (a.y === b.y && c.y === d.y && overlapX > 0 && overlapY > -clearance) return true;
  }
  if (overlapX < 0 || overlapY < 0) return false;
  const side = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const first = side(a, b, c);
  const second = side(a, b, d);
  if (!first && !second) return Math.max(overlapX, overlapY) > 0;
  const same = (p, q) => p.x === q.x && p.y === q.y;
  if (same(a, c) || same(a, d) || same(b, c) || same(b, d)) return false;
  return first * second <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

function routePoints(from, to, boxes, routing, vertical, margin, occupied) {
  const a = from.center;
  const b = to.center;
  if (from === to) {
    const x = from.right + margin;
    const y = from.top - margin;
    return [a, { x, y: a.y }, { x, y }, { x: a.x, y }, a];
  }
  if (routing === "straight") return [a, b];
  const candidates = [];
  if (routing === "auto" || a.x === b.x || a.y === b.y) candidates.push([a, b]);
  const viaX = x => [a, { x, y: a.y }, { x, y: b.y }, b];
  const viaY = y => [a, { x: a.x, y }, { x: b.x, y }, b];
  if (a.x !== b.x && a.y !== b.y) {
    const horizontal = viaX((a.x + b.x) / 2);
    const down = viaY((a.y + b.y) / 2);
    candidates.push(...(vertical ? [down, horizontal] : [horizontal, down]));
    candidates.push([a, { x: a.x, y: b.y }, b], [a, { x: b.x, y: a.y }, b]);
  }

  // Include neighboring boxes in the same rows and columns. A corner
  // outside both layers lets a link go around a full fan of connections.
  let left = Math.min(from.left, to.left);
  let right = Math.max(from.right, to.right);
  let top = Math.min(from.top, to.top);
  let bottom = Math.max(from.bottom, to.bottom);
  for (const box of boxes) {
    if (box.left <= Math.max(a.x, b.x) && box.right >= Math.min(a.x, b.x) &&
        box.top <= Math.max(a.y, b.y) && box.bottom >= Math.min(a.y, b.y)) {
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
    }
  }
  const xs = [left - margin, right + margin];
  const ys = [top - margin, bottom + margin];
  if (a.x !== b.x) candidates.push(...ys.map(viaY));
  if (a.y !== b.y) candidates.push(...xs.map(viaX));
  for (const x of xs) {
    for (const y of ys) {
      candidates.push([a, { x, y: a.y }, { x, y }, { x: b.x, y }, b],
        [a, { x: a.x, y }, { x, y }, { x, y: b.y }, b]);
    }
  }

  let best = [a, b];
  let bestConflicts = Infinity;
  let bestLength = Infinity;
  for (const path of candidates) {
    let length = 0;
    let conflicts = 0;
    for (let i = 1; i < path.length; i++) {
      const start = path[i - 1];
      const end = path[i];
      if (boxes.some(box => !(box === from && i === 1) && !(box === to && i === path.length - 1) &&
        hitsBox(start, end, box, 6))) {
        conflicts = Infinity;
        break;
      }
      length += Math.hypot(end.x - start.x, end.y - start.y);
      for (const segment of occupied) {
        if (segmentsConflict(start, end, segment.start, segment.end, 12)) conflicts++;
      }
      if (conflicts > bestConflicts) break;
    }
    if (!Number.isFinite(conflicts)) continue;
    if (conflicts === 0 && path.length === 2) return path;
    // Prefer long clear runs to many small bends at the same distance.
    length += (path.length - 2) * 16;
    if (conflicts < bestConflicts || (conflicts === bestConflicts && length < bestLength)) {
      best = path;
      bestLength = length;
      bestConflicts = conflicts;
    }
  }
  return best;
}

function arrange(scene, options) {
  const settings = typeof options === "string" ? { mode: options } : options;
  check(settings && typeof settings === "object" && !Array.isArray(settings), "Expected layout options");
  for (const key of Object.keys(settings)) {
    check(["mode", "direction", "gap", "columns", "autoSize", "routing"].includes(key), "Invalid layout option: " + key);
  }
  const { mode = "layered", gap = 80, routing = "auto", autoSize = true } = settings;
  const nodes = scene.objects.filter(isNode);
  const edges = scene.objects.filter(item => item.from && item.to);
  const columns = settings.columns ?? Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  const direction = settings.direction ?? (["tree", "vertical", "grid"].includes(mode) ? "TB" : "LR");
  check(typeof autoSize === "boolean", "Invalid autoSize");
  check(layouts.includes(mode) && ["LR", "TB"].includes(direction), "Invalid layout or direction");
  check(number(gap, 16, 2000) && Number.isInteger(columns) && columns > 0, "Invalid gap or columns");
  check(["straight", "auto", "orthogonal"].includes(routing), "Invalid routing");
  if (mode === "manual" || !nodes.length) return scene;
  check(nodes.length * edges.length <= 1000000, "Layout too large");
  placeNodes(nodes, edges, { mode, direction, gap, columns, autoSize });
  const boxes = nodes.map(nodeBox);
  const byId = new Map(boxes.map(box => [box.id, box]));
  // Reserve short direct links first, without changing the drawing order.
  const occupied = [];
  function distance(edge) {
    const a = byId.get(edge.from).center;
    const b = byId.get(edge.to).center;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  edges.sort((a, b) => distance(a) - distance(b));
  for (const edge of edges) {
    const points = routePoints(byId.get(edge.from), byId.get(edge.to), boxes, routing,
      direction === "TB", Math.max(12, Math.min(40, gap / 2)), occupied);
    // Bound the pairwise work on very dense input.
    if (occupied.length * edges.length < 1000000) {
      for (let i = 1; i < points.length; i++) occupied.push({ start: points[i - 1], end: points[i] });
    }
    const start = points[0];
    const end = points.at(-1);
    const lineEnds = edge.type === "arrow" ? 2 : edge.lineEnds ?? 0;
    for (const key of ["startConnectionAnchor", "endConnectionAnchor", "startConnectionDirection",
      "endConnectionDirection", "connectionOffset", "points", "angle", "shear"]) delete edge[key];
    Object.assign(edge, start, { scaleX: 1, scaleY: 1, lineEnds, width: end.x - start.x, height: end.y - start.y });
    edge.type = lineEnds === 2 ? "arrow" : "line";
    if (points.length > 2) {
      edge.type = "polyline";
      edge.points = points.map(p => ({ x: p.x - start.x, y: p.y - start.y }));
    }
  }
  scene.fitOnOpen = true;
  return normalize(scene);
}

function inspect(scene) {
  const warnings = [];
  const nodes = scene.objects.filter(isNode);
  const boxes = nodes.map(nodeBox);
  const byId = new Map(boxes.map(box => [box.id, box]));
  let comparisons = 0;
  function limited() {
    return warnings.length >= 200 || ++comparisons > 2000000;
  }
  function report() {
    if (warnings.length >= 200 || comparisons > 2000000) warnings.push({ code: "CHECK_LIMIT" });
    return { valid: true, warnings };
  }
  for (const [i, box] of boxes.entries()) {
    if (!box.width || !box.height) warnings.push({ code: "EMPTY_SHAPE", objectId: box.id });
    if (nodes[i].label) {
      const size = textSize(nodes[i].label);
      if (size.width > box.width * 0.82 || size.height > box.height * 0.82) {
        warnings.push({ code: "TEXT_OVERFLOW", objectId: box.id });
      }
    }
    for (let j = 0; j < i; j++) {
      if (limited()) return report();
      const other = boxes[j];
      if (box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom) {
        warnings.push({ code: "OBJECT_OVERLAP", objects: [other.id, box.id] });
      }
    }
  }
  const segments = [];
  for (const edge of scene.objects.filter(item => lineTypes.includes(item.type))) {
    const vertices = edge.points?.map(p => worldPointOf(edge, p.x, p.y)) ??
      [worldPointOf(edge, 0, 0), worldPointOf(edge, edge.width, edge.height)];
    if (edge.from) vertices[0] = byId.get(edge.from).center;
    if (edge.to) vertices[vertices.length - 1] = byId.get(edge.to).center;
    const touched = new Set();
    for (let k = 1; k < vertices.length; k++) {
      const a = vertices[k - 1];
      const b = vertices[k];
      for (const box of boxes) {
        if (limited()) return report();
        if (box.id === edge.from || box.id === edge.to || touched.has(box.id)) continue;
        if (hitsBox(a, b, box)) {
          touched.add(box.id);
          warnings.push({ code: "EDGE_CROSSES_NODE", edge: edge.id, node: box.id });
        }
      }
      for (const segment of segments) {
        if (limited()) return report();
        if (segment.id === edge.id) continue;
        const { start, end } = segment;
        if (segmentsConflict(a, b, start, end)) {
          warnings.push({ code: "EDGE_CROSSING", edges: [segment.id, edge.id] });
        }
      }
      segments.push({ id: edge.id, start: a, end: b });
    }
  }
  return report();
}

const operations = ["add", "update", "remove", "move", "resize", "rotate", "duplicate",
  "connect", "disconnect", "group", "ungroup", "reorder", "layout"];

function applyOperation(scene, command) {
  const { op, id, ids, ...args } = command;
  check(operations.includes(op), "Unknown operation: " + op);
  const items = scene.objects;
  const find = name => {
    const item = items.find(value => value.id === name);
    check(item, "Unknown id: " + name);
    return item;
  };
  if (op === "layout") {
    Object.assign(scene, arrange(normalize(scene), args));
    return;
  }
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
  constructor(scene) {
    const { layout, ...input } = scene?.nodes != null ? graphScene(scene) : scene;
    this.#scene = normalize(input);
    if (layout !== undefined) this.layout(layout);
  }
  toJSON() { return structuredClone(this.#scene); }
  toScene() { return toSavedScene(this.toJSON()); }
  validate() { return inspect(this.#scene); }
  layout(options = "layered") {
    this.#scene = arrange(this.toJSON(), options);
    return this;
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
  types: codec.types, layouts: Object.freeze(layouts), operations: Object.freeze(operations),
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
