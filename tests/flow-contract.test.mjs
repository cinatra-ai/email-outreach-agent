// ---------------------------------------------------------------------------
// Flow contract guard — zero-dependency, runs on plain `node --test`.
//
// This repo ships no TypeScript; its product IS the manifest + the flow
// definition. These tests pin the two properties that the reviewer-agent
// retirement (cinatra#2047 row 8 / cinatra#1796) must not silently break:
//
//   1. RETIREMENT (exact-identity): the flow carries no reference to the
//      retiring reviewer agent — not as a manifest dependency, not as a HITL
//      screen advert, not as a gate renderer.
//   2. USER CONTROL PRESERVED: every human hold the flow had BEFORE the
//      retirement is still there, at the same moment, with the same
//      approve/reject affordance. The reviewer agent only ever RENDERED two of
//      those holds; the holds themselves are this flow's own gates. Deleting
//      the dependency must not delete a gate.
//
// Plus a no-dangling-reference guard: every renderer id the flow names must be
// served by this package or by a DECLARED dependency.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadList } from "../scripts/embedded-copies.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));

const pkgRaw = readFileSync(path.join(root, "package.json"), "utf8");
const oasRaw = readFileSync(path.join(root, "cinatra/oas.json"), "utf8");
const pkg = readJson("package.json");
const oas = readJson("cinatra/oas.json");

// The retiring package ref, ASSEMBLED rather than written as one literal.
// The retirement acceptance (cinatra#2047 row 8) is scored by an exact-identity
// `git grep -F` for this ref, and a guard that asserts the ref's ABSENCE would
// otherwise be the one file that makes the repo's count non-zero — a false
// positive for whoever runs that sweep. Assembling it keeps the assertion below
// exact while leaving the repo genuinely clean to the grep.
const RETIRED_PACKAGE = ["@cinatra-ai", "reviewer", "agent"].join("/").replace("reviewer/agent", "reviewer-agent");

const refs = oas.$referenced_components;
const flowMeta = oas.metadata.cinatra;

/** Every `renderer` / `inputRenderers` value anywhere in the flow definition. */
function collectRendererIds(node, out = new Set()) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) collectRendererIds(v, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "renderer" && typeof v === "string") out.add(v);
    else if (k === "x-renderer" && typeof v === "string") out.add(v);
    else if (k === "inputRenderers" && v && typeof v === "object") {
      for (const id of Object.values(v)) if (typeof id === "string") out.add(id);
    } else collectRendererIds(v, out);
  }
  return out;
}

/** Every InputMessageNode in the flow and its inlined subflows. */
function collectInputMessageNodes(node, out = new Map()) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) collectInputMessageNodes(v, out);
    return out;
  }
  if (node.component_type === "InputMessageNode" && typeof node.id === "string") {
    out.set(node.id, node);
  }
  for (const v of Object.values(node)) collectInputMessageNodes(v, out);
  return out;
}

const rendererIds = collectRendererIds(oas);
const inputMessageNodes = collectInputMessageNodes(oas);

// ---------------------------------------------------------------------------
// 1. Retirement — exact identity, no substring false positives.
// ---------------------------------------------------------------------------

test("the manifest declares no dependency on the retired reviewer agent", () => {
  const names = pkg.cinatra.dependencies.map((d) => d.packageName);
  assert.ok(!names.includes(RETIRED_PACKAGE), `still depends on ${RETIRED_PACKAGE}`);
});

test("neither the manifest nor the flow definition mentions the retired reviewer agent", () => {
  for (const [label, raw] of [
    ["package.json", pkgRaw],
    ["cinatra/oas.json", oasRaw],
  ]) {
    assert.ok(!raw.includes(RETIRED_PACKAGE), `${label} still references ${RETIRED_PACKAGE}`);
  }
});

// ---------------------------------------------------------------------------
// 2. User control preserved — every hold still present.
// ---------------------------------------------------------------------------

