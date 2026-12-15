// The sender field declares where its addresses come from.
//
// The run's start form asks the person for the sender address. The flow says
// on the field itself, by its `x-data-source`, that the choices are the
// addresses their email connection may send as, so the application fills them
// from that source whatever the field is called; it does not guess from the
// field's name.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const SEND_AS = "@cinatra-ai/email:send-as-aliases";

function startNode() {
  for (const comp of Object.values(oas.$referenced_components ?? {})) {
    if (comp?.component_type === "StartNode") return comp;
  }
  throw new Error("no StartNode");
}

test("the flow's sender input declares the send-as addresses as its data source", () => {
  const input = (oas.inputs ?? []).find((i) => i.title === "senderEmail");
  assert.ok(input, "the flow has a senderEmail input");
  assert.equal(input.json_schema?.["x-data-source"], SEND_AS);
  assert.equal(input.json_schema?.format, "email");
});

test("the start step's sender input declares the same data source", () => {
  const input = (startNode().inputs ?? []).find((i) => i.title === "senderEmail");
  assert.ok(input, "the start step has a senderEmail input");
  assert.equal(input.json_schema?.["x-data-source"], SEND_AS);
  assert.equal(input.json_schema?.format, "email");
});
