---
description: Turn one big idea into finished parts, without splitting it yourself.
---
You want something big, such as "let a whole team share one account in our app". An AI that builds it in one go has to guess your answers on the way. Can the team see what each person made before they joined? Who pays? You find a wrong guess late, when everything is already built on it.

You do not have to split the work yourself. You decide what every part depends on, agree to the parts, and judge the whole before it goes into your main code.

If your idea is two or three changes that do not depend on each other, ask for each one. [[Run many Workers at once]] helps with that.

This guide uses the Coding package. [[Ship a change to your code]] shows how to add it.

## 1. Ask for a plan first

Write to your Coding [[Managers|Manager]]. Say what must be true at the end, why you want it, and what must not change. Ask to see a plan before anything is built. [[Write a good Brief]] helps you to say it well.

> A whole team must be able to share one account in our app. Today each person pays alone and cannot see what the others made. People who work alone must notice no change. Plan it first. Show me the list of parts before any of them starts.

## 2. Ask to hold the parts back

Without a word from you, each finished part goes into your main code on its own. Half of a team account can then be in your code while the other half does not exist. Say this too:

> Put the parts together on a branch of their own. Do not merge them into the main code until I say yes to the whole.

## 3. Answer the questions that the parts share

The Manager starts a Planner. This is a [[Workers|Worker]] that splits large work. Before it makes any parts, it finds the questions that change several of them:

- Can one person be in two teams?
- Who can remove a member, and what happens to the things that this person made?
- Does the team pay one price, or one for each person?

It talks these through with you, a few at a time, and brings each one with the answer that it recommends. Say yes, correct it, or ask why. The sidebar shows the Worker as **Paired** while it works with you like this.

## 4. Read the list of parts

The Planner then proposes its Workers. For each part it says what is true when the part is finished, what it leaves to others and which parts it waits for. In the example, one part lets a person invite a member, and another moves payment to the team. Both can wait for a first part that creates teams.

Check two things:

- **Can you check each part by itself?** "Invite a member by email" is something you can try. "Prepare the database" alone gives you little to judge.
- **Is something missing, or something there that you did not ask for?**

A change to the list costs a sentence now. Send it back with a note, or approve it. The Planner then creates the Workers.

## 5. Let the parts run

Parts that do not wait for each other run at the same time. Each one plans, builds and checks its own change. The results that you asked to see come to [[Review]], and the Manager can check the others. [[Choose what to review]] helps you to decide.

## 6. Check the whole

Parts that work alone can still fail together. An invited person joins the team, for example, and is still asked to pay. So ask the Manager:

> When the parts are done, check the whole thing before it goes into the main code.

The Manager starts an Initiative reviewer. This Worker uses the combined result, tests the places where the parts meet, and gives you a page that says if it is ready and why. Try the main path yourself too: invite a second person and do what they would do.

Then it talks with you. Say what you saw, and choose: go, go with later improvements, or not yet. If you say not yet, your main code stays as it was, and the problems become new Workers. If you say go and nothing blocks it, the reviewed version goes into your code.

That is not a release to the people who use your app. [[Does it release things without asking me?]] says more.
