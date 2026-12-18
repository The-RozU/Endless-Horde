// Run with node --test tests/game.test.cjs. No browser or package installation needed.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../game.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');

function boot(storage={getItem(){},setItem(){}}){
  const nodes=new Map();
  function node(id){
    if(!nodes.has(id)){
      const events={};
      nodes.set(id,{
        events,dataset:{},style:{},classList:{add(){},remove(){},toggle(){}},
        addEventListener(type,fn){events[type]=fn;},
        setAttribute(){},setPointerCapture(){},focus(){},querySelector:node,
        getBoundingClientRect:()=>({width:1366,height:768,left:0,top:0}),
        getContext:()=>({})
      });
    }
    return nodes.get(id);
  }
  const document=node('document');
  document.getElementById=id=>{
    assert.ok(html.includes('id="'+id+'"')||id==='roulette-wheel','missing #'+id);
    return node(id);
  };
  const window=node('window');
  let seed=23;
  const math=Object.create(Math);
  math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  // Expose private functions only inside this isolated test copy.
  const exposed=`window.test={
    get s(){return state}, get mode(){return mode}, get r(){return roulette},
    start(weapon){state=newState();state.weapon=weapon;visibleMode('playing');updateHud()},
    ground(x,y,renderer){worldTile={};Object.assign(ctx,renderer);drawGround(x,y)},
    update, dash, hurtPlayer, hurtEnemy, spawnEnemy, getEligible, selectCard, showLevelUp,
    continueRun, showMenu, spawnBoss, updateWarden, updateRoulette, tick, draw,
    combatStats, updateHud, processArrowHit
  };`;
  vm.runInNewContext(source.replace(/\}\)\(\);\s*$/,exposed+'})();'),
    {window,document,Math:math,localStorage:storage,requestAnimationFrame(){}});
  const g=window.test;
  g.node=node;
  g.key=(key,repeat=false)=>document.events.keydown({key,repeat,preventDefault(){}});
  g.action=action=>node('overlay').events.click({target:{closest:s=>s==='[data-action]'?{dataset:{action}}:null}});
  g.snap=window.EndlessHorde.getSnapshot;
  return g;
}

test('menu, roulette, weighted reroll, confirmation, pause and stats',()=>{
  const g=boot();
  assert.match(g.node('panel-title').innerHTML,/ENDLESS/);
  g.action('help');g.key('Escape');assert.equal(g.mode,'menu');
  g.action('start');g.action('confirm');assert.equal(g.mode,'roulette');
  g.action('stop');g.updateRoulette(2.8);
  const old=g.r.target;
  g.action('reroll');assert.equal(g.r.weights[old],.25);
  assert.equal(g.r.weights.reduce((a,b)=>a+b),1);
  g.action('stop');g.updateRoulette(2.8);
  const weapon=g.r.selection;
  g.action('reroll');assert.equal(g.r.phase,'done');
  g.action('confirm');assert.equal(g.s.weapon,weapon);
  assert.equal(g.s.enemies.length,3);
  g.key('p');g.key('p',true);assert.equal(g.mode,'paused');
  g.key('c');assert.ok(g.snap().statsOpen);
  g.key('Escape');assert.equal(g.mode,'paused');
  g.key('p');assert.equal(g.mode,'playing');
  g.node('window').events.blur();assert.equal(g.mode,'paused');
});

for(const weapon of ['bow','daggers','chain']){
  test(weapon+': attack, idle cooldown, single specialization plus rune',()=>{
    const g=boot();g.start(weapon);
    g.update(.01);
    const e=g.spawnEnemy('slime-green');e.x=27;e.y=0;
    for(let i=0;i<9;i++)g.update(.01);
    assert.ok(e.hp<e.maxHp);
    const first=g.getEligible().find(u=>u.weapon===weapon);
    g.s.upgrades[first.id]=1;
    g.s.upgrades.frost=1;
    const mods=g.getEligible().filter(u=>u.type==='modifier');
    assert.equal(mods.length,2);
    assert.ok(mods.every(u=>[first.id,'frost'].includes(u.id)));
    assert.equal(g.combatStats().usedMods,2);
    g.hurtEnemy(e,1);assert.equal(e.chill,1.5);
    g.s.xp=8;g.update(.01);assert.equal(g.mode,'levelup');
    const chosen=g.s.offered[0].id,before=g.s.upgrades[chosen];
    g.key('1');assert.equal(g.s.upgrades[chosen],before+1);
    assert.equal(g.mode,'playing');
  });
}

