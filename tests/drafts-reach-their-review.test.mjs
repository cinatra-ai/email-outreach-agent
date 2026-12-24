// ---------------------------------------------------------------------------
// The drafts the run saved reach their review, one review per body -
// zero-dependency, runs under tests/run.mjs. cinatra-ai/cinatra#3089.
//
// The outreach runs its drafting as the embedded copy "email-drafting-subflow"
// of the drafting agent's flow (scripts/embedded-copies.json pins the commit).
// Its draft step saves the drafted emails as one draft bundle object. Its read
// step reads that bundle by its reference and binds each draft to one recipient
// of the approved list; its filing step files each drafted body as its own
// email body (the body text and the subject as its title: the list form) and the copy hands the filed bodies out through its
// end. The review is a top-level step of the outreach (drafts_review_gate,
// hoisted from the drafting pack's own review: the application opens a review
// with its artifacts only at a review step of the root flow, per core's
// check that a review step with artifacts is a node of the top-level flow). It takes the filed bodies from the copy and declares them as
// its artifact-review marker, so the application pins exactly those revisions
// and opens one review per body, in draft order, on its own review card, while
// the run waits at the review.
//
// This suite holds the flow to that road: the read step and the filing step
// stand between the draft step and the review on every path, each is handed
// what it reads, and the review is handed the filed bodies and nothing a
// caller could supply instead.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const FLOW = oas.$referenced_components["email-drafting-subflow"];
const refs = FLOW.$referenced_components;
const START = "email-drafting-agent__start";
const DRAFT = "email-drafting-agent__draft";
const READ = "email-drafting-agent__read_drafts";
// The drafts read is a stretch of generic steps (cinatra-ai/cinatra#5107): its first step, the binding's branch, and
// the closing messages behind its three run_refuse steps.
const READ_FIRST = "email-drafting-agent__read_drafts_refs_wrap";
const READ_BRANCH = "email-drafting-agent__read_drafts_branch";
const REFUSED = ["email-drafting-agent__read_drafts_refs_refused", "email-drafting-agent__check_bundle_refused", "email-drafting-agent__read_drafts_refused"];
const FILE = "email-drafting-agent__file_drafts";
const END = "email-drafting-agent__end";
const COPY = "drafts_flow";
const BRANCH = "drafts_outcome_branch";
const GATE = "drafts_review_gate";
const refOf = (node) => (node && typeof node === "object" ? node.$component_ref : undefined);
const controlEdges = () => FLOW.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node)]);
const outerEdges = () => oas.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node), e.from_branch ?? null]);
const into = (id) =>
  FLOW.data_flow_connections
    .filter((e) => refOf(e.destination_node) === id)
    .map((e) => `${refOf(e.source_node)}.${e.source_output} -> ${e.destination_input}`)
    .sort();

/** The steps reachable from the copy's start when `blocked` is taken out. */
function reach(blocked) {
  const seen = new Set();
  const queue = [refOf(FLOW.start_node)];
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id) || id === blocked) continue;
    seen.add(id);
    for (const [from, to] of controlEdges()) if (from === id) queue.push(to);
  }
  return seen;
}

test("the draft step, the read step, the filing step and the review follow one another", () => {
  // Inside the copy: the draft, the read, the filing and the copy's end.
  for (const [from, to] of [
    [DRAFT, READ_FIRST],
    [READ, READ_BRANCH],
    [READ_BRANCH, FILE],
    [FILE, END],
  ]) {
    assert.ok(controlEdges().some(([f, t]) => f === from && t === to), `${to} does not follow ${from}`);
  }
  // In the outreach: the copy, its outcome, and the review on the drafted outcome only.
  assert.deepEqual(outerEdges().filter(([f]) => f === COPY), [[COPY, BRANCH, null]]);
  assert.deepEqual(outerEdges().filter(([, t]) => t === GATE), [[BRANCH, GATE, "drafted"]]);
});

