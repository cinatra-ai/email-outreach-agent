// Lifecycle D W8 — the outreach flow itself.
//
// W6 (#3094) declared what this composite promises: five pauses and no setup
// pause. This suite holds the RUN to that declaration — the flow, not the
// manifest. Since cinatra#3089 two of the five are drawn by the application
// itself: the drafts review on its review card (one review per filed body) and
// the send on its publish card, in front of the top-level publishing step.
// Since cinatra#5291 a third and a fourth are: the list step and the recipients
// review, each from the choice its top-level gate declares. The other one is
// drawn by the screen the manifest declares.
//
// Items (1)-(6) of cinatra#3096, each asserted on cinatra/oas.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));

const PKG = "@cinatra-ai/email-outreach-agent";
const refs = oas.$referenced_components;
const flowMeta = oas.metadata.cinatra;

const recipientsFlow = refs["email-recipient-selection-subflow"];
const draftsFlow = refs["email-drafting-subflow"];
const deliveryFlow = refs["email-delivery-subflow"];
const send = refs.send;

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

/** The screen a pause draws: its own renderer, or the renderer of its one input. */
function screenOf(node) {
  const meta = node.metadata?.cinatra ?? {};
  if (typeof meta.renderer === "string") return meta.renderer;
  const inputRenderers = Object.values(meta.inputRenderers ?? {});
  return inputRenderers.length === 1 ? inputRenderers[0] : undefined;
}

const edges = (flow) =>
  (flow.control_flow_connections ?? []).map((e) => [
    e.from_node.$component_ref,
    e.to_node.$component_ref,
    e.from_branch ?? null,
  ]);
const hasEdge = (flow, from, to) => edges(flow).some(([f, t]) => f === from && t === to);
const dataEdges = (flow) =>
  (flow.data_flow_connections ?? []).map((e) => [
    e.source_node.$component_ref + "." + e.source_output,
    e.destination_node.$component_ref + "." + e.destination_input,
  ]);
const hasDataEdge = (flow, from, to) => dataEdges(flow).some(([f, t]) => f === from && t === to);

// ---------------------------------------------------------------------------
// (1) the setup pause folded into the start form, the data gate retired
// ---------------------------------------------------------------------------

test("(1) the setup pause is gone from the flow", () => {
  assert.equal(pauses.get("setup_gate"), undefined, "setup_gate is still a pause");
  // The run goes from the start form to the steps that settle the call to action (cinatra#5291), from their ok
  // branch to the steps that pick the sender (cinatra#3828), and from their picked branch to the setup write through
  // the two steps that name the campaign (a template and an extract step, cinatra-ai/cinatra#4513), never through a
  // setup pause.
  assert.deepEqual(edges(oas).filter(([from]) => from === "start"), [["start", "cta_given_wrap", null]]);
  assert.deepEqual(edges(oas).filter(([, to]) => to === "from_list"), [["cta_branch", "from_list", "ok"]]);
  assert.deepEqual(edges(oas).filter(([, to]) => to === "context_setup_name_wrap"), [["from_picked_branch", "context_setup_name_wrap", "picked"]]);
  assert.ok(hasEdge(oas, "context_setup_name_wrap", "context_setup_name"), "the name is not extracted next");
  assert.ok(hasEdge(oas, "context_setup_name", "context_setup"), "the setup write does not follow the name");
});

test("(1) the start form asks for two of the setup fields the pause used to ask for; the call to action and the sender mailbox are asked in the flow", () => {
  const start = refs.start;
  const titles = start.inputs.map((i) => i.title);
  for (const field of ["offeringCompanyWebsite", "callToAction", "senderName"]) {
    assert.ok(titles.includes(field), `the run cannot be started with ${field}`);
    assert.ok(
      oas.inputs.some((i) => i.title === field),
      `${field} is not a flow input`,
    );
  }
  for (const field of ["offeringCompanyWebsite", "senderName"]) {
    assert.ok(!(start.metadata.cinatra.hidden ?? []).includes(field), `${field} is hidden on the start form`);
  }
  // The start form asks for exactly the fields named in metadata.cinatra.required: the website and the sender name.
  // The sender mailbox the send takes is picked in the flow, from the sending addresses of the person's connected
  // mailboxes (cinatra#3828). The call to action stays an optional input a caller may start the run with; the form
  // does not draw it, and a run started without one asks for it with a choice of booking pages and a plain text
  // field (cinatra#5291). The start node names no renderer of its own: the application reads only its per-input
  // renderers.
  assert.deepEqual(start.metadata.cinatra.required, ["offeringCompanyWebsite", "senderName"]);
  assert.ok(start.metadata.cinatra.hidden.includes("callToAction"));
  assert.equal(start.metadata.cinatra.renderer, undefined);
  // No input of the start form is drawn by a screen of a package, and the sender address is no start input.
  assert.equal(start.metadata.cinatra.inputRenderers, undefined);
  assert.ok(!titles.includes("senderEmail") && !oas.inputs.some((i) => i.title === "senderEmail"));
});

