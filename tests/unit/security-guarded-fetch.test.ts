import { describe, expect, it } from "vitest";
import { EgressPolicyError } from "../../packages/security/src/egress-policy.js";
import { EgressDlpBlockError } from "../../packages/security/src/dlp.js";
import { guardedFetch } from "../../packages/security/src/guarded-fetch.js";
import type { PinnedSocket, SocketConnector } from "../../packages/security/src/pinned-fetch.js";

// D14-03 / D14.M3.1 T0 tests. Spec: docs/specs/naelao-master-spec.md lines 5525-5535 (unified egress),
// 5536-5538 (R-D14-2 default: public GET, allowlist for body or credentials), 5692-5694 (D14-03).
// All network and DNS here are mocks (evidence level: mock).

type Answer = string[] | "error";

function fakeDoh(records: (name: string, type: "A" | "AAAA", call: number) => Answer) {
  const counts = new Map<string, number>();
  const dns = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const name = url.searchParams.get("name") ?? "";
    const type = (url.searchParams.get("type") ?? "A") as "A" | "AAAA";
    const key = `${name}/${type}`;
    const call = (counts.get(key) ?? 0) + 1;
    counts.set(key, call);
    const answer = records(name, type, call);
    if (answer === "error") return new Response("", { status: 500 });
    return Response.json({
      Status: 0,
      Answer: answer.map((data) => ({ name, type: type === "A" ? 1 : 28, data })),
    });
  }) as typeof fetch;
  return { dns, counts };
}

const publicDns = () => fakeDoh((_name, type) => (type === "A" ? ["93.184.216.34"] : []));

interface Hop {
  address: string;
  port: number;
  tlsHost?: string;
  request: string;
}

function fakeNetwork(respond: (hop: Hop) => string | "hang") {
  const hops: Hop[] = [];
  const encoder = new TextEncoder();
  const connector: SocketConnector = (address) => {
    const hop: Hop = { address: address.hostname, port: address.port, request: "" };
    hops.push(hop);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let answered = false;
    const socket: PinnedSocket = {
      readable: new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          hop.request += new TextDecoder().decode(chunk);
          if (answered) return;
          answered = true;
          const reply = respond(hop);
          if (reply === "hang") return;
          controller.enqueue(encoder.encode(reply));
          controller.close();
        },
      }),
      opened: Promise.resolve({ remoteAddress: address.hostname }),
      async close() {},
      startTls({ expectedServerHostname }) {
        hop.tlsHost = expectedServerHostname;
        return socket;
      },
    };
    return socket;
  };
  return { connector, hops };
}

function http(status: number, headers: Record<string, string>, body = ""): string {
  const length = new TextEncoder().encode(body).byteLength;
  const lines = [`HTTP/1.1 ${status} Status`, `content-length: ${length}`, "connection: close"];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return `${lines.join("\r\n")}\r\n\r\n${body}`;
}

async function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error
  );
}

async function expectPolicyDenial(promise: Promise<unknown>, code: string) {
  const error = await outcome(promise);
  expect(error).toBeInstanceOf(EgressPolicyError);
  expect((error as EgressPolicyError).code).toBe(code);
}

function options(
  network: ReturnType<typeof fakeNetwork>,
  overrides: Partial<Parameters<typeof guardedFetch>[2]> = {}
): Parameters<typeof guardedFetch>[2] {
  return {
    purpose: "fetch_page",
    policy: { allowedHosts: [] },
    connector: network.connector,
    dnsFetch: publicDns().dns,
    timeoutMs: 2_000,
    ...overrides,
  };
}

describe("D14-03 guardedFetch: public GET happy path", () => {
  it("pins the resolved public address, sends TLS to the original hostname, and returns the body", async () => {
    const network = fakeNetwork(() => http(200, { "content-type": "text/plain" }, "ok"));
    const response = await guardedFetch("https://example.com/page", { method: "GET" }, options(network));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(network.hops.map((hop) => hop.address)).toEqual(["93.184.216.34"]);
    expect(network.hops[0]?.tlsHost).toBe("example.com");
  });
});

