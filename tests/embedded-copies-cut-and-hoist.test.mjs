// ---------------------------------------------------------------------------
// The generator cuts a child flow in two — zero-dependency, runs under
// tests/run.mjs.
//
// cinatra-ai/cinatra#3089: the application releases a send only when it is a
// TOP-LEVEL step of the root flow, so the outreach embeds a child flow without
// its publishing step and carries that step, unchanged, to its own top level.
// The generator (scripts/embedded-copies.mjs) learns three things for it:
//
//   - the entry kind add-output: the copy's end hands on an output that one of
//     its steps declares, with that step's own declaration;
//   - omit-input on a START step removes every trace of the input;
//   - the group field hoist: a child step written as a component of the PARENT
//     flow, verbatim but for its id and the differences its own list names.
//
// It also refuses a copy whose steps name an input or an output they do not
// have (the "dangling reference" rule of the delivery pack's parity test).
//
// The end-to-end arm feeds the committed delivery snapshot
// (scripts/children/email-delivery-agent.oas.json: cinatra-ai/email-delivery-agent
// ef4fb440878e51928c0ef8672a439144ffe75609, cinatra/oas.json blob
// 06e1f401067baadae903580aba09aaae053ccbad) through the committed delivery
// group of scripts/embedded-copies.json and compares the result, without its
// source record, with the fixture of the copy (the delivery pack's fixture of
// that commit but for the step prefix and the place of the start's edge; blob
// 27523e302825a6c510dbc460f6db340304565efc) and with the send step's fixture
// (tests/fixtures/email-outreach-delivery-send.json, blob
// f92cf77bd8490fbb1e1d2ffcec6227e3f4e09882), byte for byte, and with what the
// committed outreach flow carries. The delivery flow at 0505839 (blob
// 3a91369cba0a30973847213854dea6aa5e92ba54) stays as
// tests/fixtures/email-delivery-agent-0505839-oas.json for the grammar test.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  KINDS,
  LIST_PATH,
  ROOT,
  checkFlowText,
  danglingNames,
  generateCopy,
  generateFlow,
  generateHoists,
  hoistRecordProblems,
  recordHoists,
  recordedListText,
  gitBlobSha,
  loadChild,
  loadList,
  serialize,
  templateReading,
  writeCopies,
} from "../scripts/embedded-copies.mjs";

const clone = (value) => JSON.parse(JSON.stringify(value));
const refOf = (node) => node?.$component_ref;
/** A copy without its source record, the one member the outreach adds to what the child's pack expects. */
const withoutRecord = ({ metadata, ...copy }) => copy;
const fixture = (name) => readFileSync(path.join(ROOT, "tests", "fixtures", name), "utf8");

const R_DECL = { title: "r", type: "object", json_schema: { type: "object", properties: { k: { type: "string" } } } };
const R2_DECL = { title: "r2", type: "string", description: "The second result." };

/** A small child flow: start (a, b) -> work (a -> r, r2) -> pub (b, r -> done, publishing) -> end (done). */
function child() {
  return {
    component_type: "Flow",
    id: "child",
    name: "child",
    inputs: [
      { title: "a", type: "string" },
      { title: "b", type: "string" },
    ],
    outputs: [{ title: "done", type: "string" }],
    start_node: { $component_ref: "start" },
    nodes: [{ $component_ref: "start" }, { $component_ref: "work" }, { $component_ref: "pub" }, { $component_ref: "end" }],
    control_flow_connections: [
      { component_type: "ControlFlowEdge", name: "start_to_work", from_node: { $component_ref: "start" }, to_node: { $component_ref: "work" } },
      { component_type: "ControlFlowEdge", name: "work_to_pub", from_node: { $component_ref: "work" }, to_node: { $component_ref: "pub" } },
      { component_type: "ControlFlowEdge", name: "pub_to_end", from_node: { $component_ref: "pub" }, to_node: { $component_ref: "end" } },
    ],
    data_flow_connections: [
      dataEdge("start", "a", "work", "a"),
      dataEdge("start", "b", "pub", "b"),
      dataEdge("work", "r", "pub", "r"),
      dataEdge("pub", "done", "end", "done"),
    ],
    $referenced_components: {
      start: {
        component_type: "StartNode",
        id: "start",
        name: "start",
        inputs: [
          { title: "a", type: "string" },
          { title: "b", type: "string" },
        ],
        outputs: [
          { title: "a", type: "string" },
          { title: "b", type: "string" },
        ],
        metadata: {
          cinatra: {
            required: ["a", "b"],
            hidden: ["b"],
            inputRenderers: { b: "org/child:b-picker" },
            inputTitles: { a: "A", b: "B" },
            inputDataSources: { b: { kind: "list" } },
          },
        },
      },
      work: {
        component_type: "ApiNode",
        id: "work",
        name: "Do the work",
        url: "{{CINATRA_BASE_URL}}/api/work",
        http_method: "POST",
        data: { tool: "work_tool", input: { a: "{{ a }}" } },
        inputs: [{ title: "a", type: "string" }],
        outputs: [clone(R_DECL), clone(R2_DECL)],
      },
      pub: {
        component_type: "ApiNode",
        id: "pub",
        name: "Publish",
        url: "{{CINATRA_BASE_URL}}/api/publish",
        http_method: "POST",
        data: { tool: "publish_tool", input: { b: "{{ b }}" } },
        inputs: [
          { title: "b", type: "string" },
          { title: "r", type: "object" },
        ],
        outputs: [{ title: "done", type: "string" }],
        metadata: { cinatra: { publishes: true, publishRows: [{ label: "B", input: "b" }] } },
      },
      end: {
        component_type: "EndNode",
        id: "end",
        name: "end",
        outputs: [{ title: "done", type: "string" }],
      },
    },
  };
}

function dataEdge(from, output, to, input) {
  return {
    component_type: "DataFlowEdge",
    name: `${from}_to_${to}_${input}`,
    source_node: { $component_ref: from },
    source_output: output,
    destination_node: { $component_ref: to },
    destination_input: input,
  };
}

const entry = (kind, fields) => ({ child: "org/child", kind, ...fields, reason: "probe" });
const group = (declared, extra = {}) => ({ repository: "org/child", prefix: "p-", copyId: "copy", declared, ...extra });
const refused = (make, ...texts) =>
  assert.throws(make, (error) => {
    for (const text of texts) assert.ok(error.message.includes(text), `"${error.message}" does not name "${text}"`);
    return true;
  });

/** The entries that cut `pub` out of the small child and end the copy after `work`. */
const cut = (...more) => [
  entry("omit-step", { step: "pub" }),
  entry("omit-output", { step: "end", output: "done" }),
  ...more,
];

// --- add-output -------------------------------------------------------------

test("(3089) add-output hands on a step's output at the end, with that step's own declaration, in entry order", () => {
  const source = child();
  const declared = cut(
    entry("add-output", { step: "end", from: "work", output: "r2" }),
    entry("add-output", { step: "end", from: "work", output: "r" }),
    entry("data-edge", { from: "work", to: "end", output: "r2", input: "r2" }),
    entry("data-edge", { from: "work", to: "end", output: "r", input: "r" }),
    entry("control-edge", { from: "work", to: "end" }),
  );
  const made = generateCopy(source, group(declared));
  const end = made.$referenced_components["p-end"];
  assert.deepEqual(end.outputs, [R2_DECL, R_DECL]);
  assert.deepEqual(made.outputs, [R2_DECL, R_DECL]);
  assert.notEqual(end.outputs[1], made.outputs[1], "the end and the flow share one declaration object");
  assert.deepEqual(
    made.data_flow_connections.filter((e) => refOf(e.destination_node) === "p-end").map((e) => e.name),
    ["p-work_to_end_r2", "p-work_to_end_r"],
  );
  assert.deepEqual(made.control_flow_connections.map((e) => e.name), ["p-start_to_work", "p-work_to_end"]);
  assert.deepEqual(source, child(), "the child is changed");
  assert.ok(KINDS.includes("add-output"));
});