test("no path from the start reaches the review without passing the read step and the filing step", () => {
  // The review is reached only through the copy's drafted outcome: the branch
  // sends the verdict "present" there and every other verdict to the run's end.
  const branch = oas.$referenced_components[BRANCH];
  assert.deepEqual(branch.mapping, { present: "drafted" });
  const intoGate = outerEdges().filter(([, t]) => t === GATE);
  assert.ok(intoGate.length > 0 && intoGate.every(([f, , b]) => f === BRANCH && b === "drafted"), "the review is reached other than on the drafted outcome");
  // Inside the copy, "present" is the one verdict that leads to the draft step
  // (the skip branch), and every path from the draft step to the copy's end
  // passes the read step and the filing step.
  assert.equal(refs["email-drafting-agent__check_inputs"].mapping.present, "skip");
  const skip = FLOW.control_flow_connections.find((e) => refOf(e.from_node) === "email-drafting-agent__check_inputs" && e.from_branch === "skip");
  assert.equal(refOf(skip.to_node), DRAFT);
  // A refused read fails the run in its run_refuse step; the closing message behind it is not a drafted path.
  const fromDraft = (blocked) => {
    const seen = new Set();
    const queue = [DRAFT];
    while (queue.length > 0) {
      const id = queue.shift();
      if (seen.has(id) || id === blocked || REFUSED.includes(id)) continue;
      seen.add(id);
      for (const [from, to] of controlEdges()) if (from === id) queue.push(to);
    }
    return seen;
  };
  assert.ok(fromDraft(null).has(END));
  assert.ok(!fromDraft(READ).has(END), "a drafted path reaches the copy's end without the read step");
  assert.ok(!fromDraft(FILE).has(END), "a drafted path reaches the copy's end without the filing step");
  // The copy's end is otherwise reached only by its two plain stops, whose verdicts end the run.
  const intoEnd = controlEdges().filter(([, t]) => t === END).map(([f]) => f).sort();
  assert.deepEqual(intoEnd, [FILE, "email-drafting-agent__campaign_missing", "email-drafting-agent__inputs_missing", ...REFUSED].sort());
  assert.ok(!reach(READ).has(FILE), "the filing step runs without the read step");
});

