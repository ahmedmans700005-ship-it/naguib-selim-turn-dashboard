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


test("domino board wraps around portrait and landscape tables", () => {
  assert.ok(js.includes("const portrait=window.innerHeight>=window.innerWidth,rows=portrait?12:6,cols=portrait?8:16"));
  assert.ok(js.includes("data-spiral-index="));
  assert.ok(js.includes("spiralBoardTiles(game.board)"));
  assert.ok(css.includes("grid-template-columns:repeat(8,minmax(0,1fr))!important"));
  assert.ok(css.includes("grid-template-rows:repeat(12,minmax(0,1fr))!important"));
  assert.ok(css.includes("grid-template-columns:repeat(16,minmax(0,1fr))!important"));
  assert.ok(css.includes("grid-template-rows:repeat(6,minmax(0,1fr))!important"));
});

test("portrait phones keep a native full-height table without rotating the app canvas", () => {
  assert.doesNotMatch(js, /screen\.orientation\.lock\("landscape"\)/);
  assert.ok(css.includes("width:100vw!important;height:100dvh!important"));
  assert.ok(css.includes("transform:none!important"));
  assert.doesNotMatch(css, /rotate\(90deg\)!important/);
  assert.ok(css.includes("body.domino-immersive #notifications{display:none!important"));
});

test("each remote player's audio is independently mixed through Web Audio", () => {
  assert.match(js, /voiceAudioContext=null,voiceOutputGain=null,voiceRemoteNodes=new Map\(\)/);
  assert.match(js, /function voiceEnsureMixer\(\)/);
  assert.match(js, /createMediaStreamSource\(new MediaStream\(\[track\]\)\)/);
  assert.match(js, /source\.connect\(gain\);gain\.connect\(voiceOutputGain\)/);
  assert.match(js, /voiceOutputGain\.gain\.setTargetAtTime\(voiceMuted\?0:1/);
  assert.match(js, /voiceRemoteNodes\.set\(String\(track\.id\)/);
});
test("closing a player disconnects only that player's mixed audio track", () => {
  assert.match(js, /function voiceRemoveRemoteTrack\(trackId\)/);
  assert.match(js, /for\(const track of peer\.remoteTracks\|\|\[\]\)voiceRemoveRemoteTrack\(track\.id\)/);
  assert.match(js, /track\.onended=\(\)=>voiceRemoveRemoteTrack\(track\.id\)/);
});

test("bidirectional voice preserves WebRTC sendrecv signaling and microphone attachment", () => {
  assert.match(js, /pc\.onicecandidate=e=>\{if\(e\.candidate\)voiceSend\(id,"candidate"/);
  assert.match(js, /pc\.onconnectionstatechange=/);
  assert.match(js, /pc\.oniceconnectionstatechange=/);
  assert.match(js, /if\(voiceMicStream\)\{const track=voiceMicStream\.getAudioTracks\(\)\[0\];if\(track\)transceiver\.sender\.replaceTrack\(track\)/);
});

test("voice accepts free STUN direct mode and uses TURN only as an optional relay", () => {
  assert.ok(js.includes("voiceIceServers=[],voiceIceReady=false,voiceIceLoading=false,voiceIceFailed=false"));
  assert.ok(js.includes("const hasStun=Array.isArray(data.iceServers)&&data.iceServers.some"));
  assert.ok(js.includes("voiceIceRelayAvailable=data.relayAvailable===true"));
  assert.ok(js.includes("اتصال صوت مباشر مجاني جاهز"));
  assert.ok(js.includes("async function voiceRetryIce()"));
  assert.ok(js.includes("data-voice-retry"));
});

test("voice state resets before entering another Domino room", () => {
  assert.ok(js.includes("voiceIceReady=false;voiceIceLoading=false;voiceIceFailed=false;voiceIceServers=[]"));
  assert.ok(js.includes("voiceMuted=true;voiceUnlocked=false;voiceRoom=\"\";voiceStarted=false"));
});

test("TURN setup failure remains visible after the game redraws", () => {
  assert.ok(js.includes("voiceIceError=\"\""));
  assert.ok(js.includes("if(voiceIceError)voiceStatus(voiceIceError)"));
});

test("portrait domino table includes player score meters", () => {
  assert.match(js, /dom-player-score/);
  assert.match(js, /dom-score-track/);
});

test("short domino chains begin at the table center and expand from both ends", () => {
  assert.match(js, /start=Math\.floor\(\(cols-1\)\/2\)-Math\.floor\(\(count-1\)\/2\)/);
  assert.match(js, /cells\[\(start\+i\+cells\.length\)%cells\.length\]/);
  assert.match(js, /scale=vertical\?\.74:\.92/);
});

test("domino tile path stays continuous around one playable table perimeter", () => {
  assert.match(js, /for\(let c=left;c<=right;c\+\+\)cells\.push\(\{r:top,c\}\)/);
  assert.match(js, /for\(let r=top\+1;r<=bottom;r\+\+\)cells\.push\(\{r,c:right\}\)/);
  assert.match(js, /for\(let c=right-1;c>=left;c--\)cells\.push\(\{r:bottom,c\}\)/);
  assert.match(js, /for\(let r=bottom-1;r>top;r--\)cells\.push\(\{r,c:left\}\)/);
});