test("(1) the setup write reads the start form and the settled call to action, not a setup gate output", () => {
  for (const field of ["offeringCompanyWebsite", "senderName"]) {
    assert.ok(hasDataEdge(oas, `start.${field}`, `context_setup.${field}`), `context_setup does not read ${field}`);
  }
  assert.deepEqual(
    dataEdges(oas).filter(([, to]) => to === "context_setup.callToAction"),
    [["cta_value.callToAction", "context_setup.callToAction"]],
  );
  assert.ok(
    !dataEdges(oas).some(([from]) => from.startsWith("setup_gate.")),
    "a data edge still leaves the retired setup pause",
  );
});

test("every start-node input is either drawn on a form or supplied by the flow", () => {
  const starts = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.component_type === "StartNode") starts.push(node);
    Object.values(node).forEach(walk);
  };
  walk(oas);
  assert.ok(starts.length > 0, "the composite has no start node");
  for (const start of starts) {
    const required = new Set(start.metadata?.cinatra?.required ?? []);
    const hidden = new Set(start.metadata?.cinatra?.hidden ?? []);
    for (const input of start.inputs ?? []) {
      assert.ok(
        required.has(input.title) || hidden.has(input.title),
        `${start.id}.${input.title} is neither drawn on a form nor supplied by the flow`,
      );
    }
  }
});

test("(1) the drafting data gate is retired and its failure ends the run with its reason", () => {
  assert.equal(pauses.get("email-drafting-agent__data_gate"), undefined, "the data gate is still a pause");
  const missing = edges(draftsFlow).find(([from, , branch]) => from === "email-drafting-agent__check_inputs" && branch === "default");
  assert.ok(missing, "the missing-inputs branch is gone");
  const [, target] = missing;
  const node = draftsFlow.$referenced_components[target];
  assert.equal(node.component_type, "OutputMessageNode", "the missing-inputs branch no longer ends the run");
  assert.match(node.message, /recipient/i, "the ending does not state the reason it stopped");
  assert.ok(hasEdge(draftsFlow, target, "email-drafting-agent__end"), "the stated reason does not reach the end");
});

// ---------------------------------------------------------------------------
// (2) the pauses: one on the screen the manifest declares, the others drawn by
//     the application itself
// ---------------------------------------------------------------------------

// The drafts review is a top-level step: the generator hoists the drafting
// pack's review out of the copy, because the application opens a review with
// its artifacts only at a review step of the root flow (core's check that a review step with artifacts is a node of the top-level flow).
const REVIEWED = "drafts_review_gate";
// The list step and the recipients review are top-level steps too: the
// application draws a choice only on a gate of the root flow, from the rows the
// gate's declared input carries.
const CHOSEN = [
  ["cta_gate", "pages"],
  ["from_gate", "senders"],
  ["scope_gate", "lists"],
  ["review_gate", "rows"],
];
// The call to action of a run started without one (cinatra#5291): the choice of a booking page above, and when
// there is none to offer or none was picked, this step, which declares only a schema and is drawn with the
// application's plain field.
const TYPED = "cta_text_gate";
// The address of the test email (cinatra#4860): one plain text field, as the call to action.
const TEST_ADDRESS = "test_address_gate";

test("(2) the run pauses exactly eight times, and up to two more for the call to action", () => {
  // The flow declares five pauses and up to two more for the call to action.
  // The application adds the context selector in drafting and the two publishing pauses.
  assert.deepEqual([...pauses.keys()].sort(), [REVIEWED, ...CHOSEN.map(([id]) => id), TYPED, TEST_ADDRESS].sort());
  assert.equal(draftsFlow.metadata.cinatra.contextSlots.length, 1);
  assert.equal(draftsFlow.metadata.cinatra.contextSlots[0].selectionMode, "interactive");
  const publishing = oas.nodes.map((n) => n.$component_ref).filter((id) => refs[id]?.metadata?.cinatra?.publishes === true);
  assert.deepEqual(publishing, ["test_send", "send"]);
});

