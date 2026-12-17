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