test("the read step reads the saved bundle by its reference, against the approved recipient list", () => {
  // Generic steps, no declared tool: both objects are read through the host's objects_read, the bundle by the reference
  // the draft step answered, the list by the run's approved list reference, and the binding is a jq extract step.
  for (const id of ["email-drafting-agent__read_bundle", "email-drafting-agent__read_list"]) {
    assert.equal(refs[id].url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
    assert.equal(refs[id].data.tool, "objects_read");
  }
  assert.deepEqual(into("email-drafting-agent__read_drafts_refs_wrap"), [`${DRAFT}.draftBundleRef -> draftBundleRef`]);
  assert.deepEqual(into("email-drafting-agent__read_bundle"), [`${START}.agent_run_id -> agent_run_id`, "email-drafting-agent__read_drafts_refs.bundleRef -> bundleRef"].sort());
  assert.ok(into("email-drafting-agent__check_bundle_wrap").includes(`${START}.confirmedRecipientsRef -> confirmedRecipientsRef`));
  assert.deepEqual(into("email-drafting-agent__read_list"), [`${START}.agent_run_id -> agent_run_id`, "email-drafting-agent__check_bundle.listRef -> listRef"].sort());
  assert.equal(refs[READ].component_type, "PluginExtractNode");
  assert.deepEqual(into(READ), ["email-drafting-agent__read_drafts_wrap.output -> text"]);
  assert.ok(!JSON.stringify(FLOW).includes("extension_tool"), "the drafting copy calls a declared tool");
  assert.equal(refs[READ].metadata.cinatra.requiresApproval, false);
  assert.equal(refs[READ].metadata.cinatra.riskClass, "read_only");
});

test("the filing step files each drafted body as its own email body, in the list form core reads", () => {
  const step = refs[FILE];
  assert.equal(step.data.tool, "artifact_materialize");
  const input = step.data.input;
  assert.equal(input.extension, "@cinatra-ai/email-artifacts");
  assert.equal(input.objectTypeId, "@cinatra-ai/email:body");
  assert.match(input.content, /\{\{ draftBundle\.draftedEmails \| tojson \}\}$/);
  assert.equal(input.memberContentField, "body");
  assert.equal(input.memberTitleField, "subject");
  // The list form takes the list source and the two member fields and nothing else: the product core refuses a
  // filing step that carries a member data field list, a member data object or a member run id field, so none is here,
  // and the step takes no campaign id, so no edge hands it one.
  assert.deepEqual(Object.keys(input).sort(), ["content", "declaredMime", "extension", "memberContentField", "memberTitleField", "node_id", "objectTypeId"]);
  for (const key of ["memberDataFields", "memberData", "memberRunIdField"]) assert.ok(!(key in input), `the filing step still carries ${key}`);
  assert.equal(input.node_id, FILE, "the filing step's idempotency identity is not its own id");
  assert.deepEqual(step.inputs.map((i) => i.title), ["draftBundle", "agent_run_id"]);
  assert.deepEqual(into(FILE), [
    `${READ}.draftBundle -> draftBundle`,
    `${START}.agent_run_id -> agent_run_id`,
  ].sort());
  // The outreach's manifest declares the body it files: the application
  // authorizes the filing against the run package's cinatra.produces.
  assert.ok((pkg.cinatra.produces ?? []).some((p) => p.extension === input.extension && p.objectTypeId === input.objectTypeId));
});

test("the review is handed the filed bodies as its review targets, and the application draws it", () => {
  const gate = oas.$referenced_components[GATE];
  assert.ok(oas.nodes.some((n) => refOf(n) === GATE), "the review is not a top-level step");
  const meta = gate.metadata.cinatra;
  assert.deepEqual(meta.artifactReview, { targetsInput: "reviewTargets" });
  assert.equal(meta.surfaceGateInputs, true);
  assert.equal(meta.requiresApproval, true);
  assert.equal(meta.renderer, undefined, "the review names a screen of its own");
  assert.deepEqual(gate.inputs.map((i) => i.title), ["reviewTargets"]);
  const intoGate = oas.data_flow_connections
    .filter((e) => refOf(e.destination_node) === GATE)
    .map((e) => `${refOf(e.source_node)}.${e.source_output} -> ${e.destination_input}`);
  assert.deepEqual(intoGate, [`${COPY}.reviewTargets -> reviewTargets`]);
  // The copy hands out exactly what its filing step filed.
  assert.deepEqual(
    into(END).filter((edge) => edge.endsWith("-> reviewTargets")),
    [`${FILE}.reviewTargets -> reviewTargets`],
  );
  // The targets are filed by a step of the copy: no input of the copy or of the
  // outreach carries that name, so nothing a caller hands in stands in for them.
  assert.ok(!FLOW.inputs.some((i) => i.title === "reviewTargets"));
  assert.ok(!oas.inputs.some((i) => i.title === "reviewTargets"));
});

test("the outreach's drafting step names the drafting package and holds no pause of its own; the review is the outreach's", () => {
  const node = oas.$referenced_components[COPY];
  assert.equal(refOf(node.subflow), "email-drafting-subflow");
  assert.equal(node.metadata.cinatra.packageName, "@cinatra-ai/email-drafting-agent");
  assert.equal(node.metadata.cinatra.gateSteps, undefined, "the copy still declares a nested review");
  // The copy carries no InputMessageNode: its review is the hoisted top-level step.
  const gates = Object.values(refs).filter((n) => n.component_type === "InputMessageNode").map((n) => n.id);
  assert.deepEqual(gates, []);
  assert.equal(oas.$referenced_components[GATE].component_type, "InputMessageNode");
});
