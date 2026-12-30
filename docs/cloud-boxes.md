# Cloud boxes

A box is a small Linux computer that Regular Staff rents from another company. `server/cloud/host/contracts.ts` says what Regular Staff needs from a seller of boxes. Only `server/cloud/host/fly/` knows Fly, which calls a box a Sprite.

`fly_boxes({ use })` gives a `BoxSeller`. `use` lends the Fly key for one request, so the seller keeps no login. If Fly answers 401, the request throws `login_ended`. Fly did nothing then, so the lender can renew the key and make the same request again.

Facts about Fly that shape this code:

- `402` means "a payment is needed" or "the Free plan is full". The code in the answer tells them apart.
- `404` also comes for a box of another account. So `gone` is true only if the login belongs to the account that made the box.
- Status 200 with a body that is empty, cut off or not a JSON object does not say that a box is gone. The look at a box and its deletion then give `busy`, and the home tries again.
- An open link ends in the second that its key ends. `connect` asks for the longest key that the login permits and says when the link ends. Open a second link before that.
- The link program is the service `http`, and `connect` uses the address of the box itself, which leads to that service. The address of a service with another name has the box and the organization in its first part. That part can be longer than the 63 characters that a host name permits, and then nothing finds it.
- A large file goes in pieces, each as the input of one command. 200 MB in one command never arrives.
- A box sleeps 30 seconds after its last open connection, also while a program works in it. `stay_awake_command` prevents this.

`fly/testing/stand_in.ts` is a stand-in for Fly. The tests use it, and they need no account.

## The Fly sign-in

`server/fly/sign_in.ts` follows [Fly's sign-in for programs](https://fly.io/auth.md). The person gives an email address and enters a code at Fly. Regular Staff gets a login that lives 24 hours, and `renew` gets the next one. The earlier login goes on working until its day ends. Fly ends the whole sign-in only when each of its logins is ended, so a saved login names them all. The sign-in itself also ends on a day that only Fly chooses. The saved login keeps this date, and the log of the home shows it as `assertion_expires` at the sign-in and at each renewal. After it, the account shows "Signed out". If the person ends the sign-in at Fly, access to the cloud computers stops there within 24 hours, not at once.

`server/fly/compose.ts` joins this to [Connections](connections.md#a-login-for-the-home-only). `boxes_of_accounts(connections)` gives a function from the ID of an account to its `BoxSeller`. Each request asks Connections for the login again, so a renewal reaches it by itself. If the sign-in ended, the request throws `login_ended`. While the cloud is off in this home, no new account can sign in. A connected one can sign in again, because it can still have boxes. `fly_accounts(sql)` in `server/fly/accounts.ts` lists the accounts, and a reader thread can call it.
