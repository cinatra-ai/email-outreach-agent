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
- Materialize the recipient list from a saved contact list and confirm it before drafting. If the list changes while the review is open, the run tells you and stops without writing anything.
- Recommend drafting skills and supporting context to ground every email
- Generate one personalized first-touch draft per recipient for review
- Review every email body before it can be sent; only reviewed bodies are sent
- Send a test of the first approved email to one address you type; only a test email that was handed to the mail connector opens the send card, which names the address it went to (the other emails are not test-sent). Look at the test email first: if it did not arrive or is not right, choose "Do not allow" on the send card. A run without a test address or with a test that was not handed over ends before the send card. A decline on the test card ends the run before the send card; a decline on the send card ends it before the send. Nothing is sent to the list before the send card
- Refuse a test address that equals a recipient's address as listed. Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test. When the workspace's development-mode recipient override is on, the test goes to the override address, not to the typed one
- Release the send on a card showing the sender, recipients, emails and call to action
- Send each email as approved, and report which went to the mail connector
- Configure the trigger that controls when the approved campaign should run
- Fail-safe: no email leaves without explicit human approval at every consequential gate
