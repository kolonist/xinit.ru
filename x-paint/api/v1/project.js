"use strict";

// Shared by the classic editor (including file://) and the DOM-free ES module.
{
const defaultStrokeWeight = 3;
const defaultMarkerWeight = 16;
const arrowInsetGap = 0.06;
const maxParallelogramSlant = 0.48;
const isConnectionAnchor = value => typeof value === "string" && /^(corner|side|midpoint):(?:0|[1-9][0-9]?)$/.test(value);
const hasLineEnds = object => object.type === "line" || object.type === "polyline";
const paintProjectVersion = 1;
const paintSharePrefix = "#paint=";
const paintShareLimit = 11000;
const paintShareBytes = 8 * 1024 * 1024;
// Type indexes are saved in .xpaint files and share links.
const paintProjectTypes = ["brush", "marker", "rect", "circle", "line", "arrow", "text", "image",
  "blockArrow", "triangle", "trapezoid", "hexagon", "diamond", "parallelogram", "callout", "cylinder", "roundedRect", "cloud",
  "polyline", "person", "serverRack", "laptop", "router", "textFile", "tensor", "queue", "chip"];
const isFillableShape = type => type === "rect" || type === "circle" ||
  (paintProjectTypes.indexOf(type) >= 8 && type !== "polyline");
const routingModes = Object.freeze(["auto", "orthogonal", "straight", "manual"]);
const paintProjectLineStyles = ["solid", "dashed", "dotted"];
const paintPointPrecision = 8;

function packPaintProject(scene, forLink = false) {
  // A length-prefixed JSON header describes the objects and points to binary data after it.
  const { view, color, backgroundColor, fillEnabled, fillTransparency, strokeWeights, lineStyle } = scene;
  const settings = [view.x, view.y, view.zoom, color, backgroundColor, fillEnabled, fillTransparency,
    strokeWeights.stroke, strokeWeights.marker, paintProjectLineStyles.indexOf(lineStyle), scene.lineEnds ?? 0];
  if (scene.fitOnOpen) settings.push(true);
  const parts = [];
  const images = new Map();
  let offset = 0;
  function addPart(part) {
    const size = part instanceof Blob ? part.size : part.byteLength;
    const range = [offset, size];
    offset += size;
    parts.push(part);
    return range;
  }
  const shapeIndexes = new Map();
  scene.objects.forEach((object, index) => {
    if (object.shapeId) shapeIndexes.set(object.shapeId, index);
  });
  const records = scene.objects.map(object => {
    const { type, x, y, color, points, end, text, blob, source, weight } = object;
    let data;
    if (points) {
      data = forLink ? addPart(packPaintPoints(points)) : points.flatMap(point => [point.x, point.y]);
    } else if (end) {
      data = [end.x, end.y];
    } else if (type === "text") {
      data = text;
    } else {
      if (!images.has(blob)) images.set(blob, addPart(blob));
      data = [...images.get(blob), blob.type, source.x, source.y, source.width, source.height];
    }
    const options = [
      object.scaleX === 1 ? null : object.scaleX,
      object.scaleY === 1 ? null : object.scaleY,
      object.angle || null,
      object.shear || null,
      object.fill,
      object.fillTransparency || null,
      object.groupId,
      weight === (type === "marker" ? defaultMarkerWeight : defaultStrokeWeight) ? null : weight,
      object.lineStyle && object.lineStyle !== "solid" ? paintProjectLineStyles.indexOf(object.lineStyle) : null,
      object.shapeAdjustments,
      object.lineEnds || null,
    ];
    const startIndex = shapeIndexes.get(object.startShapeId);
    const endIndex = shapeIndexes.get(object.endShapeId);
    if (startIndex != null || endIndex != null) {
      options.push([startIndex, endIndex]);
      const startDirection = startIndex != null ? object.startConnectionDirection : undefined;
      const endDirection = endIndex != null ? object.endConnectionDirection : undefined;
      if (startDirection != null || endDirection != null) {
        options.push([startDirection, endDirection, startIndex != null && endIndex != null ? object.connectionOffset : null]);
      }
      const startAnchor = startIndex != null ? object.startConnectionAnchor : undefined;
      const endAnchor = endIndex != null ? object.endConnectionAnchor : undefined;
      if (startAnchor || endAnchor) options[14] = [startAnchor, endAnchor];
    }
    if (object.labelShapeId !== undefined) options[13] = shapeIndexes.get(object.labelShapeId) ?? -1;
    if (object.apiId) options[15] = object.apiId;
    if (object.autoLabel) options[16] = true;
    if (object.routing) options[17] = routingModes.indexOf(object.routing);
    while (options.length && options.at(-1) == null) options.pop();
    const record = [paintProjectTypes.indexOf(type), x, y, color, data];
    if (options.length) record.push(options);
    return record;
  });
  const header = new TextEncoder().encode(JSON.stringify([paintProjectVersion, forLink, settings, records]));
  const headerSize = new DataView(new ArrayBuffer(4));
  headerSize.setUint32(0, header.byteLength);
  return new Blob([headerSize, header, ...parts], { type: "application/octet-stream" });
}

function packPaintPoints(points) {
  const bytes = [];
  let x = 0;
  let y = 0;
  for (const point of points) {
    const nextX = Math.round(point.x * paintPointPrecision);
    const nextY = Math.round(point.y * paintPointPrecision);
    for (const delta of [nextX - x, nextY - y]) {
      // Zigzag keeps both positive and negative displacements small before varint encoding.
      checkPaintProject(Number.isSafeInteger(2 * delta));
      let value = delta < 0 ? -2 * delta - 1 : 2 * delta;
      while (value >= 128) {
        bytes.push(128 + value % 128);
        value = Math.floor(value / 128);
      }
      bytes.push(value);
    }
    x = nextX;
    y = nextY;
  }
  return Uint8Array.from(bytes);
}

function unpackPaintPoints(bytes) {
  const coordinates = [];
  let value = 0;
  let factor = 1;
  let x = 0;
  let y = 0;
  for (const byte of bytes) {
    value += (byte % 128) * factor;
    checkPaintProject(Number.isSafeInteger(value));
    if (byte >= 128) {
      factor *= 128;
      checkPaintProject(Number.isSafeInteger(factor));
      continue;
    }
    const delta = value % 2 ? -(value + 1) / 2 : value / 2;
    if (coordinates.length % 2) {
      y += delta;
      coordinates.push(y / paintPointPrecision);
    } else {
      x += delta;
      coordinates.push(x / paintPointPrecision);
    }
    checkPaintProject(Number.isSafeInteger(x) && Number.isSafeInteger(y));
    value = 0;
    factor = 1;
  }
  checkPaintProject(factor === 1);
  return coordinates;
}

function checkPaintProject(valid) {
  if (!valid) throw new Error("Invalid x-paint project");
}

function isPaintProjectColor(value) {
  return typeof value === "string" && /^#[a-f\d]{6}$/i.test(value);
}

function readShapeAdjustments(type, saved) {
  if (saved == null) return undefined;
  checkPaintProject(typeof saved === "object" && !Array.isArray(saved));
  if (type === "callout") {
    const { tailX, tailY } = saved;
    checkPaintProject(Number.isFinite(tailX) && Number.isFinite(tailY));
    return { tailX, tailY };
  }
  const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  if (type === "parallelogram") {
    checkPaintProject(inRange(saved.slant, -maxParallelogramSlant, maxParallelogramSlant));
    return { slant: saved.slant };
  }
  if (type === "trapezoid") {
    checkPaintProject(inRange(saved.topInset, 0, 0.48));
    return { topInset: saved.topInset };
  }
  const { headBase, headInset, shaftInset } = saved;
  checkPaintProject(type === "blockArrow" && inRange(headBase, 0.08, 0.92) &&
    inRange(headInset, 0, 0.46 - arrowInsetGap) && inRange(shaftInset, arrowInsetGap, 0.46) &&
    headInset + arrowInsetGap <= shaftInset + 1e-9);
  return { headBase, headInset, shaftInset };
}

// Early SDK layouts stored right-angle bends relative to the source center.
// Hand-drawn polylines normally start on the outline instead.
function restoreLegacyRouting(objects) {
  const sources = new Map(objects.filter(item => item.shapeId).map(item => [item.shapeId, item]));
  for (const item of objects) {
    if (item.routing || !item.apiId || item.type !== "polyline" || !item.endShapeId ||
      item.points.length < 3 || item.points.length > 5) continue;
    const source = sources.get(item.startShapeId);
    if (!source?.end || source.angle || source.shear || item.angle || item.shear) continue;
    const dx = item.x - source.x - source.end.x * source.scaleX / 2;
    const dy = item.y - source.y - source.end.y * source.scaleY / 2;
    if (Math.hypot(dx, dy) < 0.01 && item.points.every((point, index, points) => !index ||
      Math.abs(point.x - points[index - 1].x) < 0.1 || Math.abs(point.y - points[index - 1].y) < 0.1)) {
      item.routing = "auto";
    }
  }
}

async function unpackPaintProject(project) {
  checkPaintProject(project.size >= 4);
  const headerSize = new DataView(await project.slice(0, 4).arrayBuffer()).getUint32(0);
  const payloadStart = 4 + headerSize;
  checkPaintProject(headerSize > 0 && payloadStart <= project.size);
  const header = JSON.parse(await project.slice(4, payloadStart).text());
  checkPaintProject(Array.isArray(header));
  const [version, forLink, settings, records] = header;
  checkPaintProject(version === paintProjectVersion && typeof forLink === "boolean" &&
    Array.isArray(settings) && Array.isArray(records));
  function readPart(offset, size, type) {
    checkPaintProject(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) &&
      size > 0 && offset + size <= project.size - payloadStart);
    return project.slice(payloadStart + offset, payloadStart + offset + size, type);
  }
  const [viewX, viewY, zoom, color, backgroundColor, fillEnabled, fillTransparency, stroke, marker, style, lineEnds = 0] = settings;
  checkPaintProject([viewX, viewY, zoom, fillTransparency, stroke, marker].every(Number.isFinite) &&
    zoom >= 0.1 && zoom <= 8 && isPaintProjectColor(color) && isPaintProjectColor(backgroundColor) &&
    typeof fillEnabled === "boolean" && fillTransparency >= 0 && fillTransparency <= 100 &&
    stroke >= 1 && stroke <= 32 && marker >= 1 && marker <= 64 &&
    Number.isInteger(style) && paintProjectLineStyles[style] &&
    Number.isInteger(lineEnds) && lineEnds >= 0 && lineEnds <= 3);
  const images = new Map();
  const objects = await Promise.all(records.map(async record => {
    checkPaintProject(Array.isArray(record));
    const [kind, x, y, color, data, options = []] = record;
    checkPaintProject(Array.isArray(options) && Number.isInteger(kind) && paintProjectTypes[kind]);
    const [scaleX, scaleY, angle, shear, fill, transparency, groupId, weight, line, savedShapeAdjustments,
      savedLineEnds, connections, directions, , anchors] = options;
    const type = paintProjectTypes[kind];
    checkPaintProject([x, y, scaleX ?? 1, scaleY ?? 1, angle ?? 0, shear ?? 0].every(Number.isFinite) &&
      (scaleX ?? 1) !== 0 && (scaleY ?? 1) !== 0 && (type === "image" || isPaintProjectColor(color)) &&
      (fill == null || isPaintProjectColor(fill)) &&
      (transparency == null || (Number.isFinite(transparency) && transparency >= 0 && transparency <= 100)) &&
      (groupId == null || typeof groupId === "string") &&
      (line == null || (Number.isInteger(line) && paintProjectLineStyles[line])) &&
      (weight == null || (Number.isFinite(weight) && weight >= 1 && weight <= 64)));
    const object = { type, x, y, color, scaleX: scaleX ?? 1, scaleY: scaleY ?? 1, angle, shear,
      fill, fillTransparency: transparency, groupId, weight: weight ?? undefined, lineStyle: paintProjectLineStyles[line] };
    if (options[17] != null) {
      checkPaintProject(hasLineEnds(object) && Number.isInteger(options[17]) && routingModes[options[17]]);
      object.routing = routingModes[options[17]];
    }
    if (options[16] === true && type === "text") object.autoLabel = true;
    if (options[15] != null) {
      checkPaintProject(typeof options[15] === "string" && options[15].length <= 128);
      object.apiId = options[15];
    }
    object.shapeAdjustments = readShapeAdjustments(type, savedShapeAdjustments);
    if (savedLineEnds != null) {
      checkPaintProject(hasLineEnds(object) && Number.isInteger(savedLineEnds) && savedLineEnds >= 0 && savedLineEnds <= 3);
      object.lineEnds = savedLineEnds;
    }
    if (connections != null) {
      checkPaintProject(hasLineEnds(object) && Array.isArray(connections) && connections.length === 2 &&
        connections.every(index => index == null || (Number.isInteger(index) && index >= 0 && index < records.length)));
    }
    if (directions != null) {
      checkPaintProject(connections && Array.isArray(directions) && directions.length === 3);
      const [start, end, offset] = directions;
      const validDirection = (direction, index) => direction == null ||
        (index != null && Number.isInteger(direction) && direction >= 0 && direction < 4);
      checkPaintProject(validDirection(start, connections[0]) && validDirection(end, connections[1]) &&
        (offset == null || (Number.isFinite(offset) && connections.every(index => index != null))));
      object.startConnectionDirection = start ?? undefined;
      object.endConnectionDirection = end ?? undefined;
      object.connectionOffset = offset ?? undefined;
    }
    if (anchors != null) {
      checkPaintProject(connections && Array.isArray(anchors) && anchors.length === 2 &&
        anchors.every((anchor, index) => anchor == null || (connections[index] != null && isConnectionAnchor(anchor))));
      object.startConnectionAnchor = anchors[0] ?? undefined;
      object.endConnectionAnchor = anchors[1] ?? undefined;
    }
    if (type === "text") {
      checkPaintProject(typeof data === "string");
      object.text = data;
    } else {
      checkPaintProject(Array.isArray(data));
      if (type === "image") {
        const [offset, size, mime, x, y, width, height] = data;
        checkPaintProject(typeof mime === "string" && /^image\/[a-z\d.+-]+(?:;[ -~]*)?$/i.test(mime) &&
          [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0);
        const key = JSON.stringify([offset, size, mime]);
        if (!images.has(key)) images.set(key, readPart(offset, size, mime));
        object.blob = images.get(key);
        object.source = { x, y, width, height };
      } else if (type === "brush" || type === "marker" || type === "polyline") {
        let coordinates = data;
        if (forLink) {
          checkPaintProject(data.length === 2);
          const [offset, size] = data;
          coordinates = unpackPaintPoints(new Uint8Array(await readPart(offset, size).arrayBuffer()));
        }
        const validStart = type === "polyline" ? coordinates.length >= 4 : coordinates[0] === 0 && coordinates[1] === 0;
        checkPaintProject(validStart && coordinates.length % 2 === 0 && coordinates.every(Number.isFinite));
        object.points = [];
        for (let index = 0; index < coordinates.length; index += 2) {
          object.points.push({ x: coordinates[index], y: coordinates[index + 1] });
        }
      } else {
        checkPaintProject(data.length === 2 && data.every(Number.isFinite));
        object.end = { x: data[0], y: data[1] };
      }
    }
    return object;
  }));
  records.forEach((record, index) => {
    const labelTarget = record[5]?.[13];
    if (labelTarget != null) {
      const label = objects[index];
      const shape = objects[labelTarget];
      checkPaintProject(label.type === "text" && Number.isInteger(labelTarget) &&
        (labelTarget === -1 || (shape && isFillableShape(shape.type) && label.groupId && label.groupId === shape.groupId)));
      if (shape) shape.shapeId ??= crypto.randomUUID();
      label.labelShapeId = shape?.shapeId ?? null;
    }
    const connections = record[5]?.[11];
    if (!connections) return;
    for (const [end, targetIndex] of connections.entries()) {
      if (targetIndex == null) continue;
      const target = objects[targetIndex];
      checkPaintProject(isFillableShape(target.type));
      target.shapeId ??= crypto.randomUUID();
      objects[index][end === 0 ? "startShapeId" : "endShapeId"] = target.shapeId;
    }
  });
  restoreLegacyRouting(objects);
  return { objects, fitOnOpen: settings[11] === true, view: { x: viewX, y: viewY, zoom }, color, backgroundColor, fillEnabled, fillTransparency,
    strokeWeights: { stroke, marker }, lineStyle: paintProjectLineStyles[style], lineEnds };
}

async function makePaintShareUrl(scene, origin = globalThis.location?.origin) {
  const project = packPaintProject(scene, true);
  if (project.size > paintShareBytes) return null;
  const stream = project.stream().pipeThrough(new CompressionStream("deflate-raw"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const url = new URL("/x-paint/", !origin || origin === "null" ? "https://xinit.ru" : origin);
  if (url.href.length + paintSharePrefix.length + Math.ceil(compressed.length * 4 / 3) > paintShareLimit) return null;
  const encoded = btoa(String.fromCharCode(...compressed)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  url.hash = paintSharePrefix + encoded;
  return url.href;
}

async function readPaintShare(hash) {
  checkPaintProject(hash.length <= paintShareLimit);
  const encoded = hash.slice(paintSharePrefix.length);
  checkPaintProject(/^[a-z\d_-]+$/i.test(encoded));
  const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), character => character.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > paintShareBytes) {
      await reader.cancel();
      throw new Error("Share payload is too large");
    }
    chunks.push(value);
  }
  return unpackPaintProject(new Blob(chunks));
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

// Leave a fixed port on its outward side before taking a turn.
function portExit(box, port, margin) {
  if (!port) return box.center;
  const dx = port.x - box.center.x;
  const dy = port.y - box.center.y;
  const gap = Math.min(20, margin);
  if (Math.abs(dx) * (box.bottom - box.top) >= Math.abs(dy) * (box.right - box.left)) {
    return { x: dx < 0 ? box.left - gap : box.right + gap, y: port.y };
  }
  return { x: port.x, y: dy < 0 ? box.top - gap : box.bottom + gap };
}

function routePoints(from, to, boxes, routing, vertical, margin, occupied, ports = {}) {
  const direct = [ports.start ?? from.center, ports.end ?? to.center];
  const a = portExit(from, ports.start, margin);
  const b = portExit(to, ports.end, margin);
  if (from === to) {
    const x = from.right + margin;
    const y = from.top - margin;
    return [a, { x, y: a.y }, { x, y }, { x: a.x, y }, a];
  }
  if (routing === "straight") return direct;
  const candidates = [];
  if (routing === "auto" || direct[0].x === direct[1].x || direct[0].y === direct[1].y) candidates.push(direct);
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

  // A crossing connector can extend far beyond the two endpoint boxes.
  // Try lanes beyond the whole connector, including its endpoint shapes.
  let outerLeft = left;
  let outerRight = right;
  let outerTop = top;
  let outerBottom = bottom;
  for (const { start, end, bounds } of occupied) {
    if (!segmentsConflict(direct[0], direct[1], start, end)) continue;
    outerLeft = Math.min(outerLeft, bounds.left);
    outerRight = Math.max(outerRight, bounds.right);
    outerTop = Math.min(outerTop, bounds.top);
    outerBottom = Math.max(outerBottom, bounds.bottom);
  }
  if (a.x !== b.x) {
    if (outerTop < top) candidates.push(viaY(outerTop - margin));
    if (outerBottom > bottom) candidates.push(viaY(outerBottom + margin));
  }
  if (a.y !== b.y) {
    if (outerLeft < left) candidates.push(viaX(outerLeft - margin));
    if (outerRight > right) candidates.push(viaX(outerRight + margin));
  }

  let best = direct;
  let bestConflicts = Infinity;
  let bestLength = Infinity;
  for (const path of candidates) {
    if (path !== direct) {
      if (ports.start) path.unshift(ports.start);
      if (ports.end) path.push(ports.end);
    }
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

// Both the editor and the SDK supply world-space boxes and line vertices.
// Fixed paths reserve their segments before automatic links are routed.
function routeConnections(boxes, links, { routing, direction, gap = 80 } = {}) {
  const byId = new Map(boxes.map(box => [box.id, box]));
  const occupied = [];
  const automatic = [];
  function reserve(points, from, to) {
    const bounds = {
      left: Math.min(from?.left ?? Infinity, to?.left ?? Infinity),
      right: Math.max(from?.right ?? -Infinity, to?.right ?? -Infinity),
      top: Math.min(from?.top ?? Infinity, to?.top ?? Infinity),
      bottom: Math.max(from?.bottom ?? -Infinity, to?.bottom ?? -Infinity),
    };
    for (const point of points) {
      bounds.left = Math.min(bounds.left, point.x);
      bounds.right = Math.max(bounds.right, point.x);
      bounds.top = Math.min(bounds.top, point.y);
      bounds.bottom = Math.max(bounds.bottom, point.y);
    }
    for (let i = 1; i < points.length && occupied.length * links.length < 1000000; i++) {
      occupied.push({ start: points[i - 1], end: points[i], bounds });
    }
  }
  for (const { item, from, to, vertices, ports } of links) {
    const start = byId.get(from);
    const end = byId.get(to);
    const mode = routing ?? item.routing ?? (item.type === "polyline" && vertices.length > 2 ? "manual" : "auto");
    if (!start || !end || mode === "manual" || (!routing && mode === "straight")) {
      const fixed = vertices.slice();
      if (start) fixed[0] = ports?.start ?? start.center;
      if (end) fixed[fixed.length - 1] = ports?.end ?? end.center;
      reserve(fixed, start, end);
      continue;
    }
    const dx = end.center.x - start.center.x;
    const dy = end.center.y - start.center.y;
    automatic.push({ item, start, end, mode, ports, distance: Math.hypot(dx, dy),
      vertical: direction ? direction === "TB" : Math.abs(dy) > Math.abs(dx) });
  }
  // Reserve short direct links first, without changing the drawing order.
  automatic.sort((a, b) => a.distance - b.distance);
  const routes = new Map();
  const margin = Math.max(12, Math.min(40, gap / 2));
  for (const { item, start, end, mode, vertical, ports } of automatic) {
    const points = routePoints(start, end, boxes, mode, vertical, margin, occupied, ports);
    reserve(points, start, end);
    routes.set(item, points);
  }
  return routes;
}

globalThis.paintProjectCodec = Object.freeze({
  routingModes, restoreLegacyRouting, routeConnections, hitsBox, segmentsConflict,
  defaultStrokeWeight, defaultMarkerWeight, maxParallelogramSlant, arrowInsetGap,
  paintSharePrefix, types: Object.freeze(paintProjectTypes), isFillableShape, isConnectionAnchor,
  readShapeAdjustments, packPaintProject, unpackPaintProject, makePaintShareUrl, readPaintShare,
});
}
