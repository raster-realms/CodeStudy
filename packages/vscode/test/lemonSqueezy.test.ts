import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activateKey, interpretActivation } from "../src/licensing/lemonSqueezy.js";

const good = {
  activated: true,
  error: null,
  license_key: { status: "active" },
  instance: { id: "inst-1" },
  meta: { product_id: 42, product_name: "CodeStudy", variant_name: "Commercial", customer_name: "Acme Games" },
};

describe("reading Lemon Squeezy's answer", () => {
  it("accepts an activated key for the right product", () => {
    expect(interpretActivation(good, 42)).toEqual({ ok: true, instanceId: "inst-1", product: "CodeStudy · Commercial", customer: "Acme Games" });
  });

  it("refuses keys for other products, disabled keys and failed activations", () => {
    expect(interpretActivation(good, 7)).toEqual({ ok: false, reason: "This key is for a different product." });
    expect(interpretActivation({ ...good, license_key: { status: "disabled" } })).toEqual({ ok: false, reason: "The key is disabled." });
    expect(interpretActivation({ activated: false, error: "license_key not found." })).toEqual({ ok: false, reason: "license_key not found." });
    expect(interpretActivation({ activated: true, meta: {} })).toMatchObject({ ok: false });
  });
});

describe("activating over HTTP", () => {
  let server: Server;
  let base: string;
  const seen: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => {
        seen.push(`${req.method} ${req.url} ${body}`);
        const key = new URLSearchParams(body).get("license_key");
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(key === "GOOD" ? good : { activated: false, error: "license_key not found." }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it("sends only the key and the install id, and reads the answer", async () => {
    expect(await activateKey(base, "GOOD", "codestudy-abc", 42)).toMatchObject({ ok: true, instanceId: "inst-1" });
    expect(seen[0]).toBe("POST /v1/licenses/activate license_key=GOOD&instance_name=codestudy-abc");
    expect(await activateKey(base, "BAD", "codestudy-abc")).toEqual({ ok: false, reason: "license_key not found." });
  });

  it("turns a network failure into a reason", async () => {
    const r = await activateKey("http://127.0.0.1:1", "GOOD", "x");
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/Couldn't reach the licence server/) });
  });
});