test("(3089) add-output refuses an absent source step or output, a title the end already declares, and a step that is not the end", () => {
  const make = (extra) => () => generateCopy(child(), group(cut(entry("add-output", { step: "end", from: "work", output: "r", ...extra }))));
  refused(make({ from: "absent_step" }), "org/child", "entry 3 (add-output)", "absent_step");
  refused(make({ output: "absent_output" }), "org/child", "entry 3 (add-output)", "absent_output");
  refused(make({ step: "work" }), "org/child", "entry 3 (add-output)", "not the flow's end");
  // The end already declares 'done' when the output is not omitted first.
  refused(
    () => generateCopy(child(), group([entry("add-output", { step: "end", from: "pub", output: "done" })])),
    "org/child",
    "entry 1 (add-output)",
    "already declares",
  );
});

// --- omit-input on a start step ---------------------------------------------

test("(3089) omit-input on a start step removes every trace of the input", () => {
  const made = generateCopy(child(), group([entry("omit-step", { step: "pub" }), entry("omit-input", { step: "start", input: "b" })]));
  const start = made.$referenced_components["p-start"];
  assert.deepEqual(start.inputs.map((i) => i.title), ["a"]);
  assert.deepEqual(start.outputs.map((i) => i.title), ["a"]);
  assert.deepEqual(made.inputs.map((i) => i.title), ["a"]);
  assert.deepEqual(start.metadata.cinatra, { required: ["a"], inputTitles: { a: "A" } });
  assert.ok(!JSON.stringify(start).includes('"b"'), "the start still names b");
  assert.ok(!made.data_flow_connections.some((e) => e.source_output === "b"), "a data edge still leaves through b");
});

test("(3089) omit-input on a start step that declares no outputs or metadata removes the input from the start and the flow", () => {
  const source = child();
  delete source.$referenced_components.start.outputs;
  delete source.$referenced_components.start.metadata;
  const made = generateCopy(source, group([entry("omit-step", { step: "pub" }), entry("omit-input", { step: "start", input: "b" })]));
  assert.deepEqual(made.$referenced_components["p-start"].inputs.map((i) => i.title), ["a"]);
  assert.deepEqual(made.inputs.map((i) => i.title), ["a"]);
});

test("(3089) omit-input on a step that is not the start stays as it was: the step's input and the edges into it", () => {
  const made = generateCopy(child(), group([entry("omit-input", { step: "pub", input: "r" })]));
  assert.deepEqual(made.$referenced_components["p-pub"].inputs.map((i) => i.title), ["b"]);
  assert.ok(!made.data_flow_connections.some((e) => e.name === "p-work_to_pub_r"));
  assert.deepEqual(made.$referenced_components["p-start"], generateCopy(child(), group([])).$referenced_components["p-start"]);
  assert.deepEqual(made.$referenced_components["p-work"].outputs, [R_DECL, R2_DECL], "the source's output is kept");
});

test("(3089) omit-input on a start step refuses an input the start or the flow does not have", () => {
  refused(() => generateCopy(child(), group([entry("omit-input", { step: "start", input: "zz" })])), "org/child", "(omit-input)", "zz");
  const source = child();
  source.inputs = source.inputs.filter((i) => i.title !== "b");
  refused(() => generateCopy(source, group([entry("omit-input", { step: "start", input: "b" })])), "org/child", "(omit-input)", "flow input 'b'");
});

test("(3089) only the delivery group uses omit-input on a start step, and its copy keeps no trace of the sender", () => {
  const onStart = [];
  for (const group of loadList()) {
    const source = loadChild(group);
    for (const declared of group.declared.filter((e) => e.kind === "omit-input")) {
      if (source.$referenced_components[declared.step]?.component_type === "StartNode") onStart.push(`${group.copyId} ${declared.input}`);
    }
  }
  assert.deepEqual(onStart, ["email-delivery-subflow senderEmail"]);
  const committed = JSON.parse(readFileSync(path.join(ROOT, "cinatra", "oas.json"), "utf8")).$referenced_components["email-delivery-subflow"];
  assert.equal(JSON.stringify(committed).includes("senderEmail"), false, "the committed delivery copy still names the sender");
});

// --- the dangling reference rule ---------------------------------------------

test("(3089) a copy whose steps name an input or an output they do not have is refused", () => {
  // pub renders {{ b }} and its card row names b: leaving b out of pub leaves both names behind.
  refused(
    () => generateCopy(child(), group([entry("omit-input", { step: "pub", input: "b" })])),
    "org/child",
    "names what its steps do not have",
    "p-pub row B names input b",
    "p-pub renders b",
  );
  // The start's metadata names an input the start does not have.
  refused(
    () => generateCopy(child(), group([entry("copy-value", { step: "start", path: "metadata.cinatra.hidden", value: ["zz"] })])),
    "hidden names zz",
  );
  // The flow's inputs differ from the start's.
  const extra = child();
  extra.inputs.push({ title: "c", type: "string" });
  refused(() => generateCopy(extra, group([])), "the flow's inputs");
  // A data edge names an output its source does not have.
  const edge = child();
  edge.data_flow_connections[2].source_output = "zz";
  refused(() => generateCopy(edge, group([])), "has no zz");
});

test("(3089) a step that declares no inputs takes the names its templates render", () => {
  const source = child();
  delete source.$referenced_components.work.inputs;
  assert.doesNotThrow(() => generateCopy(source, group([])));
  source.data_flow_connections.push(dataEdge("start", "b", "work", "b"));
  refused(() => generateCopy(source, group([])), "p-work has no b");
});

// --- a branch edge (cinatra-ai/cinatra#5107) -------------------------------------

/**
 * The small child with a check in front of the publishing step: work -> check (a branching step) -> on ok pub, on
 * default the refusal ending `refused` -> end. Cutting `pub` out leaves the check's ok branch without an edge; a
 * control-edge with a `branch` joins it to the end, and the default branch and its ending are carried as they are.
 */
function branchChild() {
  const source = child();
  const rc = source.$referenced_components;
  rc.check = { component_type: "BranchingNode", id: "check", name: "check", inputs: [{ title: "verdict", type: "string" }], outputs: [], branches: ["default", "ok"], mapping: { ok: "ok" } };
  rc.refused = { component_type: "OutputMessageNode", id: "refused", name: "refused", inputs: [], message: "Refused." };
  source.nodes.splice(2, 0, { $component_ref: "check" }, { $component_ref: "refused" });
  source.control_flow_connections = [
    source.control_flow_connections[0],
    { component_type: "ControlFlowEdge", name: "work_to_check", from_node: { $component_ref: "work" }, to_node: { $component_ref: "check" } },
    { component_type: "ControlFlowEdge", name: "check_to_pub", from_node: { $component_ref: "check" }, from_branch: "ok", to_node: { $component_ref: "pub" } },
    { component_type: "ControlFlowEdge", name: "check_to_refused", from_node: { $component_ref: "check" }, from_branch: "default", to_node: { $component_ref: "refused" } },
    { component_type: "ControlFlowEdge", name: "refused_to_end", from_node: { $component_ref: "refused" }, to_node: { $component_ref: "end" } },
    source.control_flow_connections[2],
  ];
  source.data_flow_connections.push(dataEdge("work", "r2", "check", "verdict"));
  return source;
}
const branchEnd = (more = {}) => entry("control-edge", { from: "check", branch: "ok", to: "end", ...more });

