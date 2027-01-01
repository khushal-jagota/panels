# The push service

This is the service at `push.regularstaff.com`. It passes notifications from the homes of other people to their iPhones, because only our own key can write to our app. A home locks each alert before it sends it. The service cannot read it. A Lock Screen card has only two open numbers.

It is not live yet. It is separate from the website and from the list of packages.

- **The front** is a Cloudflare Worker with one D1 database. `proofs.ts` sends the proof that a phone needs for a pass. `passes.ts` keeps which address leads to which Apple token. `sending.ts` turns a request of a home into a request to Apple.
- **The sender** (`sender.ts`) is one Node process in a Cloudflare Container. Only the front can reach it. It holds the connections to Apple and has the key in memory. `host.ts` starts it.

It keeps no messages, names, home addresses or network addresses. If Apple refuses a proof, a hash of the network address that asked stays in the memory of the sender for at most one hour. The front uses such a hash until the wait of that network ends, which is ten minutes at most, and clears it at its next request. It keeps at most 1,000 and drops the oldest first. A hash is never in the log or the database. Addresses and phone keys are stored as hashes. A daily job at 00:05 UTC deletes the counts of earlier days and each pass that nobody used or renewed for 90 days. The restore history of D1 (Time Travel) can hold deleted rows for 30 days on the paid plan, and nobody can turn it off.

## Requests

Each answer is JSON with a `code`. Times to wait (`retry_after`) are in seconds.

- `POST /v1/proofs`: a phone asks for the proof of its alert token. The service sends it through Apple, in an alert without a sound. Answers: `asked`, `bad_request`, `limit`, `unavailable`.
- `PUT /v1/passes/ID` and `DELETE /v1/passes/ID`: a phone makes, renews or deletes its pass for one home, with its phone key. Answers: `saved`, `deleted`, `bad_request`, `wrong_key`, `proof_needed`, `old_revision`, `limit`, `unavailable`.
- `POST /v1/send`: a home sends an alert or a card to one address. Answers: `sent`, `bad_request`, `gone`, `limit`, `unavailable`.
- `GET /health`: the state of the service. It can also answer `limit`.

The proof is one fixed secret for each alert token, made from the secret `PROOF_KEY`. The service stores nothing about it. A new pass, and a pass with a new alert token, needs it. A renewal does not.

One phone is one proven alert token. The tokens of its cards never count for that. In one day, a phone can get 500 alerts, 50 card starts, 500 card updates and ends, and 50 more ends. A send that Apple does not take because of a fault does not count for the phone. A phone can have ten passes. A new one closes the pass with the oldest renewal. It can make 50 new passes and 200 renewals a day. An alert token can get five proofs a day.

The service asks Apple for fewer proofs after refusals. After three in an hour, a network address can ask once in ten minutes. A wide IPv6 network (/48) can ask once a minute after 30. After 20 refusals of all networks in ten minutes, Apple gets at most ten proofs a minute. If Apple closes the connection for proofs, it opens again after one second, and then after twice the time, up to five minutes. A proof that must wait gets `unavailable` with `retry_after` and counts nowhere. The front keeps this answer for that network until the wait ends. Messages and cards never wait for this. The numbers are in `sender.ts`.

Ten proofs can be on their way to Apple at the same time, on their own connection.

If Apple refuses a token, the service pauses the address for one day, and then tries again. It never deletes an address for this, because our own wrong setting gives the same answer. It deletes an address only when Apple says that the token is dead.

## Two ways to an iPhone

Apple accepts a push for our app only with our Apple key, and that key must not go to other homes. A home without the
key sends through our notification service at `push.regularstaff.com`, and the service gives the push to Apple.

`iphone_push` in `GET /api/notifications/settings` tells the app which way this home has:

| Value | When | What the app registers |
| --- | --- | --- |
| `direct` | The home has an Apple key. | Its Apple token, as before. |
| `service` | The home has no key, and `push_service_url` is set. | An address at the service in `device_token`, and a `message_key`. |
| `off` | Neither, or the home has no canonical HTTPS address. | Nothing. |

`server/notifications/phone_sender.ts` is the one place that chooses the way. A phone with a message key goes through
the service, and each other phone goes directly to Apple. The server, the stall alarm, the backup alarm and the update
alarm all ask it. `read_phones` and `PHONE_COLUMNS` in `server/notifications/apns_data.ts` are the one way to read a phone.

