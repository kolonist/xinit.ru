import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { XPaint } from "./v1/xpaint.mjs";

const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const example = await json("examples/architecture.json");

test("edit a shared copy and reopen the project", async () => {
  const board = XPaint.fromJSON(example);
  const copy = await XPaint.fromURL(await board.share());
  copy.update("db", { label: "Данные", color: "#cc3344" });
  const result = await XPaint.fromProject(await copy.exportProject().arrayBuffer());
  const [api, db, edge] = result.toJSON().objects;
  assert.equal(db.label, "Данные");
  assert.equal(db.color, "#cc3344");
  assert.equal(edge.from, api.id);
  assert.equal(edge.to, db.id);
  assert.equal(edge.type, "arrow");
  assert.equal(board.toJSON().objects[1].label, "SQL");
});

test("all documented types survive the codec", async () => {
  const catalog = await json("v1/shapes.json");
  assert.deepEqual(Object.values(catalog).flat().sort(), [...XPaint.types].sort());
  const objects = XPaint.types.map(type => {
    const item = { id: type, type };
    if (type === "text") item.text = "Привет";
    if (type === "image") {
      item.source = { x: 0, y: 0, width: 1, height: 1 };
      item.data = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    }
    if (["brush", "marker", "polyline"].includes(type)) item.points = [{ x: 0, y: 0 }, { x: 12, y: -3 }];
    return item;
  });
  const board = XPaint.create({ objects });
  for (const copy of [await XPaint.fromURL(await board.share()), await XPaint.fromProject(board.exportProject())]) {
    assert.deepEqual(copy.toJSON().objects.map(item => item.type), XPaint.types);
  }
});

test("reject broken references, duplicate IDs and invalid edits", () => {
  const board = XPaint.fromJSON(example);
  assert.throws(() => board.update("db", { color: "red" }));
  assert.throws(() => board.connect("api", "missing"));
  assert.throws(() => board.add("rect", { id: "api" }));
  assert.equal(board.toJSON().objects.length, 3);
});

test("oversized links fall back to a project", async () => {
  const objects = Array.from({ length: 500 }, () => ({ id: crypto.randomUUID(), type: "circle" }));
  const { file } = await XPaint.create({ objects }).publish();
  assert.equal((await XPaint.fromProject(file)).toJSON().objects.length, objects.length);
});

test("apply a documented batch atomically", async () => {
  const board = XPaint.fromJSON(example);
  board.apply(await json("v1/commands.json"));
  const edited = board.toJSON();
  assert.equal(edited.objects[0].id, "cache");
  assert.equal(edited.objects.find(item => item.id === "db").label, "SQL v2");
  assert.throws(() => board.apply([{ op: "remove", id: "db" }, { op: "update", id: "missing" }]));
  assert.deepEqual(board.toJSON(), edited);
});

test("every template reopens without collisions or lost connections", async () => {
  for (const path of (await json("manifest.json")).examples) {
    const board = XPaint.fromJSON(await json(path));
    const copy = await XPaint.fromURL(await board.share());
    assert.deepEqual(copy.validate().warnings, []);
    const connections = scene => scene.toJSON().objects.filter(o => o.from).map(o => [o.id, o.from, o.to]);
    assert.deepEqual(connections(copy), connections(board));
  }
});

test("reroute a skipped node and keep the new route editable", async () => {
  const board = XPaint.create({
    nodes: ["a", "b", "c"].map(id => ({ id, label: id })),
    edges: [["a", "c"]], layout: { mode: "horizontal", routing: "straight" },
  });
  assert.equal(board.validate().warnings[0].code, "EDGE_CROSSES_NODE");
  board.layout("horizontal");
  assert.equal(board.toJSON().objects.at(-1).type, "polyline");
  const copy = await XPaint.fromProject(board.exportProject());
  copy.update("c", { label: "Длинная подпись базы данных" });
  assert.equal(copy.validate().warnings[0].code, "TEXT_OVERFLOW");
  copy.apply([{ op: "layout", mode: "vertical" }]);
  assert.deepEqual(copy.validate().warnings, []);
});

test("report crossings, overlapping boxes and invalid layouts", () => {
  const board = XPaint.create({ objects: [
    { id: "one", type: "line", width: 100, height: 100 },
    { id: "two", type: "line", x: 100, width: -100, height: 100 },
    { id: "a", type: "circle", y: 200 }, { id: "b", type: "rect", y: 210 },
  ] });
  assert.deepEqual(board.validate().warnings.map(w => w.code), ["OBJECT_OVERLAP", "EDGE_CROSSING"]);
  assert.throws(() => board.layout({ mode: "grid", columns: 0 }));
});

