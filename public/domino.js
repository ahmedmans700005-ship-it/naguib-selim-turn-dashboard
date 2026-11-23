(()=>{
const $=id=>document.getElementById(id);
const api=async(path,data)=>{const r=await fetch(path,{method:data?"POST":"GET",headers:data?{"content-type":"application/json"}:{},credentials:"same-origin",body:data?JSON.stringify(data):undefined,cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error||"تعذر تنفيذ الطلب");return j};
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let staff=[],rooms=[],leaders=[],code="",game=null,ver=0,busy=false,actionBusy=false,minimized=false,openingDeepLink=false,deepLinkProcessing=false,audioEnabled=true,audioContext=null,audioTurnKey="",audioMoveKey="",audioWarningKey="",timeoutBusy=false,selectedDominoTileId="";
const DOMINO_GRACE_SECONDS=40,DOMINO_TURN_SECONDS=20;try{audioEnabled=localStorage.getItem("dominoAudioEnabled")!=="off"}catch{}
function panel(){return $("dominoPanel")}
function ensure(){const lounge=$("loungePanel");if(!lounge||panel())return;const p=document.createElement("section");p.id="dominoPanel";p.innerHTML='<div class="dom-head"><div><small>EMPLOYEE LOUNGE • MULTIPLAYER</small><h2>🁣 نادي الدومينو</h2><p>كوّن ترابيزة وابعت كود لأصحابك والعبوا سوا.</p></div><div><b>● لعب جماعي مباشر</b><button id="domReset" class="dom-danger hidden">🧹 تصفير الغرف فقط</button></div></div><div class="dom-invitebar"><label for="domChallenge">ابعت تحدي مباشر</label><div><select id="domChallenge"></select><button id="domInviteSend" class="dom-primary">ابعت دعوة</button></div><button id="dominoNotify">🔔 تفعيل إشعارات الدومينو</button></div><div id="domInvitesInbox"></div><div class="dom-grid"><section class="dom-card"><h3>🎲 افتح ترابيزة</h3><label>عدد اللاعبين</label><div class="dom-options"><button data-count="2" class="on">لاعبين</button><button data-count="3">٣ لاعبين</button><button data-count="4">٤ لاعبين</button></div><label>نظام اللعب</label><div class="dom-options"><button data-mode="individual" class="on">فردي</button><button data-mode="teams">فريقين</button></div><label>اختار اللاعبين (اختياري)</label><div id="domInviteChecks" class="dom-checklist"></div><small>اختار بالأزرار العادية؛ مناسب للموبايل. بدون اختيار: الغرفة مفتوحة بالكود.</small><button id="domCreate" class="dom-primary">إنشاء ترابيزة</button></section><section class="dom-card"><h3>🔑 ادخل بكود</h3><div class="dom-join"><input id="domCode" maxlength="6" placeholder="كود الغرفة"><button id="domJoin" class="dom-primary">دخول</button></div><h4>الغرف المفتوحة</h4><div id="domRooms"></div></section></div><div id="domGame" class="dom-card hidden"></div><details class="dom-rules"><summary>📘 قواعد الدومينو الاحترافية</summary><div class="dom-rules-body"><p>دي قواعد النسخة المعتمدة في الداشبورد؛ الدومينو لها أنواع وقواعد محلية مختلفة.</p><h4>توزيع الأحجار والافتتاح</h4><ul><li>لاعبان: 7 أحجار لكل لاعب، والباقي 14 حجرًا للسحب.</li><li>3 لاعبين: 9 أحجار لكل لاعب، بدون مخزون سحب، والحجر المتبقي خارج اللعب.</li><li>4 لاعبين: 7 أحجار لكل لاعب، بدون مخزون سحب.</li><li>أول جولة تبدأ بأعلى دبل؛ وبعدها يبدأ فائز الجولة السابقة بأي حجر. لو الجولة انتهت بتعادل، يبدأ أعلى دبل.</li></ul><h4>طريقة اللعب</h4><ul><li>ركّب حجرًا يطابق أحد الرقمين المفتوحين على طرفي السلسلة، ويمكن اللعب يمينًا أو يسارًا.</li><li>في مباراة لاعبين، النظام يسحب تلقائيًا حتى يظهر حجر صالح للعب؛ لو المخزون خلص ومافيش حركة، الدور ينتقل تلقائيًا.</li><li>في مباريات 3 و4 لاعبين، لا يوجد سحب؛ اللاعب الذي لا يملك حركة يتخطى دوره تلقائيًا.</li><li>تنتهي الجولة عند نفاد أحجار لاعب أو عند انسداد اللعب وتمرير الجميع دون حركة.</li></ul><h4>النقاط والفوز</h4><ul><li>عند نفاد أحجار لاعب، يحسب له مجموع نقاط أحجار المنافسين المتبقية.</li><li>عند انسداد اللعب، يفوز صاحب أقل مجموع نقاط في يده؛ وفي الفرق يُحسب مجموع أحجار كل فريق. التعادل لا يمنح نقاطًا.</li><li>في نظام الفرق، كل لاعب يختار فريقه قبل البداية؛ الشريكان يجلسان متقابلين، والمباراة تبدأ تلقائيًا بعد اكتمال الفريقين. الفريق الفائز يحصل على مجموع نقاط أحجار الفريق المنافس.</li><li>تتراكم نقاط الجولات حتى يصل لاعب أو فريق إلى 150 نقطة؛ عندها تنتهي المباراة ويُسجل فوز واحد في ترتيب الشهر.</li></ul><p>النقاط هنا للترفيه فقط ومنفصلة تمامًا عن الأدوار والتارجت وبيانات العمل.</p></div></details><section class="dom-card"><h3>🏆 أبطال الشهر <small id="domMonth"></small></h3><div id="domLeaders"></div><h4>👑 أبطال الشهور السابقة</h4><div id="domHistory"></div><small>كل فوز بمباراة كاملة حتى 150 نقطة = نقطة واحدة. منفصل عن بيانات الشغل.</small></section>';lounge.append(p)}
async function lobby(){const d=await api("/api/domino/lobby");staff=d.staff||[];rooms=d.rooms||[];leaders=d.leaderboard||[];window.__dominoPlayerId=d.playerId;const inviteBox=$("domInviteChecks");if(inviteBox){const available=staff.filter(x=>String(x.id)!==String(d.playerId));const ids=available.map(x=>String(x.id));if(!d.isAdmin)ids.push("admin");const signature=ids.join(",");if(inviteBox.dataset.staffSignature!==signature){const selected=new Set([...inviteBox.querySelectorAll('input:checked')].map(x=>x.value));inviteBox.innerHTML=available.map(x=>'<label class="dom-check"><input type="checkbox" value="'+x.id+'" '+(selected.has(String(x.id))?'checked':'')+'><span>'+esc(x.name)+'</span></label>').join("")+(!d.isAdmin?'<label class="dom-check"><input type="checkbox" value="admin" '+(selected.has("admin")?'checked':'')+'><span>الأدمن</span></label>':"");inviteBox.dataset.staffSignature=signature;}}if($("domReset"))$("domReset").classList.toggle("hidden",!d.isAdmin);
if($("domChallenge")){const challenge=$("domChallenge"),selected=challenge.value;challenge.innerHTML='<option value="">اختار لاعبًا</option>'+staff.filter(x=>String(x.id)!==String(d.playerId)).map(x=>'<option value="'+x.id+'">'+esc(x.name)+'</option>').join("")+'<option value="admin">الأدمن</option>';if([...challenge.options].some(option=>option.value===selected))challenge.value=selected;}
$("domInvitesInbox").innerHTML=(d.invites||[]).map(x=>'<div class="dom-invite"><span>🎲 '+esc(x.from_name)+' بيتحداك في الدومينو</span><button data-accept="'+x.id+'" class="dom-primary">قبول</button><button data-reject="'+x.id+'">رفض</button></div>').join("");
$("domMonth").textContent=d.month||"";$("domRooms").innerHTML=rooms.length?rooms.map(x=>'<div class="dom-room"><b>'+esc(x.code)+'</b><span>'+ (x.status==="playing"?"جارية":"انتظار")+'</span><button data-join="'+esc(x.code)+'">'+(x.mine&&x.status==="playing"?"استكمال":"انضم")+'</button></div>').join(""):'<p>لا توجد غرف حاليًا.</p>';$("domLeaders").innerHTML=leaders.length?leaders.map((x,i)=>'<div class="dom-rank"><b>'+(i===0?"👑":i+1)+'</b> '+esc(x.employee_name)+' <strong>'+x.points+' نقطة</strong></div>').join(""):'<p>لسه مفيش فائزين.</p>';$("domHistory").innerHTML=(d.history||[]).filter(x=>x.month!==d.month).map(x=>'<div class="dom-rank"><b>🏆</b> '+esc(x.month)+' — '+x.winners.map(w=>esc(w.name)).join("، ")+' <strong>'+x.top+' نقطة</strong></div>').join("")||"<p>سجل الأبطال هيظهر هنا بعد أول شهر.</p>"}
function unlockDominoAudio(){try{const C=window.AudioContext||window.webkitAudioContext;if(C){if(!audioContext)audioContext=new C();if(audioContext.state==="suspended")audioContext.resume()}}catch{}}
function dominoTone(freq=520,duration=.12,type="sine"){if(!audioEnabled||document.hidden)return;try{unlockDominoAudio();if(!audioContext)return;const o=audioContext.createOscillator(),g=audioContext.createGain();o.type=type;o.frequency.value=freq;g.gain.setValueAtTime(.0001,audioContext.currentTime);g.gain.exponentialRampToValueAtTime(.12,audioContext.currentTime+.015);g.gain.exponentialRampToValueAtTime(.0001,audioContext.currentTime+duration);o.connect(g);g.connect(audioContext.destination);o.start();o.stop(audioContext.currentTime+duration+.02)}catch{}}
function dominoSpeakTurn(){if(!audioEnabled||document.hidden)return;dominoTone(740,.16,"triangle");setTimeout(()=>dominoTone(980,.2,"triangle"),130);try{if("speechSynthesis"in window){speechSynthesis.cancel();const u=new SpeechSynthesisUtterance("دورك");u.lang="ar-EG";u.rate=1.02;u.pitch=1.05;speechSynthesis.speak(u)}}catch{}}
function syncDominoAudio(state){if(!state||state.status!=="playing")return;const active=state.players?.[state.turn],turnKey=code+":"+state.turn+":"+(state.turnStartedAt||"");if(turnKey!==audioTurnKey){audioTurnKey=turnKey;audioWarningKey="";if(active&&String(active.id)===String(window.__dominoPlayerId))dominoSpeakTurn()}const move=state.lastMove;if(move){const moveKey=code+":"+String(move.at)+":"+move.type;if(moveKey!==audioMoveKey){audioMoveKey=moveKey;if(move.type==="play"||move.type==="auto-play"){dominoTone(move.type==="auto-play"?390:620,.11,"sine");setTimeout(()=>dominoTone(move.type==="auto-play"?300:820,.13,"triangle"),85)}}}}
function updateTurnCountdown(){const box=$("domGame");if(!box||!game||game.status!=="playing")return;const started=Number(game.turnStartedAt||Date.now()),elapsed=(Date.now()-started)/1000,visible=elapsed>=DOMINO_GRACE_SECONDS,left=Math.max(0,DOMINO_GRACE_SECONDS+DOMINO_TURN_SECONDS-Math.floor(elapsed));box.querySelectorAll("[data-turn-timer]").forEach(el=>{el.hidden=!visible;el.style.display=visible?"":"none";if(visible)el.textContent=left+"ث"});const key=code+":"+game.turn+":"+(game.turnStartedAt||"");if(visible&&left<=5&&left>0&&audioEnabled&&audioWarningKey!==key+":"+left){audioWarningKey=key+":"+left;dominoTone(880,.07,"square")}}
async function maybeAutoPlayOnTimeout(){if(timeoutBusy||!code||!game||game.status!=="playing")return;if(!game.turnStartedAt){game.turnStartedAt=Date.now();updateTurnCountdown();return}if(Date.now()<Number(game.turnStartedAt)+(DOMINO_GRACE_SECONDS+DOMINO_TURN_SECONDS)*1000)return;timeoutBusy=true;try{const d=await api("/api/domino/rooms/"+code+"/timeout",{});if(d.ended||d.deleted){code="";game=null;minimized=false;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw()}else{game=d.state||game;ver=d.version||ver+1;draw()}await lobby()}catch(e){if(!String(e.message).includes("لسه وقت الدور")&&!String(e.message).includes("سبقك لاعب"))poll()}finally{timeoutBusy=false}}
function pipFace(n){const spots={0:[],1:[5],2:[1,9],3:[1,5,9],4:[1,3,7,9],5:[1,3,5,7,9],6:[1,3,4,6,7,9]};return '<span class="dom-half">'+Array.from({length:9},(_,i)=>'<i class="'+((spots[Number(n)]||[]).includes(i+1)?'pip':'')+'"></i>').join('')+'</span>'}
function dominoTile(a,b,attrs="",tag="span"){return '<'+tag+' class="dom-tile" '+attrs+'>'+pipFace(a)+'<span class="dom-divider"></span>'+pipFace(b)+'</'+tag+'>'}
function dominoSpiralCells(count){
 const cols=8,rows=4,cells=[];let top=0,bottom=rows-1,left=0,right=cols-1;
 while(top<=bottom&&left<=right){
  for(let x=left;x<=right;x++)cells.push({x,y:top});
  top++;
  for(let y=top;y<=bottom;y++)cells.push({x:right,y});
  right--;
  if(top<=bottom){for(let x=right;x>=left;x--)cells.push({x,y:bottom});bottom--}
  if(left<=right){for(let y=bottom;y>=top;y--)cells.push({x:left,y});left++}
 }
 return cells.slice(0,Math.min(count,cols*rows));
}
function spiralBoardHtml(board,showChoices){
 if(!board.length)return '';
 const cells=dominoSpiralCells(board.length);
 const tiles=board.map((tile,index)=>{
  const cell=cells[index],next=cells[index+1],prev=cells[index-1];
  const vertical=next?next.x===cell.x:prev?prev.x===cell.x:false;
  return '<div class="dom-spiral-slot '+(vertical?'is-vertical':'is-horizontal')+(showChoices&&index===0?' is-left-end':'')+(showChoices&&index===board.length-1?' is-right-end':'')+'" data-board-index="'+index+'" style="grid-column:'+(cell.x+1)+';grid-row:'+(cell.y+1)+'">'+dominoTile(tile.left,tile.right)+'</div>';
 }).join('');
 if(!showChoices||board.length<2)return tiles;
 const first=cells[0],last=cells[cells.length-1];
 return tiles+
  '<button class="dom-endpoint-marker dom-endpoint-left" data-play-side="left" style="grid-column:'+(first.x+1)+';grid-row:'+(first.y+1)+'" aria-label="العب عند الطرف الشمال">◀</button>'+
  '<button class="dom-endpoint-marker dom-endpoint-right" data-play-side="right" style="grid-column:'+(last.x+1)+';grid-row:'+(last.y+1)+'" aria-label="العب عند الطرف اليمين">▶</button>';
}

async function requestDominoFullscreen(){
 document.body.classList.add("domino-immersive");
 try{
  if(!document.fullscreenElement&&document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen({navigationUI:"hide"});
  if(document.fullscreenElement&&screen.orientation?.lock)await screen.orientation.lock("landscape").catch(()=>{});
 }catch{}
}
function releaseDominoFullscreen(){
 try{screen.orientation?.unlock?.()}catch{}
 try{if(document.fullscreenElement)document.exitFullscreen?.().catch(()=>{})}catch{}
 document.body.classList.remove("domino-immersive");
}
function draw(){const box=$("domGame");box.classList.add("dom-game");if(!game){voiceStop();releaseDominoFullscreen();box.classList.add("hidden");box.classList.remove("dom-playing");return}if(minimized){releaseDominoFullscreen();box.classList.add("hidden");box.classList.remove("dom-playing");return}box.classList.remove("hidden");box.classList.toggle("dom-playing",game.status==="playing");document.body.classList.toggle("domino-immersive",!!game&&!minimized);const me=window.__dominoPlayerId,host=game.hostId===me,turn=game.players[game.turn],hand=game.hands?.[me]||[];const localSeat=game.players.find(p=>String(p.id)===String(me))?.seat??0;let out='<div class="dom-gamehead"><div><small>كود الغرفة</small><h2>'+esc(game.code)+' <button data-copy="'+esc(game.code)+'">نسخ</button></h2></div><b>'+(game.status==="waiting"?"انتظار اللاعبين":game.status==="playing"?"مباراة جارية":"انتهت")+'</b>'+(game.status==="playing"?'<small class="dom-stock-count">🁣 المخزون خارج اللعب: '+(game.stock?.length??0)+' حجر</small>':"")+'</div><div class="dom-seats dom-seats-'+game.playerCount+'">'+Array.from({length:game.playerCount},(_,i)=>{const p=game.players.find(x=>x.seat===i);const relative=p?((p.seat-localSeat+game.playerCount)%game.playerCount):-1;const position=relative===0?"bottom":game.playerCount===2?"top":game.playerCount===3?(relative===1?"left":"right"):relative===1?"left":relative===2?"top":"right";return '<div data-seat="'+i+'" data-position="'+position+'" class="dom-seat '+(p&&game.status==="playing"&&p.seat===game.turn?"active":"")+'"><small>مقعد '+(i+1)+'</small><b>'+(p?'<span class="dom-avatar">' + esc(String(p.name).trim().charAt(0)||"؟") + '</span>' + esc(p.name):'<span class="dom-avatar">؟</span>فارغ')+'</b>'+(p?'<small class="dom-stone-count">🁣 معاه '+(game.handCounts?.[p.id]??(game.hands?.[p.id]||[]).length)+' حجر</small>':"")+(p&&p.id==="admin"?"<small>الأدمن</small>":"")+(p&&game.mode==="teams"?"<small>فريق "+(p.team+1)+"</small>":"")+(p&&game.status==="playing"&&p.seat===game.turn?'<small class="dom-active-label">🎯 عليه الدور الآن</small><small class="dom-seat-timer" data-turn-timer hidden></small>':"")+'</div>'}).join("")+'</div>';
if(game.status==="waiting"){const self=game.players.find(p=>p.id===window.__dominoPlayerId);const ready=game.players.length===game.playerCount&&(game.mode!=="teams"||[0,1].every(t=>game.players.filter(p=>p.team===t).length===2));out+='<div class="dom-waitbar"><b>'+game.players.length+'/'+game.playerCount+' لاعبين</b><span>'+(ready?'الترابيزة جاهزة':'مستني اكتمال اللاعبين واختيار الفرق')+'</span>'+(game.mode==="teams"?'<div class="dom-team-pick"><span>اختار فريقك:</span><button data-team="0" class="'+(self?.team===0?"on":"") +'">الفريق الأول</button><button data-team="1" class="'+(self?.team===1?"on":"") +'">الفريق الثاني</button></div>':"")+(game.mode==="teams"?'<span class="dom-autostart">تبدأ المباراة تلقائيًا بعد اختيار اللاعبين الأربعة لفرقهم</span>':'<span class="dom-autostart">تبدأ المباراة تلقائيًا فور اكتمال عدد اللاعبين</span>')+'</div>'}
if(game.status==="waiting")out+="<button data-leave>مغادرة الغرفة</button>";
if(game.status==="playing"){out+='<div class="dom-actions"><button data-audio-toggle class="dom-audio-btn">'+(audioEnabled?"🔊 مؤثرات":"🔇 مؤثرات")+'</button><button data-voice-mic>'+(voiceMicStream?"🎙️ قفل المايك":"🎙️ فتح المايك")+'</button><button data-voice-mute>'+(voiceMuted?"🔊 تشغيل صوت اللاعبين":"🔇 كتم صوت اللاعبين")+'</button><small data-voice-status>الفويس شات متوقف</small><small class="dom-voice-help">للتحدث: افتح المايك. للسماع: شغّل صوت اللاعبين. لازم كل لاعب يفعّل المايك والسماعة على جهازه.</small><button data-close>تصغير</button><button data-exit>خروج من المباراة</button>'+(host?'<button data-finish>إنهاء المباراة للجميع</button>':'')+'</div><p class="dom-score">'+(game.mode==="teams"?'الفريق الأول '+(game.matchScores[0]||0)+' • الفريق الثاني '+(game.matchScores[1]||0):game.players.map(p=>esc(p.name)+': '+(game.matchScores[p.id]||0)).join(' | '))+'</p><div class="dom-board">'+spiralBoardHtml(game.board||[],!!(selectedDominoTileId&&hand.some(t=>String(t.id)===String(selectedDominoTileId))&&game.board?.length))+'</div><p class="dom-touch-hint">اختار الحجر؛ ولو ينفع يتركب في الناحيتين هتظهرلك أزرار تختار الاتجاه بنفسك.</p>'+(selectedDominoTileId&&hand.some(t=>String(t.id)===String(selectedDominoTileId))&&game.board?.length?(()=>{const chosen=hand.find(t=>String(t.id)===String(selectedDominoTileId)),le=game.board[0].left,re=game.board[game.board.length-1].right,cl=chosen.a===le||chosen.b===le,cr=chosen.a===re||chosen.b===re;return cl&&cr?'<div class="dom-side-choice"><b>اختار الطرف الملوّن على الترابيزة: الأزرق للشمال والذهبي لليمين</b><button data-cancel-side>إلغاء الاختيار</button></div>':""})():"") + '<p class="dom-turn">'+(turn&&turn.id===me?"🎯 دورك":'الدور على '+esc(turn?.name||"—"))+' <span class="dom-turn-timer" data-turn-timer hidden></span></p><div class="dom-hand">'+hand.map(t=>dominoTile(t.a,t.b,'data-tile="'+esc(t.id)+'"',"button")).join("")+'</div>'}
if(game.status==="finished")out+='<div class="dom-win">🏆 الفائز: '+esc(Array.isArray(game.winner)?game.winner.join(" + "):game.winner)+'<p>تم احتساب نقطة للفائز في ترتيب الشهر.</p><button data-new class="dom-primary">إغلاق المباراة</button></div>';
if(game.status==="abandoned")out+='<div class="dom-win">تم إنهاء المباراة بواسطة '+esc(game.endedBy||"المضيف")+'<p>لم يتم احتساب نقاط لهذه المباراة.</p><button data-new class="dom-primary">إغلاق</button></div>';
if(game.lastHand)out+='<small>آخر جولة: '+esc((game.lastHand.winners||[]).join("، ")||"تعادل")+'</small>';box.innerHTML=out;syncDominoAudio(game);voiceSync(game);updateTurnCountdown()}
async function open(c,join){const d=join?await api("/api/domino/rooms/"+c+"/join",{}):await api("/api/domino/rooms/"+c);code=c;minimized=false;game=d.state;ver=d.version||0;try{localStorage.setItem("dominoActiveRoom",c)}catch{}draw();$("domGame").scrollIntoView({behavior:"smooth",block:"start"})}
async function restoreRoom(){let saved="";try{saved=localStorage.getItem("dominoActiveRoom")||""}catch{}if(!saved)return;try{await open(saved,true)}catch{try{localStorage.removeItem("dominoActiveRoom")}catch{}}}

 function clearDominoDeepLink(){const params=new URLSearchParams(location.search);params.delete("dominoInvite");params.delete("dominoRoom");const query=params.toString();history.replaceState({}, "", location.pathname+(query?"?"+query:"")+location.hash)}
async function processDominoDeepLink(){const params=new URLSearchParams(location.search),inviteId=params.get("dominoInvite"),roomCode=params.get("dominoRoom");if(!inviteId&&!roomCode)return false;if(deepLinkProcessing)return true;deepLinkProcessing=true;try{if(panel()?.closest(".hidden")){const nav=document.querySelector('[data-go="lounge"]');if(nav){openingDeepLink=true;nav.click();openingDeepLink=false}}if(!panel())return false;if(inviteId){const d=await api("/api/domino/invites/"+encodeURIComponent(inviteId)+"/accept",{});code=d.code;game=d.state;ver=d.version||0;minimized=false;try{localStorage.setItem("dominoActiveRoom",code)}catch{}clearDominoDeepLink();draw();await lobby();$("domGame").scrollIntoView({behavior:"smooth",block:"center"});return true}if(roomCode){await open(roomCode.toUpperCase(),true);clearDominoDeepLink();await lobby();return true}return false}finally{openingDeepLink=false;deepLinkProcessing=false}}
async function enableDominoNotifications(){try{const state=await api("/api/state");if(!state.session){alert("سجل الدخول الأول.");return}if(!("Notification"in window)||!("PushManager"in window)||!("serviceWorker"in navigator)){alert("المتصفح لا يدعم إشعارات الخلفية.");return}const permission=await Notification.requestPermission();if(permission!=="granted"){alert("اسمح بالإشعارات من إعدادات المتصفح.");return}const config=await api("/api/push/config");const raw=atob(String(config.publicKey).replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-String(config.publicKey).length%4)%4));const key=Uint8Array.from(raw,c=>c.charCodeAt(0));const reg=await navigator.serviceWorker.ready;let sub=await reg.pushManager.getSubscription();if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});await api("/api/push/subscribe",{subscription:sub.toJSON()});alert("تم تفعيل إشعارات الدومينو على هذا الجهاز.");}catch(e){alert(e.message||"تعذر تفعيل الإشعارات.");}}
async function poll(force=false){if(!code||busy||(!force&&document.hidden))return;busy=true;try{const d=await api("/api/domino/rooms/"+code);if(d.version!==ver){ver=d.version;game=d.state;draw()}}catch(e){if(e.message.includes("غير موجودة")||e.message.includes("انتهت")){code="";if(game?.status!=="finished")game=null;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw()}}finally{busy=false}}
function dominoFeedback(message){const root=$("domGame");if(!root)return;let box=root.querySelector(".dom-feedback");if(!box){box=document.createElement("div");box.className="dom-feedback";root.prepend(box)}box.textContent=message;box.hidden=false;clearTimeout(box._hideTimer);box._hideTimer=setTimeout(()=>{box.hidden=true},4500)}
async function act(op,data){if(actionBusy)return;actionBusy=true;try{unlockDominoAudio();const d=await api("/api/domino/rooms/"+code+"/"+op,data||{});if(d.ended||d.deleted){code="";game=null;minimized=false;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw();await lobby()}else{game=d.state||game;ver=d.version||ver+1;draw();if(game?.status==="finished")lobby().catch(()=>{})}}catch(e){dominoFeedback(e.message||"تعذر تنفيذ الحركة؛ حاول مرة أخرى.");poll()}finally{actionBusy=false}}

