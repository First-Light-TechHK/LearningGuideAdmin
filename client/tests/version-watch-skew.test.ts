import test from 'node:test'
import assert from 'node:assert/strict'
import {startVersionWatch} from '../src/lib/versionWatch.ts'

type Options = NonNullable<Parameters<typeof startVersionWatch>[0]>
// Manual timers; no network requests, navigation, or real session storage.
async function exercise(options: Options, advance: (poll:()=>Promise<void>,reloads:()=>number)=>Promise<void>){
 const original=globalThis.setInterval
 let poll!:()=>void, reloads=0
 globalThis.setInterval=((fn:()=>void)=>{poll=fn;return 0}) as unknown as typeof setInterval
 let stop:(()=>void)|undefined
 try{
   stop=startVersionWatch({currentVersion:'old',isEditing:()=>false,isHidden:()=>false,
      storage:{getItem:()=>null,setItem:()=>{}},fetchVersion:async()=>'next',...options,reload:()=>{reloads++}})
   await new Promise(resolve=>setImmediate(resolve))
   await advance(async()=>{poll();await new Promise(resolve=>setImmediate(resolve))},()=>reloads)
 }finally{globalThis.setInterval=original;stop?.()}
}
test('blocked storage cannot prevent app boot or create repeated automatic refreshes',async()=>{
 const blocked=()=>{throw new Error('blocked')}
 await exercise({storage:{getItem:blocked,setItem:blocked}},async(poll,n)=>{
   await poll();await poll();assert.equal(n(),0)
 })
})
test('writing the one-reload marker fails closed',async()=>{
 await exercise({storage:{getItem:()=>null,setItem:()=>{throw new Error('full')}}},async(poll,n)=>{
   await poll();await poll();assert.equal(n(),0)
 })
})
test('a hidden form being edited defers reload until editing ends',async()=>{
 let editing=true
 await exercise({isEditing:()=>editing,isHidden:()=>true},async(poll,n)=>{
   await poll();assert.equal(n(),0);editing=false;await poll();assert.equal(n(),1)
 })
})
test('a failed version read interrupts the confirmation sequence',async()=>{
 let i=0
 await exercise({fetchVersion:async()=>{if(++i===2)throw new Error('offline');return 'next'}},async(poll,n)=>{
   await poll();await poll();assert.equal(n(),0);await poll();assert.equal(n(),1)
 })
})
test('focus and visibility events cannot confirm a build with stale observations',async()=>{
 let release!:(version:string)=>void
 let i=0
 await exercise({fetchVersion:async()=>++i===1?new Promise<string>(resolve=>{release=resolve}):'next'},async(poll,n)=>{
   await poll();release('next');await new Promise(resolve=>setImmediate(resolve));assert.equal(n(),0)
   await poll();assert.equal(n(),1)
 })
})
test('a marked editor protects a blurred draft without blocking an idle page later',async()=>{
 const old=Object.getOwnPropertyDescriptor(globalThis,'document')
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window')
 let present=true
 try{
  const doc=Object.assign(new EventTarget(),{activeElement:{tagName:'BODY'},querySelector:(selector:string)=>selector.includes('data-preserve-on-update')&&present?{}:null})
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true})
  Object.defineProperty(globalThis,'window',{value:new EventTarget(),configurable:true})
  await exercise({isEditing:undefined},async(poll,n)=>{
   await poll();assert.equal(n(),0);present=false;await poll();await poll();assert.equal(n(),1)
  })
 }finally{
  for(const [key,prior] of [['document',old],['window',previousWindow]] as const){
    if(prior)Object.defineProperty(globalThis,key,prior)
    else Reflect.deleteProperty(globalThis,key)
  }
 }
})
test('a mixed fleet cannot automatically ping-pong on confirmed A B A B responses',async()=>{
 const values=new Map<string,string>()
 const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)}}
 async function open(currentVersion:string, target:string, expected:number){
   await exercise({storage,currentVersion,fetchVersion:async()=>target},async(poll,n)=>{await poll();assert.equal(n(),expected)})
 }
 await open('A','B',1)
 await open('B','A',1)
 await open('A','B',0)
 // A changed workflow still permits a completely different build.
 await open('A','C',1)
 await open('C','B',0)
})
test('confirmed rollback permits a prompt later upgrade only after local convergence',async()=>{
 const values=new Map<string,string>()
 const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)}}
 for(const [currentVersion,target] of [['A','B'],['B','A']] as const){
   await exercise({storage,currentVersion,fetchVersion:async()=>target},async(poll,n)=>{await poll();assert.equal(n(),1)})
 }
 await exercise({storage,currentVersion:'A',fetchVersion:async()=>'B'},async(poll,n)=>{
   await poll();await poll();assert.equal(n(),0)
 })
})
test('a corrupt clock history or failed persistence cannot cause automatic refresh storms',async()=>{
 const storage={getItem:(k:string)=>k.endsWith('recent')?'not json':null,setItem:()=>{}}
 await exercise({storage},async(poll,n)=>{await poll();assert.equal(n(),0)})
})
test('after two observations of a completed rollback the same target is eligible again',async()=>{
 const values=new Map<string,string>()
 const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)}}
 for(const [currentVersion,target] of [['A','B'],['B','A']] as const){
   await exercise({storage,currentVersion,fetchVersion:async()=>target},async(poll,n)=>{await poll();assert.equal(n(),1)})
 }
 let target='A'
 await exercise({storage,currentVersion:'A',fetchVersion:async()=>target},async(poll,n)=>{
   await poll();assert.equal(n(),0)
   target='B';await poll();await poll();assert.equal(n(),1)
 })
})
for(const pageCostMs of [0,47]){
 test('real immediate fetch, 300000 ms intervals, no A B A B cycle across navigations with page cost '+pageCostMs+' ms',async()=>{
   const originalNow=Date.now
   const originalSet=globalThis.setInterval
   const originalClear=globalThis.clearInterval
   const versions=new Map<string,string>()
   const storage={getItem:(key:string)=>versions.get(key)??null,setItem:(key:string,value:string)=>{versions.set(key,value)}}
   let time=1_000_000,observed='B'
   let tick:(()=>void)|null=null
   const readTimes:number[]=[],loadTimes:number[]=[]
   let stop:undefined|(()=>void)
   const flush=()=>new Promise<void>(resolve=>setImmediate(resolve))
   async function load(currentVersion:string){
     stop?.()
     time+=pageCostMs
     stop=startVersionWatch({storage,currentVersion,isEditing:()=>false,
       fetchVersion:async()=>{readTimes.push(time);return observed},
       reload:()=>{loadTimes.push(time)}})
     await flush()
     assert.equal(readTimes.at(-1),time)
   }
   async function step(){
     time+=300_000
     if(!tick)throw Error('missing version timer')
     tick()
     await flush()
     assert.equal(readTimes.at(-1),time)
   }
   try {
     Date.now=()=>time
     globalThis.setInterval=((fn:()=>void,ms:number)=>{
       assert.equal(ms,300_000);tick=fn;return 700
     }) as unknown as typeof setInterval
     globalThis.clearInterval=((id:number)=>{
       assert.equal(id,700);tick=null
     }) as unknown as typeof clearInterval
     await load('A')
     assert.equal(loadTimes.length,0)
     await step()
     assert.equal(loadTimes.length,1)
     observed='A';await load('B');await step()
     assert.equal(loadTimes.length,2,'first rollback remains immediate')
     observed='B';await load('A');await step()
     assert.equal(time-loadTimes[0],600000+pageCostMs*2)
     assert.equal(loadTimes.length,2,'elapsed time alone cannot unlock an A B A B loop')
     for(let i=0;i<4;i++)await step()
     assert.equal(loadTimes.length,2,'further five-minute polls cannot revive the loop')
     observed='A';await step()
     observed='B';await step();await step()
     assert.equal(loadTimes.length,2,'one current-version response is insufficient')
     observed='A';await step();await step()
     observed='B';await step();await step()
     assert.equal(loadTimes.length,3,'after a stable rollback the next migration can advance')
     assert.equal(readTimes.length,17)
   }finally{
     stop?.()
     Date.now=originalNow;globalThis.setInterval=originalSet;globalThis.clearInterval=originalClear
   }
 })
}
test('a reload that landed back on old HTML must not permanently block a later stable upgrade',async()=>{
 const values=new Map<string,string>()
 const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)}}
 await exercise({storage,currentVersion:'A',fetchVersion:async()=>'B'},async(poll,n)=>{await poll();assert.equal(n(),1)})
 let served='A'
 await exercise({storage,currentVersion:'A',fetchVersion:async()=>served},async(poll,n)=>{
   await poll();assert.equal(n(),0)
   served='B';await poll();await poll();assert.equal(n(),1)
 })
})
