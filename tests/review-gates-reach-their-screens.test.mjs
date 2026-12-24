// ---------------------------------------------------------------------------
// The review gates reach their screens — zero-dependency, runs under
// tests/run.mjs. cinatra-ai/cinatra#3089.
//
// A gate's declared inputs reach the screen that draws it by one road only.
// The pinned WayFlow runtime never writes the task's metadata, so the host's
// pendingApproval channel is always empty. What the host does read is the
// gate's own message: when that whole message is one JSON object, the host
// spreads its keys into the renderer's values. The loader writes that message
// as a JSON object of the gate's inputs only when the gate declares
// `metadata.cinatra.surfaceGateInputs: true`. Without the flag, the loader
// writes an empty template, the message is empty, and the screen receives
// nothing: a review that offers no rows, so one press of Continue keeps
// recipients nobody saw. The recipients review is drawn from the choice its
// gate declares (cinatra#5291), whose rows reach the application by this road.
//
// The two helpers below copy the two halves of that road, so this suite can
// hold the pack to it without the runtime:
//   - gateMessage: the loader's gate template rule
//     (cinatra docker/wayflow/agent_loader.py, _reconcile_input_message_gates)
//     and the render of that template with the gate's input values.
//   - hostValues: the host's read of the gate message into renderer values
//     (cinatra packages/agents/src/execution.ts, historyText → spreadFromOutput
//     → enrichedValues).
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const declaredList = JSON.parse(readFileSync(path.join(root, "scripts/embedded-copies.json"), "utf8"));

/** Every InputMessageNode in the composite, parent flow and inlined subflows. */
function collectPauses(node, out = new Map()) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) collectPauses(v, out);
    return out;
  }
  if (node.component_type === "InputMessageNode" && typeof node.id === "string") out.set(node.id, node);
  for (const v of Object.values(node)) collectPauses(v, out);
  return out;
}

const pauses = collectPauses(oas);

// ---------------------------------------------------------------------------
// The loader half: the gate template and its render.
// ---------------------------------------------------------------------------

const GATE_INPUT_TITLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The template the loader writes for a gate node (null when it leaves the node as it is). */
function gateTemplate(node) {
  const titles = (node.inputs ?? []).map((i) => (i && typeof i === "object" ? i.title : undefined));
  const allOk =
    titles.length > 0 &&
    titles.every((t) => typeof t === "string" && GATE_INPUT_TITLE.test(t)) &&
    new Set(titles).size === titles.length;
  if (!allOk || node.message_template) return null;
  const surface = node.metadata?.cinatra?.surfaceGateInputs === true; // strict, never truthy
  if (surface) {
    return "{" + titles.map((t) => `"${t}": {% if ${t} %}{{ ${t} | tojson }}{% else %}null{% endif %}`).join(", ") + "}";
  }
  return titles.map((t) => `{% if ${t} %}{% endif %}`).join("");
}

/** Jinja truthiness for the values a gate input can hold. */
function truthy(v) {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v) || typeof v === "string") return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return Boolean(v);
}

