# Take in a new GBrain

Our copy of GBrain is the public repository `khushal-jagota/gbrain`. Put nothing of Regular Staff or of a person in it.

- The branch `gbrain` is a stable release of GBrain. It never holds a change of ours.
- The branch `main` is `gbrain` with our changes. `git diff origin/gbrain origin/main` shows them. There are none now.
- A release `build-<GBrain version>-<count>` holds the exact files that we ship.

## 1. Get the code

```sh
git clone https://github.com/khushal-jagota/gbrain && cd gbrain
git remote add upstream https://github.com/garrytan/gbrain
git remote set-url --push upstream no-push-to-gbrain
git fetch upstream --tags
```

## 2. Take in a stable release

`git tag -l 'stable-v*' --sort=-v:refname | head -1` names the newest one.

```sh
git checkout gbrain && git merge --ff-only stable-v<version>
git checkout main && git merge gbrain
```

If `--ff-only` refuses, use `git reset --hard stable-v<version>` on the branch `gbrain` only, and push that branch with `--force-with-lease`. If the merge into `main` conflicts, the conflict is in one of our changes. Keep what the change does.

To take in one change that is not in a stable release yet, use `git cherry-pick -x <commit>` on `main`. Ask the owner first. If it conflicts outside generated files, it needs other new changes, so wait for the next stable release.

## 3. Get the programs

If `main` has no change of ours, use GBrain's own files: `gbrain-linux-x64.tar.xz` and `gbrain-darwin-arm64.tar.xz` of its release `v<version>`. If it has one, build them on Linux with the bun version that `package.json` names:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:flag-registry
(cd admin && bun install --frozen-lockfile --ignore-scripts)
bun run build:admin && bun run build:all
tar --transform 's,.*,gbrain,' -cJf gbrain-linux-x64.tar.xz bin/gbrain-linux-x64
tar --transform 's,.*,gbrain,' -cJf gbrain-darwin-arm64.tar.xz bin/gbrain-darwin-arm64
```

If `build:flag-registry` changes a file, commit it. For a new Postgres, get both files of [theseus-rs/postgresql-binaries](https://github.com/theseus-rs/postgresql-binaries/releases) and pack each one with `server/memory/repack_postgres.sh`. Read its list of removed libraries against the new file. Stay on Postgres 17. A new main version needs a change in our code, because it cannot read the old database folder.

## Sign GBrain Helper

A Mac reads messages and contacts with GBrain Helper. macOS ties the access of the person to its signature, so we sign it once for each GBrain version. **Ask the owner first.** The file is public and carries their signature. The certificate stays in this repository and never goes to `khushal-jagota/gbrain`.

1. Write the new GBrain commit in `server/memory/release.json` on a branch, and push it.
2. Run `gh workflow run desktop.yml --ref <branch> -f gbrain_helper=true`. It builds the helper of that commit without a change, signs it and lets Apple check it.
3. Download `gbrain-helper` from the run. Put `gbrain-helper-darwin-arm64.zip` with the files of step 4.
4. Write its address and sum as `gbrain.files.helper` in `release.json`.

`server/memory/mac/build_helper.sh` builds the same app on a Mac. `-` as the identity gives a test signature, for a try on your own machine only.

## 4. Publish the files

Put the files and `SHA256SUMS` in a new release of our repository. Copy the text of the last one and correct it.

**Never delete or replace a published file, also not a wrong one.** Homes with an older version, a way back and a restore download it, and each of them knows only its own address and checksum. A correction is a new release with the next count.

```sh
git push origin gbrain main
gh release create build-<version>-<count> --repo khushal-jagota/gbrain --target main --notes-file notes.md *.tar.* *.zip SHA256SUMS
```

## 5. Change Regular Staff

1. Write the new address, versions, commit and sums in `server/memory/release.json`. The sum under `skills` is of the unpacked folder `skills` in GBrain's own source at that commit, and not of the archive. Unpack `https://codeload.github.com/garrytan/gbrain/tar.gz/<commit>`, and then run the command below from the checkout root. If GBrain changed a skill that we use, tell the owner what changed.

   ```sh
   node -e "import('./server/memory/release_files.ts').then(m => console.log(m.folder_sha256(process.argv[1])))" <unpacked source>/skills
   ```

   Copy `docs/GBRAIN_RECOMMENDED_SCHEMA.md` and `LICENSE` from that same commit to `server/memory/agents/docs/`. Run `python3 scripts/gbrain-guides.py PATH_TO_SOURCE_TARBALL` with the GitHub archive for that commit. It builds the index and bundle from the installed skills, resolver and conventions plus the extra reading in `scripts/gbrain-reading.txt`. Commit both generated files. The package check opens every Markdown document named outside migration notes. Compare the passages in `server/memory/brain/reading.ts` with `src/mcp/instructions.ts` and `skills/conventions/brain-first.md`.

2. Make the files that homes download. Push the branch and run `gh workflow run memory-programs.yml --ref <branch>`. It makes one file on Linux and one on a Mac, with the code of `server/memory/release_programs.ts`. It has no key and publishes nothing. Download both artifacts. **Ask the owner first**, then put the two `.tar.zst` files and their `SHA256SUMS` in the next release of `khushal-jagota/gbrain`, as in section 4. Write the address, names, sums and sizes under `programs` in `release.json`. The run prints them. A release build is red until the files are public and right.
3. Read GBrain's list of changes for a new setting, a new step of the night or a changed command. Ask the owner about each one that changes what GBrain does here.
   `server/memory/commands.ts` holds the commands of GBrain that somebody looked at. The agents that file and join pages have the shorter list, `MEMORY_AGENT_COMMANDS`. Compare the code and the input of each one of it in the old and the new GBrain, and ask the owner about a new input. Add a command to it only when a skill of that work needs it, and ask the owner first.
4. The proof of step 5 fails if GBrain has a command that is on no list, or if a listed one is gone. Then read the code of each new command in GBrain. Can it open an address, use a file outside the memory, or start a program? If the answer to each question is no, add it to `AGENT_COMMANDS`. If one is yes, add it to `REFUSED_COMMANDS` and tell the owner of the permissions of agents. Remove a command that is gone.
5. Build the package and run `server/memory/testing/package_proof.ts` with it and with the packed file of that system, on Linux and on a Mac. It uses invented text and its own folder. With a signed-in Claude as the last argument, it also fails if a note gives a fact or if the night writes a theme page. Do this at least once, because an update of GBrain can change the field and the setting that stop both. The hosted run `typescript-lifecycle-native.yml` with `prove_first_install` builds both packages.
6. Try the update of an older memory: the database must be copied first and the notes must still be there.