test("(5107) a control-edge with a branch joins a branching step's free branch to the end; its other branch and ending are carried", () => {
  const source = branchChild();
  const made = generateCopy(source, group(cut(branchEnd())));
  const edges = made.control_flow_connections.map((e) => [refOf(e.from_node), e.from_branch ?? null, refOf(e.to_node)]);
  assert.deepEqual(edges, [
    ["p-start", null, "p-work"],
    ["p-work", null, "p-check"],
    ["p-check", "default", "p-refused"],
    ["p-refused", null, "p-end"],
    ["p-check", "ok", "p-end"],
  ]);
  assert.deepEqual(made.control_flow_connections.at(-1), {
    component_type: "ControlFlowEdge",
    name: "p-check_to_end",
    from_node: { $component_ref: "p-check" },
    from_branch: "ok",
    to_node: { $component_ref: "p-end" },
  });
  assert.deepEqual(source, branchChild(), "the child is changed");
  // An edge without a branch is written as before: no from_branch key.
  const plain = generateCopy(child(), group(cut(entry("control-edge", { from: "work", to: "end" }))));
  assert.equal(Object.hasOwn(plain.control_flow_connections.at(-1), "from_branch"), false);
});

test("(5107) a control-edge refuses a branch the step does not declare and a branch an edge already leaves on", () => {
  const source = branchChild();
  refused(() => generateCopy(source, group(cut(branchEnd({ branch: "maybe" })))), "declared entry 3", "declares no branch 'maybe'");
  refused(() => generateCopy(source, group(cut(branchEnd({ branch: "default" })))), "an edge already leaves 'check' on its branch 'default'");
  refused(() => generateCopy(source, group(cut(branchEnd({ from: "work" })))), "declares no branch 'ok'");
});

test("(5107) a control-edge refuses a branch that is not a text: a number, null, an object, a list", () => {
  for (const branch of [1, 0, null, { name: "ok" }, ["ok"]]) {
    refused(() => generateCopy(branchChild(), group(cut(branchEnd({ branch })))), "declared entry 3", "the branch is not a text");
  }
});

test("(5107) a control-edge refuses an empty branch, which names no branch", () => {
  const source = branchChild();
  // A step that declares the empty name still gets no edge on it: the refusal comes before the step's branches are read.
  source.$referenced_components.check.branches.push("");
  refused(() => generateCopy(source, group(cut(branchEnd({ branch: "" })))), "declared entry 3", "the branch is empty, which names no branch");
});

test("(5107) two branches of one step that converge on one target are both kept, each with its own name", () => {
  // The default branch goes to the end itself (no refusal ending); cutting the publishing step needs check.ok -> end too.
  const source = branchChild();
  const edges = source.control_flow_connections;
  edges.splice(edges.findIndex((e) => e.name === "check_to_refused"), 1, {
    component_type: "ControlFlowEdge", name: "check_to_end", from_node: { $component_ref: "check" }, from_branch: "default", to_node: { $component_ref: "end" },
  });
  edges.splice(edges.findIndex((e) => e.name === "refused_to_end"), 1);
  source.nodes = source.nodes.filter((n) => refOf(n) !== "refused");
  delete source.$referenced_components.refused;
  const made = generateCopy(source, group(cut(branchEnd())));
  const fromCheck = made.control_flow_connections.filter((e) => refOf(e.from_node) === "p-check");
  assert.deepEqual(fromCheck.map((e) => [e.from_branch, refOf(e.to_node), e.name]), [
    ["default", "p-end", "p-check_to_end"],
    ["ok", "p-end", "p-check_ok_to_end"],
  ]);
  const names = [...made.control_flow_connections, ...made.data_flow_connections].map((e) => e.name);
  assert.equal(new Set(names).size, names.length, "two edges share a name");
  // The same edge twice is still refused: one step, one branch, one target. Without a branch, the edge it duplicates is
  // the unbranched one between the same two steps.
  refused(() => generateCopy(source, group(cut(branchEnd(), branchEnd()))), "declared entry 4", "an edge already leaves 'check' on its branch 'ok'");
  refused(
    () => generateCopy(child(), group(cut(entry("control-edge", { from: "work", to: "end" }), entry("control-edge", { from: "work", to: "end" })))),
    "declared entry 4",
    "the control edge 'work' to 'end' already exists",
  );
  // An unbranched edge whose plain name another edge already carries is refused rather than written twice under it.
  const named = child();
  named.data_flow_connections.push({ ...dataEdge("work", "r", "end", "x"), name: "work_to_end" });
  refused(() => generateCopy(named, group(cut(entry("control-edge", { from: "work", to: "end" })))), "declared entry 3", "an edge of the flow is already named 'work_to_end'");
});

test("(5107) --write carries the branch edge into the parent's copy, and --check names the copy when its branch edge drifts", () => {
  const source = branchChild();
  const g = group(cut(branchEnd()), { copyId: "copy" });
  const flow = generateFlow(parent(), [g], [source]);
  const text = writeCopies(serialize(parent()), flow, [g]);
  assert.deepEqual(checkFlowText(text, [g], [source]), []);
  const copyEdges = JSON.parse(text).$referenced_components.copy.control_flow_connections;
  assert.ok(copyEdges.some((e) => e.from_branch === "ok" && refOf(e.to_node) === "p-end"), "the ok branch does not reach the copy's end");
  assert.ok(copyEdges.some((e) => e.from_branch === "default" && refOf(e.to_node) === "p-refused"), "the refusal ending is not carried");
  for (const drift of [
    (edge) => delete edge.from_branch,
    (edge) => (edge.from_branch = "default"),
    (edge) => (edge.to_node.$component_ref = "p-refused"),
  ]) {
    const changed = JSON.parse(text);
    drift(changed.$referenced_components.copy.control_flow_connections.find((e) => e.from_branch === "ok"));
    assert.match(checkFlowText(serialize(changed), [g], [source]).join(), /copy differs from its child/);
  }
});

// --- hoist --------------------------------------------------------------------

const parent = () => ({
  component_type: "Flow",
  id: "parent",
  nodes: [{ $component_ref: "start" }, { $component_ref: "run_copy" }, { $component_ref: "publish" }],
  control_flow_connections: [],
  data_flow_connections: [],
  $referenced_components: {
    start: { component_type: "StartNode", id: "start", name: "start" },
    run_copy: { component_type: "FlowNode", id: "run_copy", subflow: { $component_ref: "copy" } },
    copy: { component_type: "Flow", id: "stale" },
  },
});
const hoistGroup = (hoist = [{ step: "pub", as: "publish", declared: [] }], declared = cut(entry("control-edge", { from: "work", to: "end" }))) =>
  group(declared, { hoist });

test("(3089) a hoist writes the child step into the parent under its new id, verbatim, and --write and --check carry it", () => {
  const source = child();
  const g = hoistGroup();
  const [hoisted] = generateHoists(source, g);
  const expected = { ...clone(source.$referenced_components.pub), id: "publish" };
  assert.equal(hoisted.as, "publish");
  assert.equal(serialize(hoisted.node), serialize(expected));
  assert.deepEqual(source, child(), "the child is changed");

  const before = parent();
  const flow = generateFlow(before, [g], [source]);
  assert.equal(serialize(flow.$referenced_components.publish), serialize(expected));
  // The parent keeps its own nodes and edges: the generator adds none.
  assert.deepEqual(flow.nodes, before.nodes);
  assert.deepEqual(flow.control_flow_connections, []);
  assert.deepEqual(flow.data_flow_connections, []);
  assert.equal(Object.hasOwn(flow.$referenced_components.copy.$referenced_components, "p-pub"), false);

  // --write inserts it once and a second run changes nothing; --check reads the result as current.
  const text = serialize(before);
  const first = writeCopies(text, flow, [g]);
  assert.equal(first, serialize(flow), "--write does not write what --check compares against");
  const second = writeCopies(first, generateFlow(JSON.parse(first), [g], [source]), [g]);
  assert.equal(second, first, "a second run changed the text");
  // A stale hoisted component (one this hoist recorded as written) is replaced in its place, and bytes outside it are kept.
  const stale = JSON.parse(first);
  stale.$referenced_components.publish.name = "stale";
  stale.$referenced_components.after = { id: "after" };
  const staleGroup = { ...g, hoist: [{ ...g.hoist[0], blob: gitBlobSha(Buffer.from(serialize(stale.$referenced_components.publish))) }] };
  const staleText = serialize(stale).replace('"component_type": "Flow"', '"component_type":  "Flow"');
  assert.notEqual(staleText, serialize(stale), "the probe changed nothing");
  const rewritten = writeCopies(staleText, generateFlow(stale, [staleGroup], [source]), [staleGroup]);
  assert.ok(rewritten.startsWith('{\n  "component_type":  "Flow"'), "--write rewrote bytes outside the hoisted component");
  assert.equal(JSON.parse(rewritten).$referenced_components.publish.name, "Publish");
  assert.deepEqual(Object.keys(JSON.parse(rewritten).$referenced_components), ["start", "run_copy", "copy", "publish", "after"]);
});

