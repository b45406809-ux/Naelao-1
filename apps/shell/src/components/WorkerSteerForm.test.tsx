import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkerSteerForm } from "./WorkerSteerForm";

describe("message to a worker", () => {
  it("names the worker and cannot send an empty line", () => {
    const html = renderToStaticMarkup(<WorkerSteerForm goal="Check prices" onSend={async () => {}} />);
    expect(html).toContain("Message to worker: Check prices");
    expect(html).toContain('disabled=""');
  });
});