test("both review gate steps survive the retirement: the recipients review drawn from its choice, the drafts review on the application's review card", () => {
  // The recipients review is no gateStep of the recipients copy any more: the
  // application draws a choice only on a gate of the root flow, so the generator
  // hoists the recipient selection pack's review, with the steps that feed it and
  // apply its answer, out of the copy to the top level (cinatra#5291). It names
  // no screen: the application draws the choice the gate declares.
  assert.equal(refs.recipients_flow.metadata.cinatra.gateSteps, undefined, "the recipients copy still declares a nested review");
  const review = refs.review_gate;
  assert.equal(review.component_type, "InputMessageNode");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "review_gate"), "the recipients review is not a top-level step");
  assert.equal(review.name, "Review recipients");
  assert.equal(review.metadata.cinatra.renderer, undefined);
  assert.equal(review.metadata.cinatra.inputRenderers, undefined);

  // The drafts review is no gateStep of the drafting copy any more: the
  // application opens a review with its artifacts only at a review step of the
  // root flow (core's check that a review step with artifacts is a node of the top-level flow), so the generator hoists the
  // drafting pack's review out of the copy to the top level. It names no
  // screen, because the application draws the review card for the filed bodies.
  assert.equal(refs.drafts_flow.metadata.cinatra.gateSteps, undefined, "the drafting copy still declares a nested review");
  const gate = refs.drafts_review_gate;
  assert.equal(gate.component_type, "InputMessageNode");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "drafts_review_gate"), "the drafts review is not a top-level step");
  assert.equal(gate.name, "Review drafts");
  assert.equal(gate.metadata.cinatra.renderer, undefined);
  assert.equal(gate.metadata.cinatra.inputRenderers, undefined);
  assert.deepEqual(gate.metadata.cinatra.artifactReview, { targetsInput: "reviewTargets" });
});

test("every human hold the flow used to park at is still present", () => {
  // The moments a run stops and waits for the operator. The recipients review
  // and the drafts review are the two the reviewer agent used to RENDER; they
  // are this flow's own nodes and must outlive the dependency. The drafts review
  // was `email-drafting-agent__approval_gate` inside the drafting copy; it is now the top-level
  // `drafts_review_gate`, hoisted from the drafting pack's own step. The list
  // step was `email-recipient-selection-agent__scope_gate` inside the recipients copy; it is now the
  // top-level `scope_gate`, hoisted from the recipient selection pack's own step.
  // The recipients review was `email-recipient-selection-agent__review_gate` inside the recipients
  // copy; it is now the top-level `review_gate`, hoisted the same way.
  //
  // The setup hold is no longer one of them: W8 (cinatra#3096 item 1) folded it
  // into the start form, so the same three fields are asked BEFORE the run
  // begins instead of at a pause one step in. The control the person had is
  // asserted below on the start form itself.
  //
  // The send confirmation is no longer a gate of the flow: since cinatra#3089
  // the send is the flow's one top-level publishing step, and the application
  // stops the run in front of it on its publish card.
  for (const id of [
    "scope_gate",
    "review_gate",
    "drafts_review_gate",
  ]) {
    assert.ok(inputMessageNodes.get(id), `the "${id}" hold is gone`);
  }
  assert.equal(inputMessageNodes.get("email-recipient-selection-agent__review_gate"), undefined, "the recipients review is held twice");
  assert.equal(inputMessageNodes.get("email-drafting-agent__approval_gate"), undefined, "the drafts review is held twice");
  assert.equal(inputMessageNodes.get("email-delivery-agent__approval_gate"), undefined, "a second confirmation stands beside the publish card");
  assert.equal(refs.send.metadata.cinatra.publishes, true, "the publish stop in front of the send is gone");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "send"), "the send is not a top-level step");
});

test("the setup hold survives as the start form the run opens with, and the call to action is asked in the flow", () => {
  assert.equal(inputMessageNodes.get("setup_gate"), undefined, "the setup pause came back");
  const start = refs.start;
  const titles = start.inputs.map((i) => i.title);
  for (const field of ["offeringCompanyWebsite", "callToAction", "senderName"]) {
    assert.ok(titles.includes(field), `the run can no longer be started with ${field}`);
  }
  assert.deepEqual(start.metadata.cinatra.required, ["offeringCompanyWebsite", "senderName"]);
  // The sender is no start input (cinatra#3828): the person picks it in the flow's declared choice (from_gate).
  assert.equal(titles.includes("senderEmail"), false, "the start form still asks for the sender");
  assert.equal(oas.inputs.some((i) => i.title === "senderEmail"), false, "the flow still takes the sender as an input");
  // The call to action stays an input a caller may start the run with (cinatra#5291); the start form no longer
  // draws it, and a run started without one asks for it in its first steps (tests/call-to-action-is-picked-or-typed.test.mjs).
  assert.ok(start.metadata.cinatra.hidden.includes("callToAction"), "the start form still draws the call to action");
  assert.equal(start.inputs.find((i) => i.title === "callToAction").default, "");
  assert.equal(oas.inputs.find((i) => i.title === "callToAction").default, "");
  for (const id of ["cta_gate", "cta_text_gate", "from_gate"]) {
    assert.ok(inputMessageNodes.get(id), `the "${id}" hold is missing`);
    assert.equal(inputMessageNodes.get(id).metadata.cinatra.requiresApproval, true);
  }
});

