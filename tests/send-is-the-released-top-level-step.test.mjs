// ---------------------------------------------------------------------------
// The send is a top-level publishing step, and it runs only after a test email
// was sent and a person released the send - zero-dependency, runs under tests/run.mjs.
// cinatra-ai/cinatra#3089.
//
// The application stops a run in front of a publishing step only when that step
// is a TOP-LEVEL node of the root flow (a key of the root $referenced_components
// listed in the root nodes, of an action kind, declaring
// metadata.cinatra.publishes as the boolean true): the compiler's
// collectPublishingSteps refuses publishes: true anywhere else. It shows the
// step's publish card (its publishRows) and lets the run reach the step only
// after the person chose to send.
//
// cinatra#4860: the send is the delivery agent's model step on the model bridge
// that names one tool, the email connector's email_send, and is given only the
// ids of the approved emails; for each call the host fills the recipient, the
// subject, the body and the sender from the card the person released. The
// fixed step read_items_used then asks the host (run_decision_items_used, the
// send step's id as its one argument) how each approved email fared,
// and the closing statement counts from that answer only.
//
// The test send in front of it is the other publishing step: the person types one
// address, the first approved email goes there after its own release, and only the
// host's record of an ok outcome leads to the send, whose card names that
// address: the person's answer there is also the answer about the test email. The delivery agent's own
// suite runs these steps with real values; here they are the same steps.
//
// So the delivery copy (sender_flow) prepares the send and the group's hoist
// carries the delivery agent's own test, send and read steps, unchanged, to the
// outreach's top level (scripts/embedded-copies.json). This suite holds the
// flow to that shape and to the edges into both: every input they take is fed
// by exactly one data edge from a step that has that output, and no edge of the
// root flow names an input or an output its step does not have.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serialize, templateReading } from "../scripts/embedded-copies.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components;
const send = refs.send;
const refOf = (node) => (node && typeof node === "object" ? node.$component_ref : undefined);
const topLevel = oas.nodes.map(refOf);
const read = refs.read_items_used;
const ACTION_KINDS = new Set(["ApiNode", "AgentNode", "FlowNode", "ParallelFlowNode"]);

/** Every component of the composite, the copies' steps included, with the flow it sits in. */
function everyNode(node, out = []) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) everyNode(v, out);
    return out;
  }
  if (typeof node.component_type === "string" && typeof node.id === "string") out.push(node);
  for (const v of Object.values(node)) everyNode(v, out);
  return out;
}

/** The outputs a root step hands on: a start its inputs, a FlowNode its sub-flow's outputs, else its own. */
function gives(id) {
  const node = refs[id];
  if (!node) return null;
  if (node.component_type === "StartNode") return node.inputs.map((i) => i.title);
  if (node.component_type === "FlowNode") return refs[refOf(node.subflow)].outputs.map((o) => o.title);
  return (node.outputs ?? []).map((o) => o.title);
}

/** The inputs a root step takes: an end its outputs, a FlowNode its sub-flow's inputs, else its own. */
function takes(id) {
  const node = refs[id];
  if (!node) return null;
  if (node.component_type === "EndNode") return node.outputs.map((o) => o.title);
  if (node.component_type === "FlowNode") return refs[refOf(node.subflow)].inputs.map((i) => i.title);
  // A step that declares no inputs takes the names its templates render.
  if (!Array.isArray(node.inputs)) return [...templateReading(node).names];
  return node.inputs.map((i) => i.title);
}

/** The steps of the test email, in their order on the road. */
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
];
const controlOf = (e) => [refOf(e.from_node), e.from_branch ?? null, refOf(e.to_node)];

const edgesInto = (id, input) =>
  oas.data_flow_connections.filter((e) => refOf(e.destination_node) === id && e.destination_input === input);

test("the test send and the send are top-level steps of the root flow and its two publishing steps", () => {
  assert.ok(send, "the root flow carries no send step");
  assert.equal(send.id, "send");
  assert.ok(topLevel.includes("send"), "the send is not listed among the root flow's nodes");
  assert.equal(send.component_type, "ApiNode");
  assert.ok(ACTION_KINDS.has(send.component_type));
  assert.equal(send.metadata.cinatra.publishes, true);
  const publishing = everyNode(oas).filter((n) => n.metadata?.cinatra?.publishes === true).map((n) => n.id);
  assert.deepEqual(publishing.sort(), ["send", "test_send"], "another step declares publishes: true");
  assert.ok(topLevel.includes("test_send"), "the test send is not listed among the root flow's nodes");
  assert.equal(refs.test_send.id, "test_send");
  assert.ok(ACTION_KINDS.has(refs.test_send.component_type));
  // The prepared send declares that it publishes nothing; it files records and reads, inside Cinatra.
  assert.equal(refs.sender_flow.metadata.cinatra.publishes, false);
  assert.equal(refs.sender_flow.metadata.cinatra.packageName, "@cinatra-ai/email-delivery-agent");
});

