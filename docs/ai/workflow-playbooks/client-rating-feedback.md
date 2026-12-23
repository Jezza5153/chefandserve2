# Feedback on a chef

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.14. Tools: [rating-tools.md](../tool-contracts/rating-tools.md).

**For the client.** After approved hours the client can give stars, tags and a comment on the page of the shift. The
assistant says for which shifts that still can be done (`onze.aanvragen`) and names the page. It gives no stars for
the client and does not suggest a number.

**For the chef.** `mijn.beoordeling` gives the own average, from `CHEF_AVERAGE_MIN_COUNT` ratings by clients. Below that
the assistant says how it works and does not hint at the number. Who said what is never told.

**For the office**

- `chefs.feedback` for one chef, `ratings.trends` for who goes down.
- A low rating is a reason to call, first the client and then the chef. The assistant can write the text for it.
- A negative tag is looked at by a person before it has consequences.

**Never**

- Block a chef, or advise to stop with somebody, on one rating.
- Put the rating of one client in a message to another client or to the chef.