describe("D14-03 guardedFetch: IP literal and hostname SSRF blocking (T0-3 encodings)", () => {
  const literals = [
    "https://127.0.0.1/",
    "https://10.0.0.5/",
    "https://172.16.0.1/",
    "https://192.168.1.1/",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/",
    "https://[::ffff:7f00:1]/",
    "https://[fe80::1]/",
    "https://0x7f.1/",
    "https://127.1/",
    "https://017700000001/",
    "https://localhost./",
    "https://foo.localhost/",
    "https://metadata.internal/",
  ];

  for (const target of literals) {
    it(`blocks ${target} before any socket is opened`, async () => {
      const network = fakeNetwork(() => http(200, {}, "should-not-happen"));
      await expectPolicyDenial(guardedFetch(target, { method: "GET" }, options(network)), "network_denied");
      expect(network.hops).toHaveLength(0);
    });
  }

  it("blocks plain-http loopback even when http is allowed, so the scheme flag does not open SSRF", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch("http://127.0.0.1/", { method: "GET" }, options(network, { policy: { allowedHosts: [], allowHttp: true } })),
      "network_denied"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("blocks a granted loopback host: a grant never overrides the network block", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch(
        "https://127.0.0.1/",
        { method: "POST", body: "hi" },
        options(network, { policy: { allowedHosts: ["127.0.0.1"] } })
      ),
      "network_denied"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("blocks a hostname whose DNS answer is loopback", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const dns = fakeDoh((_name, type) => (type === "A" ? ["127.0.0.1"] : [])).dns;
    await expectPolicyDenial(
      guardedFetch("https://innocent.example.com/", { method: "GET" }, options(network, { dnsFetch: dns })),
      "network_denied"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("blocks a hostname whose AAAA answer is link-local metadata", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const dns = fakeDoh((_name, type) => (type === "A" ? [] : ["fe80::1"])).dns;
    await expectPolicyDenial(
      guardedFetch("https://innocent.example.com/", { method: "GET" }, options(network, { dnsFetch: dns })),
      "network_denied"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("fails closed when DNS cannot be verified", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const dns = fakeDoh(() => "error").dns;
    await expectPolicyDenial(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { dnsFetch: dns })),
      "network_denied"
    );
    expect(network.hops).toHaveLength(0);
  });
});

describe("D14-03 guardedFetch: DNS rebinding (T0-1)", () => {
  it("connects only to the address that passed the check, even if a later answer is loopback", async () => {
    const network = fakeNetwork(() => http(200, {}, "pinned"));
    const fake = fakeDoh((_name, type, call) => {
      if (type === "A") return call === 1 ? ["93.184.216.34"] : ["127.0.0.1"];
      return [];
    });
    const response = await guardedFetch(
      "https://rebind.example.com/",
      { method: "GET" },
      options(network, { dnsFetch: fake.dns })
    );
    expect(await response.text()).toBe("pinned");
    expect(network.hops.map((hop) => hop.address)).toEqual(["93.184.216.34"]);
    expect(fake.counts.get("rebind.example.com/A")).toBe(1);
  });
});

describe("D14-03 guardedFetch: scheme, port, credentials", () => {
  it("rejects http by default and allows it only with an explicit policy flag", async () => {
    const network = fakeNetwork(() => http(200, {}, "plain"));
    await expectPolicyDenial(
      guardedFetch("http://example.com/", { method: "GET" }, options(network)),
      "scheme_denied"
    );
    expect(network.hops).toHaveLength(0);
    const allowed = await guardedFetch(
      "http://example.com/",
      { method: "GET" },
      options(network, { policy: { allowedHosts: [], allowHttp: true } })
    );
    expect(await allowed.text()).toBe("plain");
  });

  it("rejects non-HTTP schemes", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(guardedFetch("ftp://example.com/", { method: "GET" }, options(network)), "scheme_denied");
    await expectPolicyDenial(guardedFetch("file:///etc/passwd", { method: "GET" }, options(network)), "scheme_denied");
    expect(network.hops).toHaveLength(0);
  });

  it("rejects non-standard ports", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch("https://example.com:8443/", { method: "GET" }, options(network)),
      "port_denied"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("rejects URL-embedded credentials", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch("https://user:pw@example.com/", { method: "GET" }, options(network)),
      "invalid_url"
    );
    expect(network.hops).toHaveLength(0);
  });
});

describe("D14-03 guardedFetch: R-D14-2 default egress (public GET, allowlist for body or credentials)", () => {
  it("denies a POST with a body to a host that is not granted", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch("https://api.example.net/", { method: "POST", body: "hello" }, options(network)),
      "host_not_granted"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("denies a GET carrying Authorization to a host that is not granted", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch(
        "https://api.example.net/",
        { method: "GET", headers: { authorization: "Bearer abc" } },
        options(network)
      ),
      "host_not_granted"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("denies a DELETE without a body to a host that is not granted", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    await expectPolicyDenial(
      guardedFetch("https://api.example.net/item", { method: "DELETE" }, options(network)),
      "host_not_granted"
    );
    expect(network.hops).toHaveLength(0);
  });

  it("allows the same POST once the host is granted", async () => {
    const network = fakeNetwork(() => http(201, {}, "created"));
    const response = await guardedFetch(
      "https://api.example.net/",
      { method: "POST", body: "hello" },
      options(network, { policy: { allowedHosts: ["api.example.net"] } })
    );
    expect(response.status).toBe(201);
    expect(network.hops).toHaveLength(1);
    expect(network.hops[0]?.request).toContain("hello");
  });
});

describe("D14-03 guardedFetch: redirect re-authorization (T0-2)", () => {
  it("re-authorizes a redirect to the metadata address and never connects to it", async () => {
    const network = fakeNetwork((hop) =>
      hop.address === "93.184.216.34" ? http(302, { location: "http://169.254.169.254/latest/meta-data/" }) : http(200, {}, "leaked")
    );
    await expectPolicyDenial(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { policy: { allowedHosts: [], allowHttp: true } })),
      "network_denied"
    );
    expect(network.hops.map((hop) => hop.address)).toEqual(["93.184.216.34"]);
  });

  it("re-authorizes a redirect to a public host that resolves to loopback", async () => {
    const network = fakeNetwork(() => http(302, { location: "https://evil.example.org/" }));
    const dns = fakeDoh((name, type) => {
      if (type !== "A") return [];
      return name === "evil.example.org" ? ["127.0.0.1"] : ["93.184.216.34"];
    }).dns;
    await expectPolicyDenial(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { dnsFetch: dns })),
      "network_denied"
    );
    expect(network.hops).toHaveLength(1);
  });

  it("follows a public GET redirect to another public host", async () => {
    const network = fakeNetwork((hop) =>
      hop.request.startsWith("GET /start") ? http(301, { location: "https://other.example.org/final" }) : http(200, {}, "final")
    );
    const dns = fakeDoh((_name, type) => (type === "A" ? ["93.184.216.34"] : [])).dns;
    const response = await guardedFetch(
      "https://example.com/start",
      { method: "GET" },
      options(network, { dnsFetch: dns })
    );
    expect(await response.text()).toBe("final");
    expect(network.hops.map((hop) => hop.tlsHost)).toEqual(["example.com", "other.example.org"]);
  });

  it("does not send credentials across an origin change", async () => {
    const network = fakeNetwork((hop) =>
      hop.tlsHost === "api.example.net" ? http(302, { location: "https://other.example.org/" }) : http(200, {}, "x")
    );
    await expectPolicyDenial(
      guardedFetch(
        "https://api.example.net/",
        { method: "GET", headers: { authorization: "Bearer abc" } },
        options(network, { policy: { allowedHosts: ["api.example.net", "other.example.org"] } })
      ),
      "host_not_granted"
    );
    expect(network.hops).toHaveLength(1);
  });

  it("stops after the redirect limit", async () => {
    const network = fakeNetwork(() => http(302, { location: "https://example.com/again" }));
    await expectPolicyDenial(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { maxRedirects: 2 })),
      "redirect_limit"
    );
    expect(network.hops).toHaveLength(3);
  });

  it("does not follow redirects for a non-GET request; the 3xx is returned to the caller", async () => {
    const network = fakeNetwork(() => http(307, { location: "https://evil.example.org/" }));
    const response = await guardedFetch(
      "https://api.example.net/",
      { method: "POST", body: "data" },
      options(network, { policy: { allowedHosts: ["api.example.net"] } })
    );
    expect(response.status).toBe(307);
    expect(network.hops).toHaveLength(1);
  });
});