test("(3089) a hoist applies only the differences its own list names", () => {
  const g = hoistGroup([
    { step: "pub", as: "pub", declared: [entry("copy-value", { step: "pub", path: "data.tool", value: "other_tool" })] },
  ]);
  const [hoisted] = generateHoists(child(), g);
  assert.equal(hoisted.node.data.tool, "other_tool");
  assert.equal(hoisted.node.id, "pub");
  refused(
    () => generateHoists(child(), hoistGroup([{ step: "pub", as: "pub", declared: [entry("omit-step", { step: "pub" })] }])),
    "org/child",
    "hoist 1",
    "(omit-step)",
  );
  refused(
    () => generateHoists(child(), hoistGroup([{ step: "pub", as: "pub", declared: [{ ...entry("omit-key", { step: "pub", path: "url" }), reason: " " }] }])),
    "hoist 1",
    "no reason",
  );
  // A hoisted step whose own card row would name an input it does not have is refused.
  refused(
    () =>
      generateHoists(
        child(),
        hoistGroup([{ step: "pub", as: "pub", declared: [entry("copy-value", { step: "pub", path: "metadata.cinatra.publishRows", value: [{ label: "Z", input: "zz" }] })] }]),
      ),
    "hoist 1",
    "row Z names input zz",
  );
});

test("(3089) a hoist refuses an absent step, a step kept in the copy, and an id that collides in the parent", () => {
  refused(() => generateHoists(child(), hoistGroup([{ step: "absent_step", as: "x", declared: [] }])), "org/child", "hoist 1", "absent_step");
  refused(() => generateCopy(child(), hoistGroup(undefined, [])), "org/child", "hoist 1", "kept in the copy");
  refused(() => generateHoists(child(), hoistGroup(undefined, [])), "org/child", "hoist 1", "kept in the copy");
  // The parent's own start, another kind of step, under the hoist's id.
  refused(() => generateFlow(parent(), [hoistGroup([{ step: "pub", as: "start", declared: [] }])], [child()]), "org/child", "hoist 1", "collides");
  // A hand-authored step of the same kind under the hoist's id, with other content.
  const handAuthored = parent();
  handAuthored.$referenced_components.publish = { component_type: "ApiNode", id: "publish", name: "Hand-authored", url: "x", http_method: "POST" };
  refused(() => generateFlow(handAuthored, [hoistGroup()], [child()]), "org/child", "hoist 1", "collides", "'publish'");
  // The copy itself.
  refused(() => generateFlow(parent(), [hoistGroup([{ step: "pub", as: "copy", declared: [] }])], [child()]), "hoist 1", "collides");
  // Two hoists under one id.
  refused(
    () => generateHoists(child(), hoistGroup([{ step: "pub", as: "x", declared: [] }, { step: "pub", as: "x", declared: [] }])),
    "hoist 2",
    "more than once",
  );
  refused(() => generateHoists(child(), hoistGroup([{ step: "pub", as: "", declared: [] }])), "hoist 1");
});

// --- end to end: the delivery pack at its merged commit -----------------------

const DELIVERY = "cinatra-ai/email-delivery-agent";
const shape = (kind, fields) => ({ child: DELIVERY, kind, ...fields });

/** The steps of the delivery pack's test email (cinatra-ai/cinatra#4860), in their order on the road. */
const TEST_STEPS = [
  "test_address_gate",
  "test_address_wrap",
  "test_address_check",
  "test_address_branch",
  "test_address_refuse",
  "test_address_refused",
  "test_send",
  "test_items_used",
  "test_sent_wrap",
  "test_sent_check",
  "test_sent_branch",
  "test_sent_refuse",
  "test_sent_refused",
  "test_confirm_gate",
  "test_confirm_wrap",
  "test_confirm_check",
  "test_confirm_branch",
  "test_confirm_refuse",
  "test_confirm_refused",
];

/** The delivery group's entries, reasons aside, and its hoist. */
const DELIVERY_SHAPE = [
  shape("omit-flow-key", { key: "description" }),
  shape("omit-flow-key", { key: "metadata" }),
  shape("omit-step", { step: "delivery_summary" }),
  ...TEST_STEPS.map((step) => shape("omit-step", { step })),
  shape("omit-step", { step: "send" }),
  shape("omit-step", { step: "read_items_used" }),
  ...["sendItems", "decisionUsedWhole"].map((output) => shape("omit-output", { step: "end", output })),
  shape("omit-input", { step: "start", input: "senderEmail" }),
  ...["recipients", "emailBodies", "callToAction"].map((output) => shape("add-output", { step: "end", from: "resolve_send", output })),
  ...["recipients", "emailBodies", "callToAction"].map((output) => shape("data-edge", { from: "resolve_send", to: "end", output, input: output })),
  ...[
    "sender_given_wrap", "sender_given", "sender_given_branch", "sender_list", "sender_rows_wrap", "sender_rows",
    "sender_rows_branch", "sender_gate", "sender_wrap", "sender_value", "sender_branch", "sender_refuse", "sender_refused",
  ].map((step) => shape("omit-step", { step })),
  shape("control-edge", { from: "start", to: "file_ref_wrap" }),
  shape("control-edge", { from: "resolve_send_branch", branch: "ok", to: "end" }),
];

/** The committed delivery group of scripts/embedded-copies.json. */
const deliveryGroup = loadList().find((group) => group.copyId === "email-delivery-subflow");

