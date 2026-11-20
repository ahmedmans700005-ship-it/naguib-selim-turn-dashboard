test("domino timeout rejects early requests and automatically plays a legal matching tile", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json), current = state.players[state.turn];
  const callerCookie = current.id === "admin" ? admin.cookie : employee.cookie;
  state.board = [{ left: 1, right: 2, tile: { id: "1-2", a: 1, b: 2 }, by: "fixture" }];
  state.stock = [];
  state.hands[current.id] = [{ id: "5-6", a: 5, b: 6 }, { id: "2-3", a: 2, b: 3 }];
  state.hands[state.players.find(p => p.id !== current.id).id] = [{ id: "3-4", a: 3, b: 4 }];
  state.requiredOpeningTile = null;
  state.turnStartedAt = Date.now();
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const early = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(early.response.status, 409, "timeout cannot play before the 20-second deadline");
  state.turnStartedAt = Date.now() - 41000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const grace = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(grace.response.status, 409, "timeout must remain blocked during the hidden 40-second grace period");
  state.turnStartedAt = Date.now() - 61000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const timed = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(timed.response.status, 200);
  assert.equal(timed.data.state.lastMove.type, "auto-play");
  assert.equal(timed.data.state.board.at(-1).tile.id, "2-3", "the engine must choose a tile that actually matches the right edge");
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "2-3"), false);
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "5-6"), true, "an illegal tile must remain in the player's hand");
  assert.notEqual(timed.data.state.players[timed.data.state.turn].id, current.id);
});

test("domino timeout honors the mandatory opening tile and never invents an illegal move", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json), current = state.players[state.turn];
  const callerCookie = current.id === "admin" ? admin.cookie : employee.cookie;
  state.board = [];
  state.stock = [];
  state.requiredOpeningTile = "6-6";
  state.hands[current.id] = [{ id: "1-1", a: 1, b: 1 }, { id: "6-6", a: 6, b: 6 }];
  state.hands[state.players.find(p => p.id !== current.id).id] = [{ id: "6-5", a: 6, b: 5 }];
  state.turnStartedAt = Date.now() - 61000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const timed = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(timed.response.status, 200);
  assert.equal(timed.data.state.board[0].tile.id, "6-6");
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "1-1"), true);
});


test("domino voice signaling relays offers and answers only between room members", async () => {
  const { call, db } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employeeId);
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  assert.equal(room.response.status, 200);
  const joined = await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  assert.equal(joined.response.status, 200);

  const offer = await call("/api/domino/rooms/" + room.data.code + "/voice", {
    method: "POST", body: { toPlayerId: String(employeeId), type: "offer", payload: { sdp: "test-offer" } }, cookie: admin.cookie
  });
  assert.equal(offer.response.status, 200);
  const inbox = await call("/api/domino/rooms/" + room.data.code + "/voice?after=0", { cookie: employee.cookie });
  assert.equal(inbox.response.status, 200);
  assert.equal(inbox.data.signals.length, 1);
  assert.equal(inbox.data.signals[0].fromPlayerId, "admin");
  assert.equal(inbox.data.signals[0].type, "offer");
  assert.deepEqual(inbox.data.signals[0].payload, { sdp: "test-offer" });

  const answer = await call("/api/domino/rooms/" + room.data.code + "/voice", {
    method: "POST", body: { toPlayerId: "admin", type: "answer", payload: { sdp: "test-answer" } }, cookie: employee.cookie
  });
  assert.equal(answer.response.status, 200);
  const adminInbox = await call("/api/domino/rooms/" + room.data.code + "/voice?after=0", { cookie: admin.cookie });
  assert.equal(adminInbox.data.signals.length, 1);
  assert.equal(adminInbox.data.signals[0].type, "answer");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_voice_signals WHERE room_code=?").get(room.data.code).n, 2);
});

test("domino voice signaling rejects outsiders, invalid types, oversized payloads, and missing sessions", async () => {
  const { call } = await setup();
  const roster = (await call("/api/state")).data.employees;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const outsider = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const path = "/api/domino/rooms/" + room.data.code + "/voice";

  assert.equal((await call(path)).response.status, 401);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: "admin", type: "offer" }, cookie: outsider.cookie })).response.status, 403);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: String(roster[0].id), type: "bogus" }, cookie: admin.cookie })).response.status, 400);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: String(roster[0].id), type: "offer", payload: { data: "x".repeat(13000) } }, cookie: admin.cookie })).response.status, 413);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: "not-in-room", type: "offer", payload: {} }, cookie: admin.cookie })).response.status, 403);
});


test("employees can request entry after midnight and must receive fresh admin approval", async () => {
  const previousNow = testNow;
  testNow = RealDate.parse("2026-11-14T22:30:00.000Z"); // 00:30 in Cairo
  try {
    const { call, db } = await setup();
    const employeeId = (await call("/api/state")).data.employees[0].id;
    const request = await call("/api/employee/request", { method: "POST", body: { employeeId } });
    assert.equal(request.response.status, 200);
    assert.equal(request.data.requiresApproval, true);
    const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].employee_id, employeeId);
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE resolved_at IS NULL AND received_at IS NULL").get().n, 0);
    const approved = await call("/api/admin/approve", { method: "POST", body: { requestId: pending[0].id }, cookie: admin.cookie });
    assert.equal(approved.response.status, 200);
    const employeeState = await call("/api/state", { cookie: request.cookie });
    assert.equal(employeeState.data.session.role, "employee");
    assert.equal(employeeState.data.session.employeeId, employeeId);
  } finally {
    testNow = previousNow;
  }
});
