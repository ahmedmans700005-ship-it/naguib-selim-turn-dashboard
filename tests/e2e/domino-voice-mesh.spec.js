import { test, expect } from '@playwright/test';

// Real browser WebRTC test (no production API or D1 access). Four isolated
// clients exchange SDP/ICE through an in-memory relay, with generated audio
// tracks so every peer must establish a bidirectional audio media path.
test('four-player room establishes a full six-link audio mesh', async ({ browser }) => {
  test.setTimeout(45000);
  const ids = ['admin', '1', '2', '3'];
  const clients = new Map();

  for (const id of ids) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('about:blank');
    await page.evaluate(async ({ id, ids }) => {
      const audioContext = new AudioContext();
      await audioContext.resume();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const destination = audioContext.createMediaStreamDestination();
      gain.gain.value = 0.015;
      oscillator.connect(gain).connect(destination);
      oscillator.start();

      const peers = new Map();
      const outbox = [];
      const pending = new Map();
      let remoteTracks = 0;
      const send = (to, type, payload) => outbox.push({ from: id, to, type, payload });
      const getPeer = other => {
        if (peers.has(other)) return peers.get(other);
        const pc = new RTCPeerConnection({ iceServers: [] });
        pc.addTrack(destination.stream.getAudioTracks()[0], destination.stream);
        pc.onicecandidate = event => {
          if (event.candidate) send(other, 'candidate', event.candidate.toJSON());
        };
        pc.ontrack = () => { remoteTracks += 1; };
        peers.set(other, pc);
        return pc;
      };
      window.__voiceMesh = {
        outbox,
        async start() {
          for (const other of ids) {
            if (other === id) continue;
            const pc = getPeer(other);
            if (id.localeCompare(other) < 0) {
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              send(other, 'offer', pc.localDescription.toJSON());
            }
          }
        },
        async receive(message) {
          const pc = getPeer(message.from);
          if (message.type === 'offer') {
            await pc.setRemoteDescription(message.payload);
            for (const candidate of pending.get(message.from) || []) await pc.addIceCandidate(candidate);
            pending.delete(message.from);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            send(message.from, 'answer', pc.localDescription.toJSON());
          } else if (message.type === 'answer') {
            await pc.setRemoteDescription(message.payload);
            for (const candidate of pending.get(message.from) || []) await pc.addIceCandidate(candidate);
            pending.delete(message.from);
          } else if (message.type === 'candidate') {
            if (pc.remoteDescription) await pc.addIceCandidate(message.payload);
            else pending.set(message.from, [...(pending.get(message.from) || []), message.payload]);
          }
        },
        stats() {
          return {
            peerCount: peers.size,
            connected: [...peers.values()].filter(pc => pc.connectionState === 'connected').length,
            states: [...peers.entries()].map(([other, pc]) => ({ other, state: pc.connectionState })),
            remoteTracks
          };
        },
        async stop() {
          for (const pc of peers.values()) pc.close();
          oscillator.stop();
          await audioContext.close();
        }
      };
    }, { id, ids });
    clients.set(id, { context, page });
  }

  const relay = async () => {
    for (const [from, client] of clients) {
      const messages = await client.page.evaluate(() => window.__voiceMesh.outbox.splice(0));
      for (const message of messages) {
        const recipient = clients.get(message.to);
        if (!recipient) throw new Error('Unknown voice recipient: ' + message.to);
        await recipient.page.evaluate(message => window.__voiceMesh.receive(message), message);
      }
    }
  };

  try {
    await Promise.all([...clients.values()].map(({ page }) => page.evaluate(() => window.__voiceMesh.start())));
    const deadline = Date.now() + 25000;
    let snapshots = {};
    while (Date.now() < deadline) {
      await relay();
      snapshots = {};
      for (const [id, client] of clients) {
        snapshots[id] = await client.page.evaluate(() => window.__voiceMesh.stats());
      }
      const fullyConnected = Object.values(snapshots).every(stats =>
        stats.peerCount === 3 && stats.connected === 3 && stats.remoteTracks === 3
      );
      if (fullyConnected) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    for (const [id, stats] of Object.entries(snapshots)) {
      expect(stats.peerCount, id + ' must connect to all other players').toBe(3);
      expect(stats.connected, id + ' must have three connected audio peers: ' + JSON.stringify(stats.states)).toBe(3);
      expect(stats.remoteTracks, id + ' must receive audio from all other players').toBe(3);
    }
  } finally {
    for (const { page, context } of clients.values()) {
      await page.evaluate(() => window.__voiceMesh?.stop()).catch(() => {});
      await context.close();
    }
  }
});
