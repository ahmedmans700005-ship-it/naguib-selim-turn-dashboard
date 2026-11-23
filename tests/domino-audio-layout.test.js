import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../public/domino.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/domino.css", import.meta.url), "utf8");

test("domino fullscreen preserves native device orientation", () => {
  assert.match(js, /requestFullscreen\(\{navigationUI:"hide"\}\)/);
  assert.equal(js.includes('screen.orientation.lock("landscape")'), false);
  assert.ok(js.includes("function releaseDominoFullscreen()"));
});

test("microphone track is explicitly enabled and attached to every peer sender", () => {
  assert.match(js, /track\.enabled=true/);
  assert.match(js, /await p\.transceiver\.sender\.replaceTrack\(track\)/);
  assert.match(js, /تعذر إرساله للاعب/);
});

test("domino pips stay inside equal 3x3 halves", () => {
  assert.match(css, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important/);
  assert.match(css, /overflow:hidden!important/);
  assert.match(css, /place-self:center!important/);
});

test("long domino chains remain horizontally scrollable on mobile", () => {
  assert.match(css, /\.dom-game\.dom-playing \.dom-board\{[\s\S]*?overflow-x:auto!important/);
  assert.match(css, /@media\(max-width:760px\)[\s\S]*?\.dom-board\{[\s\S]*?min-height:clamp\(96px,26vh,220px\)!important/);
});


test("domino board is arranged as a compact 10x3 spiral", () => {
  assert.ok(js.includes("function spiralBoardTiles(board)"));
  assert.ok(js.includes("const rows=3,cols=10"));
  assert.ok(js.includes("data-spiral-index="));
  assert.ok(js.includes("spiralBoardTiles(game.board)"));
  assert.ok(css.includes("grid-template-columns:repeat(10,minmax(0,1fr))!important"));
  assert.ok(css.includes("grid-template-rows:repeat(3,minmax(0,1fr))!important"));
});

test("portrait phones keep a native full-height table without rotating the app canvas", () => {
  assert.doesNotMatch(js, /screen\.orientation\.lock\("landscape"\)/);
  assert.ok(css.includes("width:100vw!important;height:100dvh!important"));
  assert.ok(css.includes("transform:none!important"));
  assert.doesNotMatch(css, /rotate\(90deg\)!important/);
  assert.ok(css.includes("body.domino-immersive #notifications{display:none!important"));
});

test("all remote domino players are mixed into one shared audio output", () => {
  assert.match(js, /let voiceRoom=.*voiceRemoteStream=null,voiceRemoteAudio=null/);
  assert.match(js, /function voiceEnsureRemoteOutput\(\)/);
  assert.match(js, /voiceRemoteStream\.addTrack\(track\)/);
  assert.match(js, /voiceRemoteAudio\.srcObject=voiceRemoteStream/);
  assert.doesNotMatch(js, /p\.audio|peer\.audio|data\.dominoVoicePlayer/);
});

test("closing a player removes only that player's remote tracks from the shared mix", () => {
  assert.match(js, /for\(const track of peer\.remoteTracks\|\|\[\]\)try\{voiceRemoteStream\?\.removeTrack\(track\)\}/);
  assert.match(js, /track\.onended=\(\)=>\{try\{voiceRemoteStream\?\.removeTrack\(track\)\}/);
});

test("shared audio output preserves WebRTC signaling and microphone attachment", () => {
  assert.match(js, /pc\.onicecandidate=e=>\{if\(e\.candidate\)voiceSend\(id,"candidate"/);
  assert.match(js, /pc\.onconnectionstatechange=/);
  assert.match(js, /pc\.oniceconnectionstatechange=/);
  assert.match(js, /if\(voiceMicStream\)\{const track=voiceMicStream\.getAudioTracks\(\)\[0\];if\(track\)transceiver\.sender\.replaceTrack\(track\)/);
});

test("voice refuses STUN-only fallback when TURN credentials fail", () => {
  assert.ok(js.includes("voiceIceServers=[],voiceIceReady=false,voiceIceLoading=false,voiceIceFailed=false"));
  assert.ok(js.includes("const hasTurn=Array.isArray(data.iceServers)&&data.iceServers.some"));
  assert.ok(js.includes("voiceIceReady=false;voiceIceFailed=true"));
  assert.ok(js.includes("async function voiceRetryIce()"));
  assert.ok(js.includes("data-voice-retry"));
  assert.equal(js.includes("سيُجرّب الاتصال المباشر عبر STUN"), false);
});

test("voice state resets before entering another Domino room", () => {
  assert.ok(js.includes("voiceIceReady=false;voiceIceLoading=false;voiceIceFailed=false;voiceIceServers=[]"));
});

test("TURN setup failure remains visible after the game redraws", () => {
  assert.ok(js.includes("voiceIceError=\"\""));
  assert.ok(js.includes("if(voiceIceError)voiceStatus(voiceIceError)"));
});
