---
description: What an agent can reach on your computer, and how to give it less.
---
An agent can reach what your account can reach on the computer where it runs: your files, your sign-ins and your tools. That is how it does real work for you. Claude Code and Codex rarely ask you before they act.

For example, you connect GitHub and choose one [[Projects and code|project]]. The choice does not limit the agents. They use your GitHub sign-in, so they can still change your other code there, also the files that tell GitHub what to run by itself.

To give agents less, limit what they can reach on the computer where they run.

## Nothing in Regular Staff is a fence

These help you steer the work, but they do not limit what an agent can open or run:

- A [[Stages|stage]] decides when work goes on.
- A [[Workers|Worker]]'s own copy of your code keeps Workers out of each other's way.

The approval rules of Regular Staff set the order of work, and they are not a lock against an agent that wants to get round them.

## How to give an agent less

Give your agents a computer of their own, and put on it only what the work needs.

1. **Use a separate computer.** [[Install it|Install Regular Staff]] on a spare Mac or a Linux server that does not hold your own files. You can still [[Your other devices|use it from your own computer and phone]].
2. **Sign in to only what the work needs.** That is your [[AI accounts|AI account]], and the services that the job uses.
3. **Give GitHub its own account.** Make a second GitHub account, invite it only to the code that the agents work on, and connect that one. Do not sign in there with your own GitHub account.
4. **Give keys that can do little.** If a job only reads from a service, give a key that can only read. Such a key cannot delete anything.
5. **Keep release keys away.** Do not put the keys that publish your product on that computer, or where its GitHub account can use them. [[Does it release things without asking me?|Read more about releases]].

## When an agent asks you

Some other agents ask before they act, and the request waits for you in [[Review]]. **Dangerous mode**, in Settings, says yes to these requests for you. It is off at the start, and leaving it off does not make Claude Code or Codex ask.

## Keys for other services

When an agent needs a key for another service, a card appears in its chat. The key that you type into the card does not become part of the chat. Regular Staff saves it by its name in **Settings**, **Connections**, under **Keys**, where you can replace or remove it. A script that uses the key can still read it.

For a service such as your mail, connect the account instead. [[Connections]] shows how you then decide what must ask you, and it has a Dangerous mode of its own.

For where your work goes and who can see it, read [[Privacy and security]].