test("(3089) the committed delivery snapshot and group give exactly the delivery pack's steps and the committed flow", () => {
  assert.equal(deliveryGroup.repository, DELIVERY);
  assert.equal(deliveryGroup.commit, "ef4fb440878e51928c0ef8672a439144ffe75609");
  assert.equal(deliveryGroup.blob, "06e1f401067baadae903580aba09aaae053ccbad");
  const source = readFileSync(path.join(ROOT, deliveryGroup.snapshot));
  assert.equal(gitBlobSha(source), deliveryGroup.blob, "the snapshot is not the delivery flow at 0d4e313");
  const deliveryChild = loadChild(deliveryGroup);
  const subflowText = fixture("email-outreach-delivery-subflow.json");
  const sendText = fixture("email-outreach-delivery-send.json");
  assert.equal(gitBlobSha(Buffer.from(subflowText)), "27523e302825a6c510dbc460f6db340304565efc");
  assert.equal(gitBlobSha(Buffer.from(sendText)), "f92cf77bd8490fbb1e1d2ffcec6227e3f4e09882");
  assert.equal(deliveryGroup.declared.length, 48);
  assert.deepEqual(deliveryGroup.declared.map(({ reason, ...rest }) => rest), DELIVERY_SHAPE);
  assert.ok(deliveryGroup.declared.every((entry) => typeof entry.reason === "string" && entry.reason.trim() !== ""));
  assert.deepEqual(deliveryGroup.hoist, [
    { step: "test_address_gate", as: "test_address_gate", declared: [], blob: "e612b87977f33c5fc1af11d32268986128307ecf" },
    { step: "test_address_wrap", as: "test_address_wrap", declared: [], blob: "343e0d01503299c505a808f52baeb942e7cb9977" },
    { step: "test_address_check", as: "test_address_check", declared: [], blob: "9700170b9b8c7f2585fbd030394e1c51c243050f" },
    { step: "test_address_branch", as: "test_address_branch", declared: [], blob: "0d899cdefd3eaa7220956b377de962ee817756af" },
    { step: "test_address_refuse", as: "test_address_refuse", declared: [], blob: "d76b140cc56fa0ce073e5aef9be4fad280c1f6e9" },
    { step: "test_address_refused", as: "test_address_refused", declared: [], blob: "a5fa2723b08fd474256ca549f45b9223ca6ec2a1" },
    { step: "test_send", as: "test_send", declared: [], blob: "0bd8c457e2d797edd506d1562d942b555d615620" },
    { step: "test_items_used", as: "test_items_used", declared: [], blob: "c1cd26fed1ccd8c14290a758945a0a40f50eab7c" },
    { step: "test_sent_wrap", as: "test_sent_wrap", declared: [], blob: "50cf93811fb6139567cbd0b40370101b9d9739c7" },
    { step: "test_sent_check", as: "test_sent_check", declared: [], blob: "f080e87c2b603bce6a94e72003e2fd853e9245df" },
    { step: "test_sent_branch", as: "test_sent_branch", declared: [], blob: "940e05190e908fd787dac3e727af98578331ab02" },
    { step: "test_sent_refuse", as: "test_sent_refuse", declared: [], blob: "fb9ecb4405feb7b509a9ce2aad35ab208b2f2566" },
    { step: "test_sent_refused", as: "test_sent_refused", declared: [], blob: "759b05091bd35b3e1210c41ddfeed3fc7b4bb2fd" },
    { step: "test_confirm_gate", as: "test_confirm_gate", declared: [], blob: "5b72661bb48b0be71e2d0e34b153e8f2c7366a9d" },
    { step: "test_confirm_wrap", as: "test_confirm_wrap", declared: [], blob: "fad8f15a97a090e45fca544715fb724ba3f7210b" },
    { step: "test_confirm_check", as: "test_confirm_check", declared: [], blob: "1514b3bd0a46777afee7aaab1de8dec5a95316e3" },
    { step: "test_confirm_branch", as: "test_confirm_branch", declared: [], blob: "cf63b23e022eb457b4657865e6f23e4b3c02e13d" },
    { step: "test_confirm_refuse", as: "test_confirm_refuse", declared: [], blob: "4be34659fe015171e99a19984ddd284e093bcc80" },
    { step: "test_confirm_refused", as: "test_confirm_refused", declared: [], blob: "b66b5fe6307093e570214a10b8878ed8064b6673" },
    { step: "send", as: "send", declared: [], blob: "f92cf77bd8490fbb1e1d2ffcec6227e3f4e09882" },
    { step: "read_items_used", as: "read_items_used", declared: [], blob: "7ffc8c39211a40a0ca5443a6fd00a3c64badfb32" },
  ]);

  assert.equal(serialize(withoutRecord(generateCopy(deliveryChild, deliveryGroup))), subflowText);
  const hoists = generateHoists(deliveryChild, deliveryGroup);
  assert.deepEqual(hoists.map((h) => h.as), [...TEST_STEPS, "send", "read_items_used"]);
  const hoisted = Object.fromEntries(hoists.map((h) => [h.as, h.node]));
  assert.equal(serialize(hoisted.send), sendText);
  // The read step and every step of the test email are the delivery flow's own, byte for byte.
  for (const id of [...TEST_STEPS, "read_items_used"]) assert.equal(serialize(hoisted[id]), serialize(deliveryChild.$referenced_components[id]), id);

  // Through the parent: the committed outreach flow carries the copy in place and the send at its top level.
  const outreach = JSON.parse(readFileSync(path.join(ROOT, "cinatra", "oas.json"), "utf8"));
  assert.equal(Object.hasOwn(outreach.$referenced_components, "send"), true);
  assert.equal(serialize(withoutRecord(outreach.$referenced_components["email-delivery-subflow"])), subflowText);
  assert.equal(serialize(outreach.$referenced_components.send), sendText);
  for (const id of [...TEST_STEPS, "send", "read_items_used"]) {
    assert.equal(serialize(outreach.$referenced_components[id]), serialize(hoisted[id]), id);
    assert.ok(outreach.nodes.some((node) => refOf(node) === id), `the parent does not list ${id} among its nodes`);
  }
  const flow = generateFlow(outreach, [deliveryGroup], [deliveryChild]);
  assert.equal(serialize(withoutRecord(flow.$referenced_components["email-delivery-subflow"])), subflowText);
  assert.equal(serialize(flow.$referenced_components.send), sendText);
  assert.deepEqual(flow.nodes, outreach.nodes, "the generator changed the parent's nodes");
});

test("(3089) a hoist does not overwrite the outreach flow's own hand-authored step of the same kind", () => {
  const deliveryChild = loadChild(deliveryGroup);
  const outreach = JSON.parse(readFileSync(path.join(ROOT, "cinatra", "oas.json"), "utf8"));
  assert.equal(outreach.$referenced_components.context_setup.component_type, "ApiNode");
  const onto = { ...deliveryGroup, hoist: [{ step: "send", as: "context_setup", declared: [] }] };
  refused(() => generateFlow(outreach, [onto], [deliveryChild]), DELIVERY, "hoist 1", "collides", "'context_setup'");
});

test("(3089) a re-run after a child change replaces the hoist's own earlier output, which --write records", () => {
  const g = hoistGroup();
  const first = writeCopies(serialize(parent()), generateFlow(parent(), [g], [child()]), [g]);
  const recorded = recordHoists([g], [child()]);
  assert.equal(recorded[0].hoist[0].blob, gitBlobSha(Buffer.from(serialize(JSON.parse(first).$referenced_components.publish))));
  assert.equal(Object.hasOwn(g.hoist[0], "blob"), false, "the list passed in is changed");
  assert.deepEqual(hoistRecordProblems(JSON.parse(first), recorded), []);
  assert.match(hoistRecordProblems(JSON.parse(first), [g]).join(), /hoist 'publish' records no blob/);

  const changed = child();
  changed.$referenced_components.pub.name = "Publish now";
  // Without the record the earlier output cannot be told from a hand-authored step: refused.
  refused(() => generateFlow(JSON.parse(first), [g], [changed]), "hoist 1", "collides");
  // With it, the earlier output is replaced in its place.
  const second = writeCopies(first, generateFlow(JSON.parse(first), recorded, [changed]), recorded);
  assert.equal(JSON.parse(second).$referenced_components.publish.name, "Publish now");
  const rerecorded = recordHoists(recorded, [changed]);
  assert.notEqual(rerecorded[0].hoist[0].blob, recorded[0].hoist[0].blob);
  assert.deepEqual(hoistRecordProblems(JSON.parse(second), rerecorded), []);
  assert.match(hoistRecordProblems(JSON.parse(second), recorded).join(), /hoist 'publish' records blob/);
});

