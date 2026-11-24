const json = (body, status = 200) => ({ status, body });

const DIRECT_ICE_SERVERS = [
  { urls: ["stun:stun.cloudflare.com:3478"] },
  { urls: ["stun:stun.l.google.com:19302"] }
];

const hasTurn = servers => Array.isArray(servers) && servers.some(server =>
  (Array.isArray(server.urls) ? server.urls : [server.urls])
    .some(url => /^(turn|turns):/i.test(String(url)))
);

export async function getDominoIceServers({
  appName,
  apiKey,
  fetchImpl = fetch,
  logger = console
} = {}) {
  // No paid dependency: direct WebRTC remains available with public STUN.
  if (!appName || !apiKey) {
    return json({
      iceServers: DIRECT_ICE_SERVERS,
      relayAvailable: false,
      mode: "direct",
      expiresAt: null
    });
  }

  const safeAppName = String(appName).trim();
  if (!/^[a-z0-9-]+$/i.test(safeAppName)) {
    logger.error("Metered app name is invalid.");
    return json({
      iceServers: DIRECT_ICE_SERVERS,
      relayAvailable: false,
      mode: "direct",
      expiresAt: null
    });
  }

  try {
    const url = "https://" + safeAppName + ".metered.live/api/v1/turn/credentials?apiKey=" + encodeURIComponent(apiKey);
    const response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      logger.error("Metered TURN credential request failed with HTTP " + response.status + ".");
      return json({
        iceServers: DIRECT_ICE_SERVERS,
        relayAvailable: false,
        mode: "direct",
        expiresAt: null
      });
    }

    const servers = await response.json();
    if (!hasTurn(servers)) {
      logger.error("Metered returned no usable TURN server.");
      return json({
        iceServers: DIRECT_ICE_SERVERS,
        relayAvailable: false,
        mode: "direct",
        expiresAt: null
      });
    }

    return json({
      iceServers: servers,
      relayAvailable: true,
      mode: "relay",
      expiresAt: new Date(Date.now() + 50 * 60 * 1000).toISOString()
    });
  } catch (error) {
    logger.error("Metered TURN credential request failed: " + String(error?.name || "network error"));
    return json({
      iceServers: DIRECT_ICE_SERVERS,
      relayAvailable: false,
      mode: "direct",
      expiresAt: null
    });
  }
}
