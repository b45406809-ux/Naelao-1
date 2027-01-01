// A live voice call in a real browser: a sound file is the microphone and the server end is faked here,
// so no model is called. What the model does is covered in workers/agents/src/voice/realtime.
import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createConversationFixture } from "../support/conversation-fixture";

const RATE = 24_000;
/** A steady tone as 16-bit mono samples. */
const tone = (seconds: number) => Buffer.from(Int16Array.from({ length: seconds * RATE }, (_, index) => Math.sin(index / 9) * 12_000).buffer);

const microphone = path.join(tmpdir(), "naelao-voice-microphone.wav");
const header = Buffer.alloc(44);
const samples = tone(2);
header.write("RIFF", 0); header.writeUInt32LE(36 + samples.length, 4); header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write("data", 36); header.writeUInt32LE(samples.length, 40);
writeFileSync(microphone, Buffer.concat([header, samples]));

// Decided before a browser starts: WebKit does not launch at all with Chromium's switches below.
test.skip(({ browserName }) => browserName !== "chromium", "only Chromium takes a sound file as its microphone");

test.use({
  launchOptions: {
    ...(process.env.NAELAO_BROWSER_EXECUTABLE ? { executablePath: process.env.NAELAO_BROWSER_EXECUTABLE } : {}),
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}`],
  },
});

test("P31.9: a voice call sends the microphone, plays the reply, stops it when talked over and hangs up", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Voice call", true);
  await page.context().grantPermissions(["microphone"]);
  await page.route("**/voice-ticket", (route) => route.fulfill({
    json: { agent: "OWNER_VOICE_AGENT", name: "voice-test", ticket: "test", mode: "realtime", expires_at: 4_102_444_800, session_id: "test" },
  }));
  const received: Array<{ type: string; data?: string; item_id?: string; ms?: number }> = [];
  let say: (event: Record<string, unknown>) => void = () => {};
  await page.routeWebSocket(/\/voice-realtime\//, (socket) => {
    say = (event) => socket.send(JSON.stringify(event));
    socket.onMessage((message) => { received.push(JSON.parse(String(message))); });
    say({ type: "ready" });
  });
  const of = (type: string) => received.filter((message) => message.type === type);

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`);
  await page.getByRole("button", { name: /^Call / }).click();
  await expect(page.getByText("Listening", { exact: false })).toBeVisible();
  // Real sound, not silence, reaches the server.
  await expect.poll(() => of("audio").some((message) => Buffer.from(message.data!, "base64").some((byte) => byte !== 0))).toBe(true);

  // A reply that plays to the end is reported as heard in full.
  say({ type: "line", role: "assistant", text: "It is at three." });
  say({ type: "audio", item_id: "a1", data: tone(1).toString("base64") });
  say({ type: "spoken", item_id: "a1" });
  await expect(page.getByText("It is at three.")).toBeVisible();
  await expect.poll(() => of("played").find((message) => message.item_id === "a1")?.ms).toBe(1000);

  // Talking over a longer one stops it and reports only what was heard.
  say({ type: "audio", item_id: "a2", data: tone(20).toString("base64") });
  await page.waitForTimeout(500);
  say({ type: "clear" });
  await expect.poll(() => of("played").find((message) => message.item_id === "a2")?.ms ?? -1).toBeGreaterThan(0);
  expect(of("played").find((message) => message.item_id === "a2")!.ms).toBeLessThan(5_000);

  await page.getByRole("button", { name: "End", exact: false }).first().click();
  await expect.poll(() => of("end").length).toBe(1);
});
