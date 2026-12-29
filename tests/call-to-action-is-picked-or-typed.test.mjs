// ---------------------------------------------------------------------------
// The call to action is picked from a declared choice or typed in a plain field
// — zero-dependency but for the jq command line tool, runs under tests/run.mjs.
// cinatra-ai/cinatra#5291.
//
// The start form no longer draws the call to action with a screen of this
// package. `callToAction` stays an optional start input: a caller that starts
// the run with one keeps it. A run started without one asks for it in its first
// steps, before the campaign is set up:
//   - one model step reads the person's booking pages through the application's
//     read-only `appointment_schedules_list` and copies them as rows,
//   - a jq step keeps the rows that can be offered; with at least one, a gate
//     that declares a choice of one booking page (none required) is shown,
//   - a picked page becomes `Book a meeting: <its web address>`, the text the
//     retired field wrote; with no page to offer, or none picked, a gate that
//     declares only a schema asks for the text in one plain field,
//   - a last jq step settles ONE value, and the setup is reached only with it;
//     the setup saves it and hands it on to drafting and to the send.
//
// This suite runs the outreach flow as declared in cinatra/oas.json from its
// start to the setup step (its steps in control order, each step's inputs from
// its data edges, a declared default where no step on the path wrote the
// value), with:
//   - the template steps rendered in the one slot form they use (a value
//     through tojson, every backtick written as `), and the extract steps'
//     jq programs run with the jq command line tool (a program error or null
//     leaves the output at its default, as the runtime does),
//   - the model step answered with what its prompt asks for (or with nothing,
//     or with rows it should not have written),
//   - the host's run_refuse: the step fails and the run ends with the sentence,
//   - the gates' answers as the application sends them: for the choice
//     {"selected":[{"id","title"}]}, the picked rows; for the plain field the
//     JSON text of the field's values.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const refs = oas.$referenced_components;
const refOf = (n) => n?.$component_ref;

const RUN_ID = "run-1";
const SENDER = "sender@example.test";
const SETUP = "context_setup";
const STOPS = [SETUP, "end"];
const URL_ONE = "https://booking.example.test/pages/intro";
const URL_TWO = "https://booking.example.test/pages/demo";
const ITEMS = [
  { id: "schedule-1", title: "Intro call", url: URL_ONE },
  { id: "schedule-2", title: "Demo", url: URL_TWO },
];

/** What the model step's prompt asks it to return for the tool's answer (null: the call failed or was refused). */
function modelAnswer(items) {
  if (items === null) return { pages: [], pagesRead: "failed" };
  return { pages: items.map((i) => ({ id: i.id, title: i.title, detail: i.url })), pagesRead: "ok" };
}

/** The answer the application sends for the choice: the picked rows. */
/** The stored answer the host resumes a step with when files were attached to it (cinatra-ai/cinatra#7570). */
const withFile = (text) =>
  JSON.stringify({
    text,
    attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
  });
const picked = (...rows) => JSON.stringify({ selected: rows.map(([id, title]) => ({ id, title })) });
/** The answer the application sends for the plain field: the JSON text of the field's values. */
const typed = (text) => JSON.stringify({ userResponse: text });

// --- the runtime's steps -------------------------------------------------------

const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

