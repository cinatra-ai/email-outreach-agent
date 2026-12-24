// ---------------------------------------------------------------------------
// The bodies the send receives are the revisions the review step pinned -
// zero-dependency, runs under tests/run.mjs. cinatra-ai/cinatra#3089.
//
// The drafting copy files each drafted body, and its filing step hands the
// review step the list of the filed revisions (reviewTargets, one artifact
// revision per draft): those are the revisions the application's review pins and
// shows. The same filing step's list leaves the copy as approvedBodyArtifacts.
// The delivery copy's read step joins each body to its draft and hands on the
// bodies the send mails (emailBodies); the send takes them from the read step
// only, and its publish card's Emails row shows them.
//
// This suite follows that list through cinatra/oas.json, edge by edge: from the
// filing step to the review step and to the drafting copy's end, from the
// drafting copy to the delivery copy, through its read step to its end, and from
// there to the send. No other edge feeds any of these inputs, and no model step
// stands on the road; the send itself is a model step (cinatra#4860) that is
// given only each body's ids, and the host fills each email_send call's body
// from the revision the card pinned.
//
// WHAT THIS DOES NOT PROVE. Nothing in this repository can show what the
// application's review approves, or what its send does with a body that changed
// after it was filed. The suite pins only this package's wiring: the send is
// handed the revisions the filing step filed and the review step pinned, and no
// step here replaces, edits or re-reads them. What the application does with
// those revisions is its own behaviour; see "Known limits" in AGENTS.md.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components;
const drafts = refs["email-drafting-subflow"];
const delivery = refs["email-delivery-subflow"];
const refOf = (node) => (node && typeof node === "object" ? node.$component_ref : undefined);

/** Every source of `step.input` in `flow`, as "source.output". */
const sources = (flow, step, input) =>
  flow.data_flow_connections
    .filter((e) => refOf(e.destination_node) === step && e.destination_input === input)
    .map((e) => `${refOf(e.source_node)}.${e.source_output}`);

/** Every reader of `step.output` in `flow`, as "destination.input". */
const readers = (flow, step, output) =>
  flow.data_flow_connections
    .filter((e) => refOf(e.source_node) === step && e.source_output === output)
    .map((e) => `${refOf(e.destination_node)}.${e.destination_input}`);

test("the drafting copy hands the review the revisions its filing step filed, and hands on the bodies of that same step", () => {
  assert.deepEqual(sources(drafts, "email-drafting-agent__end", "approvedBodyArtifacts"), ["email-drafting-agent__file_drafts.artifacts"]);
  // The review is the outreach's top-level drafts_review_gate: the copy hands it the filing step's targets.
  assert.deepEqual(sources(drafts, "email-drafting-agent__end", "reviewTargets"), ["email-drafting-agent__file_drafts.reviewTargets"]);
  assert.deepEqual(sources(oas, "drafts_review_gate", "reviewTargets"), ["drafts_flow.reviewTargets"]);
  assert.ok(drafts.outputs.some((o) => o.title === "approvedBodyArtifacts"));
  assert.ok(drafts.outputs.some((o) => o.title === "reviewTargets"));
  // The copy ends after its filing step; the outreach reaches its delivery only past the review step.
  const control = drafts.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node)]);
  assert.deepEqual(control.filter(([from]) => from === "email-drafting-agent__file_drafts").map(([, to]) => to), ["email-drafting-agent__end"]);
  const outer = oas.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node)]);
  assert.deepEqual(outer.filter(([, to]) => to === "sender_flow").map(([from]) => from), ["drafts_review_gate"]);
  assert.deepEqual(outer.filter(([from]) => from === "drafts_review_gate").map(([, to]) => to), ["sender_flow"]);
});

test("the delivery copy takes the filed, pinned bodies from the drafting copy and nothing else", () => {
  assert.deepEqual(sources(oas, "sender_flow", "emailBodies"), ["drafts_flow.approvedBodyArtifacts"]);
  assert.deepEqual(readers(oas, "drafts_flow", "approvedBodyArtifacts"), ["sender_flow.emailBodies"]);
  assert.deepEqual(sources(oas, "sender_flow", "callToAction"), ["drafts_flow.callToAction"]);
  assert.deepEqual(sources(oas, "sender_flow", "approvedDraftBundleRef"), ["drafts_flow.draftBundleRef"]);
});

