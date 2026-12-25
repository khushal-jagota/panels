import { expect, it } from "vitest";
import { findRepositories, programsQuery } from "../src/lib/github/github";

it("finds code by the words of its name, and never follows changes for a machine read", () => {
  // A read of a machine is a change on the server, so following changes would never end.
  expect(programsQuery("mac").meta).toEqual({ followsChangeStream: false });
  const code = ["acorn-books/shop", "mira/recipes"].map(full_name => ({ full_name, default_branch: "main", account_id: "one", project_id: null }));
  expect(findRepositories(code, " Books sh").map(item => item.full_name)).toEqual(["acorn-books/shop"]);
});
