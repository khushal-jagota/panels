import { describe, expect, it } from "vitest";
import { holderLabelFor, holderOptionsFor } from "../src/lib/ceilingHolder";
const parent = { id:"si_parent", title:"Actual outcome title" };
describe("holder role wording and identity", () => {
  it("offers the User and the assigned Manager, or The Boss without one, and still names a holder from before", () => {
    expect(holderOptionsFor(parent)).toEqual([
      { value:"owner", label:"User" },
      { value:"si_parent", label:"Manager", detail:"Actual outcome title" }
    ]);
    expect(holderLabelFor(parent, {kind:"manager", id:"si_parent"})).toBe("Manager");
    expect(holderOptionsFor(null)).toEqual([
      { value:"owner", label:"User" },
      { value:"chief", label:"The Boss" }
    ]);
    expect(holderOptionsFor(parent, {kind:"chief", id:"chief"}).map((option) => option.value)).toContain("chief");
    expect(holderLabelFor(parent, {kind:"manager", id:"si_other"})).toBe("Manager · si_other");
    expect(holderOptionsFor(parent, {kind:"manager", id:"si_other"}).at(-1)).toEqual({value:"si_other", label:"Manager", detail:"si_other"});
    expect(holderOptionsFor(parent, {kind:"ticket", id:"t_other"}).map((option) => option.value)).not.toContain("t_other");
  });
});
