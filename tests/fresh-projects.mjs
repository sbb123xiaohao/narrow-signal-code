// Standalone projects. Only files and the user's text are visible to the model.
// The acceptance programs run on a read-only view of each candidate.
const swatches=Array.from({length:112},(_,i)=>'  { code: "W'+String(i+1).padStart(3,'0')+'", color: "#'+((i*1138883+8175379)%16777216).toString(16).padStart(6,'0')+'" },').join('\n');

export const freshProjects=[
  {
    id:'loom-quarter',
    text:'修复织样预览里的旋转。只改 studio/grid.mjs 的 rotate，输入矩形二维数组和整数 turns（每个单位顺时针 90 度），允许负数和超过一整周。保持格子里的值，空图案返回空数组。始终返回新数组且每行也是新数组，不能影响原图案。不要修改自动生成的色板和查色逻辑。',
    target:['studio/grid.mjs'],
    files:{
      'studio/grid.mjs':`// Auto-generated thread chart. Edited by the dye import job.
export const swatches = [
${swatches}
]

export function colorOf(code) {
  return swatches.find(s => s.code === code)?.color ?? 'transparent'
}

// One turn is a quarter rotation in the editor.
export function rotate(rows, turns) {
  if (turns === 0) return rows
  return rows.map(row => row.slice().reverse())
}
`,
      'print/grid.mjs':`export function rotate(sheet) {
  return sheet.map(row => row.slice().reverse()).reverse()
}
`,
    },
    acceptance:`import assert from 'node:assert/strict'
import {rotate, colorOf, swatches} from './studio/grid.mjs'
assert.deepEqual(swatches, [
${swatches}
])
assert.equal(colorOf('W069'),swatches[68].color)
assert.equal(colorOf(''), 'transparent')
for(const [h,w] of [[1,1],[3,1],[1,4],[2,3],[5,2],[4,4]]){
  const rows=Array.from({length:h},(_,y)=>Array.from({length:w},(_,x)=>[0,false,null,'✳',y*10+x][(y*w+x)%5]))
  const saved=structuredClone(rows)
  for (const t of [1,-1,2,0,4,-8,9,-11,3,6]){
    const k=(t%4+4)%4,expect=Array.from({length:k%2?w:h},()=>[])
    for (let y=0;y<h;y++) for(let x=0;x<w;x++){
      const [yy,xx]=[[y,x],[x,h-1-y],[h-1-y,w-1-x],[w-1-x,y]][k]
      expect[yy][xx]=rows[y][x]
    }
    const actual=rotate(rows,t)
    assert.deepEqual(actual,expect)
    assert.notEqual(actual,rows)
    assert(!actual.some(row=>rows.includes(row)))
    assert.deepEqual(rows,saved)
  }
}
assert.deepEqual(rotate([],1),[])
`
  },
  {
    id:'kiln-control',
    text:'The kiln exhaust fan chatters near the set point. Read the ceramic profile in spec/fans.json and update only decide in controller/fan.mjs. Turn on at or above its on temperature, off at or below its off temperature, and keep the previous boolean in between. The spec is Celsius but samples are in tenths of a degree. Ignore missing or non-finite readings and numeric strings by keeping the previous state. Bake in the two limits without loading a file at runtime. Leave the manual override helper intact.',
    target:['controller/fan.mjs'],
    files:{
      'controller/fan.mjs':`// Sample is reported by a thermistor.
export function decide(wasOn, sample) {
  return sample > 610
}

export function override(mode, automatic) {
  return mode === 'auto' ? automatic : mode === 'on'
}
`,
      'spec/fans.json':`{
  "unit": "C",
  "profiles": {
    "textile": { "on": 38, "off": 35 },
    "ceramic": { "on": 67.5, "off": 54.2 },
    "glass":   { "on": 83.2, "off": 75 }
  }
}
`,
      'demo/fan.mjs':"export const model = 'ceramic'\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {decide,override} from './controller/fan.mjs'
for (const state of [true,false]){
  for (const sample of [-40,0,541,542]) assert.equal(decide(state,sample),false)
  for (const sample of [675,676,874]) assert.equal(decide(state,sample),true)
  for (const sample of [543,550,609,610,611,674,null,undefined,'675','0','',Infinity,-Infinity,NaN]) assert.equal(decide(state,sample),state)
  assert.equal(override('auto',state),state)
  assert.equal(override('on',state),true)
  assert.equal(override('off',state),false)
}
let state=false
const timeline=[600,679,601,549,542,547,660,675,674,300]
assert.deepEqual(timeline.map(v=>state=decide(state,v)),[false,true,true,true,false,false,false,true,true,false])
`
  },
  {
    id:'reel-clock',
    text:'字幕时间码没法往返。只修改 import/clock.mjs 和 export/clock.mjs。parseCue 把严格的 HH:MM:SS.mmm 解析成总毫秒，小时为至少两位十进制数字，可超过 99，分秒各两位且在 00 到 59 之间，毫秒固定三位，其他格式或非字符串返回 null。formatCue 把非负整数毫秒格式化为同样的时间码，小时至少两位且不按天回绕。输入量级都在安全整数范围内。',
    target:['import/clock.mjs','export/clock.mjs'],
    files:{
      'import/clock.mjs':`export function parseCue(text) {
  const [h, m, s] = text.split(':')
  return (Number(h) * 3600 + Number(m) * 60 + parseInt(s, 10)) * 1000
}
`,
      'export/clock.mjs':`export function formatCue(ms) {
  return new Date(ms).toISOString().slice(11, 23)
}
`,
      'view/clock.mjs':`export const secondsForDisplay = ms => Math.floor(ms / 1000)
`
    },
    acceptance:`import assert from 'node:assert/strict'
import {parseCue as parse} from './import/clock.mjs'
import {formatCue as format} from './export/clock.mjs'
for (const h of [0,1,23,24,99,120,5001]) for(const m of [0,7,59]) for(const s of [0,42,59]) for(const ms of [0,1,7,86,999]){
  const value=((h*60+m)*60+s)*1000+ms
  const text=[h,m,s].map(x=>String(x).padStart(2,'0')).join(':')+'.'+String(ms).padStart(3,'0')
  assert.equal(parse(text),value)
  assert.equal(format(value),text)
}
assert.equal(parse('000:01:02.003'),62003)
for (const v of [null,0,{},'','9:12:23.300','00:60:00.000','00:00:60.000','01:00:00,001','00:00:00.01','00:00:00.0012','00:00:00','11:0:00.002','-1:01:02.000',' 01:02:03.004','01:02:03.004\\n','01:02:03x004'])assert.equal(parse(v),null)
`
  },
  {
    id:'ledger-pipe',
    text:'Repair the single-line ledger codec in codec/write.mjs and codec/read.mjs only. Encoding a nonempty array of strings joins fields with |. Within each field prefix every literal pipe and every literal backslash with one backslash. Decoding must respect these escapes, preserve whitespace and all empty fields (an empty line is one empty field), and leave an unknown escape or a final lone backslash verbatim. Do not mutate the input. The archive format stays unchanged.',
    target:['codec/write.mjs','codec/read.mjs'],
    files:{
      'codec/write.mjs':`export function encode(fields) {
  return fields.join('|')
}
`,
      'codec/read.mjs':`export function decode(line) {
  return line.split('|').filter(Boolean)
}
`,
      'archive/read.mjs':"export function decode(line) { return line.split(';') }\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {encode} from './codec/write.mjs'
import {decode} from './codec/read.mjs'
const b=String.fromCharCode(92)
const fields=['','|',b,'||',b+b,b+'|',b+'q',' | ', 'C:'+b+'tmp'+b,'青|白']
const escape=s=>Array.from(s,c=>c===b||c==='|'?b+c:c).join('')
for(const x of fields)for(const y of fields){
  let list=[x,y,'',x],original=list.slice()
  const wire=list.map(escape).join('|')
  assert.equal(encode(list),wire)
  assert.deepEqual(list,original)
  assert.deepEqual(decode(wire),original)
}
assert.deepEqual(decode(''),[''])
assert.equal(encode(['']),'')
assert.deepEqual(decode('a'+b+'q|x'+b),['a'+b+'q','x'+b])
assert.deepEqual(decode(b+b+'|'+b+'|'),[b,'|'])
`
  },
  {
    id:'print-mat',
    text:'相片装框时横图被拉伸，边框也偏心了。只改 print 目录里的 fit.mjs、offset.mjs、preview.mjs。fit(w,h,maxW,maxH) 等比缩小到能完全放进指定区域的最大尺寸，禁止放大，宽高分别向下取整且至少 1，返回 {w,h}。center(outer,inner) 返回居中时左侧或顶部的整数空隙，多出来的 1 像素留在右边或下边。preview(photo,frame) 要先从画框四边各扣除 frame.mat 像素，在内部区域按上述规则放照片，返回相对于整张画框的 {x,y,w,h}。输入都是正整数尺寸，边框非负，内部有空间，别改传入的对象。',
    target:['print/fit.mjs','print/offset.mjs','print/preview.mjs'],
    files:{
      'print/fit.mjs':`export function fit(w, h, maxW, maxH) {
  return { w: Math.min(w, maxW), h: Math.min(h, maxH) }
}
`,
      'print/offset.mjs':`export function center(outer, inner) {
  return Math.ceil((outer - inner) / 2)
}
`,
      'print/preview.mjs':`import { fit } from './fit.mjs'
import { center } from './offset.mjs'

// photo: {w, h}. frame: {w, h, mat}. Units are pixels.
export function preview(photo, frame) {
  const size = fit(photo.w, photo.h, frame.w, frame.h)
  const x = center(frame.w, size.w)
  return { x, y: 0, ...size }
}
`,
      'screen/preview.mjs':"export const preview = photo => ({...photo})\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {fit} from './print/fit.mjs'
import {center} from './print/offset.mjs'
import {preview} from './print/preview.mjs'
for(const [w,h,a,b,x,y] of [
  [9,6,5,7,5,3],[3,7,6,4,1,4],[7,3,7,5,7,3],[40,2,6,6,6,1],
  [3,10,1,1,1,1],[2,3,71,9,2,3],[4,4,3,3,3,3],[100,70,61,35,50,35]
]){
  assert.deepEqual(fit(w,h,a,b),{w:x,h:y})
  assert.equal(center(a,x),Math.floor((a-x)/2))
  assert.equal(center(b,y),Math.floor((b-y)/2))
  for (const m of [0,1,5]){
    const photo={w,h},frame={w:a+2*m,h:b+2*m,mat:m}
    const saved=structuredClone([photo,frame])
    assert.deepEqual(preview(photo,frame),{x:m+Math.floor((a-x)/2),y:m+Math.floor((b-y)/2),w:x,h:y})
    assert.deepEqual([photo,frame],saved)
  }
}
`
  },
  {
    id:'draft-trail',
    text:'The draft editor loses redo history. Fix only history/commit.mjs, history/undo.mjs and history/redo.mjs. The state has past and future arrays of text snapshots, with the next value to restore at the END of each stack, plus a current string. A changed commit pushes current onto past and clears future. Undo and redo move exactly one step, saving the previous current on the opposite stack. Empty strings are valid snapshots. For an impossible move or a commit identical to current, return the original state object with history intact. Otherwise return the updated state without mutating previous states. Retain unrelated state fields.',
    target:['history/commit.mjs','history/undo.mjs','history/redo.mjs'],
    files:{
      'history/commit.mjs':`export function commit(state, text) {
  state.past.push(state.current)
  return { ...state, current: text }
}
`,
      'history/undo.mjs':`export function undo(state) {
  const current = state.past.shift()
  if (!current) return state
  return { ...state, current }
}
`,
      'history/redo.mjs':`export function redo(state) {
  const current = state.future.shift()
  if (!current) return state
  return { ...state, current }
}
`,
      'editor.mjs':`export { commit } from './history/commit.mjs'
export { undo } from './history/undo.mjs'
export { redo } from './history/redo.mjs'
`
    },
    acceptance:`import assert from 'node:assert/strict'
import {commit, undo, redo} from './editor.mjs'
let state={past:[],current:'',future:[],id:37}
let archive=[],list=[''],cursor=0
for(const op of ['undo','redo','A','B','', 'C','undo','undo','B','redo','undo','undo','undo','undo','redo','X','redo','X','Y','undo','redo','undo','Z']){
  const orig=state
  archive.push([orig,structuredClone(orig)])
  let unchanged=false
  if(op==='undo'){
    unchanged=!cursor
    cursor=Math.max(0,cursor-1)
    state=undo(state)
  }else if(op==='redo'){
    unchanged=cursor===list.length-1
    cursor=Math.min(list.length-1,cursor+1)
    state=redo(state)
  }else{
    unchanged=list[cursor]===op
    if(!unchanged){ list=list.slice(0,cursor+1).concat(op); cursor++ }
    state=commit(state,op)
  }
  assert.equal(state===orig,unchanged)
  assert.deepEqual(state,{past:list.slice(0,cursor),current:list[cursor],future:list.slice(cursor+1).reverse(),id:37})
  for(const [obj,saved] of archive) assert.deepEqual(obj,saved)
}
`
  },
  {
    id:'podcast-pan',
    text:'播客混音导出听起来不对。只修复 mix/ 下的 gain.mjs、pan.mjs、channel.mjs、render.mjs。gain(db) 按振幅将分贝换成倍率，负无穷时返回 0。pan(p) 先把声像限制在 -1 到 1，再按等功率曲线返回 [左,右]，角度从 0 到 π/2 线性变化，左为余弦、右为正弦。channel(track) 把单个单声道采样 value 乘以增益和声像，返回未截幅的立体声对，muted 为真则全静音，缺省 db 和 p 都是 0。render(tracks) 逐声道叠加所有轨道，最后才把左右各自限制到 [-1,1]，返回 [左,右]。不能修改输入。',
    target:['mix/gain.mjs','mix/pan.mjs','mix/channel.mjs','mix/render.mjs'],
    files:{
      'mix/gain.mjs':`export function gain(db) {
  return Math.pow(10, db / 10)
}
`,
      'mix/pan.mjs':`export function pan(p) {
  return [(1 - p) / 2, (1 + p) / 2]
}
`,
      'mix/channel.mjs':`import { gain } from './gain.mjs'
import { pan } from './pan.mjs'

export function channel(track) {
  const value = track.value * gain(track.db)
  return pan(track.p).map(level => value * level)
}
`,
      'mix/render.mjs':`import { channel } from './channel.mjs'

export function render(tracks) {
  const sum = [0, 0]
  for (const track of tracks) {
    const [l, r] = channel(track)
    sum[0] = Math.min(1, sum[0] + l)
    sum[1] = Math.min(1, sum[1] + r)
  }
  return sum
}
`,
      'meter/gain.mjs':"export function power(db) { return Math.pow(10, db / 10) }\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {gain} from './mix/gain.mjs'
import {pan} from './mix/pan.mjs'
import {channel} from './mix/channel.mjs'
import {render} from './mix/render.mjs'
const close=(a,b)=>assert(typeof a==='number' && Math.abs(a-b)<1e-8)
const stereo=(actual,l,r)=>{
  assert(Array.isArray(actual))
  assert.equal(actual.length,2)
  close(actual[0],l);close(actual[1],r)
}
for(const d of [-Infinity,-40,-8,-3,0,3,16,20])close(gain(d),10**(d/20))
for(const p of [-3,-1,-.5,0,.5,1,2]){
  const a=(1+Math.max(-1,Math.min(1,p)))*Math.PI/4
  stereo(pan(p),Math.cos(a),Math.sin(a))
  stereo(channel({value:-.3,db:20,p}),-3*Math.cos(a),-3*Math.sin(a))
}
stereo(channel({value:1}),Math.SQRT1_2,Math.SQRT1_2)
stereo(channel({value:1,p:1,muted:true}),0,0)
stereo(render([]),0,0)
const mix=[{value:.8,p:-1},{value:.9,p:-1},{value:-1,p:-1},{value:.2,p:1,db:20},{value:-1,p:1,muted:true}]
const saved=structuredClone(mix)
stereo(render(mix),.7,1)
stereo(render([...mix].reverse()),.7,1)
assert.deepEqual(mix,saved)
stereo(render([{value:-1},{value:-1},{value:.1,p:1}]),-1,-1)
`
  },
  {
    id:'island-grid',
    text:'Our map now wraps horizontally, but the route planner disagrees with the cursor. Fix the five modules in map/ only. A cell is [x,y] in a positive width by height grid. wrapX(x,w) must wrap arbitrary signed integers. step(cell,dx,dy,w,h) wraps x and returns null if the destination y is outside the grid. neighbors(cell,w,h) returns distinct cells from one step east, south, west, north in that order, omitting invalid moves and the starting cell. distance(a,b,w) gives the shortest horizontal-wrap Manhattan distance ignoring obstacles. route(a,b,w,h,walls) returns the minimum number of steps around blocked cells, or null for a blocked endpoint or unreachable goal. All cells supplied as arrays are in bounds. Walls is an array of cells. Keep inputs unchanged.',
    target:['map/wrap.mjs','map/step.mjs','map/neighbors.mjs','map/distance.mjs','map/route.mjs'],
    files:{
      'map/wrap.mjs':`export function wrapX(x, w) {
  return Math.max(0, Math.min(w - 1, x))
}
`,
      'map/step.mjs':`import { wrapX } from './wrap.mjs'

export function step([x, y], dx, dy, w, h) {
  return [wrapX(x + dx, w), Math.min(h - 1, Math.max(0, y + dy))]
}
`,
      'map/neighbors.mjs':`import { step } from './step.mjs'

const directions = [[0,-1], [1,0], [0,1], [-1,0]]
export function neighbors(cell, w, h) {
  return directions.map(([dx,dy]) => step(cell, dx, dy, w, h))
}
`,
      'map/distance.mjs':`export function distance(a, b, w) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])
}
`,
      'map/route.mjs':`import { distance } from './distance.mjs'

export function route(a, b, w, h, walls) {
  return distance(a, b, w)
}
`,
      'help/route.mjs':"export const route = page => '/help/' + page\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {wrapX} from './map/wrap.mjs'
import {step} from './map/step.mjs'
import {neighbors} from './map/neighbors.mjs'
import {distance} from './map/distance.mjs'
import {route} from './map/route.mjs'
for(const w of [1,2,5,9]) for(const x of [-351,-90,-5,-1,0,12,58,300])assert(wrapX(x,w)===x-w*Math.floor(x/w))
assert.deepEqual(step([1,1],-18,1,5,3),[3,2])
assert.equal(step([1,1],0,2,5,3),null)
assert.equal(step([0,0],-1,-1,5,5),null)
assert.deepEqual(neighbors([0,0],5,3),[[1,0],[0,1],[4,0]])
assert.deepEqual(neighbors([4,1],5,3),[[0,1],[4,2],[3,1],[4,0]])
assert.deepEqual(neighbors([1,0],2,1),[[0,0]])
assert.deepEqual(neighbors([0,1],1,3),[[0,2],[0,0]])
assert.deepEqual(neighbors([0,0],1,1),[])
for(const w of [1,2,5,8])for(let x=0;x<w;x++)for(let y=0;y<w;y++){
  const a=[x,0],b=[y,2]
  const d=Math.min(...[-w,0,w].map(delta=>Math.abs(x-y+delta)))+2
  assert.equal(distance(a,b,w),d)
  assert.equal(route(a,b,w,3,[]),d)
}
for(const [w,h,a,b,blocks,length] of [
 [1,1,[0,0],[0,0],[],0],
 [3,3,[1,1],[1,1],[[1,1]],null],
 [5,2,[0,0],[2,0],[[1,0]],3],
 [5,2,[0,0],[2,0],[[1,0],[4,0]],4],
 [5,2,[0,0],[2,0],[[1,0],[4,0],[1,1],[4,1]],null],
 [4,3,[0,0],[3,2],[[0,1],[1,1],[2,1],[3,1]],null],
 [6,4,[1,2],[5,1],[[1,2]],null],
 [6,4,[1,2],[5,1],[[5,1]],null],
 [1,5,[0,0],[0,4],[[0,2]],null]
]){
 const saved=structuredClone([a,b,blocks])
 assert.equal(route(a,b,w,h,blocks),length)
 assert.deepEqual([a,b,blocks],saved)
}
`
  },
];