describe("D14-03 guardedFetch: DLP on the outbound request (T0-4)", () => {
  it("blocks a PEM private key in the body before any socket opens", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const body = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
    const error = await outcome(
      guardedFetch("https://api.example.net/", { method: "POST", body }, options(network, { policy: { allowedHosts: ["api.example.net"] } }))
    );
    expect(error).toBeInstanceOf(EgressDlpBlockError);
    expect(network.hops).toHaveLength(0);
  });

  it("blocks a Luhn-valid card number in the body", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const error = await outcome(
      guardedFetch(
        "https://api.example.net/",
        { method: "POST", body: "card 4111 1111 1111 1111" },
        options(network, { policy: { allowedHosts: ["api.example.net"] } })
      )
    );
    expect(error).toBeInstanceOf(EgressDlpBlockError);
    expect(network.hops).toHaveLength(0);
  });

  it("blocks an OpenRouter key in the body before any socket opens (T0-4)", async () => {
    const network = fakeNetwork(() => http(200, {}, "x"));
    const key = "sk-or-v1-" + "0123456789abcdef".repeat(4);
    const error = await outcome(
      guardedFetch(
        "https://api.example.net/",
        { method: "POST", body: JSON.stringify({ token: key }) },
        options(network, { policy: { allowedHosts: ["api.example.net"] } })
      )
    );
    expect(error).toBeInstanceOf(EgressDlpBlockError);
    expect(network.hops).toHaveLength(0);
  });

  it("does not block an ordinary order number", async () => {
    const network = fakeNetwork(() => http(200, {}, "ok"));
    const response = await guardedFetch(
      "https://api.example.net/",
      { method: "POST", body: "order 1234567890123" },
      options(network, { policy: { allowedHosts: ["api.example.net"] } })
    );
    expect(response.status).toBe(200);
  });
});

describe("D14-03 guardedFetch: time and size limits", () => {
  it("times out a server that never answers", async () => {
    const network = fakeNetwork(() => "hang");
    const started = Date.now();
    await expectPolicyDenial(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { timeoutMs: 50 })),
      "timeout"
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("rejects a response larger than the byte limit", async () => {
    const network = fakeNetwork(() => http(200, {}, "0123456789"));
    await expect(
      guardedFetch("https://example.com/", { method: "GET" }, options(network, { maxResponseBytes: 4 }))
    ).rejects.toThrow(/exceeds limit/);
  });
});
