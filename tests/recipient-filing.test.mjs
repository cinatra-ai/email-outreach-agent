// The outreach files one recipient record per confirmed recipient before any
// email is sent.
//
// The delivery copy inside cinatra/oas.json prepares the send: it files the
// records first and then reads what the send mails. The filing is generic flow
// steps (cinatra-ai/cinatra#5278): a check that the run names a recipient list,
// the host's objects_read of that list, a jq step that checks the list and
// builds one record per recipient, and the host's objects_save_many that saves
// the records. The send itself is the flow's top-level publishing step after the
// copy (cinatra#3089), so the filing comes before the publish card and before
// any email. No step of a copy calls a tool module of its agent, so this
// package neither declares nor ships the delivery agent's tools.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const deliveryFlow = oas.$referenced_components["email-delivery-subflow"];
const steps = deliveryFlow.$referenced_components;
const REF_WRAP = "email-delivery-agent__file_ref_wrap";
const READ = "email-delivery-agent__read_file_list";
const BUILD = "email-delivery-agent__file_list";
const BRANCH = "email-delivery-agent__file_list_branch";
const FILING = "email-delivery-agent__file_recipients";
const AFTER = "email-delivery-agent__send_inputs_wrap";
const FORMER_TOOL = "recipient_records";

const refOf = (node) => (node && typeof node === "object" ? node.$component_ref : undefined);
const hasEdge = (from, to, branch) =>
  (deliveryFlow.control_flow_connections ?? []).some(
    (e) => refOf(e.from_node) === from && refOf(e.to_node) === to && (branch === undefined || e.from_branch === branch),
  );
const hasDataEdge = (from, output, to, input) =>
  (deliveryFlow.data_flow_connections ?? []).some(
    (e) =>
      refOf(e.source_node) === from &&
      e.source_output === output &&
      refOf(e.destination_node) === to &&
      e.destination_input === input,
  );