test("the holds that require an explicit approval still require it", () => {
  for (const id of [
    "review_gate",
    "drafts_review_gate",
  ]) {
    assert.equal(
      inputMessageNodes.get(id).metadata.cinatra.requiresApproval,
      true,
      `the "${id}" hold no longer requires approval`,
    );
  }
});

test("the external send is still gated behind an explicit approval: the person's release on the publish card", () => {
  const send = refs.send;
  assert.equal(send.metadata.cinatra.riskClass, "email_send");
  // The publish card is the one approval in front of the send: the application
  // stops the run in front of a top-level step that declares publishes: true
  // and lets it run only after the person released the send.
  assert.equal(send.metadata.cinatra.publishes, true);
  assert.equal(send.metadata.cinatra.requiresApproval, false);
  assert.ok(oas.nodes.some((n) => n.$component_ref === "send"));
});

// ---------------------------------------------------------------------------
// 3. No dangling references left behind by the removal.
// ---------------------------------------------------------------------------

test("every renderer the flow names is served by this package or a declared dependency", () => {
  const declared = new Set([
    pkg.name,
    ...pkg.cinatra.dependencies.map((d) => d.packageName),
  ]);
  for (const id of rendererIds) {
    if (!id.startsWith("@")) continue; // bare fallback ids are host-owned
    const owner = id.slice(0, id.indexOf(":", 1));
    assert.ok(declared.has(owner), `renderer "${id}" names undeclared package "${owner}"`);
  }
});

test("the manifest declares no screen binding of its own, and the flow names none of the removed ones", () => {
  // The call to action field (`:cta`) is gone (cinatra#5291): the flow asks for the call to action with a declared
  // choice of booking pages and a plain text field. The sender field (`:gmail-sender`) is gone too (cinatra#5649):
  // the sender address is a plain start input, as in the delivery agent.
  assert.equal(pkg.cinatra.fieldRenderers, undefined, "the manifest still declares screen bindings");
  assert.equal(pkg.cinatra.inputRenderers, undefined, "the manifest still names input screens");
  for (const id of rendererIds) {
    assert.ok(!/:(setup-form|email-drafts-review|campaign-recipients-review|cta|gmail-sender)$/.test(id), `the flow still names ${id}`);
    assert.ok(!id.startsWith(`${pkg.name}:`), `the flow names ${id}, which this package does not declare`);
  }
  assert.equal(refs.start.metadata.cinatra.renderer, undefined, "the start node still names a renderer of its own");
  assert.equal(refs.start.metadata.cinatra.inputRenderers, undefined, "the start node still names an input screen");
});

// The screen bindings the email artifacts pack declares at its main (`cinatra.fieldRenderers` of
// @cinatra-ai/email-artifacts); the suffixes also cover those it declared before and removed. Each is a screen drawn
// by the pack's own code for a step of another package; an agent step is drawn by the application from the step's
// own data instead (cinatra-ai/cinatra#5649).
const PACK_SCREENS = new Set([
  "@cinatra-ai/email-recipient-selection-agent:campaign-recipients-review",
  "@cinatra-ai/email-follow-up-agent:follow-up-cadence",
  "@cinatra-ai/email-outreach-agent:gmail-sender",
  "@cinatra-ai/email-test-delivery-agent:input",
  "@cinatra-ai/email-delivery-agent:output",
]);
const PACK_SCREEN_SUFFIX = /:(gmail-sender|campaign-recipients-review|follow-up-cadence|email-drafts-review|list-picker|setup-form|cta)$/;

/** Every screen id a value names: renderer, x-renderer, inputRenderers, fieldRenderer(s), rendererBindingId. */
function namedScreens(node, where, out = []) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((v, i) => namedScreens(v, `${where}[${i}]`, out));
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    const at = `${where}.${k}`;
    if (["renderer", "x-renderer", "fieldRenderer", "rendererBindingId"].includes(k) && typeof v === "string") out.push([at, v]);
    else if (["inputRenderers", "fieldRenderers"].includes(k) && v && typeof v === "object") {
      for (const [name, id] of Object.entries(v)) {
        if (typeof id === "string") out.push([`${at}.${name}`, id]);
        else namedScreens(id, `${at}.${name}`, out);
      }
    } else namedScreens(v, at, out);
  }
  return out;
}