test("(2) each pause draws the one screen the manifest declares for it, or the application's card", () => {
  assert.deepEqual(flowMeta.hitlScreens, ["@cinatra-ai/context-selection-agent:context-selector"]);
  // The drafts review draws no screen of its own: its marker names the filed
  // bodies, and the application opens one review per body on its review card.
  const review = pauses.get(REVIEWED).metadata.cinatra;
  assert.equal(screenOf(pauses.get(REVIEWED)), undefined);
  assert.deepEqual(review.artifactReview, { targetsInput: "reviewTargets" });
  // The booking page step, the sender step, the list step and the recipients review draw no screen of their own:
  // the application draws the choice each declares.
  for (const [id, rowsFrom] of CHOSEN) {
    assert.equal(screenOf(pauses.get(id)), undefined, `the "${id}" pause draws a screen of its own`);
    assert.equal(pauses.get(id).metadata.cinatra.choice.rowsFrom, rowsFrom);
    assert.ok(oas.nodes.some((n) => n.$component_ref === id), `the "${id}" pause is not a top-level step`);
  }
  // The text field of the call to action names no screen either: it declares only a schema.
  assert.equal(screenOf(pauses.get(TYPED)), undefined);
  assert.equal(pauses.get(TYPED).metadata.cinatra.choice, undefined);
  assert.deepEqual(Object.keys(pauses.get(TYPED).metadata.cinatra.inputMessageSchema.properties), ["userResponse"]);
  // The send draws no screen of its own: the application's publish card shows its rows.
  assert.equal(send.metadata.cinatra.publishes, true);
  assert.deepEqual(send.metadata.cinatra.publishRows.map((row) => row.label), ["From", "Recipients", "Emails", "Test email sent to (look at it before you allow the send)"]);
});

test("(2) no pause draws an intermediate output screen", () => {
  for (const [id, node] of pauses) {
    assert.ok(!String(screenOf(node)).endsWith(":output"), `the "${id}" pause draws an output screen`);
  }
});

test("(2) the recipients output screen stays on the step that names it, and the drafting step draws none", () => {
  assert.equal(
    recipientsFlow.$referenced_components["email-recipient-selection-agent__generate"].metadata.cinatra.renderer,
    "@cinatra-ai/email-recipient-selection-agent:output",
  );
  assert.equal(draftsFlow.$referenced_components["email-drafting-agent__draft"].metadata.cinatra.renderer, undefined);
});

// ---------------------------------------------------------------------------
// (3) the review stops fed with what they review
// ---------------------------------------------------------------------------

test("(3) the recipients review is fed the recipients it reviews", () => {
  // Its rows are built from the list the recipient fetch saved: the copy hands on the list's reference, the
  // review reads that list and builds one row per recipient, and the rows reach the gate's declared input.
  const gate = pauses.get("review_gate");
  assert.equal(gate.metadata.cinatra.choice.rowsFrom, "rows");
  assert.ok(hasDataEdge(recipientsFlow, "email-recipient-selection-agent__generate.confirmedRecipientsRef", "email-recipient-selection-agent__end.confirmedRecipientsRef"));
  assert.ok(hasDataEdge(oas, "recipients_flow.confirmedRecipientsRef", "review_ref_wrap.confirmedRecipientsRef"));
  assert.ok(hasDataEdge(oas, "review_ref.listRef", "read_recipients.listRef"));
  assert.equal(refs.read_recipients.data.tool, "objects_read");
  assert.ok(hasDataEdge(oas, "read_recipients.data", "review_rows_wrap.data"));
  assert.ok(hasDataEdge(oas, "review_rows.rows", "review_gate.rows"));
});

