import test from "node:test";
import assert from "node:assert/strict";
import { getDominoIceServers } from "../src/ice.js";

test("voice has free direct STUN connectivity when TURN credentials are absent", async () => {
  const result = await getDominoIceServers();
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "direct");
  assert.equal(result.body.relayAvailable, false);
  assert.ok(result.body.iceServers.some(server => server.urls.includes("stun:stun.cloudflare.com:3478")));
});

test("Metered TURN credentials are attached server-side without an API-key request", async () => {
  const result = await getDominoIceServers({
    username: "test-user",
    credential: "test-password"
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "relay");
  assert.equal(result.body.relayAvailable, true);
  assert.equal(result.body.iceServers.length, 1);
  assert.equal(result.body.iceServers[0].username, "test-user");
  assert.equal(result.body.iceServers[0].credential, "test-password");
  assert.ok(result.body.iceServers[0].urls.includes("turns:global.relay.metered.ca:443?transport=tcp"));
});

test("partial Metered configuration safely falls back to direct STUN", async () => {
  const result = await getDominoIceServers({ username: "test-user" });
  assert.equal(result.body.mode, "direct");
  assert.equal(result.body.relayAvailable, false);
  assert.ok(result.body.iceServers.some(server => server.urls.includes("stun:stun.cloudflare.com:3478")));
});