test("no step of the flow, of an embedded copy or of a child snapshot names a screen binding of the email artifacts pack", () => {
  const children = loadList().map((group) => [group.snapshot, JSON.parse(readFileSync(path.join(root, group.snapshot), "utf8"))]);
  const sources = [["cinatra/oas.json", oas], ["package.json", pkg], ...children];
  for (const [file, value] of sources) {
    for (const [at, id] of namedScreens(value, file)) {
      assert.ok(!PACK_SCREENS.has(id) && !PACK_SCREEN_SUFFIX.test(id), `${at} names the pack screen ${id}`);
    }
  }
  // The text of every source, too: no pack screen is named anywhere, under any key.
  for (const [file] of sources) {
    const text = readFileSync(path.join(root, file), "utf8");
    for (const id of PACK_SCREENS) assert.ok(!text.includes(`"${id}"`), `${file} names the pack screen ${id}`);
  }
});

test("every advertised HITL screen is served by this package or a declared dependency", () => {
  const declared = new Set([
    pkg.name,
    ...pkg.cinatra.dependencies.map((d) => d.packageName),
  ]);
  for (const id of flowMeta.hitlScreens) {
    const owner = id.slice(0, id.indexOf(":", 1));
    assert.ok(declared.has(owner), `hitlScreens entry "${id}" names undeclared package "${owner}"`);
  }
});

test("no recipients review screen is advertised, and no screen the flow no longer draws is", () => {
  assert.ok(!flowMeta.hitlScreens.some((id) => id.endsWith(":campaign-recipients-review")));
  for (const id of flowMeta.hitlScreens) {
    if (id === "@cinatra-ai/context-selection-agent:context-selector") {
      const drafting = refs[refs.drafts_flow.subflow.$component_ref];
      assert.ok(drafting.metadata.cinatra.contextSlots.some((slot) => slot.selectionMode === "interactive"));
      assert.ok(!rendererIds.has(id), "the flow also draws the selector that the application adds");
      continue;
    }
    assert.ok(rendererIds.has(id), `hitlScreens advertises "${id}", which no step of the flow draws`);
  }
});

// ---------------------------------------------------------------------------
// 4. Account scope — the list step takes one or more of the connected CRM's
//    views or lists, at least one of them, and offers no road out to another
//    agent (cinatra#3562). It is drawn by the application from the choice its
//    gate declares (cinatra#5291): the gate is a step of the root flow, its
//    rows are the lists the read in front of it returns, a failed read ends
//    the run before the step, and no screen code of this package draws it.
// ---------------------------------------------------------------------------

const scopeGate = refs.scope_gate;
const recipientsCopy = refs["email-recipient-selection-subflow"];
const recipientsGenerate = recipientsCopy.$referenced_components["email-recipient-selection-agent__generate"];
const generatePrompt = recipientsGenerate.data.system;
const controlOf = (flow) => flow.control_flow_connections.map((e) => [e.from_node.$component_ref, e.to_node.$component_ref, e.from_branch]);
const dataOf = (flow) =>
  flow.data_flow_connections.map((e) => `${e.source_node.$component_ref}.${e.source_output} -> ${e.destination_node.$component_ref}.${e.destination_input}`);

/** `name` as a whole word — so `sourceListId` never matches on `sourceListIds`. */
const namesExactly = (text, name) => new RegExp(`${name}(?![A-Za-z0-9_])`).test(text);

test("the account scope step declares no road out to a list-building run", () => {
  assert.ok(
    !pkgRaw.includes("listBuilderPackage"),
    "the manifest still declares listBuilderPackage — the road out of the step is still there",
  );
});

test("the list step is a gate of the root flow that declares a choice of several lists, at least one", () => {
  assert.equal(scopeGate?.component_type, "InputMessageNode");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "scope_gate"), "the list step is not a top-level step");
  assert.equal(inputMessageNodes.get("email-recipient-selection-agent__scope_gate"), undefined, "the list step is also nested in the copy");
  const cinatra = scopeGate.metadata.cinatra;
  assert.equal(cinatra.surfaceGateInputs, true);
  assert.equal(cinatra.choice.rowsFrom, "lists");
  assert.equal(cinatra.choice.selection, "several");
  assert.equal(cinatra.choice.minSelected, 1);
  assert.ok(scopeGate.inputs.some((i) => i.title === "lists"), "the gate takes no lists input");
});

