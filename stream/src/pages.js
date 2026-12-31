import { SUMMARY } from './pack.js';
import { SCRIPTS } from './scripts.js';

const CSS = `@font-face{font-family:M;font-weight:400 600;src:url(/assets/text.woff) format("woff");font-display:swap}
@font-face{font-family:M;font-weight:700 900;src:url(/assets/bold.woff) format("woff");font-display:swap}
:root{--navy:#1B2759;--dark:#0D1433;--yellow:#FAB900;--cream:#F7F4EA;--ink:#161C36;--muted:#535C78;--line:#D9D6C8;--good:#1B6E3E;--bad:#A3231B}
*{box-sizing:border-box}body{margin:0;font:500 17px/1.6 M,system-ui,Arial,sans-serif;color:var(--ink);background:#fff;-webkit-text-size-adjust:100%}
.top{background:var(--navy);color:var(--cream);display:flex;align-items:center;gap:14px;padding:12px 20px;font-weight:700}.top img{width:44px;height:44px}
main{max-width:660px;margin:0 auto;padding:28px 20px 72px}main.wide{max-width:860px}
h1{font-size:30px;line-height:1.2;margin:0 0 12px;color:var(--navy)}h2{font-size:21px;line-height:1.3;margin:34px 0 8px;color:var(--navy)}h3{font-size:17px;margin:22px 0 6px}
p{margin:0 0 14px}.lead{font-size:19px}.m{color:var(--muted);font-size:15px}ul{padding-left:22px;margin:0 0 16px}li{margin:0 0 7px}a{color:var(--navy);text-decoration-color:var(--yellow);text-decoration-thickness:2px;text-underline-offset:3px}
label.f{display:block;font-weight:700;margin:16px 0 4px}input[type=text],input[type=email],input[type=date],input[type=time],input[type=number],select{font:inherit;width:100%;padding:12px;border:2px solid var(--muted);border-radius:6px;background:#fff;color:var(--ink);min-height:50px}
input[type=number]{width:110px}
.o{display:flex;gap:12px;align-items:flex-start;padding:11px 0;cursor:pointer}.o input{width:24px;height:24px;margin:2px 0 0;flex:none;accent-color:var(--navy)}
fieldset{border:0;padding:0;margin:18px 0}legend{font-weight:700;padding:0}
button,.b{font:700 17px/1.25 M,system-ui,Arial,sans-serif;display:inline-block;border:2px solid var(--navy);background:var(--navy);color:#fff;padding:13px 20px;border-radius:6px;cursor:pointer;text-decoration:none;text-align:center;margin:6px 8px 6px 0}
button.s,.b.s{background:#fff;color:var(--navy)}button.d{background:#fff;color:var(--bad);border-color:var(--bad)}button.t{padding:8px 12px;font-size:15px}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid var(--yellow);outline-offset:2px}
.err{color:var(--bad);font-weight:700;min-height:1.6em}.box{background:var(--cream);padding:16px 18px;margin:0 0 18px}.box>:last-child{margin-bottom:0}
.state{padding:18px;color:#fff;background:var(--navy);margin:0 0 20px}.state b{display:block;font-size:24px;line-height:1.25}.state.go{background:var(--good)}.state.no{background:var(--bad)}
.steps{list-style:none;padding:0;margin:0 0 18px;border-top:1px solid var(--line)}.steps li{display:flex;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);margin:0}.steps b{display:block}
.i{flex:none;width:92px;font-size:14px;font-weight:700;line-height:27px;height:27px;text-align:center;border-radius:4px;background:#E7E4D6;color:var(--ink)}.i.done{background:var(--good);color:#fff}.i.stop{background:var(--bad);color:#fff}
.people{border-top:1px solid var(--line);margin:8px 0 14px}.people .o{border-bottom:1px solid var(--line);align-items:center}.tag{margin-left:auto;font-size:14px;font-weight:700;color:var(--good);white-space:nowrap}.tag.no{color:var(--bad)}
.link{display:block;word-break:break-all;background:var(--cream);padding:12px;font-size:15px;margin:0 0 8px}
details{border:1px solid var(--line);border-radius:6px;margin:0 0 12px}summary{cursor:pointer;font-weight:700;padding:14px 16px}details>div{padding:2px 16px 14px}
.match{border:2px solid var(--navy);border-radius:8px;margin:0 0 18px;overflow:hidden}.match>summary{display:flex;gap:12px;align-items:center;justify-content:space-between;list-style:none}.match>summary::-webkit-details-marker{display:none}.match>summary span:first-child{min-width:0}.match small{display:block;color:var(--muted);font-weight:500;font-size:15px}.match>div{padding:4px 16px 16px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}@media(max-width:560px){.two{grid-template-columns:1fr}h1{font-size:26px}}
[hidden]{display:none!important}
.sign{text-align:center;font-size:22px}.sign h1{font-size:52px}.sign .big{font-size:28px;line-height:1.4}
@media print{.top,.noprint{display:none}main{max-width:none;padding:0}}`;