test('dash direction, invulnerability, cooldown and joystick reset',()=>{
  const g=boot();g.start('bow');
  g.key('w');g.key('d');g.key(' ');
  for(let i=0;i<8;i++)g.update(.02);
  const p=g.s.player;
  assert.ok(Math.abs(Math.hypot(p.x,p.y)-78)<1e-6);
  assert.ok(p.x>0&&p.y<0);
  g.hurtPlayer(20);assert.equal(p.hp,100);
  g.dash();assert.ok(p.dashLeft<1e-6);
  for(let i=0;i<20;i++)g.update(.02);
  g.hurtPlayer(20);assert.equal(p.hp,80);
  g.key('p');g.key('p');
  const joy=g.node('joystick-left').events;
  joy.pointerdown({pointerId:1,clientX:720,clientY:384,preventDefault(){}});
  g.update(.01);assert.ok(p.motionX>0);
  joy.pointercancel({pointerId:1});g.update(.01);assert.equal(p.motionX,0);
});

test('experience is conserved at 100 crystals, harvest has an independent counter',()=>{
  const g=boot();g.start('daggers');g.s.player.hp=50;g.s.upgrades.harvest=1;
  for(let i=0;i<120;i++)g.hurtEnemy(g.spawnEnemy('slime-green'),1000);
  assert.equal(g.s.drops.length,100);
  assert.equal(g.s.drops.reduce((sum,d)=>sum+d.amount,0),135);
  assert.equal(g.s.player.hp,90);
});

test('victory, record, endless wave at cap, marked attack, boss reward and death',()=>{
  let saved;
  const g=boot({getItem(){return 'bad json'},setItem(k,v){saved=JSON.parse(v)}});
  g.start('chain');
  for(let i=0;i<80;i++)g.spawnEnemy('slime-green');
  g.s.elapsed=299.99;g.s.upgrades.damage=2;g.update(.02);
  assert.equal(g.mode,'result');assert.equal(saved.time,300);
  g.action('continue');assert.equal(g.mode,'playing');
  assert.equal(g.s.upgrades.damage,2);assert.equal(g.s.enemies.length,80);
  const boss=g.s.boss;
  g.s.player.hitCooldown=0;
  g.updateWarden(boss,2);assert.ok(boss.cast);
  g.s.player.x+=100;g.updateWarden(boss,1.2);assert.equal(g.s.player.hp,100);
  g.updateWarden(boss,3);g.updateWarden(boss,1.2);assert.equal(g.s.player.hp,80);
  g.hurtEnemy(boss,9999);assert.equal(g.s.player.hp,100);
  assert.equal(g.s.boss,null);assert.equal(g.s.xp,25);
  assert.equal(g.s.nextBossAt,390);
  g.s.elapsed=391;g.s.player.hitCooldown=0;g.hurtPlayer(101,'Goblin');
  assert.equal(g.mode,'result');assert.equal(saved.time,391);
  assert.match(g.node('panel-content').innerHTML,/Goblin/);
  g.continueRun();assert.equal(g.mode,'result');
});

test('blocked storage, repeated levels and maxed-out cards',()=>{
  const fail=()=>{throw Error('disabled')};
  const g=boot({getItem:fail,setItem:fail});g.start('bow');
  g.s.xp=25;g.update(.01);g.selectCard(0);assert.equal(g.mode,'levelup');
  assert.equal(g.s.level,3);g.selectCard(0);
  for(const u of g.getEligible())g.s.upgrades[u.id]=u.max;
  g.s.player.hp=20;g.showLevelUp();assert.equal(g.s.player.hp,40);
  g.hurtPlayer(100,'Goblin');assert.equal(g.mode,'result');
  assert.match(g.node('panel-content').innerHTML,/odświeżenia/);
});

test('elite rewards draw distant crystals in and never over-heal',()=>{
  const g=boot();g.start('bow');g.s.player.hp=97;
  g.s.drops.push({x:1200,y:0,phase:0,amount:4});
  const e=g.spawnEnemy('slime-elite');g.hurtEnemy(e,1000);
  assert.equal(g.s.player.hp,100);
  assert.ok(g.s.drops.every(d=>d.pulled));
  for(let i=0;i<180;i++){
    if(g.mode==='levelup')g.selectCard(0);
    g.update(.01);
  }
  assert.equal(g.s.level,2);
  assert.equal(g.s.xp,4);
  assert.equal(g.s.drops.length,0);
});

test('terrain never paints over torch halos across tile boundaries',()=>{
  const g=boot();
  g.start('bow');
  let lights=0;
  const renderer={
    fillRect(){},
    drawImage(){assert.equal(lights,0,'opaque terrain after torch light')},
    createRadialGradient(){lights++;return {addColorStop(){}}}
  };
  for(const x of [-960.5,0,960.5]){
    lights=0;
    g.ground(x,-192,renderer);
    assert.ok(lights>0);
  }
});