test("all layout modes terminate with cycles and disconnected nodes", () => {
  const board = XPaint.create({
    nodes: ["a", "b", "c", "d"].map(id => ({ id })),
    edges: [["a", "b"], ["b", "a"], ["c", "c"]],
  });
  for (const mode of XPaint.layouts) {
    board.layout(mode);
    assert.ok(!board.validate().warnings.some(w => w.code === "OBJECT_OVERLAP"));
    assert.equal(board.toJSON().objects.length, 7);
  }
});

test("route both servers to PostgreSQL and Redis without crossing or losing arrowheads", async () => {
  const nodes = [
    { id: "client", label: "Клиент" }, { id: "lb", label: "Балансировщик" },
    { id: "a", label: "Сервер A" }, { id: "b", label: "Сервер B" },
    { id: "db", type: "cylinder", label: "PostgreSQL" }, { id: "cache", label: "Redis" },
  ];
  const edges = [["client", "lb"], ["lb", "a"], ["lb", "b"], ["a", "db"], ["a", "cache"],
    ["b", "db"], ["b", "cache"]];
  for (const direction of ["LR", "TB"]) {
    const board = XPaint.create({ nodes, edges, layout: { direction, gap: 90, routing: "straight" } });
    assert.deepEqual(board.validate().warnings.map(w => w.code), ["EDGE_CROSSING"]);
    for (const routing of ["auto", "orthogonal"]) {
      board.layout({ direction, gap: 90, routing });
      const copy = await XPaint.fromURL(await board.share());
      assert.deepEqual(copy.validate().warnings, []);
      const lines = copy.toJSON().objects.filter(o => o.from);
      assert.deepEqual(lines.map(o => [o.from, o.to]), edges);
      assert.ok(lines.every(o => o.lineEnds === 2));
      if (routing === "auto") assert.equal(lines.filter(o => o.points).length, 1);
    }
  }
});

test("reorder adjacent layers before routing and keep scene order stable", () => {
  const nodes = ["a", "b", "c", "x", "y"].map(id => ({ id }));
  const edges = [["a", "x"], ["b", "y"], ["c", "x"]];
  const board = XPaint.create({ nodes, edges, layout: { mode: "layered", routing: "straight" } });
  assert.deepEqual(board.validate().warnings, []);
  const scene = board.toJSON();
  assert.deepEqual(scene.objects.slice(0, 5).map(o => o.id), nodes.map(o => o.id));
  board.layout({ mode: "layered", routing: "straight" });
  assert.deepEqual(board.toJSON(), scene);
});

test("detect a shared stretch of line but allow adjoining endpoints", () => {
  const board = XPaint.create({ objects: [
    { type: "line", id: "first", width: 100 }, { type: "line", id: "next", x: 100, width: 100 },
  ] });
  assert.deepEqual(board.validate().warnings, []);
  board.update("next", { x: 80 });
  assert.equal(board.validate().warnings[0].code, "EDGE_CROSSING");
});

test("moving an obstacle adds and removes a detour without changing the layout", async () => {
  const board = XPaint.create({ objects: [
    { type: "rect", id: "a" }, { type: "rect", id: "b", x: 620 },
    { type: "rect", id: "obstacle", x: 300, y: 200 },
    { type: "arrow", id: "link", from: "a", to: "b", lineStyle: "dashed" },
  ] });
  board.apply([{ op: "move", id: "obstacle", dy: -200 }]);
  assert.deepEqual(board.validate().warnings, []);
  const detour = board.toJSON().objects.at(-1);
  assert.equal(detour.type, "polyline");
  assert.equal(detour.routing, "auto");
  for (const copy of [await XPaint.fromProject(board.exportProject()), await XPaint.fromURL(await board.share())]) {
    copy.update("obstacle", { y: 200 });
    const [a, b, obstacle, link] = copy.toJSON().objects;
    assert.deepEqual([a.x, b.x, obstacle.x, obstacle.y], [0, 620, 300, 200]);
    assert.deepEqual([link.id, link.type, link.from, link.to, link.lineStyle], ["link", "arrow", "a", "b", "dashed"]);
    assert.equal(link.points, undefined);
  }
});

