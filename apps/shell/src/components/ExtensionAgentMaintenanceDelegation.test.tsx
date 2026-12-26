import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExtensionAgentMaintenanceDelegation } from "./ExtensionAgentMaintenanceDelegation";

describe("delegating settings proposals", () => {
  it("says what the agent cannot do before anything has loaded", () => {
    const html = renderToStaticMarkup(<ExtensionAgentMaintenanceDelegation spaceId="s" projectId="p" installationId="i" session={{} as never} />);
    expect(html).toContain("It cannot publish settings");
    expect(html).toContain("Loading eligible agents");
  });
});