test("(3) the drafts review is fed the bodies it reviews, as filed email bodies", () => {
  const file = draftsFlow.$referenced_components["email-drafting-agent__file_drafts"];
  assert.equal(file.data.tool, "artifact_materialize");
  assert.equal(file.data.input.objectTypeId, "@cinatra-ai/email:body");
  assert.equal(file.data.input.node_id, "email-drafting-agent__file_drafts");
  const gate = pauses.get(REVIEWED);
  assert.equal(gate.metadata.cinatra.surfaceGateInputs, true);
  assert.ok(gate.inputs.some((i) => i.title === "reviewTargets"));
  assert.ok(oas.nodes.some((n) => n.$component_ref === REVIEWED), "the drafts review is not a top-level step");
  // The copy hands the filed bodies out through its end; the top-level review takes them from the copy.
  assert.ok(hasDataEdge(draftsFlow, "email-drafting-agent__file_drafts.reviewTargets", "email-drafting-agent__end.reviewTargets"));
  assert.ok(hasDataEdge(oas, "drafts_flow.reviewTargets", `${REVIEWED}.reviewTargets`));
  assert.ok(hasEdge(draftsFlow, "email-drafting-agent__file_drafts", "email-drafting-agent__end"), "the copy does not end after the filing");
  assert.ok(hasEdge(oas, "drafts_flow", "drafts_outcome_branch"), "the copy's outcome is not read after the copy");
  assert.deepEqual(
    edges(oas).filter(([, to]) => to === REVIEWED),
    [["drafts_outcome_branch", REVIEWED, "drafted"]],
    "the review does not follow the copy's drafted outcome",
  );
});

test("(3) the recipients review asks which recipients to leave out, and the drafts review requires an answer", () => {
  const recipients = pauses.get("review_gate").metadata.cinatra;
  assert.equal(recipients.requiresApproval, true);
  assert.equal(recipients.choice.selection, "several");
  assert.equal(recipients.choice.minSelected, 0, "the recipients review requires a recipient to be ticked");
  assert.equal(recipients.inputMessageSchema, undefined, "the recipients review still asks for a decision");
  const drafts = pauses.get(REVIEWED).metadata.cinatra;
  assert.equal(drafts.requiresApproval, true);
  assert.deepEqual(drafts.inputMessageSchema.required, ["userResponse"]);
});

// ---------------------------------------------------------------------------
// (4) the publish stop before the send
// ---------------------------------------------------------------------------

test("(4) the send is a top-level step of the flow, after the prepared send, the test email recorded as handed over and the person's release", () => {
  // The delivery copy prepares the send and sends nothing: it files the
  // recipient records (a check of the list, its read, a step that builds one
  // record per recipient, and the host's save-many step) and reads what the
  // send mails, in generic steps whose last check ends the copy on its ok
  // branch (cinatra-ai/cinatra#5107, #5278). The send is carried to the top
  // level, where the application stops the run in front of it.
  assert.ok(hasEdge(deliveryFlow, "email-delivery-agent__start", "email-delivery-agent__file_ref_wrap"));
  assert.ok(hasEdge(deliveryFlow, "email-delivery-agent__file_list_branch", "email-delivery-agent__file_recipients"));
  assert.ok(hasEdge(deliveryFlow, "email-delivery-agent__file_recipients", "email-delivery-agent__send_inputs_wrap"));
  assert.ok(hasEdge(deliveryFlow, "email-delivery-agent__file_list_branch", "email-delivery-agent__send_inputs_wrap"), "an empty list does not go on to the read");
  assert.ok(deliveryFlow.control_flow_connections.some((e) => e.from_node.$component_ref === "email-delivery-agent__resolve_send_branch" && e.from_branch === "ok" && e.to_node.$component_ref === "email-delivery-agent__end"), "the copy does not end on the read's ok branch");
  assert.equal(deliveryFlow.$referenced_components["email-delivery-agent__resolve_send"].metadata.cinatra.riskClass, "read_only");
  assert.equal(deliveryFlow.$referenced_components["email-delivery-agent__send"], undefined, "the send is still nested in the copy");
  // cinatra#4860: the test email stands between the prepared send and the send.
  assert.ok(hasEdge(oas, "sender_flow", "test_address_gate"), "the test email does not follow the prepared send");
  assert.deepEqual(edges(oas).filter(([from]) => from === "test_sent_branch"), [["test_sent_branch", "send", "ok"], ["test_sent_branch", "test_sent_refuse", "default"]], "the send does not follow the test email recorded as handed over");
  // cinatra#4860: after the send, the fixed read step asks the host which approved emails were used.
  assert.ok(hasEdge(oas, "send", "read_items_used"));
  assert.ok(hasEdge(oas, "read_items_used", "campaign_summary"));
  assert.deepEqual(edges(oas).filter(([, to]) => to === "send").map(([from]) => from), ["test_sent_branch"]);
  assert.equal(send.metadata.cinatra.requiresApproval, false, "a second approval stands beside the publish card");
});