function renderTemplate(step, inputs) {
  const rest = step.template.replace(TEMPLATE_SLOT, "");
  if (/\{\{|\{%|\{#/.test(rest)) throw new Error(`${step.id}: a template form this trace does not render`);
  return step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return JSON.stringify(inputs[name] ?? null).replace(/`/g, "\\u0060");
  });
}

function extract(step, text) {
  JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    let answer = null;
    try {
      answer = JSON.parse(execFileSync("jq", ["-c", step.output_values[output.title]], { input: text, encoding: "utf8" }));
    } catch {
      answer = null;
    }
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

function fill(value, inputs) {
  if (typeof value === "string") {
    return value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, name) => {
      if (!Object.hasOwn(inputs, name)) throw new Error(`the slot ${name} has no input`);
      return String(inputs[name]);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, inputs));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, inputs)]));
  return value;
}

/** Runs the root flow from its start until a step of STOPS; returns where it stopped, what it was given and saw. */
function run({ start = {}, model, choice, field } = {}) {
  const world = { visited: [], shown: {}, model: [] };
  const values = new Map();
  const inputsOf = (id) => {
    const step = refs[id];
    const consumed = step.component_type === "EndNode" ? step.outputs ?? [] : step.inputs ?? [];
    const out = {};
    for (const descriptor of consumed) {
      const edge = oas.data_flow_connections.find((e) => refOf(e.destination_node) === id && e.destination_input === descriptor.title);
      const key = edge ? `${refOf(edge.source_node)}.${edge.source_output}` : null;
      if (key && values.has(key)) out[descriptor.title] = values.get(key);
      else if (Object.hasOwn(descriptor, "default")) out[descriptor.title] = descriptor.default;
      else assert.fail(`${id}.${descriptor.title} has no value on this path`);
    }
    // A step that declares no inputs reads the values its data edges bring.
    if (!Array.isArray(step.inputs) && step.component_type !== "EndNode") {
      for (const e of oas.data_flow_connections.filter((e) => refOf(e.destination_node) === id)) {
        out[e.destination_input] = values.get(`${refOf(e.source_node)}.${e.source_output}`);
      }
    }
    return out;
  };
  let id = refOf(oas.start_node);
  for (let guard = 0; guard < 100; guard++) {
    if (STOPS.includes(id)) return { at: id, inputs: inputsOf(id), world };
    const step = refs[id];
    world.visited.push(id);
    const inputs = step.component_type === "StartNode" ? {} : inputsOf(id);
    let outputs = {};
    if (step.component_type === "StartNode") {
      outputs = Object.fromEntries(step.inputs.map((i) => [i.title, Object.hasOwn(start, i.title) ? start[i.title] : i.default ?? null]));
      outputs.cinatra_run_id = RUN_ID;
    } else if (id === "from_list") {
      // The sender is picked after the call to action is settled (tests/sender-is-picked-from-the-sending-addresses.test.mjs):
      // here the read answers one address, and the choice below picks it.
      outputs = { items: [{ id: SENDER, title: SENDER, detail: SENDER }], total: 1 };
    } else if (id === "from_gate") {
      outputs = { senderAnswer: picked([SENDER, SENDER]) };
    } else if (step.component_type === "ApiNode" && step.url.endsWith("/api/llm-bridge")) {
      assert.equal(id, "cta_pages", `the run calls the model at ${id}`);
      assert.equal(fill(step.data.agent_run_id, inputs), RUN_ID);
      world.model.push(id);
      assert.ok(model !== undefined, "the booking pages are read, but this case gives the model no answer");
      for (const o of step.outputs) outputs[o.title] = Object.hasOwn(model, o.title) ? model[o.title] : o.default;
    } else if (step.component_type === "ApiNode") {
      const data = fill(step.data, inputs);
      assert.equal(data.tool, "run_refuse", `the run calls ${data.tool} before the setup`);
      assert.equal(data.agent_run_id, RUN_ID);
      return { at: id, refused: data.input.sentence, world };
    } else if (step.component_type === "PluginTemplateNode") {
      outputs = { output: renderTemplate(step, inputs) };
    } else if (step.component_type === "PluginExtractNode") {
      outputs = extract(step, inputs.text);
    } else if (step.component_type === "InputMessageNode") {
      world.shown[id] = inputs;
      const answer = id === "cta_gate" ? choice : id === "cta_text_gate" ? field : undefined;
      assert.ok(typeof answer === "string", `the run pauses at ${id}, but this case gives no answer there`);
      outputs = { [step.outputs[0].title]: answer };
    } else if (step.component_type === "OutputMessageNode") {
      // A plain message: nothing to model.
    } else if (step.component_type !== "BranchingNode") {
      assert.fail(`step ${id} (${step.component_type}) is not modelled by this suite`);
    }
    for (const [k, v] of Object.entries(outputs)) values.set(`${id}.${k}`, v);
    let next = oas.control_flow_connections.filter((e) => refOf(e.from_node) === id);
    if (step.component_type === "BranchingNode") {
      const value = inputs[step.inputs[0].title];
      const branch = (typeof value === "string" && step.mapping?.[value]) || "default";
      next = next.filter((e) => (e.from_branch ?? "default") === branch);
    }
    assert.equal(next.length, 1, `step ${id} has ${next.length} next steps`);
    id = refOf(next[0].to_node);
  }
  assert.fail("the run does not reach the setup");
}

/** Every step reachable from `from` over the root flow's control edges, never passing `without`. */
function reachable(from, without) {
  const seen = new Set();
  const queue = [from];
  while (queue.length > 0) {
    const id = queue.pop();
    if (seen.has(id) || id === without) continue;
    seen.add(id);
    for (const e of oas.control_flow_connections) if (refOf(e.from_node) === id) queue.push(refOf(e.to_node));
  }
  return seen;
}

// --- a run started with a call to action -------------------------------------

test("a run started with a call to action keeps it, reads no booking page and asks nothing", () => {
  for (const given of ["Reply to book a call", "  padded, kept as given  ", "Book a meeting: https://booking.example.test/x"]) {
    const { at, inputs, world } = run({ start: { callToAction: given } });
    assert.equal(at, SETUP);
    assert.equal(inputs.callToAction, given);
    assert.deepEqual(world.model, [], "the booking pages are read although the call to action was given");
    assert.deepEqual(Object.keys(world.shown), [], "the run asks for a call to action it was given");
  }
});

// --- a picked booking page ---------------------------------------------------

test("the choice offers the booking pages the read found, and a picked page gives the text the old field wrote", () => {
  const { at, inputs, world } = run({ model: modelAnswer(ITEMS), choice: picked(["schedule-2", "Demo"]) });
  assert.equal(at, SETUP);
  assert.deepEqual(world.shown.cta_gate.pages, [
    { id: "schedule-1", title: "Intro call", detail: URL_ONE },
    { id: "schedule-2", title: "Demo", detail: URL_TWO },
  ]);
  assert.equal(inputs.callToAction, `Book a meeting: ${URL_TWO}`);
  assert.equal(world.shown.cta_text_gate, undefined, "the text field is shown although a page was picked");
});

// Without the change, a page picked with an attached file was lost, and the text field asked again (cinatra-ai/cinatra#7570).
test("a booking page picked with an attached file is the same pick, and the text field does not ask", () => {
  const { at, inputs, world } = run({ model: modelAnswer(ITEMS), choice: withFile(picked(["schedule-2", "Demo"])) });
  assert.equal(at, SETUP);
  assert.equal(inputs.callToAction, `Book a meeting: ${URL_TWO}`);
  assert.equal(world.shown.cta_text_gate, undefined, "the text field is shown although a page was picked");
});

test("the web address comes from the offered rows, never from the title the answer carries", () => {
  const { inputs } = run({ model: modelAnswer(ITEMS), choice: picked(["schedule-1", "https://elsewhere.example.test/"]) });
  assert.equal(inputs.callToAction, `Book a meeting: ${URL_ONE}`);
});

// --- the plain text field ----------------------------------------------------

test("no page picked: the text field asks, and its text is the call to action", () => {
  const { at, inputs, world } = run({ model: modelAnswer(ITEMS), choice: picked(), field: typed("Reply to this email") });
  assert.equal(at, SETUP);
  assert.ok(world.shown.cta_gate, "the choice is not shown");
  assert.ok(world.shown.cta_text_gate, "the text field is not shown");
  assert.equal(inputs.callToAction, "Reply to this email");
});

test("a pick the choice did not offer, several picks or an answer that cannot be read: the text field asks", () => {
  for (const choice of [picked(["schedule-9", "Other"]), picked(["schedule-1", "Intro call"], ["schedule-2", "Demo"]), picked(["schedule-1", "Intro call"], ["schedule-1", "Intro call"]), JSON.stringify({ selected: [{ id: "schedule-1" }, null] }), JSON.stringify({ selected: [{ id: "schedule-1" }, { id: 1 }] }), "not json", "{}"]) {
    const { at, inputs, world } = run({ model: modelAnswer(ITEMS), choice, field: typed("Write back") });
    assert.equal(at, SETUP, choice);
    assert.ok(world.shown.cta_text_gate, `the text field is not shown for ${choice}`);
    assert.equal(inputs.callToAction, "Write back");
  }
});

test("no booking page to offer: the choice is not shown, and the text field asks", () => {
  const cases = [
    ["the user has none, or nothing provides them", modelAnswer([])],
    ["the read failed, or the tool refused a run without a user", modelAnswer(null)],
    ["the model answered nothing", {}],
    ["the model answered rows that cannot be offered", { pagesRead: "ok", pages: [{ id: "a", title: "No address" }, { id: "", title: "x", detail: URL_ONE }, { id: "b", title: "Not a web address", detail: "javascript:alert(1)" }, { id: "c", title: "Spaces", detail: "https://booking.example.test/a b" }, "x", null] }],
    ["the model answered a failed read with rows", { pagesRead: "failed", pages: modelAnswer(ITEMS).pages }],
    ["more pages than a choice shows", modelAnswer(Array.from({ length: 201 }, (_, i) => ({ id: `s-${i}`, title: `Page ${i}`, url: `${URL_ONE}/${i}` })))],
  ];
  for (const [label, model] of cases) {
    const { at, inputs, world } = run({ model, field: typed("Reply to this email") });
    assert.equal(at, SETUP, label);
    assert.equal(world.shown.cta_gate, undefined, `${label}: the choice is shown`);
    assert.ok(world.shown.cta_text_gate, `${label}: the text field is not shown`);
    assert.equal(inputs.callToAction, "Reply to this email", label);
  }
});

test("rows the choice can offer are kept, each id once and in the read's order, the others are left out", () => {
  const model = {
    pagesRead: "ok",
    pages: [
      { id: "a", title: "First", detail: URL_ONE },
      { id: "b", title: "", detail: URL_TWO },
      { id: "a", title: "Again", detail: URL_TWO },
      { id: "c", title: "Third", detail: "HTTPS://booking.example.test/upper" },
    ],
  };
  const { world } = run({ model, choice: picked(["c", "Third"]) });
  assert.deepEqual(world.shown.cta_gate.pages, [
    { id: "a", title: "First", detail: URL_ONE },
    { id: "c", title: "Third", detail: "HTTPS://booking.example.test/upper" },
  ]);
});

// The shapes the application sends for the field: a step with one text field sends the typed text itself
// (`buildSchemaFieldGatePayload`, the run page's step card); the run panel's composer sends the JSON text of the
// field's values, or of a bare text (`buildChatGateSubmitPayload`). Every one is read, and the text is kept as written.
test("a typed text is kept as written, in every shape the application sends it", () => {
  for (const [field, expected] of [
    ["Reply to this email", "Reply to this email"],
    [JSON.stringify("Call us"), "Call us"],
    [typed("Reply"), "Reply"],
    ["42", "42"],
    ["true", "true"],
    ["[x]", "[x]"],
    ["[1, 2]", "[1, 2]"],
    ["null", "null"],
    ['Reply {"soon"} and say "yes" {{ senderName }} {% if x %}', 'Reply {"soon"} and say "yes" {{ senderName }} {% if x %}'],
    [typed('Say "yes" {{ senderName }} {% if x %}'), 'Say "yes" {{ senderName }} {% if x %}'],
    ["  Reply with a time that suits you  ", "  Reply with a time that suits you  "],
    [typed("  Reply with a time that suits you  "), "  Reply with a time that suits you  "],
  ]) {
    const { at, inputs } = run({ model: modelAnswer([]), field });
    assert.equal(at, SETUP, field);
    assert.equal(inputs.callToAction, expected, field);
  }
});

/** The text the application sends for an answer the person attached a file to. */
const withFile = (text) => JSON.stringify({
  text,
  attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
});

test("a text sent with an attached file is the typed text, and an empty one still ends the run", () => {
  for (const [field, expected] of [
    [withFile("Book a call"), "Book a call"],
    [withFile("  Say \"yes\"  "), "  Say \"yes\"  "],
    [withFile(typed("Reply")), "Reply"],
  ]) {
    const { at, inputs } = run({ model: modelAnswer([]), field });
    assert.equal(at, SETUP, field);
    assert.equal(inputs.callToAction, expected, field);
  }
  for (const field of [withFile(""), withFile("[Approved by operator]"), JSON.stringify({ text: "Reply" })]) {
    const { at } = run({ model: modelAnswer([]), field });
    assert.equal(at, "cta_refuse", field);
  }
});

// --- no call to action -------------------------------------------------------

test("an empty answer of the text field ends the run before the setup, with its sentence", () => {
  // Blank or white space only (raw, quoted or in the object form), the placeholders the application sends when no
  // text came with an approval or a rejection, and an object that carries no text of the field.
  for (const field of ["", "   ", JSON.stringify(""), JSON.stringify("  "), typed(""), typed("   "), "[Approved by operator]", " [Approved by operator] ", "[Rejected by operator]", "\t[Rejected by operator] ", JSON.stringify({ approved: true })]) {
    const { at, refused, world } = run({ model: modelAnswer([]), field });
    assert.equal(at, "cta_refuse", field);
    assert.equal(refused, "No call to action was given, so the campaign was not set up and no email was drafted or sent.");
    assert.ok(!world.visited.includes(SETUP));
  }
  const after = reachable("cta_refuse");
  assert.deepEqual([...after].sort(), ["cta_refuse", "cta_refused", "end"]);
});

// --- one value for every reader ----------------------------------------------

test("no road reaches the setup, drafting or the send without the settled call to action", () => {
  const start = refOf(oas.start_node);
  // Every road to the setup passes the check's ok branch: without that edge, the setup is not reachable. The ok
  // branch leads to the choice of the sender (cinatra#3828), whose picked branch leads to the setup.
  const okEdge = oas.control_flow_connections.find((e) => refOf(e.from_node) === "cta_branch" && e.from_branch === "ok");
  assert.equal(refOf(okEdge.to_node), "from_list");
  assert.deepEqual(
    oas.control_flow_connections.filter((e) => refOf(e.to_node) === "from_list").map((e) => `${refOf(e.from_node)}:${e.from_branch}`),
    ["cta_branch:ok"],
  );
  assert.deepEqual(
    oas.control_flow_connections.filter((e) => refOf(e.to_node) === "context_setup_name_wrap").map((e) => `${refOf(e.from_node)}:${e.from_branch}`),
    ["from_picked_branch:picked"],
  );
  for (const step of [SETUP, "drafts_flow", "sender_flow", "send"]) {
    assert.ok(reachable(start).has(step));
    assert.ok(!reachable(start, "cta_branch").has(step), `${step} is reachable without the check of the call to action`);
    assert.ok(!reachable(start, "context_setup_name_wrap").has(step), `${step} is reachable around the setup`);
  }
});

test("every step that reads the call to action reads the one settled value", () => {
  const feeds = (to, input) =>
    oas.data_flow_connections.filter((e) => refOf(e.destination_node) === to && e.destination_input === input).map((e) => `${refOf(e.source_node)}.${e.source_output}`);
  assert.deepEqual(feeds(SETUP, "callToAction"), ["cta_value.callToAction"]);
  // The setup saves it on the campaign and hands it on as the saved record's own value.
  assert.equal(refs[SETUP].data.input.rawData.callToAction, "{{ callToAction }}");
  assert.equal(refs[SETUP].data.result_input_passthrough, true);
  assert.deepEqual(feeds("drafts_flow", "callToAction"), ["context_setup.callToAction"]);
  assert.deepEqual(feeds("sender_flow", "callToAction"), ["drafts_flow.callToAction"]);
  assert.deepEqual(feeds("send", "callToAction"), ["sender_flow.callToAction"]);
  // The start value is read only by the steps that settle the value.
  const fromStart = oas.data_flow_connections.filter((e) => refOf(e.source_node) === "start" && e.source_output === "callToAction");
  assert.deepEqual(fromStart.map((e) => refOf(e.destination_node)).sort(), ["cta_given_wrap", "cta_wrap"]);
});

test("on every road the setup is given a call to action that is not empty", () => {
  const roads = [
    { start: { callToAction: "Given" } },
    { model: modelAnswer(ITEMS), choice: picked(["schedule-1", "Intro call"]) },
    { model: modelAnswer(ITEMS), choice: picked(), field: typed("Typed") },
    { model: modelAnswer([]), field: typed("Typed") },
    { model: modelAnswer(null), field: typed("Typed") },
    { model: {}, field: typed("Typed") },
  ];
  for (const road of roads) {
    const { at, inputs } = run(road);
    assert.equal(at, SETUP);
    assert.ok(typeof inputs.callToAction === "string" && inputs.callToAction.trim() !== "", JSON.stringify(road));
  }
});

// --- the steps that prepare the send -----------------------------------------

test("the delivery copy never asks for the call to action, and a blank one is refused before the send, nothing read", () => {
  const copy = refs["email-delivery-subflow"];
  const steps = copy.$referenced_components;
  const start = steps["email-delivery-agent__start"];
  const declared = start.inputs.find((i) => i.title === "callToAction");
  assert.ok(!(start.metadata.cinatra.required ?? []).includes("callToAction"), "the copy asks the person for it again");
  assert.ok(start.metadata.cinatra.hidden.includes("callToAction"));
  assert.equal(declared.default, "");
  assert.equal(copy.inputs.find((i) => i.title === "callToAction").default, "");
  // What the copy does with each value, from its check to the next step.
  const check = steps["email-delivery-agent__send_inputs"];
  const branch = steps["email-delivery-agent__send_inputs_branch"];
  const next = (from, on) => copy.control_flow_connections.filter((e) => refOf(e.from_node) === from && (e.from_branch ?? undefined) === on).map((e) => refOf(e.to_node));
  const judged = (callToAction) => {
    const bodies = [{ artifactId: "a-1", representationRevisionId: "r-1" }];
    const given = { confirmedRecipientsRef: "list-1", approvedDraftBundleRef: "bundle-1", emailBodies: bodies, callToAction };
    const { verdict, sentence } = extract(check, renderTemplate(steps["email-delivery-agent__send_inputs_wrap"], given));
    return { sentence, next: next(branch.id, Object.hasOwn(branch.mapping, verdict) ? branch.mapping[verdict] : "default") };
  };
  for (const blank of [declared.default, " \t\n ", null]) {
    const { sentence, next: to } = judged(blank);
    assert.match(sentence, /^CALL_TO_ACTION_MISSING: /, JSON.stringify(blank));
    assert.deepEqual(to, ["email-delivery-agent__send_inputs_refuse"]);
  }
  assert.equal(steps["email-delivery-agent__send_inputs_refuse"].data.tool, "run_refuse");
  assert.deepEqual(judged("Reply to this email").next, ["email-delivery-agent__read_send_list"]);
});

// --- what the steps declare --------------------------------------------------

test("the booking pages are read by the one model step, which declares only the application's read-only tool", () => {
  const read = refs.cta_pages;
  assert.equal(read.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
  assert.deepEqual(read.metadata.cinatra.tools, ["appointment_schedules_list"]);
  assert.equal(read.metadata.cinatra.riskClass, "read_only");
  assert.match(read.data.system, /Call appointment_schedules_list\(\{\}\) exactly once\. Call no other tool\./);
  assert.match(read.data.system, /\{"pages":\[\],"pagesRead":"failed"\}/);
  assert.deepEqual(read.outputs.map((o) => o.title), ["pages", "pagesRead"]);
  assert.deepEqual(Object.keys(read.outputs[0].json_schema.items.properties), ["id", "title", "detail"]);
});

/** Every ApiNode at any depth of the flow (embedded copies included) that targets the model bridge, by its id. */
function bridgeSteps(node, out = new Map()) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) bridgeSteps(v, out);
    return out;
  }
  if (node.component_type === "ApiNode" && typeof node.url === "string" && node.url.includes("/api/llm-bridge")) {
    out.set(String(node.id ?? node.name), node);
  }
  for (const v of Object.values(node)) bridgeSteps(v, out);
  return out;
}

test("every step that calls the model bridge, at any depth, names the calling agent, as the application's flow check requires", () => {
  // The bridge resolves the calling agent by the bare agent_id; a bridge step without one is refused when the flow is checked.
  const steps = bridgeSteps(oas);
  for (const id of ["cta_pages", "email-recipient-selection-agent__generate", "email-drafting-agent__draft"]) assert.ok(steps.has(id), `the bridge step ${id} is read`);
  for (const [id, c] of steps) assert.ok(typeof c.data?.agent_id === "string" && c.data.agent_id.length > 0, `${id} names no agent_id`);
  assert.equal(steps.get("cta_pages").data.agent_id, "email-outreach-agent");
});

test("the choice declares one booking page, none required, and the text field only a schema", () => {
  const gate = refs.cta_gate.metadata.cinatra;
  assert.ok(oas.nodes.some((n) => refOf(n) === "cta_gate"), "the choice is not a step of the root flow");
  assert.equal(gate.surfaceGateInputs, true);
  assert.deepEqual(
    [gate.choice.rowsFrom, gate.choice.selection, gate.choice.minSelected, gate.choice.submitLabel],
    ["pages", "one", 0, "Continue"],
  );
  assert.match(gate.choice.question, /^Which booking page should the emails offer\?/);
  assert.deepEqual(refs.cta_gate.inputs.map((i) => i.title), ["pages"]);
  const field = refs.cta_text_gate.metadata.cinatra;
  assert.equal(field.choice, undefined);
  assert.equal(field.renderer, undefined);
  assert.equal(field.inputRenderers, undefined);
  // The one field is named userResponse and marked x-required: the application holds the Continue until text is
  // written and sends that text as the step's answer on every screen (the run panel's Continue sends the field's
  // value as the answer only under this name; any other name reaches the flow as the approval placeholder).
  assert.deepEqual(field.inputMessageSchema.required, ["userResponse"]);
  assert.deepEqual(Object.keys(field.inputMessageSchema.properties), ["userResponse"]);
  assert.equal(field.inputMessageSchema.properties.userResponse.type, "string");
  assert.equal(field.inputMessageSchema.properties.userResponse["x-required"], true);
  assert.equal(Object.hasOwn(field.inputMessageSchema.properties.userResponse, "default"), false);
  assert.equal(field.inputMessageSchema.properties.userResponse.title, "Call to action");
  assert.equal(field.inputMessageSchema.description, "What should the emails ask the reader to do?");
  assert.deepEqual(refs.cta_text_gate.outputs.map((o) => o.title), ["userResponse"]);
});

test("each human-input step of the root flow can be placed by its node: its id is its name, written once, and referred to only from the root flow", () => {
  // The application places a pause by the node that paused the run when the step's node id is the name the root
  // flow lists it by, is the value of no other "id" key in the document, and is named by a "$component_ref" only
  // in the root flow's own nodes and edges. These are the seven human-input steps of the root flow.
  const gates = oas.nodes.map(refOf).filter((id) => refs[id]?.component_type === "InputMessageNode");
  assert.deepEqual(gates, ["cta_gate", "cta_text_gate", "from_gate", "scope_gate", "review_gate", "drafts_review_gate", "test_address_gate"]);
  const ids = new Map();
  const named = new Map();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value === null || typeof value !== "object") return;
    if (typeof value.id === "string") ids.set(value.id, (ids.get(value.id) ?? 0) + 1);
    if (typeof value.$component_ref === "string") named.set(value.$component_ref, (named.get(value.$component_ref) ?? 0) + 1);
    Object.values(value).forEach(walk);
  };
  walk(oas);
  const rootRefs = [
    ...oas.nodes.map(refOf),
    ...oas.control_flow_connections.flatMap((e) => [refOf(e.from_node), refOf(e.to_node)]),
    ...oas.data_flow_connections.flatMap((e) => [refOf(e.source_node), refOf(e.destination_node)]),
  ];
  for (const id of gates) {
    assert.equal(refs[id].id, id, `${id} has another node id`);
    assert.equal(ids.get(id), 1, `${id} is also the value of another id key`);
    assert.equal(named.get(id), rootRefs.filter((r) => r === id).length, `${id} is referred to outside the root flow`);
  }
  // The choice is drawn from its declaration alone: it declares no field schema, so a screen that draws no choice
  // shows it with a bare Continue, as the list step.
  assert.equal(refs.cta_gate.metadata.cinatra.inputMessageSchema, undefined);
  assert.equal(refs.scope_gate.metadata.cinatra.inputMessageSchema, undefined);
});

test("the compiled steps of the root flow, in the compiler's order, with their node ids", () => {
  // The order of a breadth-first walk of the control edges from the start (the compiler's order); a later test in
  // the application can pin the placement of each pause by these node ids.
  const adjacency = new Map();
  for (const e of oas.control_flow_connections) {
    const list = adjacency.get(refOf(e.from_node)) ?? [];
    if (!list.includes(refOf(e.to_node))) list.push(refOf(e.to_node));
    adjacency.set(refOf(e.from_node), list);
  }
  const order = [];
  const queue = [refOf(oas.start_node)];
  const seen = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const n of adjacency.get(id) ?? []) if (!seen.has(n)) queue.push(n);
  }
  // The steps the compiler numbers: the human-input steps (InputMessageNode) and the copies (FlowNode).
  const steps = order.filter((id) => ["InputMessageNode", "FlowNode", "AgentNode"].includes(refs[id]?.component_type));
  assert.deepEqual(
    steps.map((id) => [id, refs[id].component_type]),
    [
      ["cta_gate", "InputMessageNode"],
      ["cta_text_gate", "InputMessageNode"],
      ["from_gate", "InputMessageNode"],
      ["scope_gate", "InputMessageNode"],
      ["recipients_flow", "FlowNode"],
      ["drafts_flow", "FlowNode"],
      ["review_gate", "InputMessageNode"],
      ["drafts_review_gate", "InputMessageNode"],
      ["sender_flow", "FlowNode"],
      ["test_address_gate", "InputMessageNode"],
    ],
  );
});

test("the package declares no call to action screen, and the steps name only the application's capability read", () => {
  assert.equal(pkg.cinatra.fieldRenderers, undefined);
  const steps = Object.entries(refs).filter(([id]) => id.startsWith("cta_")).map(([, step]) => step);
  const text = JSON.stringify(steps);
  assert.ok(!text.includes(":cta"), "a step names the retired call to action screen");
  // No step names a package: the booking pages come from the capability, whoever provides it.
  assert.ok(!/@[a-z0-9-]+\//.test(text), "a call to action step names a package");
  assert.deepEqual(steps.flatMap((s) => s.metadata?.cinatra?.tools ?? []), ["appointment_schedules_list"]);
});