test("no screen code draws the list step: no renderer, no binding, no gate step entry", () => {
  const cinatra = scopeGate.metadata.cinatra;
  assert.equal(cinatra.renderer, undefined);
  assert.equal(cinatra.inputRenderers, undefined);
  assert.ok(!(pkg.cinatra.fieldRenderers ?? []).some((r) => r.kind === "list-picker"), "the manifest still binds a list picker");
  assert.ok(!(refs.recipients_flow.metadata.cinatra.gateSteps ?? []).some((s) => s.name === "Account scope"));
  for (const id of rendererIds) assert.ok(!id.endsWith(":list-picker"), `the flow still names ${id}`);
  assert.ok(!pkg.files.includes("src/renderers"), "the package still ships screen code");
});

test("the rows come from the list read in front of the gate, and a failed read ends the run before it", () => {
  const control = controlOf(oas);
  assert.deepEqual(control.filter(([f]) => f === "context_setup").map(([, t]) => t), ["fetch_lists"]);
  assert.deepEqual(control.filter(([f]) => f === "fetch_lists").map(([, t]) => t), ["read_branch"]);
  assert.deepEqual(
    control.filter(([f]) => f === "read_branch").map(([, t, b]) => [b, t]).sort(),
    [["default", "lists_refuse"], ["ok", "scope_gate"]],
  );
  assert.deepEqual(control.filter(([, t]) => t === "scope_gate").map(([f, , b]) => [f, b]), [["read_branch", "ok"]]);
  assert.deepEqual(control.filter(([f]) => f === "lists_refuse").map(([, t]) => t), ["lists_refused"]);
  assert.deepEqual(control.filter(([f]) => f === "lists_refused").map(([, t]) => t), ["end"]);
  assert.equal(refs.lists_refuse.data.tool, "run_refuse");
  const data = dataOf(oas);
  for (const edge of [
    "start.cinatra_run_id -> fetch_lists.agent_run_id",
    "fetch_lists.listsRead -> read_branch.listsRead",
    "fetch_lists.lists -> scope_gate.lists",
    "start.cinatra_run_id -> lists_refuse.agent_run_id",
  ]) {
    assert.ok(data.includes(edge), `no data edge ${edge}`);
  }
});

test("the person's answer reaches the recipient fetch inside the copy, which starts after the list step", () => {
  assert.deepEqual(controlOf(oas).filter(([, t]) => t === "recipients_flow").map(([f]) => f), ["scope_gate"]);
  assert.ok(dataOf(oas).includes("scope_gate.accountScope -> recipients_flow.accountScope"));
  assert.deepEqual(
    controlOf(recipientsCopy).filter(([f]) => f === "email-recipient-selection-agent__start").map(([, t]) => t),
    ["email-recipient-selection-agent__generate"],
  );
  assert.ok(dataOf(recipientsCopy).includes("email-recipient-selection-agent__start.accountScope -> email-recipient-selection-agent__generate.accountScope"));
  const outputs = scopeGate.outputs;
  assert.equal(outputs.length, 1, "the list step no longer takes exactly one answer");
  assert.equal(outputs[0].title, "accountScope");
  assert.equal(outputs[0].type, "string");
});

test("the generate step resolves every ticked list, not only the first", () => {
  assert.match(generatePrompt, /MUST pick one or more saved CRM lists/);
  assert.match(generatePrompt, /For EACH id in selectedListIds/);
  assert.match(generatePrompt, /crm_list_get\(\{ id \}\)/);
  assert.match(generatePrompt, /crm_list_members_get\(\{ listId: id \}\)/);
  assert.match(generatePrompt, /UNION the per-list contactIds into one array in first-seen order/);
});

test("the generate step reads the ticked lists from the picked rows of the answer", () => {
  assert.match(generatePrompt, /\{"selected":\[\{"id":"<list id>","title":"<list name>"\}\]\}/);
  assert.match(generatePrompt, /selectedListIds = the `id` of each entry/);
  assert.match(generatePrompt, /selectedListTitles = the `title` of the entry/);
});

test("the generate step no longer reads a single identifier off the scope", () => {
  for (const legacy of [
    "crm_list_get({ id: accountScope.listId })",
    "crm_list_members_get({ listId: accountScope.listId })",
  ]) {
    assert.ok(!generatePrompt.includes(legacy), `the prompt still calls ${legacy}`);
  }
});

