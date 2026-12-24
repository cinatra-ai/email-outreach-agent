// ---------------------------------------------------------------------------
// Bridge-output member declarations (email-outreach-agent#53).
//
// The runtime asks the model for exactly the shape this flow declares: an
// object level with no declared members is sent CLOSED and EMPTY, so a bridge
// output that declares a list or object without member fields can carry
// nothing. These tests pin the members of the bridge output that was measured
// free-form, so a future edit cannot silently drop it back to a bare
// `{"type": "object"}`:
//   - `email-recipient-selection-agent__generate / confirmedRecipients` — the per-row shape the
//     node's own system prompt spells out (Step 4 / the objects_save call in
//     Step 5).
// The send is a bridge step again since cinatra#4860: the model calls
// email_send once per approved email, and the host fills each call from the
// card the person released. Nothing reads the model's answer: the ending reads
// the host's own record of the calls, through the fixed read step
// `read_items_used` (no model); the last test pins that.
//
// Zero-dependency; runs on plain node:test via tests/run.mjs.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));

const LLM_BRIDGE_PATH = "/api/llm-bridge";

/** Every ApiNode in the flow that targets the LLM bridge, by node id. */
function bridgeNodes(node, out = new Map()) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) bridgeNodes(v, out);
    return out;
  }
  if (
    node.component_type === "ApiNode" &&
    typeof node.url === "string" &&
    node.url.includes(LLM_BRIDGE_PATH)
  ) {
    out.set(String(node.id ?? node.name), node);
  }
  for (const v of Object.values(node)) bridgeNodes(v, out);
  return out;
}

const nodes = bridgeNodes(oas);

function bridgeOutput(nodeId, title) {
  const node = nodes.get(nodeId);
  assert.ok(node, `bridge ApiNode '${nodeId}' is missing from the flow`);
  const output = (node.outputs ?? []).find((o) => o && o.title === title);
  assert.ok(output, `bridge node '${nodeId}' declares no output '${title}'`);
  return output;
}

/** An object level counts as declared when it names at least one member. */
function assertDeclaredMembers(where, schema, expectedKeys) {
  assert.ok(
    schema && typeof schema === "object",
    `${where}: no schema object to carry member declarations`,
  );
  const properties = schema.properties;
  assert.ok(
    properties && typeof properties === "object" && Object.keys(properties).length > 0,
    `${where}: declares no members — the runtime sends this level CLOSED and EMPTY`,
  );
  for (const key of expectedKeys) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(properties, key),
      `${where}: member '${key}' is read by a consumer but not declared`,
    );
    assert.equal(
      properties[key].type,
      "string",
      `${where}: member '${key}' should be declared as a string`,
    );
  }
}

test("email-recipient-selection-agent__generate / confirmedRecipients declares its item members", () => {
  const output = bridgeOutput("email-recipient-selection-agent__generate", "confirmedRecipients");
  assert.equal(output.type, "array");
  const items = output.json_schema?.items;
  assertDeclaredMembers(
    "email-recipient-selection-agent__generate / confirmedRecipients items",
    items,
    ["contactId", "name", "title", "email", "accountId", "accountName"],
  );
});

test("no value the ending reads comes from the model: the summary and the end read only the host's read step", () => {
  const send = oas.$referenced_components.send;
  const read = oas.$referenced_components.read_items_used;
  assert.ok(nodes.has("send"), "the send is not the model step that calls email_send");
  assert.ok(!nodes.has("read_items_used"), "a model answers which emails were used");
  assert.match(read.url, /\/api\/agents\/passthrough$/);
  assert.equal(read.data.tool, "run_decision_items_used");
  assert.ok(!oas.data_flow_connections.some((e) => e.source_node.$component_ref === "send"), "something reads the model's answer");
  const declared = new Set(read.outputs.map((o) => o.title));
  for (const consumer of ["campaign_summary", "end"]) {
    const from = oas.data_flow_connections.filter((e) => e.destination_node.$component_ref === consumer && e.source_node.$component_ref === "read_items_used");
    assert.deepEqual(from.map((e) => e.source_output).sort(), ["decisionUsedWhole", "items"], `${consumer} does not read the host's answer`);
    for (const e of from) assert.ok(declared.has(e.source_output), `${e.name} reads ${e.source_output}, which the read step does not declare`);
  }
  assert.equal(send.outputs.map((o) => o.title).join(), "answer");
});
