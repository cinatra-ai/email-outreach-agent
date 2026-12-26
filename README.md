# Email Outreach Agent

Run an outbound email campaign from scratch in one guided flow. The agent walks you through setting up the campaign, confirming recipients, picking drafting context, generating and reviewing personalized emails, choosing the sender, and configuring the trigger — pausing at every consequential step for your sign-off.

**Install:** find Email Outreach Agent in the Cinatra marketplace and add it to your workspace. It adds the required sub-agents.

**Prerequisites:** connect a Gmail account via the Connections settings page before starting a campaign. You also need at least one saved contact list (use List Curator Agent or import from a CRM connector) for the recipient step.

**Configuration:** when you launch a run, you supply a target company website URL, an optional sender name and a call-to-action string. The drafting agent uses these to personalize each email. Before the campaign is set up, you pick the sending address from the addresses of your connected mailboxes; a run with no such address ends before anything is saved.

**Artifact context (optional):** attach marketing ICP, strategy, or product portfolio artifacts to the offering context slot before drafting. The drafting agent reads them to ground emails in your positioning.

**Troubleshooting:** if the recipient step returns zero contacts, check that the list is non-empty and the CRM connector is authorized. If delivery fails, check that the confirmed sender address matches a connected Gmail account.

**Development:** the agent flow is defined in `cinatra/oas.json`. Run `node extension-kind-gate.mjs` at the repo root to validate it before publishing.

## Works with

- Gmail

## Capabilities

- Set up a new outreach campaign with offering, sender, and call-to-action in one step
- Materialize the recipient list from a saved contact list and confirm it before drafting
- Recommend drafting skills and supporting context to ground every email
- Generate one personalized first-touch draft per recipient for review
- Review every email body before it can be sent; only reviewed bodies are sent
- Send the first approved email to one test address you type. The send card opens only when the host records `ok` for that exact test email and revision. If the test failed, the flow shows the reason when available. It also tells you if the test was never tried or its result is unknown. All three cases stop the run before the send card.
- Check the test email at the address shown on the send card. If it did not arrive or looks wrong, choose "Do not allow". The other emails are not test-sent. Skipping the address or declining either card ends the run without sending to the list.
- Refuse a test address that equals a recipient's address as listed. Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test. When the workspace's development-mode recipient override is on, the test goes to the override address, not to the typed one
- Release the send on a card showing the sender, recipients, emails and call to action
- Report the result for each approved email and save it on the recipient record
- Configure the trigger that controls when the approved campaign should run
- Fail-safe: no email leaves without explicit human approval at every consequential gate

## Send results

The closing statement always shows the sent count after a send. It omits other counts when they are zero. Each failure shows the address and the recorded reason, with “No reason given.” when the host supplied none.

```text
Sent: 1
Failed: 2
ben@example.org: Mailbox full
cy@example.org: No reason given.
Not tried: 1
Result not known: 1
```

**Sent** means the connector accepted the email without an error. Delivery remains unconfirmed. An unused email counts as **Not tried**. An attempt with a missing or unknown outcome counts as **Result not known**. When one call used the whole approval, all emails without an explicit success or failure count as unknown.

After showing the statement, the flow saves `sendStatus` on each recipient record. When several emails match, the first applicable status wins in this order — `unknown`, `failed`, `not_tried`, `sent`. Unmatched records get `not_tried`. Only a failed record with a stored reason gets `sendFailureReason`.
