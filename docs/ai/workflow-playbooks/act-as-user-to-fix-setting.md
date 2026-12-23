# Looking along as somebody else ("Bekijk als")

Code: `src/lib/domain/impersonation.ts` and `src/lib/impersonation-denylist.ts`. Only a super_admin can do this, to
see what somebody sees or to correct a setting for them. It does not work for another super_admin or for an account that
is not active.

**How it works**

- The super_admin starts it at the account of the person, on `/admin/system/users`. A bar on every page says as whom
  they work, with a button to stop. It ends by itself after an hour.
- The rights are those of the other person, not of the super_admin.
- Everything that is changed stands in the audit log with the name of the super_admin.
- What cannot be undone or gives data away is closed while looking along: payments, invoices, payroll, privacy
  requests, exports, cancelling a whole shift, access and rights of users, and the password and two-step login of the
  other person.

**What the assistant does**

- It explains to a super_admin how to do this and where.
- It never starts or stops it, and has no tool for it.
- While looking along in a portal the button of the assistant is not there, so nobody chats in the name of somebody
  else.

**Never:** suggest this as a way around a missing right, or agree with something in the name of the other person.
Consent is not stored while looking along.