**What the service sees.** The home locks the complete alert with the message key: title, text, home address, target
and reply. The service has no message key. It sees which phone, when, one of three sizes, and if the alert is urgent.
For a refused reply it also sees the random ID of the message. A Lock Screen card cannot be locked, so the service sees
its two numbers. The title of the newest item is not sent, and the Dynamic Island shows the numbers.
`server/notifications/logic/locked_alert.ts` holds the form, and `ios/RegularStaffTests/Fixtures/locked-alerts.json` holds examples that the home
and the app both test. A text that is too long is cut at a complete character.

**The answers of the service.**

| Code | An alert | A card |
| --- | --- | --- |
| `sent` | Done. | Done. |
| `gone` | The home removes the phone, unless it registered after the time that Apple names. | The home removes the token. |
| `limit` | Dropped. | Waits for `retry_after`. An end waits only when its own answer says so. |
| `unavailable`, or no answer | Tried again for five minutes. | Waits for `retry_after`, or one minute. An end asks once and then waits too. |
| `bad_request` | Dropped, with a line in the log. | An update waits for the next change of Review. An end is not sent again. |

**The number of a card.** Each start has a number, `generation`, which is its time in milliseconds. The app shows only
the card with the highest one. The home, the service and the app refuse a number that is more than 24 hours ahead of
their own clock. After a report with such a number, the home starts no card until a report without it. Else the app
would end each new card at once.

**Turn it off.** Set `push_service_url: ''` in `data/config.yaml` of the home, or leave its value empty, and restart the server. Use this file and
not only the variable `REGULAR_STAFF_PUSH_SERVICE_URL` of the server. The stall watchdog and the backup run as jobs of their own,
and a variable of the server does not reach them. They all read the file. From then on the home sends nothing to the
service. It keeps the rows of its phones and makes no card attempts for them. If the setting comes back, their cards
continue. Browsers, the web app on the Home Screen and the Mac app do not use the service.

The setting moves with the home. Test mode has no service unless an address is set.

## Limits of the whole service

| What | Limit | Where |
| --- | --- | --- |
| Requests of one network address | About 300 a minute, and 1,500 for a wide IPv6 network (/48) | `wrangler.jsonc` |
| Requests for proofs and passes of one network address | About 20 a minute, and 100 for a wide IPv6 network | `wrangler.jsonc` |
| Questions of one network address to the sender, for the health or for the wait of a proof | About 10 a minute, and 30 for a wide IPv6 network | `wrangler.jsonc` |
| Sends to known addresses | 30,000 a day | `ALL_SENDS_PER_DAY` in `sending.ts` |
| New and renewed passes | 10,000 a day | `ALL_PASS_CHANGES` in `passes.ts` |
| Proofs | 10,000 a day | `ALL_PROOFS_PER_DAY` in `proofs.ts` |
| Size of a request | 4 KB. The largest correct one has 3,919 bytes. | `BODY_MAX_BYTES` in `common.ts` |
| Processor time of one request | 50 ms | `wrangler.jsonc` |
| Containers | One, of the size `lite` | `wrangler.jsonc` |

A day is a UTC day. When a daily total is reached, the answer is `unavailable` with a `retry_after` until the next day. Nothing is written then, and neither the sender nor Apple is asked. A delete of a pass never waits for a total. The three totals are separate, so sends continue when no more proofs are possible. A request that failed at Apple stays in the total. This command shows the totals:

```sh
npx wrangler@4.176.2 d1 execute regularstaff-push --remote --command "SELECT day, subject, total FROM counts WHERE subject LIKE 'all %'"
```

The totals keep the database inside the 50 million rows that the plan includes in a month. We measured the rows written, with indexes: at most 6 for a send, 23 for a new or renewed pass, 4 for its delete and 5 for a proof. The daily job deletes later what they made. A pass is deleted only once, and a second delete writes nothing. With all totals reached on 31 days, this is about 23 million rows. Measure again when you change a total, a table or an index.

A fault at a send or a proof writes at most two lines in the log, so the totals limit them too. Other faults of the front write about one line a minute for each running copy of the Worker.

## Rules in front of the service

Make these rules in the Cloudflare dashboard, for `regularstaff.com`, before the first deploy of the service. Cloudflare checks them before a request reaches the Worker.

1. The one free [rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/): 50 requests in 10 seconds for each IP address, then Block for 10 seconds. The free plan can match only the path, so the rule is for all addresses of `regularstaff.com`. Check first that no other one uses `/v1/` or `/health`.

```
starts_with(http.request.uri.path, "/v1/") or http.request.uri.path eq "/health"
```