function toolCalls(node, out = []) {
  if (Array.isArray(node)) {
    for (const v of node) toolCalls(v, out);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  if (node.component_type === "ApiNode" && node.data?.tool === "extension_tool") {
    out.push({ id: node.id, name: node.data.input?.name });
  }
  for (const v of Object.values(node)) toolCalls(v, out);
  return out;
}

test("(8) the delivery copy files the recipient records before the send", () => {
  for (const id of [REF_WRAP, READ, BUILD, BRANCH, FILING]) {
    assert.ok((deliveryFlow.nodes ?? []).some((n) => refOf(n) === id), `the delivery copy has no ${id} step`);
  }
  assert.ok(hasEdge("email-delivery-agent__start", REF_WRAP), "the filing does not start the copy");
  assert.ok(hasEdge(REF_WRAP, "email-delivery-agent__file_ref"));
  assert.ok(hasEdge("email-delivery-agent__file_ref", "email-delivery-agent__file_ref_branch"));
  assert.ok(hasEdge("email-delivery-agent__file_ref_branch", READ, "ok"), "the list is read without the check's ok");
  assert.ok(hasEdge(READ, "email-delivery-agent__file_list_wrap"));
  assert.ok(hasEdge("email-delivery-agent__file_list_wrap", BUILD));
  assert.ok(hasEdge(BUILD, BRANCH));
  // The records are saved only for a checked list that has recipients; an empty list files nothing and goes on.
  assert.ok(hasEdge(BRANCH, FILING, "ok"), "the records are not saved on the check's ok");
  assert.ok(hasEdge(BRANCH, AFTER, "none"), "an empty list does not go on without a save");
  assert.ok(hasEdge(BRANCH, "email-delivery-agent__file_list_refuse", "default"), "a refused list does not end the run");
  // The read of what the send mails follows the filing.
  assert.ok(hasEdge(FILING, AFTER), "the read does not follow the filing step");
  assert.equal(deliveryFlow.$referenced_components["email-delivery-agent__send"], undefined, "the send is still inside the copy");
  const top = (oas.control_flow_connections ?? []).map((e) => [refOf(e.from_node), refOf(e.to_node)]);
  // The send follows the copy through the test email (cinatra-ai/cinatra#4860).
  assert.deepEqual(top.filter(([f]) => f === "sender_flow"), [["sender_flow", "test_address_gate"]], "the test email does not follow the copy");
  assert.deepEqual(top.filter(([, t]) => t === "send"), [["test_sent_branch", "send"]], "the send does not follow the test email recorded as handed over");
});

test("(8) the filing is handed the run, the confirmed recipient list and the campaign", () => {
  // The list the filing reads is the run's confirmed recipient list: the object the recipients review updates in
  // place, so a recipient removed on the review is not filed.
  assert.ok(hasDataEdge("email-delivery-agent__start", "confirmedRecipientsRef", REF_WRAP, "confirmedRecipientsRef"));
  assert.ok(hasDataEdge("email-delivery-agent__file_ref", "listRef", READ, "listRef"));
  assert.ok(hasDataEdge("email-delivery-agent__start", "agent_run_id", READ, "agent_run_id"));
  assert.equal(steps[READ].data.tool, "objects_read");
  assert.equal(steps[READ].data.input.objectId, "{{ listRef }}");
  assert.ok(hasDataEdge(READ, "type", "email-delivery-agent__file_list_wrap", "type"));
  assert.ok(hasDataEdge(READ, "data", "email-delivery-agent__file_list_wrap", "data"));
  assert.ok(hasDataEdge("email-delivery-agent__start", "campaignId", "email-delivery-agent__file_list_wrap", "campaignId"));
  assert.ok(hasDataEdge("email-delivery-agent__file_list_wrap", "output", BUILD, "text"));
});

test("(8) the records are saved by the host's save-many step, one per confirmed recipient", () => {
  const save = steps[FILING];
  assert.equal(save.component_type, "ApiNode");
  assert.equal(save.data.tool, "objects_save_many", "the filing is not the host's save-many step");
  assert.equal(save.data.input.type, "@cinatra-ai/email:recipient");
  assert.match(save.data.input.items, /\{\{ items \| tojson \}\}/, "the save does not take the built records");
  assert.ok(hasDataEdge(BUILD, "items", FILING, "items"), "the save is not handed the records the check built");
  assert.ok(hasDataEdge("email-delivery-agent__start", "agent_run_id", FILING, "agent_run_id"));
  // The step that builds the records reads the list the review kept, at most 50 rows, and keys a recipient by its
  // contact or by its address with the domain in lower case, as the delivery steps do.
  const build = steps[BUILD].output_values.items;
  assert.equal(typeof build, "string");
  assert.match(build, /\.data\.confirmedRecipients/, "the records are not built from the confirmed recipients");
  assert.match(build, /> 50/, "the list is not bounded at 50 recipients");
  assert.match(build, /"contact:"/, "a recipient is not keyed by its contact");
  assert.match(build, /"email:"/, "a recipient without a contact is not keyed by its address");
  assert.match(build, /ascii_downcase/, "the domain of an address is not lower-cased");
});

test("(8) the copies' tools are their agents' own, not shipped or declared by this package", () => {
  const declared = Array.isArray(pkg.cinatra.tools) ? pkg.cinatra.tools : [];
  const calls = toolCalls(oas);
  // No copy calls a declared tool, so no step of the flow depends on a tool module of a child package.
  assert.deepEqual(calls, [], "a step of the flow calls a declared tool");
  assert.ok(!declared.some((t) => t.name === FORMER_TOOL), `${FORMER_TOOL} is declared by this package`);
  // The drafting copy and the delivery copy read and file with generic flow steps (cinatra-ai/cinatra#5107,
  // cinatra-ai/cinatra#5278): neither calls its agent's former tool, and no copy of either former module is here.
  for (const former of ["saved_drafts", "send_contents", FORMER_TOOL]) {
    assert.ok(!calls.some((c) => c.name === former), `the flow still calls the former tool ${former}`);
  }
  assert.ok(
    !existsSync(path.join(root, "cinatra/tools/recipient-records.mjs")),
    "the copy of the delivery agent's module is still in the package",
  );
  assert.ok(
    !existsSync(path.join(root, "cinatra/tools/send-contents.mjs")),
    "a copy of the delivery agent's module is in the package",
  );
  assert.ok(
    !existsSync(path.join(root, "cinatra/tools/saved-drafts.mjs")),
    "a copy of the drafting agent's module is in the package",
  );
  assert.ok(!existsSync(path.join(root, "cinatra/tools")) || readdirSync(path.join(root, "cinatra/tools")).length === 0, "a tool module is shipped");
  // Every tool call of the flow is a step of an embedded child copy: no step of
  // the outreach's own flow calls a tool by name.
  const own = Object.keys(oas.$referenced_components).filter((id) => oas.$referenced_components[id]?.data?.tool === "extension_tool");
  assert.deepEqual(own, [], "a step of the outreach's own flow calls a declared tool");
  assert.ok((pkg.files ?? []).includes("cinatra"), "the package does not publish its cinatra folder");
});
