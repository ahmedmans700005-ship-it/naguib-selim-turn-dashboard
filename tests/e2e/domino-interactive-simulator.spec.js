import { test, expect } from '@playwright/test';

// This is a browser-only simulator: every /api request is intercepted and answered
// with in-memory fixtures. It never authenticates against or mutates production D1.
test('domino room controls and voice UI work against isolated simulated APIs', async ({ page }) => {
  const apiCalls = [];
  const voiceSignals = [];
  const gameActions = [];
  const browserErrors = [];
  const state = {
    session: { role: 'employee', employeeId: 1 },
    employeeProfile: { id: 1, name: 'Ahmed Simulator', turns: 0, active: true, frozen: false },
    employees: [
      { id: 1, name: 'Ahmed Simulator', active: true, frozen: false, turns: 0 },
      { id: 2, name: 'Tarek Simulator', active: true, frozen: false, turns: 0 }
    ],
    presence: [], current: null, pending: [], approvalPending: [], notifications: [],
    onlineCount: 1, myClient: null, myRequest: null, myApproval: null,
    myLastClientDecision: null, targetOnline: false
  };
  const game = {
    code: 'SIM123', status: 'playing', playerCount: 4, mode: 'individual',
    hostId: 1, turn: 0, turnStartedAt: Date.now(),
    players: [
      { id: 1, name: 'Ahmed Simulator', seat: 0 },
      { id: 2, name: 'Tarek Simulator', seat: 1 },
      { id: 3, name: 'Abdullah Simulator', seat: 2 },
      { id: 4, name: 'Ibrahim Simulator', seat: 3 }
    ],
    hands: {
      1: [{ id: 'tile-1', a: 6, b: 6 }],
      2: [{ id: 'tile-2', a: 5, b: 4 }],
      3: [{ id: 'tile-3', a: 3, b: 2 }],
      4: [{ id: 'tile-4', a: 1, b: 0 }]
    },
    handCounts: { 1: 1, 2: 1, 3: 1, 4: 1 }, stock: Array(14).fill({}),
    board: Array.from({ length: 28 }, (_, index) => ({ left: 6, right: 6, tile: { id: 'board-' + index, a: 6, b: 6 }, by: 2 })), matchScores: { 1: 0, 2: 0 }, lastMove: null
  };

  page.on('pageerror', error => browserErrors.push(error.message));
  await page.addInitScript(() => {
    class SimulatedPeerConnection {
      constructor() { window.__simulatedPeerCreated = (window.__simulatedPeerCreated || 0) + 1; window.__simulatedPeerInstances = window.__simulatedPeerInstances || []; window.__simulatedPeerInstances.push(this); this.connectionState = 'new'; this.signalingState = 'stable'; this.localDescription = null; this.remoteDescription = null; }
      addTransceiver() {
        return { sender: { replaceTrack: async track => { window.__simulatedMicTrack = !!track; } } };
      }
      createOffer() { window.__simulatedOfferCreated = (window.__simulatedOfferCreated || 0) + 1; return Promise.resolve({ type: 'offer', sdp: 'simulated-offer' }); }
      setLocalDescription(value) { this.localDescription = { ...value, toJSON() { return { type: this.type, sdp: this.sdp }; } }; this.signalingState = 'have-local-offer'; return Promise.resolve(); }
      close() { this.connectionState = 'closed'; }
    }
    window.RTCPeerConnection = SimulatedPeerConnection;
    const fakeTrack = { enabled: true, stop() { this.stopped = true; }, get stopped() { return !!this._stopped; }, set stopped(v) { this._stopped = v; } };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getAudioTracks: () => [fakeTrack], getTracks: () => [fakeTrack] }) }
    });
  });

  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body = null;
    try { body = request.postDataJSON(); } catch {}
    apiCalls.push({ path, method, body });

    let result = { ok: true };
    if (path === '/api/state') result = state;
    else if (path === '/api/employee/profile-photo') result = { photoData: null };
    else if (path === '/api/domino/lobby') result = {
      staff: [{ id: 1, name: 'Ahmed Simulator' }, { id: 2, name: 'Tarek Simulator' }, { id: 3, name: 'Abdullah Simulator' }, { id: 4, name: 'Ibrahim Simulator' }],
      rooms: [], leaderboard: [], history: [], invites: [], playerId: 1, isAdmin: false, month: 'SIM'
    };
    else if (path === '/api/domino/rooms' && method === 'POST') result = { code: 'SIM123' };
    else if (path === '/api/domino/rooms/SIM123' && method === 'GET') result = { state: game, version: 1 };
    else if (path === '/api/domino/rooms/SIM123/ice' && method === 'GET') result = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['stun:stun.l.google.com:19302'] }], relayAvailable: false, mode: 'direct', expiresAt: null };
    else if (path === '/api/domino/rooms/SIM123/voice' && method === 'GET') result = { signals: [] };
    else if (path === '/api/domino/rooms/SIM123/voice' && method === 'POST') {
      voiceSignals.push(body);
      result = { ok: true };
    }
    else if (path === '/api/domino/rooms/SIM123/action' && method === 'POST') {
      gameActions.push(body);
      result = { state: game, version: 2 };
    }
    else if (path === '/api/domino/rooms/SIM123/leave' && method === 'POST') result = { ended: true, deleted: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
  });

  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.pro-shell')).toBeVisible();
  await page.locator('[data-go="lounge"]').click();
  await expect(page.locator('#dominoPanel')).toBeVisible();

  await page.locator('#domCreate').click();
  await expect(page.locator('#domGame')).toBeVisible();
  await expect(page.locator('#domGame')).toContainText('مباراة جارية');
  // Fullscreen is requested for the game; unsupported orientation locking must never block controls.
  expect(await page.locator("body").evaluate(el => el.classList.contains("domino-immersive"))).toBeTruthy();
  await expect(page.locator("#domGame")).toBeVisible();
  // Mobile-landscape table simulation: every seat, board and hand must be visible.
  await expect(page.locator('#domGame .dom-seat')).toHaveCount(4);
  await expect(page.locator('#domGame .dom-seat[data-position="bottom"]')).toContainText('Ahmed Simulator');
  await expect(page.locator('#domGame .dom-seat[data-position="left"]')).toContainText('Tarek Simulator');
  await expect(page.locator('#domGame .dom-seat[data-position="top"]')).toContainText('Abdullah Simulator');
  await expect(page.locator('#domGame .dom-seat[data-position="right"]')).toContainText('Ibrahim Simulator');
  await expect(page.locator('#domGame .dom-board')).toBeVisible();
  await expect(page.locator('#domGame .dom-hand')).toBeVisible();
  const tableLayout = await page.locator('#domGame').evaluate(root => {
    const rect = selector => {
      const el = root.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    return {
      viewport: { width: innerWidth, height: innerHeight },
      fullscreenRoom: document.body.classList.contains('domino-immersive'),
      table: rect('.dom-board'), hand: rect('.dom-hand'),
      seats: [...root.querySelectorAll('.dom-seat')].map(el => ({
        name: el.innerText.replace(/\\s+/g, ' ').trim(),
        position: el.dataset.position,
        rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom) }; })()
      }))
    };
  });
  expect(tableLayout.fullscreenRoom).toBeTruthy();
  expect(tableLayout.table.width).toBeGreaterThan(tableLayout.viewport.width * 0.72);
  expect(tableLayout.hand.height).toBeGreaterThan(0);
  const spiralTiles = page.locator('#domGame .dom-board .dom-spiral-tile');
  await expect(spiralTiles).toHaveCount(28);
  const tableOverflow = await page.locator('#domGame .dom-board').evaluate(el => ({ clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  expect(tableOverflow.scrollWidth).toBeLessThanOrEqual(tableOverflow.clientWidth + 1);
  expect(tableOverflow.scrollHeight).toBeLessThanOrEqual(tableOverflow.clientHeight + 1);

  // Exit the browser's simulated fullscreen first; Chromium does not resize a fullscreen window.
  await page.evaluate(async () => { if (document.fullscreenElement) await document.exitFullscreen(); });
  // A portrait phone must render natively without rotating the game canvas.
  await page.setViewportSize({ width: 390, height: 844 });
  const portraitFallback = await page.locator('#domGame').evaluate(el => ({
    width: getComputedStyle(el).width,
    height: getComputedStyle(el).height,
    transform: getComputedStyle(el).transform
  }));
  expect(portraitFallback.width).toBe('390px');
  expect(portraitFallback.height).toBe('844px');
  expect(portraitFallback.transform).toBe('none');
  await page.setViewportSize({ width: 844, height: 390 });
  for (const seat of tableLayout.seats) {
    expect(seat.rect.x).toBeGreaterThanOrEqual(0);
    expect(seat.rect.y).toBeGreaterThanOrEqual(0);
    expect(seat.rect.right).toBeLessThanOrEqual(tableLayout.viewport.width);
    expect(seat.rect.bottom).toBeLessThanOrEqual(tableLayout.viewport.height);
  }

  const rects = [tableLayout.table, tableLayout.hand, ...tableLayout.seats.map(seat => seat.rect)];
  const overlaps = (a,b) => a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;
  const tableRect = { ...tableLayout.table, right: tableLayout.table.x + tableLayout.table.width, bottom: tableLayout.table.y + tableLayout.table.height };
  const handRect = { ...tableLayout.hand, right: tableLayout.hand.x + tableLayout.hand.width, bottom: tableLayout.hand.y + tableLayout.hand.height };
  for (const seat of tableLayout.seats) {
    expect(overlaps(seat.rect, tableRect), seat.position + ' seat must not cover the table').toBeFalsy();
    expect(overlaps(seat.rect, handRect), seat.position + ' seat must not cover the hand').toBeFalsy();
  }

  console.log('DOMINO MOBILE SIMULATOR ' + JSON.stringify(tableLayout));
  await expect(page.locator('[data-voice-mic]')).toBeVisible();
  await expect(page.locator('[data-voice-mute]')).toBeVisible();
  await expect(page.locator('[data-voice-status]')).toContainText('المايك مقفول والسماعة مكتومة');

  // The fake peer connection and fake microphone keep this test fully simulated.
  console.log('SIM DEBUG ' + JSON.stringify({ apiCalls, voiceSignals, peerCreated: await page.evaluate(() => window.__simulatedPeerCreated || 0), offerCreated: await page.evaluate(() => window.__simulatedOfferCreated || 0), browserErrors }));
  await expect.poll(() => page.evaluate(() => window.__simulatedPeerCreated || 0)).toBe(3);
  await expect.poll(() => page.evaluate(() => window.__simulatedOfferCreated || 0)).toBe(3);
  await expect.poll(() => voiceSignals.filter(signal => signal.type === 'offer').length).toBe(3);
  // Opening the mic must also unlock incoming audio playback after the user gesture.
  await page.locator('[data-voice-mic]').click();
  await expect(page.locator('[data-voice-status]')).toContainText(/المايك.*(مفتوح|شغال|شغالان)/);
  await expect(page.locator('[data-voice-mute]')).toContainText('كتم صوت اللاعبين');
  await expect.poll(() => page.evaluate(() => window.__simulatedMicTrack)).toBeTruthy();
  // Simulate three independent remote microphone tracks arriving from the other players.
  const receivedAudio = await page.evaluate(async () => {
    const contexts = [new AudioContext(), new AudioContext(), new AudioContext()];
    window.__remoteAudioContexts = contexts;
    const tracks = contexts.map(context => context.createMediaStreamDestination().stream.getAudioTracks()[0]);
    tracks.forEach((track, index) => window.__simulatedPeerInstances[index].ontrack({ track, streams: [new MediaStream([track])] }));
    return window.__dominoVoiceDiagnostics();
  });
  expect(receivedAudio.remoteTrackCount).toBe(3);
  expect(receivedAudio.audioContextState).toBe('running');
  expect(receivedAudio.outputGain).toBeGreaterThan(0);

  await page.locator('[data-voice-mute]').click();
  await expect(page.locator('[data-voice-mute]')).toContainText('تشغيل صوت اللاعبين');
  await page.locator('[data-voice-mute]').click();

  // Simulate Android background/foreground and BFCache return without leaving the room.
  const roomGetsBeforeSuspend = apiCalls.filter(call => call.path === '/api/domino/rooms/SIM123' && call.method === 'GET').length;
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => page.evaluate(() => document.hidden)).toBeTruthy();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    window.dispatchEvent(new PageTransitionEvent('pageshow'));
  });
  await expect.poll(() => apiCalls.filter(call => call.path === '/api/domino/rooms/SIM123' && call.method === 'GET').length).toBeGreaterThan(roomGetsBeforeSuspend);
  await expect(page.locator('#domGame')).toBeVisible();
  await expect(page.locator('#domGame')).toContainText('مباراة جارية');
  expect(await page.locator('body').evaluate(el => el.classList.contains('domino-immersive'))).toBeTruthy();

  await page.locator('[data-voice-mic]').click();
  await expect(page.locator('[data-voice-status]')).toContainText('المايك مقفول');
  await expect.poll(() => page.evaluate(() => window.__simulatedMicTrack)).toBeFalsy();

  // A tile legal on both ends must show an explicit left/right choice.
  const tile = page.locator('[data-tile="tile-1"]');
  await tile.click();
  await expect(page.locator('[data-play-side="left"]')).toBeVisible();
  await expect(page.locator('[data-play-side="right"]')).toBeVisible();
  await expect.poll(() => gameActions.length).toBe(0);
  await page.locator('[data-play-side="left"]').click();
  await expect.poll(() => gameActions.length).toBe(1);
  expect(gameActions[0]).toMatchObject({ type: 'play', tileId: 'tile-1', side: 'left' });

  await page.locator('[data-audio-toggle]').click();
  await expect(page.locator('[data-audio-toggle]')).toContainText('مؤثرات');
  expect(apiCalls.some(call => call.path === '/api/domino/rooms/SIM123/leave')).toBeFalsy();
});