// cinatra#4860: the send is the model step that calls email_send once per approved email; the host fills each call
// from the card the person released (the From row included), so the step takes the sender only for its card.
test("(4) the sender mailbox is carried to the send step, whose card shows it; the campaign id is not", () => {
  const titles = send.inputs.map((i) => i.title);
  assert.ok(titles.includes("senderEmail"), "the send step is not given the sender mailbox");
  assert.ok(!titles.includes("campaignId"), "the send step still takes the campaign id of the retired send start");
  assert.ok(hasDataEdge(oas, "from_picked.senderEmail", "send.senderEmail"), "the picked sender mailbox never reaches the send");
  assert.deepEqual(send.metadata.cinatra.publishRows[0], { label: "From", input: "senderEmail" });
});

// ---------------------------------------------------------------------------
// (5) the drafting step reads the pinned context through the artifact read road
// ---------------------------------------------------------------------------

test("(5) the application adds context selection inside the drafting copy", () => {
  assert.doesNotMatch(JSON.stringify(oas), /context_offeringContext|context-offeringContext-subflow|ctx-offeringContext-/);
  assert.equal(Object.hasOwn(flowMeta, "contextSlots"), false);
  for (const flow of [oas, draftsFlow]) {
    const start = flow.$referenced_components[flow.start_node.$component_ref];
    assert.doesNotMatch(
      JSON.stringify([flow.inputs, start]),
      /contextParentPackageName|offeringContextSlotId|contextProjectId|contextSlotBindings/,
    );
  }
  assert.ok(!(refs.drafts_flow.inputs ?? []).some((i) => i.title === "contextSlotBindings"));
  assert.deepEqual(dataEdges(oas).filter(([, to]) => to === "drafts_flow.contextSlotBindings"), []);
});

test("(5) the drafting step reads the pinned context supplied by the application", () => {
  const draft = draftsFlow.$referenced_components["email-drafting-agent__draft"];
  assert.ok(
    (draft.inputs ?? []).some((i) => i.title === "contextSlotBindings"),
    "the drafting step declares no context bindings input",
  );
  assert.deepEqual(dataEdges(draftsFlow).filter(([, to]) => to === "email-drafting-agent__draft.contextSlotBindings"), []);
  assert.match(draft.data.system, /artifact_representation_get/, "the drafting step does not use the artifact read road");
  assert.ok(
    !/offeringContextSlotId|contextProjectId/.test(JSON.stringify(draft)),
    "the drafting step still reaches into the parent's slot",
  );
});

// ---------------------------------------------------------------------------
// (6) the end node states the campaign's results, in plain language
// ---------------------------------------------------------------------------

test("(6) the run ends stating the campaign's results", () => {
  const summary = refs.campaign_summary;
  assert.ok(summary, "the run has no closing statement");
  assert.equal(summary.component_type, "OutputMessageNode");
  assert.ok(hasEdge(oas, "read_items_used", "campaign_summary"), "the closing statement does not follow the read of the send");
  assert.ok(hasEdge(oas, "campaign_summary", "end"), "the closing statement does not reach the end");
  assert.ok(
    !hasEdge(oas, "send", "end") && !hasEdge(oas, "read_items_used", "end") && !hasEdge(oas, "sender_flow", "end"),
    "the run can still end without stating its results",
  );
  const outputs = refs.end.outputs.map((o) => o.title);
  for (const title of ["campaignId", "recipientCount", "sendItems", "decisionUsedWhole"]) {
    assert.ok(outputs.includes(title), `the end node does not carry ${title}`);
  }
});

test("(6) an empty or failed campaign ends in plain language, not in a code", () => {
  const message = refs.campaign_summary.message;
  assert.match(message, /no recipients/i, "an empty campaign has no plain-language ending");
  assert.match(message, /could not be sent|failed/i, "a failed campaign has no plain-language ending");
  assert.match(message, /\{\{ *recipientCount/, "the ending does not state how many recipients were reached");
});