test("the delivery copy's read step joins the handed-in bodies to the drafts and hands on what the send mails", () => {
  // The read is generic flow steps (cinatra-ai/cinatra#5107): its first step and its join take the handed-in bodies,
  // its last check (resolve_send) hands on what the send mails, read through the host's objects_read and batch
  // artifact_content_read, and every refusal ends the run through run_refuse.
  assert.deepEqual(sources(delivery, "email-delivery-agent__send_inputs_wrap", "emailBodies"), ["email-delivery-agent__start.emailBodies"]);
  assert.deepEqual(sources(delivery, "email-delivery-agent__send_join_wrap", "emailBodies"), ["email-delivery-agent__start.emailBodies"]);
  for (const output of ["recipients", "emailBodies", "callToAction"]) {
    assert.deepEqual(sources(delivery, "email-delivery-agent__end", output), [`email-delivery-agent__resolve_send.${output}`]);
  }
  const steps = delivery.$referenced_components;
  assert.equal(steps["email-delivery-agent__read_send_list"].data.tool, "objects_read");
  assert.equal(steps["email-delivery-agent__read_send_bundle"].data.tool, "objects_read");
  assert.equal(steps["email-delivery-agent__read_send_bodies"].data.tool, "artifact_content_read");
  assert.equal(steps["email-delivery-agent__resolve_send_refuse"].data.tool, "run_refuse");
  const read = steps["email-delivery-agent__resolve_send"];
  assert.equal(read.component_type, "PluginExtractNode");
  assert.equal(read.metadata.cinatra.riskClass, "read_only");
  assert.equal(read.metadata.cinatra.publishes, false);
  // A run with no reviewed body hands the read step an empty list, which its
  // input refuses (at least one body): the run ends before the publish card.
  assert.equal(delivery.inputs.find((i) => i.title === "emailBodies").json_schema.minItems, 1);
});

test("the send takes the bodies, the recipients and the call to action from the read step only, and its card shows them", () => {
  for (const input of ["emailBodies", "recipients", "callToAction"]) {
    assert.deepEqual(sources(oas, "send", input), [`sender_flow.${input}`], `send.${input} has another source`);
  }
  const send = refs.send;
  const emails = send.metadata.cinatra.publishRows.find((row) => row.label === "Emails");
  assert.deepEqual(emails, { kind: "artifacts", label: "Emails", input: "emailBodies" });
  // cinatra#4860: the model is given only each body's ids, never its text; for each call the host fills the body
  // from the revision the card pinned (the email connector's email_send declares it).
  assert.ok(send.inputs.some((i) => i.title === "emailBodies"));
  assert.ok(!/\{\{\s*emailBodies\s*\}\}/.test(send.data.user.replace(/\{#[\s\S]*?#\}/g, "")), "the prompt prints the bodies");
});

test("no model step stands on the road from the filed bodies to the send, and the send's model sees only the ids", () => {
  const isModel = (node) => typeof node?.url === "string" && node.url.includes("/api/llm-bridge");
  assert.ok(!isModel(drafts.$referenced_components["email-drafting-agent__file_drafts"]), "email-drafting-agent__file_drafts");
  assert.ok(refs.drafts_review_gate, "the drafts review is not a top-level step");
  assert.ok(!isModel(refs.drafts_review_gate), "drafts_review_gate");
  for (const [id, step] of Object.entries(delivery.$referenced_components)) assert.ok(!isModel(step), id);
  // The send is a model step (cinatra#4860), but each body it prints is only {artifactId, representationRevisionId}:
  // the text the person approved reaches email_send from the pinned revision, filled by the host, not from the model.
  assert.ok(isModel(refs.send));
  const printed = [...refs.send.data.user.replace(/\{#[\s\S]*?#\}/g, "").matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1].trim());
  assert.deepEqual(printed.filter((e) => !/^[A-Z_]+$/.test(e) && !e.startsWith("b[")), [], "the prompt prints more than the ids");
  assert.deepEqual([...new Set(printed.filter((e) => e.startsWith("b[")))].sort(), [
    "b['artifactId'] | tojson",
    "b['representationRevisionId'] | tojson",
  ]);
});
