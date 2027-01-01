import { describe, it, expect, vi } from "vitest";
import { verifyVoiceSession } from "./session-scope.js";
const scope = {
  tenantId: "tenant",
  spaceId: "space",
  userId: "user",
  role: "product_end_user",
  projectId: "project",
};
const open = () => Response.json({ closed: false });
function worker(...responses: Response[]) {
  return { fetch: vi.fn(async () => responses.shift()!) } as unknown as Fetcher;
}
describe("voice conversation scope", () => {
  it("resolves project ownership through the actual conversation thread", async () => {
    const w = worker(
      Response.json({ id: "session", thread_id: "thread" }),
      Response.json({ project_id: "project", session_id: "session" }),
      open()
    );
    await expect(
      verifyVoiceSession(w, "secret", scope, "session")
    ).resolves.toBeUndefined();
  });
  it("rejects other projects, inaccessible conversations and mismatched thread links", async () => {
    await expect(
      verifyVoiceSession(
        worker(Response.json({ id: "session", project_id: "other" })),
        "secret",
        scope,
        "session"
      )
    ).rejects.toThrow("voice_session_project_mismatch");
    await expect(
      verifyVoiceSession(
        worker(new Response(null, { status: 404 })),
        "secret",
        scope,
        "session"
      )
    ).rejects.toThrow("voice_session_unavailable");
    await expect(
      verifyVoiceSession(
        worker(
          Response.json({ id: "session", thread_id: "thread" }),
          Response.json({ project_id: "project", session_id: "other" })
        ),
        "secret",
        scope,
        "session"
      )
    ).rejects.toThrow("voice_session_mismatch");
  });
  it("does not let a Space assistant silently inherit a Project's tool scope", async () => {
    const { projectId, ...space } = scope;
    await expect(
      verifyVoiceSession(
        worker(Response.json({ id: "session", project_id: projectId })),
        "secret",
        space,
        "session"
      )
    ).rejects.toThrow("voice_session_project_mismatch");
  });
  it("finds a Project chat whose session row names no thread or project", async () => {
    const w = worker(Response.json({ id: "session", status: "active" }), Response.json({ project_id: "project", thread_id: "thread" }), open());
    await expect(verifyVoiceSession(w, "secret", scope, "session")).resolves.toBeUndefined();
    await expect(verifyVoiceSession(
      worker(Response.json({ id: "session" }), Response.json({ project_id: "other" })), "secret", scope, "session"
    )).rejects.toThrow("voice_session_project_mismatch");
  });
  it("keeps a bot closed to this person closed on a call, and fails closed when it cannot tell", async () => {
    const session = () => Response.json({ id: "session", project_id: "project" });
    for (const answer of [Response.json({ closed: true }), new Response(null, { status: 503 }), Response.json({})]) {
      const w = worker(session(), answer);
      await expect(verifyVoiceSession(w, "secret", scope, "session")).rejects.toThrow("voice_bot_closed");
    }
    const w = worker(session(), open());
    await verifyVoiceSession(w, "secret", scope, "session");
    const asked = vi.mocked(w.fetch).mock.calls[1] as unknown as [Request];
    expect(asked[0].url).toBe("http://spaces/internal/spaces/space/projects/project/closed?user_id=user");
  });
});