test("the send is a model step on the model bridge that names only email_send and is given only the ids", () => {
  assert.equal(send.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
  assert.equal(send.http_method, "POST");
  assert.deepEqual(send.metadata.cinatra.tools, ["email_send"]);
  assert.equal(send.data.tool, undefined, "the send still names a passthrough tool");
  // The prompt prints the ids of each approved email, and nothing else of the bodies, recipients or sender.
  const user = send.data.user;
  assert.match(user, /\{\{ b\['artifactId'\] \| tojson \}\}/);
  assert.match(user, /\{\{ b\['representationRevisionId'\] \| tojson \}\}/);
  const printed = user.replace(/\{#[\s\S]*?#\}/g, "");
  for (const name of ["recipients", "callToAction", "senderEmail", "testAddress"]) {
    assert.ok(!new RegExp(`\\{\\{\\s*${name}`).test(printed), `the prompt prints ${name}`);
  }
  // No other step of the composite but the test send names email_send, and none names the retired send start.
  assert.deepEqual(refs.test_send.metadata.cinatra.tools, ["email_send"]);
  assert.ok(!JSON.stringify(refs.test_send).includes("email_outreach_send_"), "the test send names the retired send start");
  for (const node of everyNode(oas)) {
    if (node.id === "send" || node.id === "test_send") continue;
    const text = JSON.stringify({ data: node.data ?? {}, tools: node.metadata?.cinatra?.tools ?? [] });
    // A whole name: email_sender_addresses_list, the read of the sending addresses, is no send tool.
    assert.ok(!/\bemail_send\b/.test(text) && !text.includes("email_outreach_send_"), `${node.id} names a send tool`);
  }
});

test("the read step is a fixed call of run_decision_items_used with the send step's id, the delivery agent's own", () => {
  assert.ok(read && topLevel.includes("read_items_used"), "the root flow has no top-level read step");
  assert.equal(read.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
  assert.deepEqual(read.data, { tool: "run_decision_items_used", input: { stepId: "send" }, agent_run_id: "{{ agent_run_id }}" });
  assert.equal(read.metadata.cinatra.publishes, false);
  const snapshot = JSON.parse(readFileSync(path.join(root, "scripts/children/email-delivery-agent.oas.json"), "utf8"));
  assert.equal(serialize(read), serialize(snapshot.$referenced_components.read_items_used));
});

test("the send is the delivery agent's own send step, carried to the top level unchanged", () => {
  const fixture = readFileSync(path.join(root, "tests/fixtures/email-outreach-delivery-send.json"), "utf8");
  assert.equal(serialize(send), fixture, "the top-level send differs from the delivery agent's send step");
  assert.equal(refs["email-delivery-subflow"].$referenced_components["email-delivery-agent__send"], undefined, "the send is also nested in the copy");
});

test("the send follows the prepared send, the test email recorded as ok and the person's release, and the run ends through the closing statement", () => {
  const control = oas.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node)]);
  assert.deepEqual(control.filter(([, to]) => to === "send").map(([from]) => from), ["test_sent_branch"], "the send is reached from another step");
  assert.deepEqual(control.filter(([from]) => from === "send").map(([, to]) => to), ["read_items_used"]);
  assert.deepEqual(control.filter(([from]) => from === "read_items_used").map(([, to]) => to), ["records_wrap"]);
  assert.deepEqual(control.filter(([from]) => from === "sender_flow").map(([, to]) => to), ["test_address_gate"]);
  // The prepared send follows the drafts review, which follows the drafting copy's drafted outcome.
  assert.deepEqual(control.filter(([from]) => from === "drafts_flow").map(([, to]) => to), ["drafts_outcome_branch"]);
  assert.deepEqual(control.filter(([, to]) => to === "sender_flow").map(([from]) => from), ["drafts_review_gate"]);
  // The release on the publish card is the one approval in front of the send.
  assert.equal(send.metadata.cinatra.requiresApproval, false);
  assert.equal(send.metadata.cinatra.riskClass, "email_send");
  const sendRisk = everyNode(oas).filter((n) => n.metadata?.cinatra?.riskClass === "email_send").map((n) => n.id);
  assert.deepEqual(sendRisk.sort(), ["send", "test_send"], "another step carries the send risk class");
  assert.deepEqual(oas.nodes.map(refOf), [
    "start",
    "cta_given_wrap",
    "cta_given",
    "cta_given_branch",
    "cta_pages",
    "cta_rows_wrap",
    "cta_rows",
    "cta_rows_branch",
    "cta_gate",
    "cta_picked_wrap",
    "cta_picked",
    "cta_picked_branch",
    "cta_text_gate",
    "cta_wrap",
    "cta_value",
    "cta_branch",
    "cta_refuse",
    "cta_refused",
    "from_list",
    "from_rows_wrap",
    "from_rows",
    "from_rows_branch",
    "from_gate",
    "from_picked_wrap",
    "from_picked",
    "from_picked_branch",
    "from_refuse",
    "from_refused",
    "context_setup_name_wrap",
    "context_setup_name",
    "context_setup",
    "fetch_lists",
    "read_branch",
    "lists_refuse",
    "lists_refused",
    "scope_gate",
    "recipients_flow",
    "review_ref_wrap",
    "review_ref",
    "review_ref_branch",
    "read_recipients",
    "review_rows_wrap",
    "review_rows",
    "review_rows_branch",
    "review_refuse",
    "review_refused",
    "review_gate",
    "apply_wrap",
    "apply_pick",
    "apply_branch",
    "apply_refuse",
    "apply_refused",
    "apply",
    "selection_summary",
    "recipient_limit_check",
    "recipient_limit_branch",
    "too_many_recipients",
    "context_offeringContext",
    "drafts_flow",
    "drafts_outcome_branch",
    "drafts_review_gate",
    "sender_flow",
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
    "send",
    "read_items_used",
    "records_wrap",
    "records",
    "delivery_wrap",
    "delivery_results",
    "campaign_summary",
    "delivery_branch",
    "save_results",
    "end",
  ]);
});

test("the publish card shows the sending mailbox, the recipients, the emails and the address of the test email to look at", () => {
  const rows = send.metadata.cinatra.publishRows;
  assert.deepEqual(
    rows.map((row) => [row.label, row.input]),
    [
      ["From", "senderEmail"],
      ["Recipients", "recipients"],
      ["Emails", "emailBodies"],
      ["Test email sent to (look at it before you allow the send)", "testAddress"],
    ],
  );
});

const INTO = {
  test_address_wrap: [
    ["test_address_gate.userResponse", "address"],
    ["sender_flow.recipients", "recipients"],
    ["sender_flow.emailBodies", "bodies"],
  ],
  test_send: [
    ["from_picked.senderEmail", "senderEmail"],
    ["test_address_check.recipients", "recipients"],
    ["test_address_check.emailBodies", "emailBodies"],
  ],
  test_items_used: [["start.cinatra_run_id", "agent_run_id"]],
  test_sent_wrap: [
    ["test_items_used.items", "items"],
    ["test_items_used.decisionUsedWhole", "decisionUsedWhole"],
    ["test_address_check.emailBodies", "tested"],
    ["test_address_check.recipients", "recipients"],
  ],
  send: [
    ["sender_flow.recipients", "recipients"],
    ["sender_flow.emailBodies", "emailBodies"],
    ["sender_flow.callToAction", "callToAction"],
    ["from_picked.senderEmail", "senderEmail"],
    ["test_sent_check.testAddress", "testAddress"],
  ],
  read_items_used: [["start.cinatra_run_id", "agent_run_id"]],
  records_wrap: [["apply_pick.kept", "kept"], ["context_setup.campaignId", "campaignId"]],
  records: [["records_wrap.output", "text"]],
  delivery_wrap: [
    ["records.items", "records"],
    ["read_items_used.items", "items"],
    ["read_items_used.decisionUsedWhole", "decisionUsedWhole"],
    ["sender_flow.recipients", "recipients"],
    ["sender_flow.emailBodies", "emailBodies"],
  ],
  delivery_results: [["delivery_wrap.output", "text"]],
  campaign_summary: [["apply_pick.keptCount", "recipientCount"], ["delivery_results.sentence", "sentence"]],
  delivery_branch: [["delivery_results.verdict", "verdict"]],
  save_results: [["delivery_results.items", "items"], ["start.cinatra_run_id", "agent_run_id"]],
};

test("every input of the test email, of the send and of the read step is fed by exactly one data edge, from the step that holds its value", () => {
  for (const [step, feeds] of Object.entries(INTO)) {
    const titles = refs[step].inputs.map((i) => i.title);
    assert.deepEqual([...titles].sort(), feeds.map(([, input]) => input).sort(), `${step} takes other inputs than this suite feeds`);
    for (const [from, input] of feeds) {
      const fed = edgesInto(step, input);
      assert.equal(fed.length, 1, `${step}.${input} is fed by ${fed.length} data edges`);
      assert.equal(`${refOf(fed[0].source_node)}.${fed[0].source_output}`, from, `${step}.${input} is not fed from ${from}`);
      assert.equal(fed[0].name, `${from.split(".")[0]}_to_${step}_${input}`);
    }
  }
});

test("the sender mailbox is picked in the flow, is no start input and is no input of the delivery copy", () => {
  const start = refs.start;
  assert.ok(!start.inputs.some((i) => i.title === "senderEmail"), "the start form still asks for the sender");
  assert.ok(!start.metadata.cinatra.required.includes("senderEmail"));
  assert.ok(!oas.inputs.some((i) => i.title === "senderEmail"));
  assert.ok(!refs["email-delivery-subflow"].inputs.some((i) => i.title === "senderEmail"));
  assert.deepEqual(edgesInto("sender_flow", "senderEmail"), []);
});

// cinatra-ai/cinatra#3828: the delivery agent's own flow (cinatra-ai/email-delivery-agent 0d4e313) takes the sender
// address from its caller, and picks one itself when it is handed none. Here it is no start input: the person picks it in the flow's declared choice
// (from_gate), from the sending addresses of the connected mailboxes, and the picked address reaches the same
// send step.
const DELIVERY_SNAPSHOT = JSON.parse(readFileSync(path.join(root, "scripts/children/email-delivery-agent.oas.json"), "utf8"));
const deliveryRefs = DELIVERY_SNAPSHOT.$referenced_components;

test("the delivery agent settles its own sender; here the picked address reaches the delivery agent's send step", () => {
  const plain = (start) => {
    const input = start.inputs.find((i) => i.title === "senderEmail");
    const meta = start.metadata.cinatra;
    return {
      input: { type: input.type, format: input.json_schema?.format, default: input.default },
      required: (meta.required ?? []).includes("senderEmail"),
      hidden: (meta.hidden ?? []).includes("senderEmail"),
      inputRenderers: meta.inputRenderers,
    };
  };
  const expected = { input: { type: "string", format: undefined, default: "" }, required: false, hidden: true, inputRenderers: undefined };
  assert.deepEqual(plain(deliveryRefs.start), expected, "the delivery agent's sender is no longer handed in by its caller");
  // The delivery agent's send step takes the sender from the check of the one it settled itself; here the same step
  // takes it from the check of the picked address, by exactly one data edge, and shows it on the card's From row.
  const deliveryFed = DELIVERY_SNAPSHOT.data_flow_connections.filter(
    (e) => refOf(e.destination_node) === "send" && e.destination_input === "senderEmail",
  );
  assert.deepEqual(deliveryFed.map((e) => `${refOf(e.source_node)}.${e.source_output}`), ["sender_value.senderEmail"]);
  const fed = edgesInto("send", "senderEmail");
  assert.deepEqual(fed.map((e) => `${refOf(e.source_node)}.${e.source_output}`), ["from_picked.senderEmail"]);
  assert.ok(send.inputs.some((i) => i.title === "senderEmail"));
  assert.equal(send.metadata.cinatra.publishRows.find((row) => row.label === "From").input, "senderEmail");
});

test("the publishing step, its card rows and its one email_send call per item are the delivery agent's main, unchanged", () => {
  const group = JSON.parse(readFileSync(path.join(root, "scripts/embedded-copies.json"), "utf8")).find(
    (g) => g.copyId === "email-delivery-subflow",
  );
  assert.equal(group.commit, "a37e01968e1f0051643bbac443a478c2be8da68d", "the delivery copy is not taken from the delivery agent's main");
  const theirs = deliveryRefs.send;
  assert.equal(serialize(send), serialize(theirs), "the publishing step differs from the delivery agent's send step");
  assert.deepEqual(send.metadata.cinatra.publishRows, theirs.metadata.cinatra.publishRows);
  assert.deepEqual(send.metadata.cinatra.tools, ["email_send"]);
  assert.equal(send.data.system, theirs.data.system);
  assert.equal(send.data.user, theirs.data.user);
  // The step names no screen: the application's publish card is built from its rows.
  assert.equal(send.metadata.cinatra.renderer, undefined);
  assert.equal(send.metadata.cinatra.a2uiSurfaceId, undefined);
});

test("no data edge of the root flow names an input or an output its step does not have", () => {
  const problems = [];
  for (const edge of oas.data_flow_connections) {
    const from = refOf(edge.source_node);
    const to = refOf(edge.destination_node);
    const out = gives(from);
    const inn = takes(to);
    if (!out) problems.push(`${edge.name}: no step ${from}`);
    else if (!out.includes(edge.source_output)) problems.push(`${edge.name}: ${from} has no output ${edge.source_output}`);
    if (!inn) problems.push(`${edge.name}: no step ${to}`);
    else if (!inn.includes(edge.destination_input)) problems.push(`${edge.name}: ${to} has no input ${edge.destination_input}`);
  }
  for (const edge of oas.control_flow_connections) {
    for (const end of [refOf(edge.from_node), refOf(edge.to_node)]) {
      if (!topLevel.includes(end)) problems.push(`${edge.name}: ${end} is no step of the root flow`);
    }
  }
  assert.deepEqual(problems, []);
});

test("the closing statement and the end read the host's answer, and nothing reads a retired result", () => {
  for (const [to, inputs] of [
    ["delivery_wrap", [["items", "items"], ["decisionUsedWhole", "decisionUsedWhole"]]],
    ["end", [["sendItems", "items"], ["decisionUsedWhole", "decisionUsedWhole"]]],
  ]) {
    for (const [input, output] of inputs) {
      const fed = edgesInto(to, input);
      assert.equal(fed.length, 1, `${to}.${input} is not fed once`);
      assert.equal(`${refOf(fed[0].source_node)}.${fed[0].source_output}`, `read_items_used.${output}`);
    }
  }
  const retired = ["sendResult", "status", "sentCount", "operationId", "errorMessage", "alreadySentCount", "inDoubtCount"];
  for (const edge of oas.data_flow_connections) {
    assert.ok(!retired.includes(edge.source_output) && !retired.includes(edge.destination_input), `${edge.name} names a retired result`);
  }
  assert.deepEqual(refs.end.outputs.map((o) => o.title), ["campaignId", "recipientCount", "sendItems", "decisionUsedWhole"]);
});

test("the closing statement counts from the host's answer in the delivery agent's words, and claims no delivery", () => {
  const message = refs.campaign_summary.message;
  const snapshot = JSON.parse(readFileSync(path.join(root, "scripts/children/email-delivery-agent.oas.json"), "utf8"));
  const delivery = snapshot.$referenced_components.delivery_summary.message;
  assert.deepEqual(refs.delivery_results.output_values, snapshot.$referenced_components.delivery_results?.output_values);
  assert.ok(message.endsWith(`in drafting.\n${delivery}{% endif %}`), "the closing statement does not carry the delivery agent's result");
  assert.match(message, /no recipients came out of the contact source/);
  assert.ok(!/\b(sent successfully|were delivered|was delivered)\b/.test(message), "the closing statement claims a delivery");
});

test("the test email's steps are the delivery agent's own, wired as there: only the prepared send leads in, only the test email recorded as ok leads on to the send", () => {
  for (const id of TEST_STEPS) assert.equal(serialize(refs[id]), serialize(deliveryRefs[id]), id);
  const mine = (e) => TEST_STEPS.includes(refOf(e.from_node));
  assert.deepEqual(oas.control_flow_connections.filter(mine).map(controlOf).sort(), DELIVERY_SNAPSHOT.control_flow_connections.filter(mine).map(controlOf).sort());
  assert.deepEqual(oas.control_flow_connections.map(controlOf).filter(([from, , to]) => TEST_STEPS.includes(to) && !TEST_STEPS.includes(from)), [["sender_flow", null, "test_address_gate"]]);
  // The same values reach the same inputs; only the steps outside have other names here.
  const outside = {
    "resolve_send.recipients": "sender_flow.recipients",
    "resolve_send.emailBodies": "sender_flow.emailBodies",
    "sender_value.senderEmail": "from_picked.senderEmail",
    "start.agent_run_id": "start.cinatra_run_id",
  };
  const feeds = (flow, rename) =>
    flow.data_flow_connections
      .filter((e) => TEST_STEPS.includes(refOf(e.destination_node)))
      .map((e) => {
        const from = `${refOf(e.source_node)}.${e.source_output}`;
        return `${rename[from] ?? from} > ${refOf(e.destination_node)}.${e.destination_input}`;
      })
      .sort();
  assert.deepEqual(feeds(oas, {}), feeds(DELIVERY_SNAPSHOT, outside));
});

test("the send cannot be reached in a run in which no test email was sent and recorded as ok", () => {
  const reachesSend = (isCut) => {
    const seen = new Set();
    const open = [refOf(oas.start_node)];
    while (open.length > 0) {
      const at = open.pop();
      if (seen.has(at)) continue;
      seen.add(at);
      for (const e of oas.control_flow_connections.map(controlOf)) if (e[0] === at && !isCut(e)) open.push(e[2]);
    }
    return seen.has("send");
  };
  assert.equal(reachesSend(() => false), true);
  for (const step of ["test_address_gate", "test_send", "test_items_used"]) {
    assert.equal(reachesSend(([, , to]) => to === step), false, `a path reaches the send without ${step}`);
  }
  for (const step of ["test_address_branch", "test_sent_branch"]) {
    assert.equal(reachesSend(([from, branch]) => from === step && branch === "ok"), false, `another answer of ${step} leads to the send`);
  }
});

const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

function renderTemplate(step, inputs) {
  const rest = step.template.replace(TEMPLATE_SLOT, "");
  if (/\{\{|\{%|\{#/.test(rest)) throw new Error(`${step.id}: a template form this trace does not render`);
  return step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return JSON.stringify(inputs[name] ?? null).replace(/`/g, "\\u0060");
  });
}

function runPair(wrapper, check, inputs) {
  const input = renderTemplate(refs[wrapper], inputs);
  assert.ok(!input.includes("```"));
  return Object.fromEntries(refs[check].outputs.map(({ title }) => {
    const program = refs[check].output_values[title];
    return [title, JSON.parse(execFileSync("jq", ["-c", program], { input, encoding: "utf8" }))];
  }));
}

test("both host reads accept per-email outcomes and failure reasons", () => {
  for (const step of [refs.test_items_used, refs.read_items_used]) {
    const item = step.outputs.find((o) => o.title === "items").json_schema.items;
    assert.deepEqual(item.properties.outcome.enum, ["ok", "error", "unknown"]);
    assert.equal(item.properties.error.type, "string");
    assert.deepEqual(item.required, ["artifactId", "representationRevisionId", "used"]);
  }
});

test("only an ok result for the exact test revision opens the send card", () => {
  const body = { artifactId: "a", representationRevisionId: "r" };
  const email = "test@example.org";
  const unknown = "Test email: result not known. Nothing was sent to the list.";
  for (const [result, sentence, decisionUsedWhole = false] of [
    [{ outcome: "ok" }, ""],
    [{ outcome: "error", error: "Mailbox full" }, "Test email failed: Mailbox full. Nothing was sent to the list."],
    [{ outcome: "error" }, "Test email failed: No reason given. Nothing was sent to the list."],
    [{ used: false }, "Test email not tried. Nothing was sent to the list."],
    [{ outcome: "unknown" }, unknown],
    [{}, unknown],
    [{ outcome: "ok", representationRevisionId: "other" }, unknown],
    [{ outcome: "ok" }, unknown, true],
  ]) {
    const answer = runPair("test_sent_wrap", "test_sent_check", {
      items: [{ ...body, used: true, ...result }], decisionUsedWhole,
      tested: [body], recipients: [{ artifactId: body.artifactId, email }],
    });
    assert.deepEqual(answer, { verdict: sentence ? "refused" : "ok", sentence, testAddress: sentence ? "" : email });
  }
  assert.equal(refs.test_sent_refuse.data.input.sentence, "{{ sentence }}");
  assert.equal(refs.test_sent_refused.message, "{{ sentence }}");
});

function finishSend(kept, emails, decisionUsedWhole = false) {
  const { items: records } = runPair("records_wrap", "records", { kept, campaignId: "campaign" });
  const items = emails.map(([, , result], i) => ({
    artifactId: `a${i}`, representationRevisionId: `r${i}`, used: true, ...result,
  }));
  const emailBodies = emails.map(([contactId, recipientEmail], i) => ({
    artifactId: items[i].artifactId, representationRevisionId: items[i].representationRevisionId, contactId, recipientEmail,
  })).reverse();
  const recipients = emailBodies.map(({ artifactId, recipientEmail }) => ({ artifactId, email: recipientEmail }));
  const result = runPair("delivery_wrap", "delivery_results", { items, decisionUsedWhole, records, emailBodies, recipients });
  assert.equal(result.verdict, records.length ? "ok" : "none");
  assert.equal(refs.delivery_branch.mapping[result.verdict] ?? "default", records.length ? "ok" : "default");
  const save = refs.save_results.data;
  assert.equal(save.tool, "objects_save_many");
  assert.equal(save.input.type, "@cinatra-ai/email:recipient");
  assert.equal(save.input.items.replace(/^\{#.*?#\}/, ""), "{{ items | tojson }}");
  return result;
}

test("mixed results list failures in card order and update each filed record", () => {
  const filing = refs["email-delivery-subflow"].$referenced_components["email-delivery-agent__file_list"];
  assert.equal(refs.records.output_values.items, filing.output_values.items);
  const error = "Rejected {{ items }} ```";
  const result = finishSend([
    { contactId: "a" }, { email: "Ben@example.org" }, { contactId: "c" },
    { recipientId: "d" }, { contactId: "e" }, { email: "ben@example.org" }, { contactId: "a" },
  ], [
    ["a", "a@example.org", { outcome: "ok" }],
    ["b", "Ben@EXAMPLE.org", { outcome: "error", error }],
    ["c", "c@example.org", { outcome: "error" }],
    ["d", "d@example.org", { used: false }],
    ["e", "e@example.org", { outcome: "unknown" }],
  ]);
  const closing = refs.campaign_summary.message.split("{% else %}")[1].replace(/{% endif %}$/, "");
  const message = closing.replace("{{ recipientCount }}", "7").replace("{{ sentence }}", () => result.sentence);
  assert.equal(message, [
    "The campaign reached 7 recipients in drafting.",
    "Sent: 1", "Failed: 2", `Ben@EXAMPLE.org: ${error}`, "c@example.org: No reason given.",
    "Not tried: 1", "Result not known: 1",
  ].join("\n"));
  const base = { runId: { boundRun: true }, campaignId: "campaign", confirmed: true };
  assert.deepEqual(result.items, [
    { ...base, contactKey: "contact:a", sendStatus: "sent" },
    { ...base, contactKey: "email:Ben@example.org", email: "Ben@example.org", sendStatus: "failed", sendFailureReason: error },
    { ...base, contactKey: "contact:c", sendStatus: "failed" },
    { ...base, contactKey: "contact:d", sendStatus: "not_tried" },
    { ...base, contactKey: "contact:e", sendStatus: "unknown" },
    { ...base, contactKey: "email:ben@example.org", email: "ben@example.org", sendStatus: "not_tried" },
  ]);
});

test("shared records take the worst status and a whole decision makes unused items unknown", () => {
  const email = "shared@example.org";
  const results = [{ outcome: "ok" }, { used: false }, { outcome: "error", error: "Rejected" }, {}];
  for (const [i, status] of ["sent", "not_tried", "failed", "unknown"].entries()) {
    const emails = results.slice(0, i + 1).map((result) => ["a", email, result]);
    const { items, sentence } = finishSend([{ email }], emails);
    assert.equal(items[0].sendStatus, status);
    assert.equal(items[0].sendFailureReason, status === "failed" ? "Rejected" : undefined);
    if (!i) assert.equal(sentence, "Sent: 1");
  }
  const whole = finishSend([{ email }], [["a", email, { used: false }]], true);
  assert.equal(whole.sentence, "Sent: 0\nResult not known: 1");
  assert.equal(whole.items[0].sendStatus, "unknown");
  assert.equal(finishSend([], []).sentence, "Sent: 0");
});
