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
  username,
  credential,
  logger = console
} = {}) {
  if (!username || !credential) {
    return json({
      iceServers: DIRECT_ICE_SERVERS,
      relayAvailable: false,
      mode: "direct",
      expiresAt: null
    });
  }

  const turnServers = [
    {
      urls: [
        "stun:stun.relay.metered.ca:80",
        "turn:global.relay.metered.ca:80",
        "turn:global.relay.metered.ca:80?transport=tcp",
        "turn:global.relay.metered.ca:443",
        "turns:global.relay.metered.ca:443?transport=tcp"
      ],
      username: String(username),
      credential: String(credential)
    }
  ];

  if (!hasTurn(turnServers)) {
    logger.error("Metered TURN configuration is invalid.");
    return json({
      iceServers: DIRECT_ICE_SERVERS,
      relayAvailable: false,
      mode: "direct",
      expiresAt: null
    });
  }

  return json({
    iceServers: turnServers,
    relayAvailable: true,
    mode: "relay",
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  });
}
