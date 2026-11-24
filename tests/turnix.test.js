import test from "node:test";
import assert from "node:assert/strict";
import { requestTurnixIce } from "../src/turnix.js";

const iceServers = [
  { urls: ["stun:stun.turnix.io:3478"] },
  { username: "mock-uuid", credential: "mock-credential", urls: ["turn:eu.turnix.io:3478?transport=udp"] }
];

test("Turnix credentials are requested server-side with bearer token and trusted client IP", async () => {
  const token = "test-secret-token-must-never-leak";
  const calls = [];
  const logs = [];
  const result = await requestTurnixIce({
    token,
    clientIp: "203.0.113.17",
    room: "A1B2C3",
    actorId: "employee_42",
    logger: { error: message => logs.push(String(message)) },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ iceServers, expiresAt: "2030-01-01T00:00:00.000Z", apiToken: token }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://turnix.io/api/v1/credentials/ice");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + token);
  assert.equal(calls[0].options.headers["X-TURN-CLIENT-IP"], "203.0.113.17");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    ttl: 3600,
    room: "A1B2C3",
    initiator_client: "employee_42"
  });
  assert.deepEqual(result, { status: 200, body: { iceServers, expiresAt: "2030-01-01T00:00:00.000Z" } });
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.equal(logs.join(" ").includes(token), false);
});

test("Turnix token rejection is mapped to 502 without logging the token", async () => {
  const token = "private-token";
  const logs = [];
  const result = await requestTurnixIce({
    token,
    logger: { error: message => logs.push(String(message)) },
    fetchImpl: async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
  });
  assert.equal(result.status, 502);
  assert.match(logs.join(" "), /token/i);
  assert.equal(logs.join(" ").includes(token), false);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("Turnix quota exhaustion is mapped to 503 with a clear message", async () => {
  const result = await requestTurnixIce({
    token: "private-token",
    fetchImpl: async () => new Response(JSON.stringify({ error: "limit" }), { status: 429 })
  });
  assert.equal(result.status, 503);
  assert.match(result.body.error, /TURN usage limit reached/);
});
