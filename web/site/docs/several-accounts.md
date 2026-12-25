---
description: Keep two or more Claude or Codex accounts side by side, and choose which one does the work.
---
You can use two or more accounts of Claude or Codex side by side. You choose which one does the work, and Regular Staff never switches for you.

## Why it exists

You have two Claude accounts, or two Codex accounts. With one sign-in, you must sign out of one to use the other. When one is at its limit, the other has room, but your agents cannot use it.

Once you add the second account, both stay signed in.

## Add an account

Your accounts are in Backends, the list of the AI programs that run your agents. Open **Settings, Backends**. On the [[iPhone]], open **More, Backends**.

1. In the menu on the row of Claude or Codex, choose **Add account**.
2. The app shows this warning. Read it, and accept it:

   > You use several accounts at your own discretion. Check the provider's terms first.

   You find the terms on the pages of [Anthropic, for Claude](https://www.anthropic.com/legal), and of [OpenAI, for Codex](https://openai.com/policies/).
3. Give the account a name of at most 24 characters, such as Work. The first time, you also name the account that you already have, such as Personal.
4. Sign in on the page of Claude or Codex, as you did the first time.

The new account starts without the settings, plugins and connections of your first one.

If you have [[More machines|more than one machine]], sign in to each account on each machine where you want to use it. On a machine where an account is not signed in, you cannot choose it, and the app says why.

The same menu has **Sign in with another account**. That one replaces the login that you have, and old conversations of that login can stop working. To keep both, use **Add account**.

## See how much is left

Each account has its own row, such as **Claude Work**, with how much is left, for example "12% left". If an account has several limits, the number is the lowest one. So before you give out a large piece of work, you can see which account has room for it. [[Costs and limits]] says what a limit is.

## Choose the account

One account is the default. It does the work if you do not choose another one.

To choose, open the model menu of a [[Workers|Worker]], a [[Managers|Manager]] or an agent that [[Reviewers|reviews]] work. With two accounts of a program, the menu shows their names in place of Claude or Codex. If you change to another account of the same program, the model and the reasoning stay as they are.

A conversation that you already have with a Manager or [[The Boss]] stays on its account. Your new choice counts from the next conversation, and a line above the message box says so. Press **Undo** to keep things as they were, or **New conversation** to use the new account now.

## When an account is at its limit

The work stops, and the app says which account it is and, when it knows, when the limit resets:

> Claude account "Work" is at its usage limit. It resets on 26 December at 14:00 UTC.

On a Worker, choose another account next to **Restart and retry**, then press it. You can also wait for the reset, and press it with the same account.

Nothing moves to another account until you choose it. So you always know which account did the work, and you decide what each one is used for.

## Details

- **Rename and default.** The menu of an account has **Rename** and **Make default**.
- **Remove.** You can remove an account that you added, and the agents that run on it stop at once.
- **The first sign-in.** [[AI accounts]] shows how to connect your first account.
