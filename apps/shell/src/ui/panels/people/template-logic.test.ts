import { describe, expect, it } from "vitest";
import type { SpaceTemplateActivationPreview } from "@/lib/api";
import { folderGrants, missing, setValue, startValues, type FieldGroups } from "./template-logic";

const groups = [{ project_id: "p", project_name: "Office", fields: [
  { id: "area", type: "text", label: "Area", required: true }, { id: "crew", type: "number", label: "Crew", required: false, defaultValue: 4 },
] }] as unknown as FieldGroups;

describe("template answers", () => {
  it("starts from the saved answer when it still fits, else from the template", () => {
    expect(startValues(groups, { p: { area: "Auckland", crew: "many" } })).toEqual({ p: { area: "Auckland", crew: 4 } });
    expect(startValues(groups)).toEqual({ p: { crew: 4 } });
  });
  it("clears an empty answer and names what is missing", () => {
    const filled = setValue({}, groups[0]!, "area", "North");
    expect(missing(groups, filled)).toEqual([]);
    expect(missing(groups, setValue(filled, groups[0]!, "area", "")).map((field) => field.id)).toEqual(["area"]);
  });
  it("leaves folder access alone unless someone changed it", () => {
    const dependencies = [{ extension_id: "x", status: "installed", summary: { shared_filesystem: [{ path: "/a", access: "READ_WRITE" }, { path: "/b", access: "READ" }], approved_shared_filesystem: [{ path: "/a", access: "READ" }] } }] as unknown as SpaceTemplateActivationPreview["dependencies"];
    expect(folderGrants(dependencies, { x: { "/a": "KEEP" } })).toEqual({});
    expect(folderGrants(dependencies, { x: { "/b": "READ" } })).toEqual({ x: [{ path: "/a", access: "READ" }, { path: "/b", access: "READ" }] });
    expect(folderGrants(dependencies, { x: { "/a": "NONE" } })).toEqual({ x: [] });
  });
});