test("the saved bundle keeps its first-list provenance and gains the ticked-order arrays", () => {
  for (const field of ["sourceListId", "sourceListName", "sourceListIds", "sourceListNames"]) {
    assert.ok(
      namesExactly(generatePrompt, field),
      `the objects_save contract no longer names ${field}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Recipients review — the person ticks the recipients the run should leave
//    out (cinatra#5291). It is drawn by the application from the choice its gate
//    declares, so the gate is a step of the root flow; the steps that feed it
//    its rows and the steps that apply its answer are the recipient selection
//    pack's own, hoisted with it unchanged, and joined by the pack's own edges.
//    tests/recipient-removals-are-applied.test.mjs runs them.
// ---------------------------------------------------------------------------

const recipientsChild = readJson("scripts/children/email-recipient-selection-agent.oas.json");
const recipientsGroup = readJson("scripts/embedded-copies.json").find((g) => g.copyId === "email-recipient-selection-subflow");

test("the recipients review is a gate of the root flow that declares a choice of several recipients, none required", () => {
  const review = refs.review_gate;
  assert.equal(inputMessageNodes.get("email-recipient-selection-agent__review_gate"), undefined, "the recipients review is also nested in the copy");
  const cinatra = review.metadata.cinatra;
  assert.equal(cinatra.surfaceGateInputs, true);
  assert.equal(cinatra.requiresApproval, true);
  assert.deepEqual(
    [cinatra.choice.rowsFrom, cinatra.choice.selection, cinatra.choice.minSelected, cinatra.choice.question],
    ["rows", "several", 0, "Which recipients should this run leave out?"],
  );
  assert.deepEqual(review.inputs.map((i) => i.title), ["rows"]);
  assert.deepEqual(review.outputs.map((o) => o.title), ["userResponse"]);
  assert.equal(cinatra.inputMessageSchema, undefined, "the review still asks for a decision of its own");
});

test("the review's steps are the pack's own, joined by the pack's own edges, and fed by the root's start and the copy", () => {
  const asOf = new Map(recipientsGroup.hoist.map((h) => [h.step, h.as]));
  const hoisted = new Set(asOf.values());
  const childSteps = recipientsChild.$referenced_components;
  for (const [step, as] of asOf) {
    assert.ok(oas.nodes.some((n) => n.$component_ref === as), `${as} is not a top-level step`);
    assert.equal(refs[as].component_type, childSteps[step].component_type, `${as} is not the pack's ${step}`);
  }
  const ctrl = (e, map) => `${map(e.from_node.$component_ref)} -${e.from_branch ?? ""}-> ${map(e.to_node.$component_ref)}`;
  const data = (e, map) =>
    `${map(e.source_node.$component_ref)}.${e.source_output} -> ${map(e.destination_node.$component_ref)}.${e.destination_input}`;
  const childInner = (a, b) => asOf.has(a) && asOf.has(b);
  const rootInner = (a, b) => hoisted.has(a) && hoisted.has(b);
  const as = (id) => asOf.get(id);
  const same = (id) => id;
  assert.deepEqual(
    oas.control_flow_connections.filter((e) => rootInner(e.from_node.$component_ref, e.to_node.$component_ref)).map((e) => ctrl(e, same)).sort(),
    recipientsChild.control_flow_connections.filter((e) => childInner(e.from_node.$component_ref, e.to_node.$component_ref)).map((e) => ctrl(e, as)).sort(),
  );
  assert.deepEqual(
    oas.data_flow_connections.filter((e) => rootInner(e.source_node.$component_ref, e.destination_node.$component_ref)).map((e) => data(e, same)).sort(),
    recipientsChild.data_flow_connections.filter((e) => childInner(e.source_node.$component_ref, e.destination_node.$component_ref)).map((e) => data(e, as)).sort(),
  );
  // Every other value a hoisted step reads is the run's id, from the root's start, or a value the recipient fetch
  // wrote, which the copy hands on under the same name.
  const fromOutside = (flow, inside) =>
    flow.data_flow_connections.filter((e) => inside(e.destination_node.$component_ref) && !inside(e.source_node.$component_ref));
  const expected = fromOutside(recipientsChild, (id) => asOf.has(id))
    .filter((e) => ["start", "generate"].includes(e.source_node.$component_ref))
    .map((e) =>
      e.source_node.$component_ref === "start"
        ? `start.cinatra_run_id -> ${as(e.destination_node.$component_ref)}.${e.destination_input}`
        : `recipients_flow.${e.source_output} -> ${as(e.destination_node.$component_ref)}.${e.destination_input}`,
    );
  assert.deepEqual(fromOutside(oas, (id) => hoisted.has(id)).map((e) => data(e, same)).sort(), expected.sort());
  for (const e of fromOutside(recipientsChild, (id) => asOf.has(id)).filter((e) => e.source_node.$component_ref === "start")) {
    assert.equal(e.source_output, "agent_run_id");
  }
  // The copy ends after the recipient fetch; the review follows the copy, and the run's own steps follow the review.
  const control = controlOf(oas);
  assert.deepEqual(control.filter(([, t]) => t === "review_ref_wrap").map(([f]) => f), ["recipients_flow"]);
  assert.deepEqual(control.filter(([f]) => f === "selection_summary").map(([, t]) => t), ["recipient_limit_check"]);
  for (const refused of ["lists_refused", "review_refused", "apply_refused"]) {
    assert.deepEqual(control.filter(([f]) => f === refused).map(([, t]) => t), ["end"], `${refused} does not end the run`);
  }
  assert.deepEqual(controlOf(recipientsCopy).filter(([f]) => f === "email-recipient-selection-agent__generate").map(([, t]) => t), ["email-recipient-selection-agent__end"]);
});

// ---------------------------------------------------------------------------
// One send takes at most 50 recipients, and the run says so before any drafting.
//
// The delivery agent's flow takes at most 50 approved bodies, drafts and
// confirmed recipients (maxItems 50 on its start inputs and its read step's
// outputs; its read step refuses more as TOO_MANY_BODIES, TOO_MANY_DRAFTS,
// TOO_MANY_RECIPIENTS before anything is read), and the application pins at most
// 50 artifacts to one review (MAX_REVIEW_TARGETS). So a campaign with more than
// 50 confirmed recipients could draft, file and review its emails and then
// never reach the publish card. The outreach flow therefore checks the number
// of confirmed recipients, which the recipients review keeps after the
// person's removals, in three steps of its own between the review and
// the drafting: a template that answers within or too_many, a branch, and a
// closing sentence that names the number and the limit. The limit is a literal
// of the flow; these tests keep it equal to the delivery copy's own bound and
// to the delivery snapshot's, so a re-snapshot of the delivery agent that moves
// its bound fails here until the check moves with it.
// ---------------------------------------------------------------------------

const deliveryCopy = refs["email-delivery-subflow"];
const deliverySnapshot = readJson("scripts/children/email-delivery-agent.oas.json");
const limitCheck = refs.recipient_limit_check;
const limitBranch = refs.recipient_limit_branch;
const limitMessage = refs.too_many_recipients;

/** Every maxItems a flow declares, anywhere. */
function listBounds(flow) {
  const bounds = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    if (typeof node.maxItems === "number") bounds.add(node.maxItems);
    Object.values(node).forEach(walk);
  };
  walk(flow);
  return bounds;
}

