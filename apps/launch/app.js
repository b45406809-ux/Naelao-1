(function(){
"use strict";
var C=window.NAELAO_CONFIG||{};
var $=function(id){return document.getElementById(id)};
function el(t,cls,txt){var e=document.createElement(t);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e}

// config wiring
document.querySelectorAll("[data-checkout]").forEach(function(a){a.href=C[a.dataset.checkout]||"#";a.rel="noopener"});
document.querySelectorAll("[data-est]").forEach(function(s){s.textContent=C[s.dataset.est]||""});
$("mail").href="mailto:"+(C.CONTACT_EMAIL||"");$("mail").textContent=C.CONTACT_EMAIL||"email us";

var DEMOS=["support-triage","market-report","lead-research"];
var NAMES={"support-triage":"Support inbox triage","market-report":"Weekly market report","lead-research":"Lead research"};
var cache={},current=DEMOS[0],token=0;
var tabs=$("tabs"),stepsBox=$("demo-steps");

DEMOS.forEach(function(id,i){
  var b=el("button","tab",NAMES[id]);b.type="button";b.setAttribute("role","tab");b.id="tab-"+id;
  b.setAttribute("aria-selected",i===0);b.addEventListener("click",function(){select(id)});
  tabs.appendChild(b);
});
$("replay").addEventListener("click",function(){play(current)});

function load(id){
  if(cache[id])return Promise.resolve(cache[id]);
  return fetch("demos/"+id+".json").then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(d){return cache[id]=d});
}
function select(id){
  current=id;
  DEMOS.forEach(function(d){$("tab-"+d).setAttribute("aria-selected",d===id)});
  play(id);
}
function sleep(ms){return new Promise(function(r){setTimeout(r,ms)})}
var reduce=window.matchMedia&&matchMedia("(prefers-reduced-motion:reduce)").matches;
var DELAY=reduce?0:900;

function play(id){
  var my=++token;
  stepsBox.textContent="";
  load(id).then(function(d){
    if(my!==token)return;
    $("demo-title").textContent=d.title+" - "+d.company;
    $("demo-goal").textContent=d.goal;
    var chain=Promise.resolve();
    d.steps.forEach(function(s){
      chain=chain.then(function(){
        if(my!==token)return;
        stepsBox.appendChild(renderStep(s));
        return sleep(DELAY);
      });
    });
    return chain;
  }).catch(function(e){
    stepsBox.textContent="Could not load demo ("+e.message+").";
  });
}

function renderStep(s){
  var box=el("div","step");
  box.appendChild(el("p","phase",s.phase==="plan"?"Step 1 - Planner":s.phase==="workers"?"Step 2 - Workers":"Step 3 - Output"));
  box.appendChild(el("h4",null,s.title));
  var k=s.kind;
  if(k==="list"){var ul=el("ul");s.items.forEach(function(t){ul.appendChild(el("li",null,t))});box.appendChild(ul)}
  else if(k==="workers"){var u=el("ul");s.items.forEach(function(w){var li=el("li");li.appendChild(el("strong",null,w.name+": "));li.appendChild(document.createTextNode(w.log));u.appendChild(li)});box.appendChild(u)}
  else if(k==="text"){s.paragraphs.forEach(function(p){box.appendChild(el("p",null,p))})}
  else if(k==="table"){var w=el("div","tablewrap"),t=el("table"),hr=el("tr");
    s.columns.forEach(function(c){var th=el("th",null,c);th.scope="col";hr.appendChild(th)});
    t.appendChild(el("thead")).appendChild(hr);var tb=el("tbody");
    s.rows.forEach(function(r){var tr=el("tr");r.forEach(function(c){tr.appendChild(el("td",null,c))});tb.appendChild(tr)});
    t.appendChild(tb);w.appendChild(t);box.appendChild(w)}
  else if(k==="emails"){var sc=el("div","scroll");sc.tabIndex=0;sc.setAttribute("role","region");sc.setAttribute("aria-label","Emails and drafted replies");
    s.items.forEach(function(e){var it=el("div","item");
      it.appendChild(el("span","tag "+e.category,e.category));
      it.appendChild(el("strong",null,"#"+e.id+" "+e.subject));
      it.appendChild(el("div","note","From "+e.from));
      it.appendChild(el("p","reply","Draft reply: "+e.reply));sc.appendChild(it)});
    box.appendChild(sc)}
  else if(k==="prospects"){var sc2=el("div","scroll");sc2.tabIndex=0;sc2.setAttribute("role","region");sc2.setAttribute("aria-label","Prospects and openers");
    s.items.forEach(function(p){var it=el("div","item");
      it.appendChild(el("strong",null,"#"+p.id+" "+p.name+", "+p.title+", "+p.company+" (fictional)"));
      it.appendChild(el("div","note","Signal: "+p.name.split(" ")[0]+" "+p.signal));
      it.appendChild(el("p","reply","Opener: "+p.opener));sc2.appendChild(it)});
    box.appendChild(sc2)}
  return box;
}
play(current);
})();
