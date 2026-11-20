import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../public/domino.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/domino.css", import.meta.url), "utf8");

test("domino fullscreen requests landscape without blocking when unsupported", () => {
  assert.match(js, /requestFullscreen\(\{navigationUI:"hide"\}\)/);
  assert.match(js, /screen\\.orientation\\.lock\\("landscape"\\)\\.catch\\(\(\)=>\{\}\\)/);
  assert.match(js, /function releaseDominoFullscreen\(\)/);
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
  assert.match(css, /@media\(max-width:760px\)[\s\S]*?\.dom-board\{[\s\S]*?min-height:clamp\(170px,40vh,330px\)!important/);
});