test("(3089) a hoist appended after a last component with a non-ASCII id is written as --check reads it", () => {
  const before = parent();
  before.$referenced_components["dé"] = { id: "dé" };
  const g = hoistGroup();
  const text = serialize(before);
  assert.ok(text.includes('"d\\u00e9": {'));
  const first = writeCopies(text, generateFlow(before, [g], [child()]), [g]);
  assert.equal(first, serialize(generateFlow(JSON.parse(first), [g], [child()])), "--check does not accept what --write wrote");
  assert.equal(writeCopies(first, generateFlow(JSON.parse(first), [g], [child()]), [g]), first, "a second run changed the text");
  // A text that writes the id unescaped is found too, and keeps its own bytes.
  const raw = text.replace('"d\\u00e9": {', '"dé": {');
  const fromRaw = writeCopies(raw, generateFlow(before, [g], [child()]), [g]);
  assert.equal(fromRaw, first.replace('"d\\u00e9": {', '"dé": {'), "the unescaped key or the new member's layout changed");
  assert.match(fromRaw, /\n    "publish": \{\n      "component_type": "ApiNode"/);
});

test("(3089) each of the delivery group's entries is needed: leaving one out changes or refuses the copy", () => {
  const deliveryChild = loadChild(deliveryGroup);
  const subflowText = fixture("email-outreach-delivery-subflow.json");
  for (const [at] of deliveryGroup.declared.entries()) {
    const fewer = { ...deliveryGroup, declared: deliveryGroup.declared.filter((_, i) => i !== at) };
    let text = null;
    try {
      text = serialize(withoutRecord(generateCopy(deliveryChild, fewer)));
    } catch {
      continue;
    }
    assert.notEqual(text, subflowText, `entry ${at + 1} changes nothing`);
  }
});

// --- id-bound fields and own names ----------------------------------------------

/** The small child with one filing step `file_a` (its data an object, or a text when `text` is set). */
function filingChild(text = null) {
  const source = child();
  const data = { tool: "artifact_materialize", input: { content: "{{ a }}", node_id: "file_a" } };
  source.$referenced_components.file_a = {
    component_type: "ApiNode",
    id: "file_a",
    name: "file_a",
    url: "{{CINATRA_BASE_URL}}/api/file",
    http_method: "POST",
    data: text ?? data,
    inputs: [{ title: "a", type: "string" }],
    outputs: [],
  };
  return source;
}
const fileGroup = (as) =>
  group([entry("omit-step", { step: "file_a" })], { hoist: [{ step: "file_a", as, declared: [] }] });

test("(3089) a hoisted filing step under a new id carries the new id into its node_id and its id-named name", () => {
  const [hoisted] = generateHoists(filingChild(), fileGroup("top_file"));
  assert.equal(hoisted.node.id, "top_file");
  assert.equal(hoisted.node.name, "top_file");
  assert.equal(hoisted.node.data.input.node_id, "top_file");
  // A text-form filing step keeps every byte but the node_id token.
  const text = '{\r\n  "tool": "artifact_materialize",\t"input": {"node_id": "file_a", "n": 1.50}\r\n}';
  const [fromText] = generateHoists(filingChild(text), fileGroup("top_file"));
  assert.equal(fromText.node.data, text.replace('"file_a"', '"top_file"'));
});

test("(3089) a hoist under the child's own id changes nothing but the id, byte for byte", () => {
  const escaped = '{"tool": "artifact_materialize", "input": {"node_id": "file\\u005fa"}}';
  const source = filingChild(escaped);
  const [hoisted] = generateHoists(source, fileGroup("file_a"));
  assert.equal(serialize(hoisted.node), serialize(source.$referenced_components.file_a));
});

test("(3089) a hoist under the id __proto__ is an own component of the parent, written and checked", () => {
  const g = group(cut(entry("control-edge", { from: "work", to: "end" })), { hoist: [{ step: "pub", as: "__proto__", declared: [] }] });
  const before = parent();
  const flow = generateFlow(before, [g], [child()]);
  const rc = flow.$referenced_components;
  assert.ok(Object.hasOwn(rc, "__proto__"), "the hoist is not an own component");
  assert.equal(Object.getPrototypeOf(rc), Object.prototype, "the components' prototype changed");
  assert.equal(rc.__proto__.id, "__proto__");
  const first = writeCopies(serialize(before), flow, [g]);
  assert.equal(first, serialize(flow));
  assert.ok(Object.hasOwn(JSON.parse(first).$referenced_components, "__proto__"));
  assert.equal(writeCopies(first, generateFlow(JSON.parse(first), [g], [child()]), [g]), first);
});

test("(3089) a step named __proto__ is hoisted, and absent names such as constructor are refused as absent", () => {
  const source = JSON.parse(JSON.stringify(child()).replaceAll('"pub"', '"__proto__"'));
  assert.ok(Object.hasOwn(source.$referenced_components, "__proto__"));
  const g = group([entry("omit-step", { step: "__proto__" }), entry("omit-output", { step: "end", output: "done" })], {
    hoist: [{ step: "__proto__", as: "top", declared: [] }],
  });
  const [hoisted] = generateHoists(source, g);
  assert.equal(hoisted.node.id, "top");
  assert.equal(hoisted.node.name, "Publish");
  for (const name of ["constructor", "hasOwnProperty", "__proto__"]) {
    refused(
      () => generateCopy(child(), group(cut(entry("add-output", { step: "end", from: name, output: "r" })))),
      `step '${name}' is absent`,
    );
    refused(() => generateHoists(child(), group([], { hoist: [{ step: name, as: "x", declared: [] }] })), `step '${name}' is absent`);
    const edge = child();
    edge.data_flow_connections[2].source_node = { $component_ref: name };
    refused(() => generateCopy(edge, group([])), "joins a step that is absent");
  }
});

test("(3089) a hoist's add-value under the key __proto__ stores an own member", () => {
  const g = hoistGroup([
    { step: "pub", as: "pub", declared: [entry("add-value", { step: "pub", path: "metadata.cinatra.__proto__", value: { x: 1 } })] },
  ]);
  const [hoisted] = generateHoists(child(), g);
  assert.ok(Object.hasOwn(hoisted.node.metadata.cinatra, "__proto__"));
  assert.equal(Object.getPrototypeOf(hoisted.node.metadata.cinatra), Object.prototype);
  assert.match(serialize(hoisted.node), /"__proto__": \{/);
});

test("(3089) omit-input on a start step removes an input named __proto__ from the start's own maps and lists", () => {
  const source = JSON.parse(JSON.stringify(child()).replaceAll('"b"', '"__proto__"'));
  const meta = source.$referenced_components.start.metadata.cinatra;
  assert.ok(Object.hasOwn(meta.inputTitles, "__proto__"));
  const made = generateCopy(source, group([entry("omit-step", { step: "pub" }), entry("omit-input", { step: "start", input: "__proto__" })]));
  const start = made.$referenced_components["p-start"];
  assert.deepEqual(start.metadata.cinatra, { required: ["a"], inputTitles: { a: "A" } });
  assert.deepEqual(made.inputs.map((i) => i.title), ["a"]);
});

// --- the write and check path: key order, line ends, duplicate keys ----------------

test("(3089) an id the generator creates may not be an array-index key, which JavaScript orders first", () => {
  for (const as of ["0", "1", "42", "4294967294"]) {
    refused(() => generateHoists(child(), hoistGroup([{ step: "pub", as, declared: [] }])), "org/child", "hoist 1", "array index");
  }
  // Not an index: a leading zero, a sign, a fraction, 2^32 - 1 and above.
  for (const as of ["01", "-1", "1.0", "4294967295", "1e3", " 1"]) {
    assert.doesNotThrow(() => generateHoists(child(), hoistGroup([{ step: "pub", as, declared: [] }])), as);
  }
  refused(() => generateCopy(child(), group([entry("rename-step", { step: "work", to: "7" })])), "org/child", "(rename-step)", "array index");
  // A prefix that makes a step id an index: prefix "9" and a child step "0".
  const numbered = JSON.parse(JSON.stringify(child()).replaceAll('"work"', '"0"'));
  refused(() => generateCopy(numbered, { ...group([]), prefix: "9" }), "org/child", "'90'", "array index");
});

test("(3089) --check names a flow text that is not in the generator's serialization: CR line ends, no final newline, trailing spaces, duplicate keys", () => {
  const g = hoistGroup();
  const recorded = recordHoists([g], [child()]);
  const good = writeCopies(serialize(parent()), generateFlow(parent(), recorded, [child()]), recorded);
  assert.deepEqual(checkFlowText(good, recorded, [child()]), []);
  for (const [label, text] of [
    ["CRLF", good.replaceAll("\n", "\r\n")],
    ["no final newline", good.trimEnd()],
    ["trailing spaces", good.replace('"parent",\n', '"parent",  \n')],
    ["a duplicate key", good.replace('"id": "parent",', '"id": "parent",\n  "id": "parent",')],
  ]) {
    assert.match(checkFlowText(text, recorded, [child()]).join(), /not written in the generator's serialization/, label);
  }
  assert.match(checkFlowText(good, [g], [child()]).join(), /records no blob/);
});

test("(3089) --write refuses a flow text with CR line ends or a written id or its components written twice", () => {
  const g = hoistGroup();
  const flow = generateFlow(parent(), [g], [child()]);
  const text = serialize(parent());
  refused(() => writeCopies(text.replaceAll("\n", "\r\n"), flow, [g]), "CR");
  refused(
    () => writeCopies(text.replace('"copy": {', '"copy": {"id": "first"},\n    "copy": {'), flow, [g]),
    "'copy'",
    "more than once",
  );
  refused(
    () => writeCopies(text.replace('"$referenced_components": {', '"$referenced_components": {},\n  "$referenced_components": {'), flow, [g]),
    "'$referenced_components'",
    "more than once",
  );
});

test("(3089) --write records the hoists' blobs only into a list written in the serialization, changing nothing else", () => {
  const g = hoistGroup();
  const listText = serialize([g]);
  const recordedText = recordedListText(listText, [g], [child()]);
  assert.deepEqual(JSON.parse(recordedText), recordHoists([g], [child()]));
  assert.equal(recordedText, serialize(recordHoists([g], [child()])));
  assert.equal(recordedListText(recordedText, JSON.parse(recordedText), [child()]), recordedText, "a second run changed the list");
  refused(() => recordedListText(listText.replaceAll("\n", "\r\n"), [g], [child()]), LIST_PATH, "serialization");
  refused(() => recordedListText(listText.trimEnd(), [g], [child()]), LIST_PATH, "serialization");
});

// --- every step that renders text names only its own inputs -----------------------

test("(3089) omit-input of the drafting child's template step input is refused, naming the step and the name", () => {
  const list = loadList();
  const index = list.findIndex((g) => g.repository === "cinatra-ai/email-drafting-agent");
  const drafting = list[index];
  const source = loadChild(drafting);
  assert.equal(source.$referenced_components.check_inputs_predicate.component_type, "PluginTemplateNode");
  assert.doesNotThrow(() => generateCopy(source, drafting));
  const declared = [
    ...drafting.declared,
    { child: drafting.repository, kind: "omit-input", step: "check_inputs_predicate", input: "matches", reason: "probe" },
  ];
  refused(() => generateCopy(source, { ...drafting, declared }), drafting.repository, "email-drafting-agent__check_inputs_predicate renders matches");
});

/** The small child with one more step `tpl` of the given kind, taking `a` and `xs`, with one template text. */
function templated(text, kind = "PluginTemplateNode", field = "template") {
  const source = child();
  source.$referenced_components.tpl = {
    component_type: kind,
    id: "tpl",
    name: "tpl",
    inputs: [
      { title: "a", type: "string" },
      { title: "xs", type: "array" },
    ],
    outputs: [{ title: "output", type: "string" }],
  };
  const keys = field.split(".");
  let node = source.$referenced_components.tpl;
  for (const key of keys.slice(0, -1)) node = node[key] = /^\d+$/.test(keys[keys.indexOf(key) + 1]) ? [] : {};
  node[keys[keys.length - 1]] = text;
  return source;
}
/** The names a template reads that are no inputs of its step: generation must refuse it for those alone. */
const rendersOf = (text, kind, field) => {
  let got = null;
  assert.throws(
    () => generateCopy(templated(text, kind, field), group([])),
    (error) => {
      assert.ok(!error.message.includes("not supported"), `refused as unsupported: ${error.message}`);
      got = [...error.message.matchAll(/p-tpl renders (\S+?),/g)].map((m) => m[1]);
      return got.length > 0;
    },
    text,
  );
  return got;
};
/** A template whose names are all inputs of its step: generation succeeds and the copy names nothing it lacks. */
const accepts = (text, kind, field) => {
  const made = generateCopy(templated(text, kind, field), group([]));
  assert.deepEqual(danglingNames(made), [], text);
};
/** A template the generator does not read: generation refuses it, naming the step and the construct. */
const unsupported = (text, construct) =>
  refused(
    () => generateCopy(templated(text), group([])),
    "org/child",
    "p-tpl uses a template construct not supported by the copy generator:",
    construct,
  );

test("(3089) the names a template reads through if, elif, filters and attributes are its inputs", () => {
  assert.deepEqual(rendersOf("{% if m %}x{% endif %}"), ["m"]);
  assert.deepEqual(rendersOf("{% if a %}{% elif m == 'v' %}{% else %}{% endif %}"), ["m"]);
  assert.deepEqual(rendersOf("{{ y | tojson }}"), ["y"]);
  assert.deepEqual(rendersOf("{{ z.attr.deeper }}{{ a.k }}"), ["z"]);
  assert.deepEqual(rendersOf("{% if m and (m|length > 0) %}{% endif %}"), ["m"]);
  assert.deepEqual(rendersOf("{% if not m or n.s != 'x' %}{% endif %}"), ["m", "n"]);
  // pyagentspec reads a bare placeholder inside a comment (the input-hint sentinel) as an input.
  assert.deepEqual(rendersOf("{# pyagentspec-input-hint: {{ hint }} #}{{ a | tojson }}"), ["hint"]);
  // Every template-bearing text of the step counts, wherever it sits.
  assert.deepEqual(rendersOf("{{ q }}", "OutputMessageNode", "message"), ["q"]);
  assert.deepEqual(rendersOf("Hello {{ q }}", "ApiNode", "data.input.text"), ["q"]);
  assert.deepEqual(rendersOf("{{ q }}", "BranchingNode", "mapping.0"), ["q"]);
  assert.deepEqual(rendersOf("{% if q %}{% endif %}", "PluginRegexNode", "metadata.note"), ["q"]);
});

test("(3089) a template that reads only its inputs through the allowed grammar is generated", () => {
  accepts("{% if a and (a|length > 0) %}present{% else %}missing{% endif %}");
  accepts("{{ 'text' }}{{ 1 }}{{ '' }}");
  accepts("{% if a != 'x' and not (a == 'y') or a.n >= 1 or a < 2 %}{% elif a.m <= 3 %}{% elif not not a %}{% endif %}");
  accepts("{{ a.b.c | tojson }}{{ xs | length | tojson }}{{ CINATRA_BASE_URL }}{{CINATRA_BASE_URL}}");
  accepts("{# pyagentspec-input-hint: {{ a }} #}{{ a | tojson }}");
  accepts("{\"a\": {{ a | tojson | replace('`', '\\\\u0060') }}}");
  accepts("{% if a %}{% if xs %}{% else %}{% endif %}{% elif xs %}{% endif %}");
});

test("(3089) every template construct outside the grammar is refused, naming it", () => {
  unsupported("{% set ns = namespace() %}{% set ns.missing = a %}{{ missing }}", "tag 'set'");
  unsupported("{% set s = a %}", "tag 'set'");
  unsupported("{% set s.k %}{% endset %}", "tag 'set'");
  unsupported("{% for i, j in xs %}{% endfor %}", "tag 'for'");
  unsupported("{% for i in xs %}", "a for without its endfor");
  unsupported("{% endfor %}", "an endfor without its for");
  unsupported("{% set s %}", "a set without its endset");
  unsupported("{% endset %}", "an endset without its set");
  unsupported("{% for i in xs %}{% endif %}{% endfor %}", "an endif without its if");
  unsupported("{% if a %}{% endfor %}{% endif %}", "an endfor without its for");
  for (const tag of ["macro m()", "call m()", "include 'x'", "import 'x' as y", "extends 'x'", "block b", "with", "filter upper", "raw", "break", "continue"]) {
    unsupported(`{% ${tag} %}`, `tag '${tag.split(" ")[0]}'`);
  }
  unsupported("{{ a | upper }}", "filter 'upper'");
  unsupported("{{ a | default('x') }}", "filter 'default'");
  // The one replace the grammar reads is the backtick escape, after a value, exactly as written.
  unsupported("{{ a | replace('x', 'y') }}", "expression 'a | replace('x', 'y')'");
  unsupported("{{ a | replace }}", "filter 'replace'");
  unsupported("{{ replace('`', '\\\\u0060') }}", "expression 'replace('`', '\\\\u0060')'");
  unsupported("{{ a | replace('`', '\\\\u0061') }}", "expression 'a | replace('`', '\\\\u0061')'");
  for (const expression of [
    "('x'.upper)()",
    "(a)()",
    "(a).b",
    "a.b()",
    "namespace()",
    "range(3)",
    "a|tojson(1)",
    "a[b]",
    "a[]",
    "['k']",
    "a if xs else a",
    "a ~ 'x'",
    "a + 1",
    "{'k': a}",
    "[a]",
    "'a\\'b'",
    "\"t\"",
    "a is upper",
    "a is",
    "'x' in a",
    "none",
    "1.5",
    "a ? 1 : 2",
    "",
  ]) {
    unsupported(`{{ ${expression} }}`, `expression '${expression}'`);
  }
  unsupported("{% if a %}", "an if without its endif");
  unsupported("{% endif %}", "an endif without its if");
  unsupported("{% else %}", "an else without its if");
  unsupported("{% elif a %}{% endif %}", "an elif without its if");
  unsupported("{% if a %}{% else %}{% elif xs %}{% endif %}", "an elif after its else");
  unsupported("{% if a %}{% else %}{% else %}{% endif %}", "an else after its else");
  unsupported("{% if %}{% endif %}", "expression ''");
  unsupported("{%- if a -%}{% endif %}", "whitespace control");
});

// The delivery flow's send and summary (cinatra#4860) read a list in a loop, test a value's kind, take a record's
// member by its quoted key and count with a block set: the grammar reads them, and the names a loop or a set binds
// are no names the template renders.
test("(4860) loops, block sets, tests, quoted members and true/false are read, and bound names are no inputs", () => {
  const read = (text) => {
    const found = templateReading({ id: "s", data: text });
    return { names: [...found.names].sort(), problems: found.problems };
  };
  assert.deepEqual(read("{% for b in bodies %}{% if b is mapping %}{{ b['id'] | tojson }}{% endif %}{% endfor %}"), { names: ["bodies"], problems: [] });
  assert.deepEqual(read("{% if a is defined and c is not defined %}{% endif %}"), { names: ["a", "c"], problems: [] });
  assert.deepEqual(
    read("{% set n %}{% for i in items %}{% if i['used'] == true %}x{% endif %}{% endfor %}{% endset %}{{ n | length }}{% if f == false %}{% endif %}"),
    { names: ["f", "items"], problems: [] },
  );
  // A loop's name is bound inside the loop only; a set's name from its endset on.
  assert.deepEqual(read("{% for i in xs %}{% endfor %}{{ i }}"), { names: ["i", "xs"], problems: [] });
  assert.deepEqual(read("{% set n %}{{ n }}{% endset %}"), { names: ["n"], problems: [] });
});

test("(3089) every step of every pinned child and of the parent uses only the allowed template constructs", () => {
  const flows = [
    ["cinatra/oas.json", JSON.parse(readFileSync(path.join(ROOT, "cinatra", "oas.json"), "utf8"))],
    ...loadList().map((g) => [g.snapshot, loadChild(g)]),
    ["delivery at 0505839", JSON.parse(fixture("email-delivery-agent-0505839-oas.json"))],
  ];
  let read = 0;
  const visit = (where, flow) => {
    for (const step of Object.values(flow.$referenced_components ?? {})) {
      if (step.component_type === "Flow") {
        visit(`${where} > ${step.id}`, step);
        continue;
      }
      const { problems } = templateReading(step);
      assert.deepEqual(problems, [], `${where} ${step.id}`);
      read += 1;
    }
  };
  for (const [where, flow] of flows) visit(where, flow);
  assert.ok(read > 50, `only ${read} steps were read`);
});

test("(3089) a template is read whole: an unterminated construct or a stray closing mark is refused, a lone }} is text", () => {
  unsupported("{{ missing", "unterminated '{{'");
  unsupported("{% if missing", "unterminated '{%'");
  unsupported("{# open", "unterminated '{#'");
  unsupported("{{ a }} {{ xs", "unterminated '{{'");
  unsupported("{{ 'abc }}", "unterminated '{{'");
  unsupported("text %} more", "stray '%}'");
  unsupported("{{ a }} note #}", "stray '#}'");
  // A quoted text inside an output may hold the closing mark; JSON text outside a construct may hold }}.
  accepts("{{ '}}' }}{% if a == '%}' %}{% endif %}");
  accepts('{"a": {"b": 1}} {{ a }}');
  accepts('{"value": {{ a | tojson }}}}');
  assert.deepEqual(rendersOf('{"answer": {"status": "x"}} {{ m }}'), ["m"]);
});

test("(3089) a hoisted step carries no reference but to itself, which follows its id", () => {
  const withProbe = (ref) => {
    const source = child();
    source.$referenced_components.pub.probe = { nested: [{ $component_ref: ref }] };
    return source;
  };
  const [hoisted] = generateHoists(withProbe("pub"), hoistGroup());
  assert.deepEqual(hoisted.node.probe, { nested: [{ $component_ref: "publish" }] });
  refused(() => generateHoists(withProbe("work"), hoistGroup()), "org/child", "hoist 1", "refers to 'work'");
});

test("(3089) a copy whose steps refer to a component it does not carry is refused", () => {
  const source = child();
  source.$referenced_components.work.probe = { $component_ref: "pub" };
  refused(() => generateCopy(source, group([entry("omit-step", { step: "pub" })])), "org/child", "p-work refers to p-pub");
  // A reference to a step the copy keeps is prefixed and resolves.
  assert.deepEqual(generateCopy(source, group([])).$referenced_components["p-work"].probe, { $component_ref: "p-pub" });
});

// --- a data edge from a start's input to a step that declares no inputs --------
//
// cinatra-ai/cinatra#5291: the recipient selection group hoists its list step out
// of the middle of its child, so its copy starts after the step and the parent
// hands the person's answer to the copy's start. A data-edge entry joins the
// start's input to the step that reads it: a start gives its inputs (it may
// declare no outputs), and a step that declares no inputs takes the names its
// templates render, as danglingNames reads them.

/** The small child with no start outputs, no inputs list on `work`, and no edge into `work`. */
function undeclaredChild() {
  const source = child();
  delete source.$referenced_components.start.outputs;
  delete source.$referenced_components.work.inputs;
  source.data_flow_connections = source.data_flow_connections.filter((e) => refOf(e.destination_node) !== "work");
  return source;
}

test("(5291) a data-edge leaves a start through its input and reaches a step through a name it renders", () => {
  const made = generateCopy(undeclaredChild(), group([entry("data-edge", { from: "start", to: "work", output: "a", input: "a" })]));
  const edge = made.data_flow_connections.find((e) => refOf(e.destination_node) === "p-work");
  assert.deepEqual(
    [edge.name, refOf(edge.source_node), edge.source_output, edge.destination_input],
    ["p-start_to_work_a", "p-start", "a", "a"],
  );
});

test("(5291) a data-edge refuses an input the start does not have and a name the step does not render", () => {
  const make = (fields) => () =>
    generateCopy(undeclaredChild(), group([entry("data-edge", { from: "start", to: "work", output: "a", input: "a", ...fields })]));
  refused(make({ output: "zz" }), "org/child", "entry 1 (data-edge)", "output 'start.zz' is absent");
  refused(make({ input: "zz" }), "org/child", "entry 1 (data-edge)", "input 'work.zz' is absent");
});
