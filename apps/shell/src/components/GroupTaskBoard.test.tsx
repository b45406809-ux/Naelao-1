import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupTaskBoard } from "./GroupTaskBoard";

const session = { sessionToken: "token", endUserId: "owner" };
const base = { spaceId: "space", threadId: "group", botId: "guest", hostBotId: "host", session };

describe("GroupTaskBoard", () => {
  it("offers task creation only to the host bot owner", () => {
    const host = renderToStaticMarkup(<GroupTaskBoard {...base} botId="host" />);
    const guest = renderToStaticMarkup(<GroupTaskBoard {...base} />);
    expect(host).toContain("New task");
    expect(host).toContain("Add task");
    expect(host).toContain('class="btn btn-primary btn-sm"');
    expect(guest).not.toContain("New task");
    expect(guest).not.toContain("Add task");
    expect(guest).toContain('class="btn btn-secondary btn-sm"');
  });

  it("labels read-only guest access and omits guest mutation controls", () => {
    const html = renderToStaticMarkup(<GroupTaskBoard {...base} acceptedPreset="read_only" />);
    expect(html).toContain("accepted group access is read-only");
    expect(html).not.toContain("Claim task");
    expect(html).not.toContain("Submit");
  });
});