let voiceRoom="",voiceMicStream=null,voicePeers=new Map(),voiceSignalCursor=0,voicePolling=false,voiceMuted=true,voiceStarted=false,voiceUnlocked=false,voiceIceServers=[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun.cloudflare.com:3478"}],voiceIceReady=false,voiceIceLoading=false;
function voiceStatus(message){const el=document.querySelector("[data-voice-status]");if(el)el.textContent=message}
function voiceSend(toPlayerId,type,payload={}){if(!code)return Promise.reject(Error("لا توجد غرفة صوت نشطة"));return api("/api/domino/rooms/"+code+"/voice",{toPlayerId:String(toPlayerId),type,payload}).catch(error=>{voiceStatus("تعذر إرسال إشارة الصوت ("+type+"): "+(error.message||"تحقق من الاتصال"));throw error});}
function voiceClosePeer(id,notify=false){const peer=voicePeers.get(String(id));if(!peer)return;if(notify)voiceSend(id,"bye",{});try{peer.pc.close()}catch{}if(peer.audio){peer.audio.pause();peer.audio.srcObject=null;peer.audio.remove()}voicePeers.delete(String(id))}
function voiceStop(){for(const id of [...voicePeers.keys()])voiceClosePeer(id);if(voiceMicStream){voiceMicStream.getTracks().forEach(t=>t.stop());voiceMicStream=null}voiceRoom="";voiceStarted=false;voicePolling=false;voiceSignalCursor=0;voiceStatus("الفويس شات متوقف")}
function voiceCreatePeer(player){
 const id=String(player.id);if(voicePeers.has(id))return voicePeers.get(id);
 const pc=new RTCPeerConnection({iceServers:voiceIceServers,iceCandidatePoolSize:4});
 const transceiver=pc.addTransceiver("audio",{direction:"sendrecv"});
 const audio=new Audio();audio.autoplay=true;audio.playsInline=true;audio.volume=1;audio.muted=voiceMuted||document.hidden;audio.setAttribute("playsinline","");audio.setAttribute("webkit-playsinline","");audio.dataset.dominoVoicePlayer=id;audio.style.display="none";document.body.append(audio);
 const record={pc,transceiver,audio,remoteSet:false,candidates:[],restarting:false,remoteTrack:null};voicePeers.set(id,record);
 pc.ontrack=e=>{
  const track=e.track;record.remoteTrack=track;
  audio.srcObject=e.streams?.[0]||new MediaStream([track]);
  const playRemote=()=>{if(voiceUnlocked&&!voiceMuted&&!document.hidden)audio.play().then(()=>voiceStatus("صوت "+player.name+" شغال • استقبال الصوت متاح")).catch(()=>voiceStatus("اضغط «تشغيل صوت اللاعبين» للسماح بالسماع"));else voiceStatus("وصل مسار صوت "+player.name+"؛ اضغط «تشغيل صوت اللاعبين» للسماع")};
  if(track){track.onunmute=playRemote;track.onmute=()=>voiceStatus("مسار صوت "+player.name+" اتوقف مؤقتًا");}
  if(!track?.muted)playRemote();
 };
 audio.onplaying=()=>{if(!voiceMuted&&!document.hidden)voiceStatus("السماعة شغالة • استقبال صوت اللاعبين مفعّل")};
 audio.onerror=()=>voiceStatus("تعذر تشغيل صوت اللاعبين على هذا الجهاز");
 pc.onicecandidate=e=>{if(e.candidate)voiceSend(id,"candidate",e.candidate.toJSON?e.candidate.toJSON():e.candidate).catch(()=>{})};
 pc.onconnectionstatechange=()=>{if(pc.connectionState==="connected")voiceStatus("اتصال الشبكة مع "+player.name+" متصل • "+(record.remoteTrack&&!record.remoteTrack.muted?"مسار الاستقبال وصل":"في انتظار وصول صوت الطرف الآخر"));else if(pc.connectionState==="disconnected")voiceStatus("اتصال الصوت مع "+player.name+" انقطع مؤقتًا؛ جاري إعادة المحاولة");else if(pc.connectionState==="failed")voiceStatus("فشل مسار الصوت مع "+player.name+"؛ جاري إعادة بناء الاتصال")};
 pc.oniceconnectionstatechange=()=>{if(pc.iceConnectionState==="failed"&&String(window.__dominoPlayerId||"").localeCompare(id)<0&&!record.restarting){record.restarting=true;(async()=>{try{pc.restartIce();const offer=await pc.createOffer({iceRestart:true});await pc.setLocalDescription(offer);await voiceSend(id,"offer",pc.localDescription.toJSON());}catch(error){voiceStatus("تعذر تجديد اتصال الصوت مع "+player.name)}finally{record.restarting=false}})()}};
 if(voiceMicStream){const track=voiceMicStream.getAudioTracks()[0];if(track)transceiver.sender.replaceTrack(track).catch(()=>voiceStatus("المايك مفتوح لكن تعذر ربطه مع "+player.name))}
 return record;
}
async function voiceOfferIfNeeded(player){
 const id=String(player.id),me=String(window.__dominoPlayerId||"");
 if(me.localeCompare(id)>=0)return;
 const record=voiceCreatePeer(player);if(record.offered||record.offering)return;record.offering=true;
 try{const offer=await record.pc.createOffer();await record.pc.setLocalDescription(offer);await voiceSend(id,"offer",record.pc.localDescription.toJSON());record.offered=true}
 catch{record.offered=false;voiceStatus("تعذر بدء اتصال الصوت؛ ستتم إعادة المحاولة")}finally{record.offering=false}
}
async function voiceHandleSignal(signal,players){
 const id=String(signal.fromPlayerId),player=players.find(p=>String(p.id)===id);if(!player)return;
 if(signal.type==="bye"){voiceClosePeer(id);return}
 const record=voiceCreatePeer(player),pc=record.pc;
 try{
  if(signal.type==="offer"){
   await pc.setRemoteDescription(new RTCSessionDescription(signal.payload));record.remoteSet=true;
   for(const c of record.candidates.splice(0))try{await pc.addIceCandidate(new RTCIceCandidate(c))}catch{}
   const answer=await pc.createAnswer();await pc.setLocalDescription(answer);await voiceSend(id,"answer",pc.localDescription.toJSON());
  }else if(signal.type==="answer"){
   if(pc.signalingState==="have-local-offer"){await pc.setRemoteDescription(new RTCSessionDescription(signal.payload));record.remoteSet=true;for(const c of record.candidates.splice(0))try{await pc.addIceCandidate(new RTCIceCandidate(c))}catch{}}
  }else if(signal.type==="candidate"){
   if(record.remoteSet&&pc.remoteDescription)await pc.addIceCandidate(new RTCIceCandidate(signal.payload));else record.candidates.push(signal.payload);
  }
 }catch{voiceStatus("فيه مشكلة في اتصال الصوت")}
}
async function voicePollSignals(players){
 if(!code||voicePolling||document.hidden||!voiceStarted)return;voicePolling=true;
 try{const data=await api("/api/domino/rooms/"+code+"/voice?after="+voiceSignalCursor);for(const signal of data.signals||[]){voiceSignalCursor=Math.max(voiceSignalCursor,Number(signal.id)||0);await voiceHandleSignal(signal,players)}}catch(error){voiceStatus("تعذر تحديث اتصال الصوت: "+(error.message||"تحقق من الشبكة"))}finally{voicePolling=false}
}
async function voiceLoadIceServers(){
 if(voiceIceReady||voiceIceLoading||!code)return;voiceIceLoading=true;
 try{const data=await api("/api/domino/rooms/"+code+"/ice");if(Array.isArray(data.iceServers)&&data.iceServers.length){voiceIceServers=data.iceServers;voiceIceReady=true;voiceStatus("تم تجهيز اتصال الصوت عبر STUN/TURN")}}
 catch(error){voiceIceReady=true;voiceStatus((error.message||"تعذر تجهيز TURN")+"؛ سيُجرّب الاتصال المباشر عبر STUN")}
 finally{voiceIceLoading=false}
}
function voiceSync(state){
 if(!state||state.status!=="playing"){if(voiceRoom)voiceStop();return}
 if(voiceRoom!==code){voiceStop();voiceRoom=code;voiceStarted=true}
 if(!voiceIceReady){if(!voiceIceLoading)voiceLoadIceServers().then(()=>{if(voiceRoom===code&&voiceStarted)voiceSync(state)});return}
 const me=String(window.__dominoPlayerId||"");
 for(const player of state.players||[]){if(String(player.id)===me)continue;voiceCreatePeer(player);voiceOfferIfNeeded(player)}
 for(const id of [...voicePeers.keys()])if(!(state.players||[]).some(p=>String(p.id)===id))voiceClosePeer(id);
 if(voiceStarted){voiceStatus(voiceMicStream?(voiceMuted?"المايك مفتوح • شغّل صوت اللاعبين للسماع":"المايك مفتوح • السماعة شغالة • إرسال واستقبال"):(voiceMuted?"المايك مقفول والسماعة مكتومة • اضغط تشغيل صوت اللاعبين":"المايك مقفول • استقبال صوت اللاعبين شغال"));voicePollSignals(state.players||[])}
}
async function voiceToggleMic(){
 voiceUnlocked=true;
 if(!game||game.status!=="playing")throw Error("الفويس شات متاح أثناء المباراة فقط.");
 if(voiceMicStream){for(const track of voiceMicStream.getTracks())track.stop();voiceMicStream=null;for(const p of voicePeers.values())await p.transceiver.sender.replaceTrack(null).catch(()=>{});voiceStatus("المايك مقفول • استقبال صوت اللاعبين ما زال يعمل");return}
 // Opening the microphone is an explicit user gesture: unlock incoming audio too.
 if(voiceMuted)await voiceToggleMute();
 if(!navigator.mediaDevices?.getUserMedia)throw Error("المتصفح لا يدعم المايك. افتح اللعبة من رابط HTTPS.");
 voiceMicStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
 const track=voiceMicStream.getAudioTracks()[0];
 if(!track)throw Error("المتصفح لم يوفر مسار صوت من المايك.");
 track.enabled=true;
 const attached=[];
 for(const [id,p] of voicePeers){
  try{p.transceiver.direction="sendrecv";await p.transceiver.sender.replaceTrack(track);attached.push(id)}
  catch(error){voiceStatus("المايك شغال محليًا لكن تعذر إرساله للاعب "+id+": "+(error.message||"خطأ اتصال"))}
 }
 voiceStatus("المايك مفتوح • إرسال إلى "+attached.length+" لاعب • استقبال الصوت مفعّل");

}
async function voiceToggleMute(){voiceMuted=!voiceMuted;voiceUnlocked=!voiceMuted;const attempts=[];for(const p of voicePeers.values()){p.audio.muted=voiceMuted;p.audio.volume=1;if(!voiceMuted&&!document.hidden&&p.audio.srcObject)attempts.push(p.audio.play())}const b=document.querySelector("[data-voice-mute]");if(b)b.textContent=voiceMuted?"🔊 تشغيل صوت اللاعبين":"🔇 كتم صوت اللاعبين";if(voiceMuted)voiceStatus("صوت اللاعبين مكتوم");else{const results=await Promise.allSettled(attempts);voiceStatus(results.some(x=>x.status==="rejected")?"تعذر تشغيل صوت أحد اللاعبين؛ راجع إذن الصوت في المتصفح":"السماعة مفتوحة • جاري استقبال صوت اللاعبين")} }

async function leaveRoom(){if(!code)throw Error("مفيش غرفة مفتوحة للخروج منها.");const roomCode=code;voiceStop();const d=await api("/api/domino/rooms/"+roomCode+"/leave",{});code="";game=null;minimized=false;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw();await lobby();if(d.deleted||d.ended)alert("تم الخروج وحذف الغرفة.");else alert("تم الخروج من الغرفة وتحرير مقعدك.");}
document.addEventListener("click",async e=>{const b=e.target.closest("button");if(!b)return;if(b.id==="domCreate"||b.id==="domJoin"||b.dataset.join||b.dataset.accept!==undefined){unlockDominoAudio();requestDominoFullscreen()}if(b.dataset.count){document.querySelectorAll("[data-count]").forEach(x=>x.classList.toggle("on",x===b));return}if(b.dataset.mode){document.querySelectorAll("[data-mode]").forEach(x=>x.classList.toggle("on",x===b));return}try{if(b.hasAttribute("data-voice-mic")){await voiceToggleMic();draw()}else if(b.hasAttribute("data-voice-mute")){await voiceToggleMute()}else if(b.hasAttribute("data-audio-toggle")){audioEnabled=!audioEnabled;try{localStorage.setItem("dominoAudioEnabled",audioEnabled?"on":"off")}catch{}if(audioEnabled){unlockDominoAudio();dominoTone(660,.1,"triangle")}draw()}else if(b.id==="dominoNotify"){await enableDominoNotifications()}else if(b.id==="domReset"){if(!confirm("تأكيد حذف كل غرف الدومينو والدعوات المعلقة فقط؟ نقاط الموظفين وأبطال الشهور ستظل محفوظة."))return;const result=await api("/api/domino/reset",{});code="";game=null;minimized=false;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw();await lobby();alert(result.message||"تم تصفير اللعبة.")}else if(b.id==="domInviteSend"){const toPlayerId=$("domChallenge").value;if(!toPlayerId)throw Error("اختار الموظف أو الأدمن الأول.");const sent=await api("/api/domino/invite",{toPlayerId});alert("تم إرسال الدعوة إلى "+sent.recipientName+" 🎲");await lobby()}else if(b.dataset.accept){const accepted=await api("/api/domino/invites/"+b.dataset.accept+"/accept",{});code=accepted.code;game=accepted.state;ver=accepted.version;draw();await lobby()}else if(b.dataset.reject){await api("/api/domino/invites/"+b.dataset.reject+"/reject",{});await lobby()}else if(b.hasAttribute("data-close")){minimized=true;draw();}else if(b.hasAttribute("data-exit")){if(confirm("الخروج سينهي المباراة لكل اللاعبين ولن تُحتسب نقاط. متأكد؟"))await leaveRoom()}else if(b.hasAttribute("data-finish")){if(confirm("إنهاء المباراة للجميع؟ لن تُحتسب نقاط لهذه المباراة."))await act("finish",{})}else if(b.id==="domCreate"){const count=Number(document.querySelector("[data-count].on").dataset.count),mode=document.querySelector("[data-mode].on").dataset.mode;if(count!==4&&mode==="teams")throw Error("نظام الفرق يحتاج أربعة لاعبين");const inviteIds=[...$("domInviteChecks").querySelectorAll('input[type="checkbox"]:checked')].map(x=>x.value==="admin"?"admin":Number(x.value));const d=await api("/api/domino/rooms",{playerCount:count,mode,inviteIds});await lobby();await open(d.code,false);await lobby()}else if(b.id==="domJoin"){const c=$("domCode").value.trim().toUpperCase();await open(c,true)}else if(b.dataset.join)await open(b.dataset.join,true);else if(b.hasAttribute("data-start"))await act("start",{});else if(b.dataset.team!==undefined)await act("team",{team:Number(b.dataset.team)});else if(b.hasAttribute("data-cancel-side")){selectedDominoTileId="";draw()}else if(b.dataset.playSide){if(!selectedDominoTileId)throw Error("اختار الحجر الأول.");const tileId=selectedDominoTileId;selectedDominoTileId="";await act("action",{type:"play",tileId,side:b.dataset.playSide})}else if(b.dataset.tile){const tile=(game?.hands?.[window.__dominoPlayerId]||[]).find(t=>String(t.id)===String(b.dataset.tile));if(!tile)throw Error("الحجر ده مش موجود في إيدك.");const leftEdge=game?.board?.[0]?.left,rightEdge=game?.board?.[game.board.length-1]?.right,canLeft=game?.board?.length&&(tile.a===leftEdge||tile.b===leftEdge),canRight=game?.board?.length&&(tile.a===rightEdge||tile.b===rightEdge);if(game?.board?.length&&!canLeft&&!canRight){dominoFeedback("الحجر ده مش راكب على أي طرف؛ اختار حجر تاني.");return}if(canLeft&&canRight){selectedDominoTileId=String(tile.id);draw();return}selectedDominoTileId="";await act("action",{type:"play",tileId:b.dataset.tile,side:canLeft?"left":"right"})}else if(b.hasAttribute("data-draw"))await act("action",{type:"draw"});else if(b.hasAttribute("data-pass"))await act("action",{type:"pass"});else if(b.hasAttribute("data-leave")){await leaveRoom()}else if(b.hasAttribute("data-new")){code="";game=null;minimized=false;try{localStorage.removeItem("dominoActiveRoom")}catch{}draw();await lobby()}else if(b.dataset.copy){await navigator.clipboard.writeText(b.dataset.copy);b.textContent="اتنسخ ✓"}}catch(err){dominoFeedback(err.message||"تعذر تنفيذ الحركة.")}});
document.addEventListener("click",e=>{if(!openingDeepLink&&e.target.closest('[data-go="lounge"]'))setTimeout(async()=>{ensure();try{await lobby();if(!await processDominoDeepLink())await restoreRoom()}catch{}},100)});
let resumeInProgress=false,lastResumeAt=0;
async function resumeDominoSession(source="resume"){
 if(document.hidden||resumeInProgress||Date.now()-lastResumeAt<700)return;
 resumeInProgress=true;lastResumeAt=Date.now();
 try{
  if(audioEnabled&&audioContext&&audioContext.state==="suspended")await audioContext.resume().catch(()=>{});
  if(voiceMicStream)for(const track of voiceMicStream.getAudioTracks())if(track.readyState==="live")track.enabled=true;
  for(const p of voicePeers.values()){
   p.audio.muted=voiceMuted;
   if(!voiceMuted&&p.audio.srcObject)await p.audio.play().catch(()=>voiceStatus("اضغط تشغيل صوت اللاعبين لاستعادة الصوت"));
  }
  if(code){
   await poll(true);
   if(game?.status==="playing"){
    voiceSync(game);
    if(voiceStarted)await voicePollSignals(game.players||[]);
   }
  }else if(source!=="focus")await restoreRoom();
 }catch(error){voiceStatus("رجعنا للعبة، لكن تحديث الاتصال اتأخر؛ جاري المحاولة تلقائيًا")}
 finally{resumeInProgress=false}
}
document.addEventListener("visibilitychange",()=>{
 if(document.hidden){
  try{if("speechSynthesis"in window)speechSynthesis.cancel()}catch{}
  try{if(audioContext&&audioContext.state==="running")audioContext.suspend()}catch{}
  for(const p of voicePeers.values()){p.audio.muted=true;try{p.audio.pause()}catch{}}
  if(voiceMicStream)for(const track of voiceMicStream.getAudioTracks())track.enabled=false;
 }else resumeDominoSession("visibility");
});
window.addEventListener("pageshow",()=>resumeDominoSession("pageshow"));
window.addEventListener("focus",()=>resumeDominoSession("focus"));
window.addEventListener("online",()=>resumeDominoSession("online"));
document.addEventListener("resume",()=>resumeDominoSession("resume"));
function boot(){ensure();lobby().then(async()=>{if(!await processDominoDeepLink())await restoreRoom()}).catch(()=>{});setInterval(()=>{if(!panel())ensure();if(panel()&&(location.search.includes("dominoInvite=")||location.search.includes("dominoRoom="))&&!deepLinkProcessing)lobby().then(processDominoDeepLink).catch(()=>{});if(panel()&&!panel().closest(".hidden")&&code&&!minimized){poll();updateTurnCountdown();maybeAutoPlayOnTimeout()}},1100);setInterval(()=>{if(panel()&&!panel().closest(".hidden")&&(!code||minimized))lobby().catch(()=>{})},9000)}
setInterval(()=>{if(voiceStarted&&game?.status==="playing")voicePollSignals(game.players||[])},750);
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot();
})();