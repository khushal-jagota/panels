# SwiftUI study target

This extracts the Settings list, a loaded Review message and the Task types list from the iPhone app. It uses local fixtures. Nothing connects to a server. It does not build the complete iPhone app.

Run both scripts at the checkout root. Give the first command an empty output directory outside the sources.

```sh
python3 study/prepare.py "$output"
python3 study/count.py "$output" > "$report"
```

The output is one SwiftUI app target. Give the directory to the preview tool. The second command writes a CSV file. Its source positions apply only to this revision of the views. Check the spans again if the views change.

Each record corresponds to one generated line. Unchanged means that the entire line matches its original location, including indentation. Changed means that the line replaces a specific line of the view. Stand-ins include the menu, routes, fixture data, replacement controls and extra bindings. The count excludes imports, comments, blank lines and lines with only braces. It measures compiled source and does not measure branch coverage.

“Both lists” covers the shared row, link and text helpers. “Shared” covers the shell, theme and routing. Count each group once for a total. To report Settings or Task types on its own, add “Both lists” to that screen and show “Shared” separately.

The addresses, tasks, models and messages are invented. The Apple app keeps its original source files.
