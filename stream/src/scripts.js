// The pages' own scripts. Everything people typed is put on the page through h(), which escapes it.
export const SCRIPTS = {
common: String.raw`
const $=(q,e=document)=>e.querySelector(q),$$=(q,e=document)=>[...e.querySelectorAll(q)];
const h=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const key=location.pathname.split('/').pop();
async function api(p,b){let r;try{r=await fetch('/api/'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)})}catch{throw Error('No connection. Please try again.')}
const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(Error(j.error||'Something went wrong. Please try again.'),{status:r.status});return j}
const day=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const time=t=>{const[a,b]=t.split(':').map(Number);return(a%12||12)+(b?':'+String(b).padStart(2,'0'):'')+(a<12?'am':'pm')};
const wa=t=>'https://wa.me/?text='+encodeURIComponent(t);
const steps=l=>'<ul class="steps">'+l.map(s=>'<li><span class="i '+s.state+'">'+({done:'Done',waiting:'To do',stop:'Stop'})[s.state]+'</span><span><b>'+h(s.title)+'</b>'+h(s.detail)+'</span></li>').join('')+'</ul>';
const people=(l,name)=>l.length?'<div class="people">'+l.map(p=>'<label class="o"><input type="checkbox" name="'+name+'" value="'+h(p.id)+'"'+(p.picked?' checked':'')+'><span>'+h(p.name)+(p.under18?' <span class="m">(under 18)</span>':'')+'</span><span class="tag '+(p.answer==='yes'?'':'no')+'">'+(p.answer==='yes'?'Yes':'Said no')+'</span></label>').join('')+'</div>':'<p class="box">Nobody has answered yet.</p>';
const short=e=>e.status===409&&/only \d+ player/.test(e.message)&&confirm(e.message+' Is the team really playing with fewer than 11?');
const picked=(e,name)=>$$('input[name="'+name+'"]:checked',e).map(i=>i.value);
document.addEventListener('click',async e=>{const b=e.target.closest('[data-copy]');if(!b)return;const was=b.textContent;try{await navigator.clipboard.writeText(b.dataset.copy);b.textContent='Copied'}catch{b.textContent='Press and hold the link to copy it'}setTimeout(()=>b.textContent=was,2500)});
`,
join: String.raw`
const kind=location.pathname.split('/')[1],f=$('#f');let info;
api('join/'+kind+'/'+key).then(i=>{info=i;$('#who').textContent=i.home?'For anyone playing for Newby Hall in '+i.season+'. Your answer covers all our home matches this season.'
:'For '+i.club+' players: '+i.match.team+' v '+i.match.opposition+' at Newby Hall, '+day(i.match.date)+', '+time(i.match.start)+'.';$('#sc').hidden=i.home}).catch(e=>{f.hidden=true;$('#who').textContent=e.message});
const val=n=>f.elements[n].value;
f.addEventListener('change',()=>{const u=val('u')==='yes',y=val('a')==='yes';$('#kid').hidden=!u;$('#par').hidden=!u;$('#chl').hidden=!u;$('#yes').hidden=!y;$('.w').textContent=u?'my child':'me';
$('#nl').textContent=u?'Your child’s first name and surname':val('u')?'Your first name and surname':'Player’s first name and surname'});
f.onsubmit=async e=>{e.preventDefault();const er=$('.err',f),b=$('button',f);er.textContent='';b.disabled=true;
try{const r=await api('join/'+kind+'/'+key,{name:$('#n').value,under18:val('u')==='yes',parent:$('#p').value,relation:$('#r').value,answer:val('a'),read:$('#rd').checked,child:$('#ch').checked,scope:info&&info.home?'season':val('s')});
f.hidden=true;const d=$('#done');d.hidden=false;d.innerHTML='<div class="state '+(r.answer==='yes'?'go':'')+'"><b>'+(r.answer==='yes'?'Thanks, that’s recorded as a yes':'Thanks, that’s recorded as a no')+'</b>'+(r.answer==='yes'?'You can change your mind at any time.':'Any match you play in won’t be streamed. You don’t need to do anything else.')+'</div>'
+(r.link?'<h2>Keep this private link</h2><p>Use it to change your answer. Anyone who has it could do the same, so don’t post it in the team chat.</p><a class="link" href="'+h(r.link)+'">'+h(r.link)+'</a><button class="s" data-copy="'+h(r.link)+'">Copy the link</button>':'<p>This updates the answer already held under this name. To change it again, use the private link from the first time, or email newbyhallcricketclub@gmail.com.</p>')
+'<p><button class="s" id="again">Answer for someone else</button></p>';$('#again').onclick=()=>location.reload();scrollTo(0,0)}
catch(x){er.textContent=x.message}b.disabled=false};
`,
change: String.raw`
const draw=p=>{$('#app').innerHTML='<h1>'+(p.under18?h(p.name)+'’s answer':'Your answer, '+h(p.name))+'</h1><div class="state '+(p.answer==='yes'?'go':'')+'"><b>'+(p.answer==='yes'?'Yes to being streamed':'No to being streamed')+'</b>'+(p.whole?'For all '+h(p.season)+' matches at Newby Hall.':'For one match.')+' Last updated '+h(p.updated)+'.</div>'
+(p.answer==='yes'?'<p>If you change this to no, any match you’re playing in won’t be streamed. If it’s on now, the picture will be hidden within a few seconds.</p><button class="d" id="c">Change to no</button>':'<p>Please <a href="/privacy">read how the stream works</a> before changing this to yes.'+(p.under18?' Only a parent or carer should do this, after talking to their child.':'')+'</p><button id="c">Change to yes</button>')
+'<p class="err" role="alert"></p><p class="m">To have your record deleted, or footage taken down, email newbyhallcricketclub@gmail.com.</p>';
$('#c').onclick=async e=>{e.target.disabled=true;try{draw(await api('answer/'+key,{answer:p.answer==='yes'?'no':'yes'}))}catch(x){$('.err').textContent=x.message;e.target.disabled=false}}};
api('answer/'+key).then(draw).catch(e=>$('#app').innerHTML='<p>'+h(e.message)+'</p>');
`,
captain: String.raw`
let d;const app=$('#app');
const msg=()=>'Newby Hall CC would like to live stream our match on '+day(d.match.date)+'. Everyone playing needs to say yes or no here, it takes 30 seconds: '+d.join+' Under 18? Please send it to your parent or carer to answer.';
function draw(){const m=d.match,ok=d.permission==='agreed';
app.innerHTML='<h1>Can we stream our match?</h1><p class="lead">'+h(m.team)+' v '+h(m.opposition)+' at Newby Hall, '+day(m.date)+', '+time(m.start)+'.</p>'
+(!ok?'<p>We’d like to show the match live on YouTube and our website, with the score on screen. We’ll only do it if your club and everyone playing is happy.</p>'+(d.permission==='objected'?'<div class="state"><b>You’ve said no</b>We won’t stream this match. If that changes, you can answer again below.</div>':'')
+(d.late?'<p class="box"><b>The deadline has passed.</b> We needed your answer by '+h(d.deadline)+', so this match won’t be streamed. You don’t need to do anything.</p>':'<p class="box">Please answer by <b>'+h(d.deadline)+'</b>. That’s 48 hours before the start, which the ECB asks for.</p>')
+'<form id="pf"><h2>1. Your club’s permission</h2><p>Read our <a href="/policy" target="_blank">streaming policy</a> and <a href="/privacy" target="_blank">privacy notice</a> first.</p><label class="f" for="n">Your name</label><input type="text" id="n" autocomplete="name" value="'+h(d.name)+'"><label class="f" for="r">Your role</label><input type="text" id="r" placeholder="For example, 2nd XI captain" value="'+h(d.role)+'">'
+'<label class="o"><input type="checkbox" id="au"><span>I can give permission for '+h(m.opposition)+'</span></label><p class="err" role="alert"></p><button value="agreed">Yes, you can stream it</button><button class="d" value="objected">No, please don’t</button></form><p class="m">Next, you’ll get a link for your players. You can come back to this page at any time.</p>'
:'<h2>1. Your club’s permission</h2><p>'+h(d.name)+' ('+h(d.role)+') said yes. Thank you.</p><button class="s t" id="undo">Change to no</button>'
+'<h2>2. Ask your players</h2><p>Send this to your team chat. Each adult answers for themselves, and a parent or carer answers for anyone under 18. It can cover the whole season, so some may have answered already.</p><a class="b" target="_blank" rel="noopener" href="'+h(wa(msg()))+'">Send on WhatsApp</a><button class="s" data-copy="'+h(msg())+'">Copy the message</button>'
+'<h2>3. Tick who’s playing</h2><p>Do this once your team’s picked. If it changes, come back and update it before the toss.</p><form id="tf">'+people(d.players,'pl')+'<button class="s t" type="button" id="re">Refresh the list</button><label class="f" for="ms">How many of your players aren’t on the list yet?</label><input type="number" id="ms" min="0" max="15" inputmode="numeric" value="'+(d.confirmed?d.missing:'')+'"><p class="m">Put 0 if everyone is.</p><p class="err" role="alert"></p><button>Confirm the team</button></form>'
+'<h2>Where things are</h2>'+steps(d.steps)+(d.confirmed?'<p class="m">Team last confirmed '+h(d.confirmed)+'.</p>':'')+'<p>If you give a “no” by mistake or have a question, contact whoever sent you this link.</p>');
const pf=$('#pf');if(pf)pf.onsubmit=async e=>{e.preventDefault();await go({do:'permission',answer:e.submitter.value,name:$('#n').value,role:$('#r').value,authority:$('#au').checked},pf)};
const tf=$('#tf');if(tf){tf.onsubmit=async e=>{e.preventDefault();await go({do:'team',players:picked(tf,'pl'),missing:$('#ms').value},tf)};
$('#re').onclick=async()=>{const keep=picked(tf,'pl'),n=$('#ms').value;d=await api('captain/'+key);d.players.forEach(p=>p.picked=keep.includes(p.id));draw();$('#ms').value=n;$('#tf').scrollIntoView()};
$('#undo').onclick=()=>confirm('Tell Newby Hall not to stream this match?')&&go({do:'permission',answer:'objected',name:d.name,role:d.role},app)}}
async function go(b,el){const er=$('.err',el);er.textContent='';try{d=await api('captain/'+key,b);draw();if(b.do==='permission')scrollTo(0,0)}catch(x){if(!b.short&&short(x))return go({...b,short:true},el);er.textContent=x.message}}
api('captain/'+key).then(x=>{d=x;draw()}).catch(e=>app.innerHTML='<p>'+h(e.message)+'</p>');
`,
admin: String.raw`
let d,fx=null;const app=$('#app'),open=new Set();
const first=async()=>{try{d=await api('admin');$('#login').hidden=true;d.matches.filter(m=>m.is_today).forEach(m=>open.add(m.id));draw()}catch(e){if(e.status===401){$('#login').hidden=false;app.innerHTML=''}else app.innerHTML='<p class="err">'+h(e.message)+'</p>'}};
$('#lf').onsubmit=async e=>{e.preventDefault();try{await api('login',{email:$('#em').value});$('#lf').hidden=true;$('#cf').hidden=false;$('#co').focus()}catch(x){$('.err',e.target).textContent=x.message}};
$('#cf').onsubmit=async e=>{e.preventDefault();try{await api('verify',{email:$('#em').value,code:$('#co').value});first()}catch(x){$('.err',e.target).textContent=x.message}};
const ask=m=>'Hi, it’s Newby Hall CC. We’d like to live stream our match on '+day(m.date)+' ('+m.team+' v '+m.opposition+'). We’ll only do it if your club and all your players are happy, and we need an answer by '+m.deadline+'. Could you or your secretary use this link? It explains everything and gives you a short form to send to your players: '+m.captain;
const off=(m,k,t)=>'<form data-off="'+k+'"><h3>'+t+'</h3><div class="two"><div><label class="f" for="'+k+m.id+'">Answer</label><select id="'+k+m.id+'" name="v">'+[['','Not recorded'],['agreed','Agreed'],...(k==='umpires'?[['none','None appointed (players umpire)']]:[]),['objected','Objected']].map(o=>'<option value="'+o[0]+'"'+(m[k]===o[0]?' selected':'')+'>'+o[1]+'</option>').join('')+'</select></div><div><label class="f" for="'+k+'n'+m.id+'">Who, and how they told you</label><input type="text" id="'+k+'n'+m.id+'" name="n" value="'+h(m[k+'_note'])+'"></div></div><button class="s t">Save</button></form>';
const label=m=>m.check.go?['done','Go']:m.check.blocked?['stop','No']:m.past?['','Past']:m.check.ready?['done','Ready']:['','To do'];
const box=m=>{const l=label(m),c=m.check;return'<details class="match" data-id="'+h(m.id)+'"'+(open.has(m.id)?' open':'')+'><summary><span>'+h(m.team)+' v '+h(m.opposition)+'<small>'+day(m.date)+', '+time(m.start)+'</small></span><span class="i '+l[0]+'">'+l[1]+'</span></summary><div>'
+'<div class="state '+(c.go?'go':c.blocked?'no':'')+'"><b>'+(c.go?'Cleared to stream':c.blocked?'Don’t stream this match':c.ready?'Everything’s agreed':'Not cleared yet')+'</b>'+(c.go?'The overlay is showing the picture.':c.blocked?'See the steps marked Stop.':c.ready?'Do the toss check on the day to start the picture.':'Finish the steps marked To do. The first ones are due by '+h(m.deadline)+'.')+'</div>'+steps(c.steps)
+(m.past?'':(m.is_today&&c.ready&&!c.go?'<form data-toss><h3>Check at the toss</h3><label class="o"><input type="checkbox" name="c1"><span>Both captains say their teams haven’t changed, or I’ve updated them here</span></label><label class="o"><input type="checkbox" name="c2"><span>Nobody has changed their mind, including the umpires and scorers</span></label><label class="o"><input type="checkbox" name="c3"><span>The notice is up at the ground</span></label><button>Clear the stream</button></form>':'')
+(m.stopped?'<button data-do="resume">Remove the stop</button>':'<button class="d" data-do="stop">'+(c.go?'Stop the stream now':'Don’t stream this match')+'</button>')
+'<details><summary>1. Ask '+h(m.opposition)+'</summary><div><p>'+(m.opp?h(m.opp_name)+' ('+h(m.opp_role)+') said '+(m.opp==='agreed'?'yes':'no')+'.':m.sent?'Sent, but they haven’t answered yet.':'Send this to their captain or secretary at least a week before.')+'</p><a class="b" target="_blank" rel="noopener" data-do="sent" href="'+h(wa(ask(m)))+'">Send on WhatsApp</a><button class="s" data-do="sent" data-copy="'+h(ask(m))+'">Copy the message</button></div></details>'
+'<details><summary>2. Umpires and scorers</summary><div><p>They need to agree by '+h(m.deadline)+'.</p>'+off(m,'umpires','Umpires')+off(m,'scorers','Scorers, both teams')+'</div></details>'
+'<details><summary>3. Our team</summary><div><form data-team>'+people(m.players,'pl')+'<label class="f" for="ms'+m.id+'">How many of our players aren’t on the list yet?</label><input type="number" id="ms'+m.id+'" name="ms" min="0" max="15" inputmode="numeric" value="'+(m.home_at?m.home_missing:'')+'"><p class="m">Put 0 if everyone is. Send anyone missing the season link at the bottom of this page.</p><button>Confirm our team</button></form></div></details>')
+'<details><summary>'+h(m.opposition)+' players ('+m.away.length+' answered)</summary><div>'+(m.away.length?'<ul>'+m.away.map(p=>'<li>'+h(p.name)+(p.under18?' (under 18)':'')+': <b>'+(p.answer==='yes'?'yes':'no')+'</b>'+(p.picked?', playing':'')+' <button class="s t" data-forget="'+h(p.id)+'" data-name="'+h(p.name)+'">Delete</button></li>').join('')+'</ul>':'<p>Nobody has answered yet.</p>')+'</div></details>'
+'<details><summary>Record for the league</summary><div><ul>'+m.log.map(l=>'<li>'+h(l.at)+': '+h(l.who)+'. '+h(l.what)+'.</li>').join('')+'</ul></div></details>'+(m.past||(m.is_today&&m.home_at)?'':'<button class="d t" data-do="remove">Remove this match</button>')+'</div></details>'};
function draw(){const up=d.matches.filter(m=>!m.past),old=d.matches.filter(m=>m.past);
app.innerHTML='<h1>Stream consents</h1><p class="err" role="alert" id="er"></p>'
+(d.league?'':'<div class="box"><p><b>Before the season:</b> check the league’s live streaming rules and tell them we plan to stream.</p><button class="t" data-league="1">We’ve told the league</button></div>')
+'<h2>Coming up</h2>'+(up.map(box).join('')||'<p>No matches yet. Add the first one below.</p>')
+'<h2>Add a match</h2>'+(fx===null?'<button class="s" id="fx">Choose from our home fixtures</button>':fx.length?'<div class="people">'+fx.map((f,i)=>'<p style="margin:10px 0">'+h(f.team)+' v '+h(f.opposition)+'<br><span class="m">'+day(f.date)+', '+time(f.start)+'</span><br><button class="s t" data-fx="'+i+'">Add</button></p>').join('')+'</div>':'<p>There aren’t any home fixtures on the website yet. Add the match by hand.</p>')
+'<details><summary>Add one by hand</summary><div><form id="add"><div class="two"><div><label class="f" for="ad">Date</label><input type="date" id="ad" min="'+d.today+'"></div><div><label class="f" for="as">Start</label><input type="time" id="as" value="13:00"></div><div><label class="f" for="at">Our team</label><input type="text" id="at" value="1st XI"></div><div><label class="f" for="ao">Opposition</label><input type="text" id="ao" placeholder="For example, Pateley Bridge"></div></div><button>Add the match</button></form></div></details>'
+'<h2>Our players, '+h(d.season)+'</h2><p>Send this once at the start of the season. '+d.home.filter(p=>p.answer==='yes').length+' have said yes and '+d.home.filter(p=>p.answer==='no').length+' have said no.</p>'
+(t=>'<a class="b" target="_blank" rel="noopener" href="'+h(wa(t))+'">Send on WhatsApp</a><button class="s" data-copy="'+h(t)+'">Copy the message</button>')('We’re hoping to live stream our home matches this season. If you might play for us, please say yes or no here, it takes 30 seconds: '+d.home_link+' Under 18? Please send it to your parent or carer to answer.')
+(d.home.length?'<details><summary>See everyone’s answers</summary><div><ul>'+d.home.map(p=>'<li>'+h(p.name)+(p.under18?' (under 18, answered by '+h(p.parent)+')':'')+': <b>'+(p.answer==='yes'?'yes':'no')+'</b>, '+h(p.updated)+' <button class="s t" data-forget="'+h(p.id)+'" data-name="'+h(p.name)+'">Delete</button></li>').join('')+'</ul></div></details>':'')
+(old.length?'<h2>Recent matches</h2>'+old.map(box).join(''):'')+'<h2>Documents</h2><p><a href="/policy">Policy</a>, <a href="/privacy">privacy notice</a> and <a href="/notice">notice for the ground</a></p><button class="s t" id="out">Log out</button>';
$('#add').onsubmit=e=>{e.preventDefault();send({do:'add',date:$('#ad').value,start:$('#as').value,team:$('#at').value,opposition:$('#ao').value})};
const b=$('#fx');if(b)b.onclick=async()=>{fx=(await api('admin/fixtures')).fixtures;draw()};
$('#out').onclick=async()=>{await api('logout',{});location.reload()}}
async function send(b){const inner=$$('.match').flatMap(m=>$$('details[open]>summary',m).map(s=>m.dataset.id+s.textContent));try{d=await api('admin',b);draw();$$('.match').forEach(m=>$$('details>summary',m).forEach(s=>{if(inner.includes(m.dataset.id+s.textContent))s.parentNode.open=true}));return true}catch(x){if(x.status===401)return first();if(!b.short&&short(x))return send({...b,short:true});const e=$('#er');e.textContent=x.message;e.scrollIntoView({block:'center'})}}
app.addEventListener('toggle',e=>{if(e.target.matches('.match'))open[e.target.open?'add':'delete'](e.target.dataset.id)},true);
app.addEventListener('submit',e=>{const m=e.target.closest('.match');if(!m)return;e.preventDefault();const f=e.target,x={match:m.dataset.id};
if(f.dataset.off)send({...x,do:'officials',which:f.dataset.off,value:f.elements.v.value,note:f.elements.n.value});
else if('team' in f.dataset)send({...x,do:'team',players:picked(f,'pl'),missing:f.elements.ms.value});
else if('toss' in f.dataset)send({...x,do:'toss',captains:f.elements.c1.checked,changes:f.elements.c2.checked,notice:f.elements.c3.checked})});
app.addEventListener('click',e=>{const b=e.target.closest('[data-do],[data-fx],[data-forget],[data-league]');if(!b)return;const s=b.dataset;
if(s.league)return send({do:'league',value:true});if(s.fx)return send({do:'add',...fx[s.fx]}).then(ok=>{if(ok){fx.splice(s.fx,1);draw()}});
if(s.forget)return confirm('Delete '+s.name+'’s record? Only do this if they’ve asked. They’ll need to answer again before a match they’re in can be streamed.')&&send({do:'forget',person:s.forget});
const x={match:b.closest('.match').dataset.id,do:s.do};
if(s.do==='stop'){const r=prompt('Why? This goes in the record.');if(r===null)return;x.reason=r}
if(s.do==='remove'&&!confirm('Remove this match and any answers given just for it?'))return;
if(s.do==='sent')setTimeout(()=>send(x),2700);else send(x)});
first();
`,
};
