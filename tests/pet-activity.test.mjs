import test from 'node:test';
import assert from 'node:assert/strict';
import {petStates, validPetAnimation} from '../dist/shared/pet-animation.js';
import {ambientDelay, petActivity} from '../dist/shared/pet-activity.js';
import {launchGreetingKey} from '../dist/shared/launch-greeting.js';

test('each idle cycle visits all seven states at a low rate and leaves manual sleep alone', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const events=[];
  const pet=petActivity(()=>events.push([Date.now(),pet.state,pet.activeIdle]));
  pet.configure({},'test','occasionally');
  t.mock.timers.tick(119999);
  assert.equal(events.length,0);
  for(let i=0;i<7;i++){
    t.mock.timers.tick(300001);
    const event=events.at(-1);
    assert.equal(events.length,i*2+1);
    assert.equal(event[2],event[1]==='idle');
    t.mock.timers.tick(8001);
    assert.equal(pet.state,'idle');
  }
  assert.deepEqual(new Set(events.filter((_,i)=>!(i%2)).map(e=>e[1])),new Set(petStates));
  pet.manual('rest');
  const size=events.length;
  t.mock.timers.tick(2e6);
  assert.equal(pet.state,'rest');
  assert.equal(events.length,size);
  pet.manual('rest');
  pet.configure({},'test','off');
  t.mock.timers.tick(2e6);
  assert.equal(events.length,size+1);
  assert.equal(ambientDelay('off'),0);
  for(let i=0;i<100;i++){
    const delay=ambientDelay('rarely');
    assert.ok(delay>=300000 && delay<=600000);
  }
});

test('gestures honor plugin duration and cooldown, clear on source changes and resume the previous activity', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  let changes=0;
  const pet=petActivity(()=>changes++);
  pet.configure({interactions:{pat:{durationMs:650,cooldownMs:2000,messages:['Purr']}}},'pet','occasionally');
  pet.generation('thinking');
  pet.interact('pat');
  assert.equal(pet.message,'Purr');
  pet.interact('pat');
  assert.equal(changes,2);
  t.mock.timers.tick(655);
  pet.interact('pat');
  assert.equal(pet.state,'thinking');
  t.mock.timers.tick(1500);
  pet.interact('pat');
  assert.equal(pet.state,'pat');
  pet.generation('done');
  pet.configure({},'builtin','off');
  assert.equal(pet.state,'idle');
  assert.equal(pet.message,'');
  pet.dispose();
});

test('interactive regions, effects, gesture sequences and cooldowns are bounded',()=>{
  const base={sheet:{columns:2,rows:1},actions:{idle:{fps:3,frames:[0,1]}}};
  const head={x:10,y:10,width:80,height:42};
  assert.ok(validPetAnimation({...base,head,interactions:{hold:{action:'nuzzle',effect:'spark'}}},true));
  for(const variation of [{x:55},{width:0},{height:95},{y:-1},{script:'x'}])
    assert.equal(validPetAnimation({...base,head:{...head,...variation}},true),false);
  for(const pat of [{action:{frames:[2],fps:5}},{action:'javascript'},{effect:'html'},{cooldownMs:0},
    {durationMs:10000},{messages:['']},{messages:Array(13).fill('a')},{messages:['a'.repeat(49)]},{command:'x'}])
    assert.equal(validPetAnimation({...base,interactions:{pat}},true),false);
  assert.equal(validPetAnimation({interactions:{other:{}}},false),false);
});

test('opening title uses the local clock only at fixed hours',()=>{
  for(let hour=0;hour<24;hour++){
    const expected=hour<=4||hour===23?'greetingNight':hour===6||hour===7?'greetingEarly':
      hour===12?'greetingLunch':hour===19||hour===20?'greetingDusk':'';
    assert.equal(launchGreetingKey(hour),expected);
  }
});
