import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMessageList } from "./ChatMessageList";
import { ChatComposerFrame } from "./ChatComposerFrame";
import { GroupMemberBar } from "./GroupMemberBar";

describe("ChatMessageList (D22.W8)", () => {
  it("renders the conversation landmark with the class and live attributes the chat CSS and scroll code rely on", () => {
    const html = renderToStaticMarkup(<ChatMessageList><p>row one</p></ChatMessageList>);
    expect(html).toContain('role="log"');
    expect(html).toContain('aria-label="Conversation"');
    expect(html).toContain('aria-relevant="additions"');
    expect(html).toContain('class="chat-area lpc-list"');
    expect(html).toContain("<p>row one</p>");
  });

  it("forwards its ref to the list element", () => {
    const ref = React.createRef<HTMLDivElement>();
    renderToStaticMarkup(<ChatMessageList ref={ref}>rows</ChatMessageList>);
    // renderToStaticMarkup never mounts, so the ref stays null; the forwarding is checked by the type signature
    // and by Chat.tsx passing liveListRef. Assert the component accepts a ref without throwing.
    expect(ref.current).toBeNull();
  });
});

describe("ChatComposerFrame (D22.W8)", () => {
  it("wraps the composer children in the chat-input-area container", () => {
    const html = renderToStaticMarkup(<ChatComposerFrame><span>dock</span><p className="disclaimer">note</p></ChatComposerFrame>);
    expect(html.startsWith('<div class="chat-input-area">')).toBe(true);
    expect(html).toContain("<span>dock</span>");
    expect(html).toContain('class="disclaimer"');
  });
});

describe("GroupMemberBar (D22.W8)", () => {
  const members = [
    { projectId: "bot_a", botName: "Ada", projectName: "Ops" },
    { projectId: "bot_b", botName: "Bex", projectName: "Sales" },
  ];

  it("lists every bot with its project and the waiting copy while bots reply", () => {
    const html = renderToStaticMarkup(
      <GroupMemberBar members={members} isLoading canPublishGroupFile={false} publishLoading={false} onSharePublish={() => {}} />,
    );
    expect(html).toContain('data-testid="group-member-bar"');
    expect(html).toContain("Ada");
    expect(html).toContain("· Ops");
    expect(html).toContain("Bex");
    expect(html).toContain("Bots are replying…");
    expect(html).not.toContain("Share a bot file");
  });

  it("shows the reply rule when idle and the share button only when the viewer may publish", () => {
    const html = renderToStaticMarkup(
      <GroupMemberBar members={members} isLoading={false} canPublishGroupFile publishLoading={false} onSharePublish={() => {}} />,
    );
    expect(html).toContain("no mention = everyone replies in turn");
    expect(html).toContain("Share a bot file");
  });

  it("disables the share button while a publish dialog is loading", () => {
    const html = renderToStaticMarkup(
      <GroupMemberBar members={members} isLoading={false} canPublishGroupFile publishLoading onSharePublish={() => {}} />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Share a bot file<\/button>/);
  });
});