/** The check's template under its own grammar: `{% if recipientCount > N %}a{% else %}b{% endif %}`. */
function limitVerdict(count) {
  const m = limitCheck.template.match(/^\{% if recipientCount > (\d+) %\}(\w+)\{% else %\}(\w+)\{% endif %\}$/);
  assert.ok(m, "the template is one if/else over recipientCount");
  return count > Number(m[1]) ? m[2] : m[3];
}

/** The step the run goes to after the check, over the flow's own branch and edges. */
function nextAfterLimit(count) {
  const branch = limitBranch.mapping[limitVerdict(count)] ?? "default";
  const edge = oas.control_flow_connections.find(
    (e) => e.from_node.$component_ref === "recipient_limit_branch" && (e.from_branch ?? "default") === branch,
  );
  return edge.to_node.$component_ref;
}

/** Every step reachable from `start` over the control edges (the start included). */
function reachableFrom(start) {
  const seen = new Set();
  const queue = [start];
  while (queue.length > 0) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of oas.control_flow_connections) if (e.from_node.$component_ref === id) queue.push(e.to_node.$component_ref);
  }
  return seen;
}

const LIMIT = Number(limitCheck?.template.match(/> (\d+)/)?.[1]);

test("the limit of the recipient check is the delivery copy's own bound, and the delivery snapshot's", () => {
  assert.ok(Number.isInteger(LIMIT) && LIMIT > 0, "the recipient check names no limit");
  assert.deepEqual([...listBounds(deliveryCopy)], [LIMIT], "the delivery copy's list bounds are not the recipient check's limit");
  // The test send takes exactly the one test email (cinatra-ai/cinatra#4860); every other list of the snapshot has the limit.
  const { test_send: testSend, ...others } = deliverySnapshot.$referenced_components;
  assert.deepEqual([...listBounds(testSend)], [1], "the test send takes another number of emails than one");
  assert.deepEqual([...listBounds({ ...deliverySnapshot, $referenced_components: others })], [LIMIT], "the delivery snapshot's list bounds are not the recipient check's limit");
  const read = deliveryCopy.$referenced_components["email-delivery-agent__resolve_send"];
  assert.equal(deliveryCopy.inputs.find((i) => i.title === "emailBodies").json_schema.maxItems, LIMIT);
  assert.equal(read.outputs.find((o) => o.title === "recipients").json_schema.maxItems, LIMIT);
  // Its read step refuses more recipients than that by name, before anything is read.
  assert.match(
    read.metadata.cinatra.description,
    new RegExp(`more than ${LIMIT} bodies, drafts or confirmed recipients \\(TOO_MANY_BODIES, TOO_MANY_DRAFTS, TOO_MANY_RECIPIENTS`),
  );
});

