import { expect, it } from "vitest";
import { programsQuery } from "../src/lib/github/github";

it("never follows the changes of the server, because a read of a machine is itself a change", () => {
  expect(programsQuery("mac").meta).toEqual({ followsChangeStream: false });
});