test("moving nodes respects manual bends and explicit routing modes", async () => {
  const board = XPaint.create({ nodes: [{ id: "a" }, { id: "b" }], edges: [["a", "b"]],
    layout: { mode: "horizontal", routing: "orthogonal" } });
  board.update("b", { y: 300 });
  const line = board.toJSON().objects.at(-1);
  assert.equal(line.routing, "orthogonal");
  assert.equal(line.type, "polyline");
  line.points[1].y += 30;
  board.update(line.id, { points: line.points });
  const copy = await XPaint.fromProject(board.exportProject());
  copy.update("b", { y: 50 });
  const manual = copy.toJSON().objects.at(-1);
  assert.equal(manual.routing, "manual");
  assert.deepEqual(manual.points, line.points);
  copy.layout({ mode: "horizontal", routing: "straight" });
  copy.update("b", { y: 300 });
  assert.equal(copy.toJSON().objects.at(-1).type, "arrow");
});

test("adding, resizing, duplicating and removing obstacles updates existing arrows", async () => {
  const board = XPaint.create({ objects: [
    { type: "rect", id: "a", y: 120 }, { type: "rect", id: "b", x: 620, y: 120 },
    { type: "arrow", id: "link", from: "a", to: "b", lineStyle: "dotted" },
  ] });
  const checkLink = type => {
    const link = board.toJSON().objects.find(item => item.id === "link");
    assert.deepEqual([link.type, link.from, link.to, link.lineStyle], [type, "a", "b", "dotted"]);
    assert.deepEqual(board.validate().warnings, []);
  };
  board.add("rect", { id: "block", x: 300, y: 0, height: 210 });
  checkLink("polyline");
  board.apply([{ op: "resize", id: "block", width: 160, height: 80 }]);
  checkLink("arrow");
  board.update("block", { height: 210 });
  checkLink("polyline");
  board.apply([{ op: "remove", id: "block" }]);
  checkLink("arrow");
  board.apply([{ op: "duplicate", id: "a", newId: "copy", dx: 280, dy: 0 }]);
  checkLink("polyline");
  board.apply([{ op: "remove", id: "copy" }]);
  checkLink("arrow");
});

test("obstacles added after a layout reroute only automatic connectors", () => {
  const board = XPaint.create({ nodes: [{ id: "a" }, { id: "b" }], edges: [["a", "b"]] });
  board.apply([
    { op: "layout", mode: "horizontal", gap: 360 },
    { op: "add", object: { id: "c", type: "rect", x: 300, y: 50 } },
  ]);
  assert.deepEqual(board.validate().warnings, []);
  const link = board.toJSON().objects.find(item => item.from);
  assert.equal(link.type, "polyline");
  board.update(link.id, { routing: "manual" });
  board.apply([{ op: "remove", id: "c" }]);
  assert.deepEqual(board.toJSON().objects.find(item => item.from).points, link.points);
});

test("a new crossing arrow reroutes an existing connector until the crossing is removed", async () => {
  const board = XPaint.create({ objects: [
    { type: "rect", id: "a", x: 0, y: 250 }, { type: "rect", id: "b", x: 760, y: 250 },
    { type: "rect", id: "c", x: 380, y: 100 }, { type: "rect", id: "d", x: 380, y: 400 },
    { type: "arrow", id: "old", from: "a", to: "b", lineStyle: "dashed" },
  ] });
  const nodes = board.toJSON().objects.slice(0, 4);
  board.connect("c", "d", { id: "new" });
  assert.equal(board.toJSON().objects[4].type, "polyline");
  assert.deepEqual(board.validate().warnings, []);
  const copy = await XPaint.fromURL(await board.share());
  copy.apply([{ op: "remove", id: "new" }]);
  const objects = copy.toJSON().objects;
  assert.deepEqual(objects.slice(0, 4), nodes);
  const old = objects[4];
  assert.deepEqual([old.type, old.from, old.to, old.lineStyle], ["arrow", "a", "b", "dashed"]);
  assert.equal(old.points, undefined);
});

test("adding and removing a free arrow leaves manual bends in place", () => {
  const board = XPaint.fromJSON(example);
  board.add("arrow", { id: "free", x: 260, y: 10, width: 0, height: 320 });
  const routed = board.toJSON().objects.find(item => item.id === "query");
  assert.equal(routed.type, "polyline");
  assert.deepEqual(board.validate().warnings, []);
  board.update("query", { routing: "manual" });
  board.apply([{ op: "remove", id: "free" }]);
  assert.deepEqual(board.toJSON().objects.at(-1).points, routed.points);
});
