# Cloud computers

A cloud computer is one [box](cloud-boxes.md) that runs the work of one Ticket or one Manager. It is a machine like any other, with a row in `cloud_computers` besides its row in `machines`. `server/cloud/` owns its life. A person never makes, wakes or removes one directly.

## The switch

Each Worker or Manager uses the [cloud sign-in for its account](agent-sign-ins.md#the-accounts-of-a-person). A move checks that sign-in before it reserves a computer. When a new Worker waits for setup, the request names its account.

Cloud computers are on in each home. Nothing runs and nothing costs money before a person connects Fly.io. The User or The Boss can turn them off. While they are off, the home makes no cloud computer, gives none new work and offers no agent for them, and the screens do not offer "Cloud". Boxes that exist finish their turn, sleep and keep their work. A person still sees them. A box whose Ticket is Done or deleted costs money, so the home still checks it and deletes it.

```sh
echo '{"on":false}' | staff api PUT /api/cloud-computers/switch --input-json -
```

## Naming it

People and agents name the destination `cloud`. While the switch is on, `staff machine list` shows it in one row, ready or not set up. The boxes are not in that list. A new Ticket with `cloud` waits for a missing setup and shows a card. A move with a missing setup is refused at once, because the work stays on its old machine until the end of the move. An agent that has no kind of [sign-in at the home](agent-sign-ins.md) cannot run in the cloud. Its new Ticket or its move is refused at once, with the agents that can.

## The setup

A person sets up Fly.io, GitHub and the agent one time. `server/cloud_setup/` asks for it. When an agent makes a Ticket for `cloud` and something is missing, the home puts one card in the chat of that agent, and the page of the Ticket shows the same card. One card is enough for all Tickets of the same agent, because one setup starts them all. When the Ticket that the card names leaves the cloud or is deleted, the card goes to the next Ticket of that chat that waits. The card ends by itself when nothing is missing, or when no such Ticket waits. The waiting Tickets then start, and nobody gets a message.

The home sends only facts. The words of the screens are in `web/src/lib/cloud/words.ts`, and the steps of the setup sheet are in `setupSteps.ts` beside it.

## Its life

- **Reserved.** A new Ticket, or a move, names the destination `cloud`. The same write makes the machine, so the work has its computer from the start. No box exists yet. The work can still move to another machine, and its Worker can restart, because nothing ran on that computer yet.
- **Made.** When work waits, and the setup of the person is complete (Fly.io, GitHub and the agent), the home makes the box, installs machine code and joins it. While Fly.io or GitHub is not connected, or nobody signed the agent in yet, the task waits for the setup. A sign-in that ended is a problem, and the page names it. `server/cloud/setup/` does this. Each try starts with an empty box and a new machine credential. After three failed tries the home stops and shows the reason. The home gets the machine code before it makes the box. A busy Fly.io, or a GitHub that does not answer or says to come later, is no failed try, so the home tries again by itself. After one hour it stops and shows the reason. A box that joined stays, also when the last command of its setup fails.
- **Awake.** The home holds one [link](executor.md) to the box. The box runs its own stay awake command while something works in it, also when the home is off.
- **Asleep.** When nothing waits in the home and the last lease says `can_sleep`, the home closes the link and marks the machine as asleep. A sleeping machine is not away, so nothing gives an alarm. While a timer that an agent set can still fire, the home keeps the computer awake, because the timer lives in the process of the agent. This costs money while the timer waits. An idle agent of a sleeping computer stays in its memory. The home neither stops nor compacts it, because each of these is a command and wakes the box.
- **Removed.** When the Ticket is Done or deleted, the home wakes the box, looks for work that only this box has, and deletes the box. The box stays if work comes to it during that look. If the box keeps such work, or does not start for the check, a person decides: on the page of a finished Ticket, or in the row "Deleted task" on the page "Cloud" in Machines. The home counts the [copies of the Connections logins](connections.md#while-the-home-is-away) as gone only when the seller confirmed the deletion. The row stays as a mark that the machine was a cloud computer.

`server/cloud/life/step.ts` decides the next step from facts that it reads again each time. So a restart of the home needs no repair. `executor/waiting_work.ts` answers the one question "what waits for this machine".

A caller that needs the machine now, for example a preview or a move, calls `awake` first.

## When something is wrong

A problem is on the Ticket or the Manager, in the field `cloud`. The kinds are in `server/shared/cloud.ts`.

- **Work that is not pushed** keeps the box, and so does a loose file beside the checkout. The button on the page asks the agent to push, to move needed files into `artifacts/` and to delete its own files that nobody needs. The home looks again after the agent worked. A person can also delete the box with its work, after they saw the list. The home checks again directly before that, and refuses if the list changed.
- **A lost box** is one that the seller says does not exist. The home makes no new one by itself. A person decides, and the work then starts again from what is pushed.
- **The pushed work of a Ticket.** The home asks GitHub for the branches of the Ticket when the Ticket gets a new computer. So a reopened Ticket starts from its last branch. `server/github/branches.ts` answers this for every part of the home.
- **The account is gone.** A person can disconnect an account that is signed out, also while it has boxes, because they can lose it for ever. Its boxes stay at the seller, so Machines goes on naming the logins that a removed one had. A Ticket that had one shows a lost box, and a finished Ticket lets go of it. An active account cannot be disconnected before its boxes are deleted.
- **A turn failed without a sign-in of the home.** The Ticket or the Manager shows that the agent needs a new sign-in. The box can sleep. After the new sign-in, the agent gets one message that tells it to go on, one time for each failed turn. If someone wrote to the agent after the failure, the home sends nothing. An agent that reviews a Ticket gets no such message, because the User or the Manager takes over its review.
- **The link is open and the machine code does not answer.** After five minutes this is a failed try. After three failed tries the home stops, closes the link and shows the reason, also after Done. The box stays, because it can hold work. A person can try again, or delete it with its work. A deletion starts the box one more time, to see that work. Machine code that the home refuses as too old gets 15 minutes for its update, and is then the same failed try.
- **The link breaks while the box is not marked as asleep.** The home opens it again, because the box can hold a result.
- **A step fails again and again.** If no problem is shown, the stall checker gives the alarm `cloud_computer_failing` after three minutes.

## Limits

- Work that was not pushed is lost with a lost box. There is no copy after each turn.
- The home does not compare its list with the list of the seller. After a restore of an older database, a box can stay at the seller that the home does not know. It sleeps and costs its disk, and a person sees it only at the seller.
- An update of Regular Staff reaches a sleeping box when it wakes. The updates page shows a cloud computer only when its update failed.
- A preview ends when its cloud computer sleeps.
- A schedule cannot name `cloud`.
- Only a home that is allowed to start agents runs this. A trial home does not.
