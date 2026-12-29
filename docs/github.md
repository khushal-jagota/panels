# GitHub

GitHub is one [connection](connections.md) of the home. The User signs in once, and `git` and `gh` of every agent on every machine use that account. No agent gets the login, and no agent uses the login of a person on a machine.

```
 git, gh ──► relay on the machine ──► home: which account? may it? ── add the login ──► GitHub
                                        └──► refused, or a card in the chat
```

## The way of a request

- **The agent's settings.** Each agent starts with its own settings for `git` and `gh` (`relay/agent_settings.ts`). They send `github.com` to the relay and turn off the logins of the person. No file of the person changes. An SSH address of GitHub becomes an HTTPS address. Git compares an address letter by letter, so the settings know only the usual SSH forms. A Project saves each form of a GitHub address as HTTPS (`logic/repository.ts`).
- **The name on a commit.** On a [cloud computer](cloud-computers.md), a commit carries the GitHub account of the work. The machine asks the home for it at each start of an agent or a command. The name is the login, and the address is the one that GitHub gives to each account, never a real one. It is the account of the main repository of the Ticket or of the Manager's Project, also for a commit in another repository. Without a signed-in account, or if GitHub or the home does not answer, the name is "Regular Staff". A name in the settings of the repository wins. A name that an agent sets with `git config --global` ends with that agent. Every other machine keeps the Git settings of its person.
- **The relay on the machine.** `gh` reaches it through a socket, and Git through a proxy on the loopback address. The relay makes its certificate itself. The key stays on that machine, and only the settings of agents trust the certificate. It never goes into the trusted certificates of the computer.
- **The home.** `account_choice.ts` finds the account. `access.ts` calls [`use`](connections.md#a-program-of-ours) of Connections, which asks the permissions and gives the login for this one request. A separate thread sends the data on as it comes, so a large clone does not hold up the home or fill its memory.

- **While the home is away.** The relay on the machine does the same with its [copy](connections.md#while-the-home-is-away): the same rule, the same choice of the account and the same way to GitHub (`relay/at_machine.ts`). An action that the User must allow waits for the home.

If the home or GitHub stops in the middle of a change, `gh` hears that it can have happened. A cut `git push` hears that it can push again, because a second push of the same commits does nothing. A slow push goes on while its bytes move. A read that no answer came to goes out again.

## Which account

A home can have two or more GitHub accounts. The first rule that fits decides:

1. The agent named the account: `panels service as NAME -- gh pr list`.
2. The repository has an account. Each repository of a Project keeps its own (`project_repositories.github_account_id`). The Project of the agent goes before another Project with the same repository. That account counts also when it is signed out, so no other person acts there.
   The sheet "Add repositories" saves the account that listed the repository. For an address without one, the home finds an account at the first use and saves it. One that can push goes first. A new address of the main repository starts again without one.
3. Another repository takes an account that can open it.
4. A command without a repository takes the account of the main repository of the agent's Project, or else the first account.

The permission of the chosen account counts. `panels service` shows the accounts.

## What the permissions cover

Four lines in the tool list belong to `git` and `gh` only: read, push, delete a branch or tag, and other changes. A change with `gh` that is also a tool in the list follows that tool. So "Merge a pull request" on Off also stops `gh pr merge`. All reads with `git` and `gh` follow the one line "Read with git and gh", and not a line such as "Get issue". `logic/request.ts` decides what a request does. It reads GraphQL with a parser, and a request that it cannot read counts as a change. Such a request always asks, except under "No permissions", and an Allow on "other changes" does not cover it. Each change of GitHub's GraphQL API that does the work of a tool has the name of that tool in `logic/tools.ts`. One that can do the work of two tools needs both.

`logic/address.ts` makes the plain address of a request one time. The account, the name of the action, the card and the request to GitHub all use that address. An address with `.` or `..` as a part, an empty part or a `#` is not taken, and the agent hears it. The body goes out as it was judged: a JSON text is written again after the check, and a compressed text is not taken.

After "Allow once", the home does a `gh` action itself and tells the agent. A push needs the files, so the agent pushes again. The approval then fits only the same commits and the same branch, one time.

Regular Staff cannot check these:

- An agent that goes around its settings on purpose. It can use a personal login or an SSH key on that machine.
- The content of a push, and if a push replaces history. The card shows the repository, the branch and the commits.
- What GitHub does after an allowed action, such as a workflow that a push starts.

## Sign-in and disconnect

The home runs `gh` to get a short code, and the connect sheet shows it. The home follows the sign-in itself, so the person can close the app. A key works too. The home asks for a login without an end, because it cannot renew one. If GitHub gives a login that ends, the sign-in stops and says so. A code that ran out says so, and the person gets a new one. If `gh` is missing, the home [installs it](conversations.md#install-an-agent). A machine installs it at its first GitHub request.

A connection is one login. A sign-in at the home counts on every machine. A disconnect stops the access at once on every machine that has contact with the home. A machine without contact keeps its [copy](connections.md#while-the-home-is-away) until the next contact, for seven days at most. A transfer that already runs can finish.

After a disconnect, the home asks GitHub to end the login from the short code. Then a copy on a machine without contact stops too. GitHub can then also end the `gh` logins in the person's own terminals, because they belong to the same program, "GitHub CLI". GitHub does not document this. The question before the disconnect says it. If GitHub does not confirm the end, Settings says so and links to the page where the person can remove "GitHub CLI", which can have the same effect. A key is the person's own, so the home does not end it, and a machine without contact can use its copy of the key until the next contact.

A new sign-in to the same account sends no such request for the old login, because that can end the new one too. The old login leaves the home, but it can stay valid at GitHub. The same is true when the User changes from the short code to a key.

## Work that waits

If GitHub refuses a repository because no account is signed in, the Ticket does not fail. It says which repository it could not get, and it starts by itself after the sign-in. This counts for each repository of the Ticket with its own account. A machine with code from before this connection gets no new step that needs GitHub until it is updated, because its old code uses the login of the person there. A direct message to a conversation that already runs on such a machine is not held.

A home that had Projects on GitHub before this connection starts with a stopped GitHub account, so the [sidebar card](sidebar-cards.md#a-stopped-connection) asks for the one sign-in.

## What does not work for agents

- `gh auth token` gives no key. A script must use `gh api` in place of its own request to GitHub.
- `gh auth login`, `gh auth logout` and `gh auth setup-git` do nothing useful, because the home holds the login.
- A program that sets its own `GIT_CONFIG_COUNT` drops the settings of the agent.
- A shell file that sets `GH_TOKEN` or `GITHUB_TOKEN` stops `gh`. The message tells the agent to unset it.
- Not tried: Codespaces, the Git inside Xcode, and other tools with a Git of their own. Cargo works, because its setting makes it use the normal Git.

Another host, such as GitHub Enterprise, is not part of this connection. It works as before, with the login on the machine.

A person's own `gh` login on a machine stays for that person's terminal.

## Projects

`panels project repositories --search WORDS` lists the repositories that the accounts can change, with the account and the Project of each one. An agent needs the permission "Read with git and gh" of each account. The answer says which account is not in the list, and why. `panels project create` and `panels project repository add` make a Project from them. Nobody names the account there. The setup asks for no repositories. The Boss finds the right one with these commands.

The home asks each connected account for the [pull requests of a Ticket](projects.md) and joins the answers. If one account gets no answer, the last answers stay.

## Wait for checks

An agent runs `panels wait-for-checks URL` and ends its turn. The home then looks at GitHub on the clock of the [schedules](managers.md#schedules), once a minute, and sends the agent a [notice](needs.md) with the result. One question covers all pull requests of an account, up to 25, so more agents hardly cost more requests. When nobody waits, the home asks nothing.

- **A result** is: the required checks passed, one failed, or the pull request cannot merge. Without required checks, all checks count. A required check that GitHub does not show yet still runs. Of two runs of one check from the same workflow and event, only the newer one counts.
- **Two looks.** Green and "cancelled" count only when two looks, at least 30 seconds apart, see the same on the same commit, because GitHub shows the old state for some seconds after a push. A failure or a conflict counts at once, and the command prints it if it is there already.
- **The end.** Each message ends the wait. A push before the message does not end it. The same command again starts anew and takes back a message that did not go out yet. After 2 hours, or when GitHub is signed out, the agent hears that there is no result. A wait of a finished Ticket or an archived Manager goes without a message.
- **Permissions.** The first look asks the permissions of the agent. The later looks are the home's own reads.
- **Limits.** If GitHub says that its limit is used up, the looks on that account stop until the time that it gives. A pull request without required checks and with more than 100 checks never shows green.

While the home waits, the agent shows as working, and its conversation says "Waiting for GitHub checks". No turn runs, so a message reaches the agent at once. The [activity](conversations.md) of the conversation holds this, and each start and end of a wait publishes it again.

The waits are in `check_waits`, so they go on after a restart. The home looks, so the machine of the agent does not matter.

## Code

- `server/github/access.ts`: one request, and what the program hears. `account_choice.ts`: which account. It gets the facts of the home from outside. `short_code.ts`: the sign-in.
- `server/github/logic/`: what a request does. `server/github/relay/`: both ends of the way to GitHub.
- `server/github/machine.ts`: Git and `gh` on each machine.
- `server/github/check_waits/`: who waits for checks, and what a result is. `pull_request_checks.ts`: the question to GitHub.