/** Renders exactly the two template shapes the loader writes; any other markup is an error. */
function renderTemplate(template, values) {
  const out = template
    .replace(
      /\{% if ([A-Za-z_][A-Za-z0-9_]*) %\}\{\{ \1 \| tojson \}\}\{% else %\}null\{% endif %\}/g,
      (_, t) => (truthy(values[t]) ? JSON.stringify(values[t]) : "null"),
    )
    .replace(/\{% if ([A-Za-z_][A-Za-z0-9_]*) %\}\{% endif %\}/g, "");
  assert.ok(!/\{%|\{\{/.test(out), `the template carries markup this copy does not know: ${template}`);
  return out;
}

/** The text of the message a gate sends the host, given its input values. */
function gateMessage(node, values) {
  const template = gateTemplate(node);
  assert.notEqual(template, null, `the loader leaves gate ${node.id} without a template: it would not mount`);
  return renderTemplate(template, values);
}

// ---------------------------------------------------------------------------
// The host half: the gate message read into the renderer's values.
// ---------------------------------------------------------------------------

/** The values the host hands the gate's screen, given the gate message and the run's inputs. */
function hostValues(messageText, inputParams = {}) {
  const interruptPayload = {}; // the pinned runtime never writes task.metadata
  const historyText = messageText && messageText.length > 0 ? messageText : undefined;
  const interruptOutput =
    historyText ?? (Object.keys(interruptPayload).length > 0 ? JSON.stringify(interruptPayload) : undefined);
  const spreadFromOutput = (() => {
    if (typeof interruptOutput !== "string") return {};
    const trimmed = interruptOutput.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return {};
    try {
      const p = JSON.parse(trimmed);
      return p && typeof p === "object" && !Array.isArray(p) ? p : {};
    } catch {
      return {};
    }
  })();
  const reserved = new Set(["output", "stepNumber"]);
  const stripReserved = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !reserved.has(k)));
  const spreadSafe = historyText === undefined ? stripReserved(spreadFromOutput) : spreadFromOutput;
  return {
    ...inputParams,
    ...stripReserved(interruptPayload),
    ...spreadSafe,
    ...(interruptOutput !== undefined ? { output: interruptOutput } : {}),
  };
}

// ---------------------------------------------------------------------------
// The declared differences from the children.
// ---------------------------------------------------------------------------

/** Every declared difference that takes the surfacing flag off a child's gate. */
function flagOmissions(child, step) {
  return declaredList
    .flatMap((group) => group.declared ?? [])
    .filter(
      (d) =>
        d.child === child &&
        d.step === step &&
        typeof d.path === "string" &&
        d.path.split(".").includes("surfaceGateInputs"),
    );
}

// The recipients review is the recipient selection pack's own review step,
// hoisted out of the copy to the outreach's top level under this id
// (scripts/embedded-copies.json); the application draws the choice it declares
// from the rows its one input carries.
const RECIPIENTS = {
  id: "review_gate",
  child: "cinatra-ai/email-recipient-selection-agent",
  step: "approval_gate",
};
// The drafts review is the drafting pack's own review step, hoisted out of the
// copy to the outreach's top level under this id (scripts/embedded-copies.json).
const DRAFTS = { id: "drafts_review_gate", child: "cinatra-ai/email-drafting-agent", step: "approval_gate" };

// The run's own start values, which the host also spreads into every screen.
const RUN_INPUTS = {
  cinatra_run_id: "run-1",
  offeringCompanyWebsite: "https://example.com",
  callToAction: "Book a call",
  senderName: "Alex Example",
};

// ---------------------------------------------------------------------------
// The copies of the two halves tell the two cases apart.
// ---------------------------------------------------------------------------

test("a gate without the surfacing flag hands its screen none of its inputs", () => {
  const gate = structuredClone(pauses.get(RECIPIENTS.id));
  delete gate.metadata.cinatra.surfaceGateInputs;
  const values = hostValues(gateMessage(gate, { rows: [{ id: "c-1", title: "Ada Example" }] }));
  assert.equal(values.rows, undefined);
});

test("a gate on its first visit, before any input is set, still hands its screen a parseable message", () => {
  const gate = structuredClone(pauses.get(RECIPIENTS.id));
  gate.metadata.cinatra.surfaceGateInputs = true;
  const values = hostValues(gateMessage(gate, {}));
  assert.ok("rows" in values && values.rows === null);
});

// ---------------------------------------------------------------------------
// The recipients review
// ---------------------------------------------------------------------------

test("the recipients review asks the loader to surface its inputs", () => {
  const gate = pauses.get(RECIPIENTS.id);
  assert.ok(gate, `${RECIPIENTS.id} is not a pause of the outreach`);
  assert.equal(gate.metadata.cinatra.surfaceGateInputs, true, `${RECIPIENTS.id} does not set surfaceGateInputs: true`);
});

test("the recipients the run generated reach the recipients review screen", () => {
  const gate = pauses.get(RECIPIENTS.id);
  const rows = [
    { id: "c-1", title: "Ada Example", detail: "ada@example.com · Example One" },
    { id: "c-2", title: "Ben Example", detail: "ben@example.com · Example Two" },
  ];
  const values = hostValues(gateMessage(gate, { rows }), RUN_INPUTS);
  assert.deepEqual(values.rows, rows, "the screen does not receive the recipients");
  assert.equal(gate.metadata.cinatra.choice.rowsFrom, "rows", "the choice is not drawn from the rows the gate receives");
});

test("the declared list does not take the surfacing flag off the recipients review", () => {
  assert.ok(oas.nodes.some((n) => n.$component_ref === RECIPIENTS.id), `${RECIPIENTS.id} is not a top-level step`);
  // Neither the copy's declared list nor the hoist's own list takes the flag off it.
  assert.deepEqual(flagOmissions(RECIPIENTS.child, RECIPIENTS.step), []);
  const hoist = declaredList.flatMap((group) => group.hoist ?? []).find((item) => item.as === RECIPIENTS.id);
  assert.equal(hoist.step, RECIPIENTS.step);
  assert.deepEqual(
    hoist.declared.filter((d) => typeof d.path === "string" && d.path.split(".").includes("surfaceGateInputs")),
    [],
  );
});

// ---------------------------------------------------------------------------
// The send's publish card. Since cinatra#3089 the send confirmation is no gate
// of the flow: the send is the flow's top-level publishing step, and the
// application stops the run in front of it and surfaces every input of the step
// in the publish decision; the card draws the rows the step declares. So what
// reaches the card is what reaches the send's inputs.
// ---------------------------------------------------------------------------

test("the send confirmation is no gate of the outreach: the publish card stands in front of the send", () => {
  assert.equal(pauses.get("email-delivery-agent__approval_gate"), undefined, "a confirmation gate is still a pause of the outreach");
  assert.equal(oas.$referenced_components.send.metadata.cinatra.publishes, true);
});

test("the mailbox and every row the publish card shows reach the send's inputs", () => {
  const send = oas.$referenced_components.send;
  const titles = send.inputs.map((i) => i.title);
  const fed = (input) =>
    oas.data_flow_connections.filter((e) => e.destination_node.$component_ref === "send" && e.destination_input === input);
  for (const input of ["senderEmail", ...send.metadata.cinatra.publishRows.map((row) => row.input)]) {
    assert.ok(titles.includes(input), `the send declares no input ${input}`);
    assert.equal(fed(input).length, 1, `the send's ${input} is not fed by exactly one data edge`);
  }
});

// ---------------------------------------------------------------------------
// The drafts review — the flag. Its references (draftBodyArtifacts,
// draftBundleRef) are not what its screen reads; the read step before it hands
// it the saved drafts as draftBundle, which
// tests/drafts-review-reaches-its-screen.test.mjs holds.
// ---------------------------------------------------------------------------

test("the drafts review asks the loader to surface its inputs", () => {
  const gate = pauses.get(DRAFTS.id);
  assert.ok(gate, `${DRAFTS.id} is not a pause of the outreach`);
  assert.equal(gate.metadata.cinatra.surfaceGateInputs, true, `${DRAFTS.id} does not set surfaceGateInputs: true`);
  assert.ok(oas.nodes.some((n) => n.$component_ref === DRAFTS.id), `${DRAFTS.id} is not a top-level step`);
  // Neither the copy's declared list nor the hoist's own list takes the flag off it.
  assert.deepEqual(flagOmissions(DRAFTS.child, DRAFTS.step), []);
  const hoist = declaredList.flatMap((group) => group.hoist ?? []).find((item) => item.as === DRAFTS.id);
  assert.equal(hoist.step, DRAFTS.step);
  assert.deepEqual(
    hoist.declared.filter((d) => typeof d.path === "string" && d.path.split(".").includes("surfaceGateInputs")),
    [],
  );
});
