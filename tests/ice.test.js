import test from "node:test";
import assert from "node:assert/strict";
import { getDominoIceServers } from "../src/ice.js";

const relayServers = [
  { urls: ["stun:stun.relay.metered.ca:80"] },
  {
    urls: ["turn:global.relay.metered.ca:80", "turns:global.relay.metered.ca:443?transport=tcp"],
    username: "short-lived-user",
    credential: "short-lived-password"
  }
];

test("voice has free direct STUN connectivity when no paid TURN provider is configured", async () => {
  let calls = 0;
  const result = await getDominoIceServers({
    fetchImpl: async () => { calls += 1; throw new Error("must not call an external provider"); }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "direct");
  assert.equal(result.body.relayAvailable, false);
  assert.equal(calls, 0);
  assert.ok(result.body.iceServers.some(server => server.urls.includes("stun:stun.cloudflare.com:3478")));
});

test("optional Metered free TURN credentials are fetched server-side", async () => {
  const calls = [];
  const result = await getDominoIceServers({
    appName: "naguib-selim",
    apiKey: "private-metered-key",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(relayServers), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://naguib-selim.metered.live/api/v1/turn/credentials?apiKey=private-metered-key");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "relay");
  assert.equal(result.body.relayAvailable, true);
  assert.deepEqual(result.body.iceServers, relayServers);
});

test("invalid Metered credentials fall back to direct STUN without disabling voice", async () => {
  const logs = [];
  const result = await getDominoIceServers({
    appName: "naguib-selim",
    apiKey: "private-metered-key",
    logger: { error: message => logs.push(String(message)) },
    fetchImpl: async () => new Response("unauthorized", { status: 401 })
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "direct");
  assert.equal(result.body.relayAvailable, false);
  assert.ok(result.body.iceServers.some(server => server.urls.includes("stun:stun.cloudflare.com:3478")));
  assert.equal(logs.some(message => message.includes("private-metered-key")), false);
});