export const PAGES = {
  admin: `<div id="login" hidden><h1>Stream consents</h1><p>For the people who run Newby Hall’s live stream.</p>
<form id="lf"><label class="f" for="em">Your email</label><input type="email" id="em" autocomplete="email" required><p class="err" role="alert"></p><button>Email me a code</button></form>
<form id="cf" hidden><p>If that address is on the list, a 6-digit code is on its way from the club Gmail.</p><label class="f" for="co">Code</label><input type="text" id="co" inputmode="numeric" autocomplete="one-time-code" required><p class="err" role="alert"></p><button>Log in</button></form></div><div id="app"></div>`,
  captain: `<div id="app"><p>Loading…</p></div>`,
  join: `<h1>Are you happy to be on our live stream?</h1><p class="lead" id="who"></p><div class="box">${SUMMARY}<p><a href="/privacy" target="_blank">Read the full privacy notice</a></p></div>
<form id="f"><fieldset><legend>Who’s playing?</legend>
<label class="o"><input type="radio" name="u" value="no" required><span>I am, and I’m 18 or over</span></label>
<label class="o"><input type="radio" name="u" value="yes"><span>My child is, and they’re under 18</span></label></fieldset>
<p class="box" id="kid" hidden>If you’re under 18, please send this page to your parent or carer. They need to answer for you.</p>
<label class="f" for="n" id="nl">Player’s first name and surname</label><input type="text" id="n" autocomplete="off" maxlength="80" required>
<div id="par" hidden><label class="f" for="p">Your own first name and surname</label><input type="text" id="p" autocomplete="name" maxlength="80">
<label class="f" for="r">You’re their</label><select id="r"><option value="">Choose…</option><option>Parent</option><option>Carer</option></select></div>
<fieldset><legend>Your answer</legend><label class="o"><input type="radio" name="a" value="yes" required><span>Yes, I agree to <span class="w">me</span> being filmed and streamed</span></label>
<label class="o"><input type="radio" name="a" value="no"><span>No, I don’t agree</span></label></fieldset>
<div id="yes" hidden><label class="o"><input type="checkbox" id="rd"><span>I’ve read how the stream works. The club owns the footage and can use it in the ways described.</span></label>
<label class="o" id="chl" hidden><input type="checkbox" id="ch"><span>I’ve talked to my child and they’re happy with it too.</span></label></div>
<fieldset id="sc" hidden><legend>Which matches?</legend><label class="o"><input type="radio" name="s" value="season" checked><span>All our matches at Newby Hall this season</span></label><label class="o"><input type="radio" name="s" value="match"><span>Just this one</span></label></fieldset>
<p class="err" role="alert"></p><button>Send my answer</button></form><div id="done" hidden></div>`,
  change: `<div id="app"><p>Loading…</p></div>`,
};

export function page(title, body, { status = 200, wide = false, script = '', print = false } = {}) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))));
  return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | Newby Hall Cricket Club</title><link rel="icon" href="/assets/crest.png"><style>${CSS}</style></head><body>
<header class="top"><img src="/assets/crest.png" alt="">Newby Hall Cricket Club</header><main${wide ? ' class="wide"' : ''}>${body}${print ? '<p class="noprint"><button id="pr">Print this</button></p>' : ''}</main>
${script || print ? `<script nonce="${nonce}">${print ? 'document.getElementById("pr").onclick=()=>print()' : SCRIPTS.common + SCRIPTS[script]}</script>` : ''}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'` } });
}
