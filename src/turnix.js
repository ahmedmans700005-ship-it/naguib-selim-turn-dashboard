const json = (body, status) => ({ status, body });

const safeId = value => String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);

export async function requestTurnixIce({ token, clientIp, room, actorId, fetchImpl = fetch, logger = console }) {
  if (!token) {
    logger.error("TURNIX_API_TOKEN is missing; cannot issue ICE credentials.");
    return json({ error: "TURNIX_API_TOKEN is not configured on the server." }, 500);
  }

  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json"
  };
  // CF-Connecting-IP is supplied by Cloudflare Workers and is the trusted client IP here.
  if (typeof clientIp === "string" && clientIp.length > 0 && clientIp.length < 64 && !clientIp.includes(",")) {
    headers["X-TURN-CLIENT-IP"] = clientIp;
  }

  try {
    const response = await fetchImpl("https://turnix.io/api/v1/credentials/ice", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        ttl: 3600,
        ...(room ? { room: safeId(room) } : {}),
        ...(actorId ? { initiator_client: safeId(actorId) } : {})
      })
    });

    if (response.status === 429) {
      return json({ error: "TURN usage limit reached. Try again after the Turnix quota resets." }, 503);
    }
    if (response.status === 401) {
      logger.error("Turnix rejected TURNIX_API_TOKEN (HTTP 401); check the server secret.");
      return json({ error: "Turnix rejected the server API token." }, 502);
    }
    if (!response.ok) {
      logger.error("Turnix ICE credential request failed with HTTP " + response.status + ".");
      return json({ error: "Unable to obtain temporary ICE credentials." }, 502);
    }

    const data = await response.json();
    if (!Array.isArray(data.iceServers) || !data.iceServers.some(server =>
      (Array.isArray(server.urls) ? server.urls : [server.urls])
        .some(url => /^(turn|turns):/i.test(String(url)))
    )) {
      logger.error("Turnix returned an invalid ICE server response.");
      return json({ error: "Turnix returned incomplete ICE credentials." }, 502);
    }
    return json({ iceServers: data.iceServers, expiresAt: data.expiresAt || null }, 200);
  } catch (error) {
    logger.error("Turnix ICE credential request failed: " + String(error?.name || "network error"));
    return json({ error: "Unable to contact the TURN credential service." }, 502);
  }
}
