---
description: Your work is safe. Find what you see on the screen, and go on.
---
Your work is safe. The request, the results and your decisions stay saved on the computer that runs your agents.

Find what you see below. If an agent finished and the result is wrong, send it back in [[Review]].

## A Worker says Stuck

Something stopped this [[Workers|Worker]]. Open it and click the red line. It usually says why.

Fix that cause first. Then press **Restart and retry**.

| If it says | First do this |
| --- | --- |
| The provider would not accept the sign-in | Open Settings, Backends, and sign in again. |
| The model's rate limit was reached | Wait until the limit resets. [[Costs and limits]] shows how to see what is left. |
| GitHub is not connected | Press **Connect GitHub**, next to the message. |
| GitHub does not let your account open the code | Get access to it on GitHub. |
| Git is missing | Install Git on that computer. |
| The connection to the model dropped | Nothing. Restart it. |

If a command failed, the button says **Rerun**.

The new Worker starts with a fresh chat. It has the Ticket, but it does not remember what was said before. Write again anything that you said only in the chat. You can still read it under **Earlier conversations**.

If the message says that your words may not have reached the Worker, know that a restart sends them again. The Worker may get them twice.

A [[Managers|Manager]] hears when its Worker stops with an error, and can restart it for you.

## The turn stopped

In a chat, for example with [[The Boss]], a red message says why the agent stopped and what to do next. Do that, and then send a message.

If you reached a usage limit, you can wait, or choose another model in the box where you write.

## Nothing moves

Nothing is red, and nothing happens. Often the work is waiting. Point at the Worker in the sidebar, and a small card says where it stands. A Worker that is blocked or saved for later is not in the sidebar. You find it on the page of its [[Managers|Manager]].

| It says | What it means | What to do |
| --- | --- | --- |
| Needs your review | It waits for you. | Open [[Review]]. |
| Needs Manager review | It waits for a Manager. | Wait, or ask the Manager. |
| Blocked | It waits for another [[Tickets\|Ticket]]. | Look at that one. |
| For later | Somebody paused it. | Open its menu and choose **Resume**. |
| Waiting for a computer, by its name | That computer is away. | Wake it, and check that it is online. |
| Waiting for skills | That computer fetches [[Your skills\|your skills]]. | Nothing. The Worker starts by itself. |
| Idle | The Worker is at rest. | Write to it and ask what it needs. |

## Can't reach Regular Staff

Your phone or other device cannot reach the computer that runs your agents. Check two things:

1. That Mac or server is on and awake. See [[Does my computer have to stay on?]]
2. Tailscale, the private network between your devices, is on at both ends. See [[Your other devices]].

If it says **This device is offline**, check the internet connection of the device in your hand.

If only your device lost the connection, your agents go on working.

## Still stuck

Tell [[The Boss]] what you see. It can look at the work and restart a Worker that stopped.

If The Boss cannot answer either, [write to us on GitHub](https://github.com/regularstaff/regular-staff/issues). Say what you did, what you saw and what you expected. That page is public, so leave out names, code and keys, also in pictures.