2. One free [custom rule](https://developers.cloudflare.com/waf/custom-rules/) with the action Block. `/health` stays open, because the checks in this file need it.

```
http.host eq "push.regularstaff.com" and not starts_with(http.request.uri.path, "/v1/") and http.request.uri.path ne "/health"
```

3. Bot Fight Mode must stay off. A home is a server, and [Cloudflare says](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/) that this mode can challenge such requests. It is for the whole domain, and no custom rule can make an exception.

To block one network by hand, make another free custom rule with the action Block. The free plan has five. Put the network in place of this example, and delete the rule when it is not needed.

```
http.host eq "push.regularstaff.com" and ip.src in {2001:db8:1::/48}
```

## First setup

Do this only when the User approved it. Use an approved revision. Run the commands in `push_service/` on VPS 1. They use Wrangler 4.176.2.

1. Check that the account has the Workers Paid plan and that the sign-in can manage containers. `npx wrangler@4.176.2 containers list` must give no error. If it does, sign in again when the User is ready. Give the User the complete link, and keep it private.

```sh
npx wrangler@4.176.2 login --device --scopes account:read user:read pages:write zone:read d1:write workers_scripts:write workers_routes:write containers:write
```

2. Check that the names are free. Stop if one exists. For the last command, continue only if Cloudflare says that the Worker does not exist.

```sh
npx wrangler@4.176.2 d1 list
npx wrangler@4.176.2 containers list
npx wrangler@4.176.2 deployments list --name regularstaff-push --json >/dev/null
```

3. Copy the Node image into our storage at Cloudflare, so that a start of the sender does not depend on Docker Hub. This needs no Docker. Get [`crane`](https://github.com/google/go-containerregistry/releases) and check its checksum. `ACCOUNT_ID` is in the answer of `npx wrangler@4.176.2 whoami`. The password works for 15 minutes.

```sh
export DOCKER_CONFIG="$(mktemp -d)"
IMAGE=sha256:a747ad80c8a161b650d79a6da9c422005b91148b18b8d2c669eb5a0b7c07e600
npx wrangler@4.176.2 containers registries credentials registry.cloudflare.com --push --pull --json \
  | node -e 'let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => { const { username, password } = JSON.parse(t); process.stdout.write(JSON.stringify({ auths: { "registry.cloudflare.com": { auth: Buffer.from(username + ":" + password).toString("base64") } } })); })' > "$DOCKER_CONFIG/config.json"
crane copy "docker.io/library/node@$IMAGE" "registry.cloudflare.com/ACCOUNT_ID/regularstaff-push-node:24.20.0"
crane digest "registry.cloudflare.com/ACCOUNT_ID/regularstaff-push-node:24.20.0"
rm -r "$DOCKER_CONFIG"; unset DOCKER_CONFIG
```

The last digest must be the same as `IMAGE`. The copy itself was tested with a local storage, and not yet with Cloudflare.

4. Make the [rules in front of the service](#rules-in-front-of-the-service). Then run `npx wrangler@4.176.2 d1 create regularstaff-push`. Replace only `SET_AT_FIRST_SETUP` in `wrangler.jsonc` with the ID, and merge that change. From that revision, run:

```sh
npx wrangler@4.176.2 d1 execute regularstaff-push --remote --file schema.sql
npx wrangler@4.176.2 deploy
```

If Wrangler asks to replace an existing record, stop. The first start of the container can take some minutes. Watch how long it takes. If a start needs more than ten minutes, the front stops the container and starts it again without an end. Then make `FIRST_ANSWER_MS` in `host.ts` higher and deploy again. After the start, `/health` must say `"sender": true` and `NoKey` for both topics.

5. In the Cloudflare dashboard, check that the spending limits for Workers and Durable Objects are set, and a billing alert. The alert warns, and it does not stop the service.
6. Make the secret for the proofs. It goes directly to Cloudflare and does not appear on the screen.

```sh
node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' | npx wrangler@4.176.2 secret put PROOF_KEY --name regularstaff-push
```

7. The User makes the Apple key and puts it in. See the next part.

## The Apple key

Only the User does this, on their own computer. No agent sees the key. Never put it in a chat, a Ticket, a repository or a file on VPS 1. The service has its own key. Do not use the key of a home.

1. Open [Keys](https://developer.apple.com/account/resources/authkeys/list) in the Apple developer account, as the Account Holder or an Admin. Select the add button (+).
2. Name it `Regular Staff push service`. Select Apple Push Notifications service (APNs), then Configure.
3. Select the environment Production and the type Topic Specific. Select the topic `com.khushaljagota.panels`. If Apple also offers `com.khushaljagota.panels.push-type.liveactivity`, select it too.
4. Register the key. Write down the Key ID. The Team ID is on the [Membership details](https://developer.apple.com/account#MembershipDetailsCard) page.
5. Download the key. Apple permits this only once. Save the file in your password manager.
6. In a terminal on the same computer, sign in to Cloudflare. A browser opens. Select Allow.

```sh
npx wrangler@4.176.2 login --scopes account:read user:read workers_scripts:write
```

7. Put the key in. Replace the file name, `KEY_ID` and `TEAM_ID`. The key goes directly from the file to Cloudflare and does not appear on the screen.

```sh
node -e 'const [file, key_id, team_id] = process.argv.slice(1); process.stdout.write(JSON.stringify({ key: require("fs").readFileSync(file, "utf8"), key_id, team_id }))' ~/Downloads/AuthKey_KEY_ID.p8 KEY_ID TEAM_ID | npx wrangler@4.176.2 secret put APPLE_KEY --name regularstaff-push
```

8. Delete the downloaded file, empty the trash, and sign out with `npx wrangler@4.176.2 logout`.

The sender starts again with the new key at the next request. Then check the health.

### Replace the key

- **Planned.** At Apple, make the related key of the current one. Apple permits one. Do steps 4 to 8 with it. When the health is good, revoke the old key at Apple. Homes send again what fails in that moment, and no phone must register again.
- **Stolen.** Revoke the key at Apple first. The service stops until the new key is in. Then make a new key and do steps 1 to 8.

### Replace the secret for the proofs

Run the command of step 6 of the first setup again. Passes and renewals continue, and a phone asks for a new proof when it needs one.

If somebody else could know the old secret, also delete all passes after that. Each phone makes a new pass at its next start of the app, and gets no notifications until then.

```sh
npx wrangler@4.176.2 d1 execute regularstaff-push --remote --command "DELETE FROM addresses; DELETE FROM passes"
```

## Check that it works

`curl -s https://push.regularstaff.com/health`

It sends no notification. The sender asks Apple about a token that no phone has. `BadDeviceToken` is the good answer: Apple knows our key and our topic. Answers are kept for a short time: the answer of Apple for five minutes, the whole state for one, and the answer of the front for one more. So a fault shows after two minutes at most, and an answer of Apple after seven. Wait as long after a repair. A new key or a deploy asks again at once.

| `false` | Meaning | What to do |
| --- | --- | --- |
| `database` | D1 does not answer. | Look at the status page of Cloudflare. |
| `sender` | The container does not answer. | Wait two minutes. Then look at the container in the dashboard. |
| `apple` | Apple refuses us or does not answer. `apple_answers` gives the reason. | `NoKey`: the secret is missing or has the wrong form. `InvalidProviderToken`: wrong Key ID, Team ID or key, or the key was revoked. `TopicDisallowed` or `DeviceTokenNotForTopic`: the key does not have that topic. |
| `sends` | At least five sends failed in 15 minutes, and more than one in five. Faults that one phone can cause do not count. | Read the log of the Worker in the dashboard. It has one line for each fault, with its kind and status. |
| `pauses` | More than five alert addresses are paused, and more than one in twenty. | Find and repair the wrong setting. Then end the pauses. |
| `proofs` | The secret `PROOF_KEY` is missing or has the wrong form. Phones with a pass are not affected. | Do step 6 of the first setup. |

This command ends all pauses:

```sh
npx wrangler@4.176.2 d1 execute regularstaff-push --remote --command "UPDATE addresses SET paused_until = NULL"
```

## Publish a change

Run the test and the type check, then deploy from an approved revision. The sender starts again with each deploy, which takes some seconds. If the image or its settings changed, the old and the new container can run together for a short time.

```sh
scripts/dev npm --prefix server run test -- tests/push_service.test.ts
scripts/dev npm --prefix server run check
```

- A change to the database only adds, so that the last version still reads it.
- The requests under `/v1/` keep their form while old homes and apps use them.
- The new front can talk to the old sender for a moment, so each side accepts the form of the version before.

## Go back to an older version

Check out the last good revision and run `npx wrangler@4.176.2 deploy` in `push_service/`. The front and the sender go back together. The key and the database stay. Do not use `wrangler rollback`, because it does not change the container settings. Then check the health.

## The way to run the container

The service uses the older way of Cloudflare, with the `default` scheduling policy. It is generally available, and Cloudflare marks it as [deprecated](https://developers.cloudflare.com/containers/configuration/scheduling-policy/), so each deploy shows a warning. We found no end date on 25 December 2026. The newer way, `durable_object`, was a public beta on that day.

The sender stores nothing, so the move is a new deploy. It changes the options of `container.start` in `host.ts`, and the `containers`, `durable_objects` and `migrations` entries in `wrangler.jsonc`, with a new class name. No phone must register again.

## A private copy

The test runs the service with its schema, the real sender code and a stand-in for Apple. It makes a throwaway key and sends nothing to Apple. A complete local copy with `wrangler dev` needs Docker.
