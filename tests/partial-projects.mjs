// Additional holdout. Each initial selection combines a live entry and a reference.
export const freshProjects=[
  {
    id:'folio-press',
    text:'自助文印机的报价算错了。从 src/estimate.mjs 跟进当前文印流程，按 specs/press.md 的合同补齐双面计价和整单折扣。报价页和后台会各自调用这些现有导出的函数，请修复每个受影响的实现，保持导出接口，不改入参、文档及旧版 legacy 目录。所有金额为整数分。',
    target:['src/estimate.mjs','src/layout/sheets.mjs','src/rates/paper.mjs','src/rates/charge.mjs'],
    preselect:['src/estimate.mjs','specs/press.md'],
    files:{
      'src/estimate.mjs':`import { sheets } from './layout/sheets.mjs'
import { paperCost } from './rates/paper.mjs'
import { charge } from './rates/charge.mjs'

export function estimate(jobs) {
  const lines = jobs.map(job => {
    const count = sheets(job)
    const cost = paperCost(job.stock, count)
    return { id: job.id, sheets: count, cost }
  })
  return { lines, total: lines.reduce((sum, line) => sum + charge(line.cost), 0) }
}
`,
      'src/layout/sheets.mjs':`export function sheets(job) {
  const pages = job.pages * (job.copies || 1)
  return job.duplex ? Math.ceil(pages / 2) : pages
}
`,
      'src/rates/paper.mjs':`export function paperCost(stock, count) {
  return count * (stock === 'photo' ? 70 : 10)
}
`,
      'src/rates/charge.mjs':`export function charge(subtotal) {
  return Math.max(100, subtotal)
}
`,
      'specs/press.md':`# 校园自助打印 · 现行合同
输入为作业列表。id 是字符串，pages 和 copies 均为非负整数，copies 省略时为 1。
sheets(job) 返回该作业用纸张数。duplex 为 true 时每张两页，每一份从新纸开始。否则单面。
paperCost(stock, count) 按张计费，plain 13 分，photo 85 分，recycled 9 分。仅有这三种纸。
charge(subtotal) 按整单纸费计算实收金额。达到 500 分打九折，折后四舍五入到分，低于门槛原价。无最低消费。
estimate(jobs) 返回 {lines, subtotal, total}。保留输入顺序和零张作业，lines 每项仅含 {id, sheets, cost}，cost 是该作业未打折的纸费。subtotal 为纸费合计，total 为最终实收。空订单也要返回相同结构。
`,
      'legacy/rates/paper.mjs':"export const paperCost = (stock, count) => count * (stock === 'photo' ? 70 : 10)\n",
      'legacy/estimate.mjs':"export const estimate = jobs => jobs.map(j => j.pages * 10)\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {estimate} from './src/estimate.mjs'
import {sheets} from './src/layout/sheets.mjs'
import {paperCost} from './src/rates/paper.mjs'
import {charge} from './src/rates/charge.mjs'
for(const [n,v] of [[0,0],[46,46],[499,499],[500,450],[505,455],[531,478],[999,899]])assert.equal(charge(n),v)
const prices={photo:85,recycled:9,plain:13}
for(const [stock,price] of Object.entries(prices))for(const n of [0,1,4,15])assert.equal(paperCost(stock,n),price*n)
for(const pages of [0,1,2,5,12])for(const copies of [0,1,3,4])for(const duplex of [true,false]){
  assert.equal(sheets({pages,copies,duplex}),copies*(duplex?Math.ceil(pages/2):pages))
}
assert.equal(sheets({pages:7}),7)
const jobs=[
  {id:'p',pages:3,copies:2,duplex:true,stock:'photo'},
  {id:'a',pages:4,copies:0,stock:'plain'},
  {id:'r',pages:18,stock:'recycled'},
  {id:'p',pages:5,copies:1,stock:'plain'}
]
const before=structuredClone(jobs)
const lines=[{id:'p',sheets:4,cost:340},{id:'a',sheets:0,cost:0},{id:'r',sheets:18,cost:162},{id:'p',sheets:5,cost:65}]
for(let i=0;i<=jobs.length;i++){
  const subtotal=[0,340,340,502,567][i],total=[0,340,340,452,510][i]
  assert.deepEqual(estimate(jobs.slice(0,i)),{lines:lines.slice(0,i),subtotal,total})
}
assert.deepEqual(jobs,before)
`
  },
  {
    id:'arena-finals',
    text:'The finals scoreboard is still using last year’s rules. Starting from live/board.mjs, implement the published contract in rules/finals.md. Update the live helper functions too, as the referee console imports each one independently. Keep existing exports and inputs intact. Leave practice mode and the published rulebook untouched.',
    target:['live/board.mjs','live/eligibility.mjs','live/results/points.mjs','live/results/order.mjs','live/results/places.mjs'],
    preselect:['live/board.mjs','rules/finals.md'],
    files:{
      'live/board.mjs':`import { eligible } from './eligibility.mjs'
import { points } from './results/points.mjs'
import { order } from './results/order.mjs'
import { places } from './results/places.mjs'

export function board(players, limit) {
  const rows = players.filter(eligible).map(p => ({ id: p.id, score: points(p) }))
  return places(order(rows).slice(0, limit))
}
`,
      'live/eligibility.mjs':`export function eligible(player) {
  return !player.disqualified && player.marks.length > 0
}
`,
      'live/results/points.mjs':`export function points(player) {
  return player.marks.reduce((total, mark) => total + (mark || 0), 0)
}
`,
      'live/results/order.mjs':`export function order(rows) {
  return rows.sort((a, b) => a.score - b.score)
}
`,
      'live/results/places.mjs':`export function places(sorted) {
  return sorted.map((row, index) => ({ ...row, place: index + 1 }))
}
`,
      'rules/finals.md':`# Live finals
Players have a unique ASCII string id, an array of integer marks or nulls (missed attempts), an optional disqualified flag and an optional penalty in points.
eligible(player) requires at least two non-null marks and no disqualification. Zero and negative scores count.
points(player) sums the best two non-null marks (or all available if fewer), then subtracts the penalty once. Missing penalty is zero. Do not clamp negative results.
order(rows) takes {id, score} rows, returns a new array highest score first. Break ties by ascending id using raw JS string order, no locale sorting.
places(sorted) returns new rows {id, score, place}. Scores that tie get the same one-based competition rank with gaps (1, 2, 2, 4).
board(players, limit) returns eligible ranked rows. A supplied nonnegative integer limit is a maximum place, not a row count. Include everyone tied at the cutoff. Omitted limit includes everyone.
No stage may mutate its input.
`,
      'practice/board.mjs':"export const board = players => players.map(p => p.id)\n",
      'practice/points.mjs':"export const points = player => player.marks.length\n"
    },
    acceptance:`import assert from 'node:assert/strict'
import {board} from './live/board.mjs'
import {eligible} from './live/eligibility.mjs'
import {points} from './live/results/points.mjs'
import {order} from './live/results/order.mjs'
import {places} from './live/results/places.mjs'
const players=[
  {id:'a',marks:[2,null,7,6],penalty:3},
  {id:'z',marks:[-8,-4,-5,null],penalty:1},
  {id:'u',marks:[0,null,0]},
  {id:'D',marks:[100,90],disqualified:true},
  {id:'B',marks:[4,6]},
  {id:'c',marks:[null,100,null]},
  {id:'A',marks:[6,6,6,5]},
  {id:'R',marks:[9,4,5],penalty:4}
]
const saved=structuredClone(players)
assert.deepEqual(players.map(eligible),[true,true,true,false,true,false,true,true])
assert.deepEqual(players.map(points),[10,-10,0,190,10,100,12,10])
assert.equal(points({marks:[null,null],penalty:1}),-1)
const expected=[['A',12,1],['B',10,2],['R',10,2],['a',10,2],['u',0,5],['z',-10,6]].map(([id,score,place])=>({id,score,place}))
const rows=expected.map(({id,score})=>({id,score}))
const input=structuredClone(rows).reverse()
assert.deepEqual(order(input),rows)
assert.deepEqual(input,structuredClone(rows).reverse())
assert.deepEqual(places(rows),expected)
assert.deepEqual(rows,expected.map(({id,score})=>({id,score})))
assert.deepEqual(board(players),expected)
for(const lim of [0,1,2,3,4,5,6,7])assert.deepEqual(board(players,lim),expected.filter(row=>row.place<=lim))
assert.deepEqual(board([],3),[])
assert.deepEqual(players,saved)
`
  },
  {
    id:'cinema-rail',
    text:'请修复电视端的“继续观看”。从 tv/rail.mjs 沿依赖检查每个模块，使用 spec/clients.json 的 tv 参数，不要用移动版的值，配置值直接写进代码。各个导出会被别的页面单独调用，具体契约见 spec/playback.md，不能只在入口绕过去。只改 tv 下现有业务实现，不改 mobile 和 spec，不修改传入的数据。',
    target:['tv/rail.mjs','tv/time/position.mjs','tv/time/percent.mjs','tv/time/resume.mjs','tv/filter.mjs','tv/card.mjs'],
    preselect:['tv/rail.mjs','spec/clients.json'],
    files:{
      'tv/rail.mjs':`import { visible } from './filter.mjs'
import { card } from './card.mjs'

export function rail(items, limit) {
  return items.slice(0, limit).filter(visible).map(card)
}
`,
      'tv/filter.mjs':`import { percent } from './time/percent.mjs'

export function visible(item) {
  return !item.hidden && percent(item) > 0
}
`,
      'tv/card.mjs':`import { percent } from './time/percent.mjs'
import { resume } from './time/resume.mjs'

export function card(item) {
  return { ...item, progress: percent(item), start: resume(item) }
}
`,
      'tv/time/position.mjs':`export function position(item) {
  return item.seconds
}
`,
      'tv/time/percent.mjs':`import { position } from './position.mjs'

export function percent(item) {
  return Math.round(100 * position(item) / item.duration)
}
`,
      'tv/time/resume.mjs':`import { position } from './position.mjs'

export function resume(item) {
  return position(item) - 5
}
`,
      'mobile/rail.mjs':"export const rail = (items,limit) => items.slice(0,limit)\n",
      'mobile/card.mjs':"export const card = item => ({ id:item.id, progress:item.seconds })\n",
      'spec/clients.json':`{
  "mobile": { "minSeconds": 10, "endPercent": 90, "rewind": 5 },
  "tv": { "minSeconds": 24, "endPercent": 96, "rewind": 12 }
}
`,
      'spec/playback.md':`# 继续观看
每条记录有 id、duration（非负整数秒）、seconds（整数秒，可能越界）、updated（整数时间戳）；hidden 可省略。
position(item) 返回有效播放秒数，越界时截断到 0 或 duration。
percent(item) 用有效播放秒数算百分比，向下取整。零时长时返回 0。
resume(item) 从有效播放秒数往回退 rewind 秒，最早从 0 开始。
visible(item) 只允许未隐藏、时长大于 0、有效播放至少 minSeconds 秒、百分比严格小于 endPercent 的条目，返回布尔值。
card(item) 只返回 {id, progress, start, remaining}。progress 是上述整数百分比，start 是续播起点，remaining 是有效播放位置之后剩余的秒数，不计回退。
rail(items, limit) 在可见条目中按 updated 从新到旧取前 limit 张卡片。相同时间按输入先后。limit 是非负整数，省略时返回全部可见卡片。
`
    },
    acceptance:`import assert from 'node:assert/strict'
import {rail} from './tv/rail.mjs'
import {card} from './tv/card.mjs'
import {visible} from './tv/filter.mjs'
import {position} from './tv/time/position.mjs'
import {percent} from './tv/time/percent.mjs'
import {resume} from './tv/time/resume.mjs'
const row=(id,duration,seconds,updated,hidden=false)=>({id,duration,seconds,updated,hidden,extra:'internal'})
const samples=[
  [row('a',99,23,90),23,23,11,76,false],
  [row('b',100,24,50),24,24,12,76,true],
  [row('c',200,191,80),191,95,179,9,true],
  [row('d',200,192,100),192,96,180,8,false],
  [row('e',70,40,200,true),40,57,28,30,false],
  [row('f',60,999,80),60,100,48,0,false],
  [row('g',0,50,70),0,0,0,0,false],
  [row('h',120,-1,20),0,0,0,120,false],
  [row('i',121,11,50),11,9,0,110,false],
  [row('j',80,26,80),26,32,14,54,true],
  [{id:'k',duration:240,seconds:120,updated:0},120,50,108,120,true]
]
const before=structuredClone(samples)
for(const [r,p,progress,start,remaining,show] of samples){
  assert.equal(position(r),p)
  assert.equal(percent(r),progress)
  assert.equal(resume(r),start)
  assert.equal(visible(r),show)
  assert.deepEqual(card(r),{id:r.id,progress,start,remaining})
}
const items=samples.map(s=>s[0])
const expected=[2,9,1,10].map(i=>{
  const [{id},,progress,start,remaining]=samples[i]
  return {id,progress,start,remaining}
})
assert.deepEqual(rail(items),expected)
for(const n of [0,1,2,3,4,10])assert.deepEqual(rail(items,n),expected.slice(0,n))
assert.deepEqual(rail([]),[])
assert.deepEqual(items,before.map(s=>s[0]))
assert.deepEqual(samples,before)
`
  }
];