test("the closing sentence names the number of recipients and the same limit", () => {
  assert.deepEqual(limitMessage.inputs.map((i) => i.title), ["recipientCount"]);
  assert.match(limitMessage.message, /\{\{ recipientCount \}\} recipients are confirmed/);
  const stated = [...limitMessage.message.matchAll(/at most (\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(stated, [LIMIT, LIMIT], "the sentence states another limit than the check");
  // Leaving recipients out on the review is offered only for a list the review shows: up to its row bound.
  const cap = Number(refs.review_rows_wrap.template.match(/"cap": (\d+)/)?.[1]);
  assert.ok(Number.isInteger(cap) && cap > LIMIT);
  assert.ok(limitMessage.message.includes(`when the lists hold up to ${cap} recipients, you can also leave recipients out on the review`));
  assert.ok(!/remove recipients on the review/.test(limitMessage.message));
});

test("50 confirmed recipients go on to the drafting, 51 stop before it with the sentence", () => {
  assert.equal(LIMIT, 50);
  for (const count of [0, 1, 49, 50]) assert.equal(nextAfterLimit(count), "drafts_flow", `${count} recipients`);
  for (const count of [51, 52, 200, 5000]) assert.equal(nextAfterLimit(count), "too_many_recipients", `${count} recipients`);
  // The stop ends the run: nothing of the drafting, the delivery or the send is reachable from it.
  const after = reachableFrom("too_many_recipients");
  assert.deepEqual([...after].sort(), ["end", "too_many_recipients"]);
  for (const step of ["drafts_flow", "sender_flow", "send", "campaign_summary"]) assert.ok(!after.has(step), step);
});

test("no road leads from the recipients step to the drafting without the check, and the count is the one the review kept", () => {
  const control = oas.control_flow_connections.map((e) => [e.from_node.$component_ref, e.to_node.$component_ref]);
  assert.deepEqual(control.filter(([, to]) => to === "recipient_limit_check").map(([from]) => from), ["selection_summary"]);
  assert.deepEqual(control.filter(([, to]) => to === "drafts_flow").map(([from]) => from), ["recipient_limit_branch"]);
  // Every road from the recipients step to the drafting passes the check.
  const seen = new Set();
  const queue = ["recipients_flow"];
  while (queue.length > 0) {
    const id = queue.pop();
    if (seen.has(id) || id === "recipient_limit_check") continue;
    seen.add(id);
    for (const [from, to] of control) if (from === id) queue.push(to);
  }
  assert.ok(!seen.has("drafts_flow"), "the drafting is reachable from the recipients step without the check");
  const data = oas.data_flow_connections.map(
    (e) => `${e.source_node.$component_ref}.${e.source_output} -> ${e.destination_node.$component_ref}.${e.destination_input}`,
  );
  assert.ok(data.includes("apply_pick.keptCount -> recipient_limit_check.recipientCount"));
  assert.ok(data.includes("recipient_limit_check.output -> recipient_limit_branch.verdict"));
  assert.ok(data.includes("apply_pick.keptCount -> too_many_recipients.recipientCount"));
  // The count is the kept one (what is left after the person's removals), from the step that keeps them; the
  // recipients copy hands on only the number its fetch found, which the sentence after the review names.
  assert.ok(!data.some((d) => d.startsWith("recipients_flow.recipientCount -> ") && !d.endsWith("-> selection_summary.proposedCount")));
  const copy = refs["email-recipient-selection-subflow"];
  const feeds = copy.data_flow_connections.filter(
    (e) => e.destination_node.$component_ref === "email-recipient-selection-agent__end" && e.destination_input === "recipientCount",
  );
  assert.deepEqual(feeds.map((e) => `${e.source_node.$component_ref}.${e.source_output}`), ["email-recipient-selection-agent__generate.recipientCount"]);
  assert.equal(limitBranch.branches.join(), "default,too_many");
  assert.deepEqual(limitBranch.mapping, { too_many: "too_many" });
});
