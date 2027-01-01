# Email Outreach Agent

Set up a campaign, review personalized emails and approve a test before sending to the list. Add Email Outreach Agent from the Cinatra marketplace to install the required agents.

## Works with

- Connect a mailbox in Cinatra Connections. The email connector lists the addresses you can send from.
- Authorize the CRM connector and prepare a contact list or view.
- The CRM and email connectors must offer `crm_list_search`, `email_sender_addresses_list` and `email_send`, and Cinatra must provide `run_decision_items_used`.

## Capabilities

- Enter the offering company's website and an optional sender name. Supply a call to action at launch or choose a booking page or type your own text when asked.
- Choose one sender address. Without a usable address the run ends before saving the campaign.
- Choose CRM views or lists. A failed list lookup stops the run. Contacts without an email address are left out and counted, and get no draft. Review the other recipients and tick the people to **leave out**. If the list changes meanwhile, the run stops and writes nothing. Confirm up to 50 recipients before drafting.
- Choose up to five customer profiles, strategies and product portfolios, or none, when drafting starts. Set this context on the Email Drafting Agent; context set on this agent does not reach the drafts. Review one personalized first email per recipient. Only reviewed bodies can be sent.
- Type one ASCII test address. A missing or invalid address stops the run. The agent rejects listed recipient addresses after trimming spaces and ignoring case. Different spellings, forwarding and group addresses can still route the test to a recipient.
- Approve the test on a separate card. Only the first approved email goes to the test address. The development recipient override sends it to the override address instead.
- The send card opens only if the connector takes the test. Check that it arrived and looks right. Otherwise choose **Do not allow**. Check the sender, recipients, call to action and every email on the card. The other emails have no test.
- Declining either card ends the run without sending to the list. After final approval, the agent sends the approved emails and reports which it handed to the connector. This does not confirm delivery.
