---
description: Keep two or more accounts of the same AI side by side, such as Claude or Codex, and choose which one does the work.
---
Use two or more accounts of the same AI side by side. You choose which one does the work.

This works with **Claude**, **Codex**, **Factory Droid** and **Oh My Pi**.

## Why it exists

Say you have a Claude account for work and one of your own. Add the second one, and both stay signed in. When one is at its limit, your agents can go on with the other, and you never sign out to change.

## Add an account

Your accounts are in Backends, the list of the AI programs that run your agents. Open **Settings, Backends**. On the [[iPhone]], open **More, Backends**.

1. In the menu on the row of the program, such as Claude, choose **Add account**.
2. The app shows a note on the terms. Accept it:

   > You use several accounts at your own discretion. Check the provider's terms first.

   You find the terms on the website of your provider, such as [Anthropic, for Claude](https://www.anthropic.com/legal), and [OpenAI, for Codex](https://openai.com/policies/).
3. Give the account a name of at most 24 characters, such as Work. The first time, you also name the account that you already have, such as Personal.
4. Sign in as you did the first time.

The new account starts without the settings, plugins and connections of your first one.

If you have [[More machines|more than one machine]], sign in to each account on each machine where you want to use it. 

The same menu has **Sign in with another account**. That one replaces the login that you have, and old conversations of that login can stop working. To keep both, use **Add account**.

## See how much is left

Each account has its own row, such as **Claude Work**, with how much is left, for example "12% left". If an account has several limits, the number is the lowest one. So before you give out a large piece of work, you can see which account has room for it. [[Costs and limits]] says what a limit is.

## Choose the account

One account is the default. It does the work if you do not choose another one.

To choose, open the model menu of a [[Workers|Worker]], a [[Managers|Manager]] or an agent that [[Reviewers|reviews]] work. With two accounts of a program, the menu shows their names in place of the name of the program. If you change to another account of the same program, the model and the reasoning stay as they are.

A conversation that you already have with a Manager or [[The Boss]] stays on its account. Your new choice counts from the next conversation, and a line above the message box says so. Press **Undo** to keep things as they were, or **New conversation** to use the new account now.

## When an account is at its limit

The work waits, and the app says which account it is and, when it knows, when the limit resets:

> Claude account "Work" is at its usage limit. It resets on 26 December at 14:00 UTC.

On a Worker, choose another account next to **Restart and retry**, then press it. You can also wait for the reset, and press it with the same account.

Nothing moves to another account until you choose it. So you always know which account did the work, and you decide what each one is used for.

## Details

- **Rename and default.** The menu of an account has **Rename** and **Make default**.
- **Remove.** You can remove an account that you added, on all your machines at once. The agents that run on it stop. Work that is not saved stays, and the app says where it is.
- **Sign out of Factory Droid or Oh My Pi.** The login is then gone from the machine. If the provider still lists it, remove it in your account there.
- **Keys for Oh My Pi.** A key in `~/.env` does not reach the commands of an account that you added.
- **The first sign-in.** [[AI accounts]] shows how to connect your first account.
