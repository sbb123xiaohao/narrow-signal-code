import type { DatabaseSync } from 'node:sqlite';
import { Problem, type HistoryMatch, type HistoryPage } from '../shared/contracts.js';
import { foldHistory } from '../shared/history-match.js';
import { sourceRange } from './text-range.js';

function excerpt(text: string, term: string) {
  const display = text.normalize('NFC');
  const searchable = display.toLowerCase();
  const position = searchable.indexOf(term);
  const {start,end} = sourceRange(display, searchable, Math.max(0, position - 52),
    Math.min(searchable.length, Math.max(position, 0) + term.length + 82));
  return (start ? '…' : '') + display.slice(start, end).replace(/\s+/g, ' ').trim() + (end < display.length ? '…' : '');
}

const entries=(parts:string)=>`json_each(CASE WHEN json_valid(${parts}) THEN
  CASE WHEN json_type(${parts})='array' THEN ${parts} END END) AS p`;
const object="CASE WHEN p.type='object' THEN p.value ELSE '{}' END";
const name=`json_extract(${object},'$.name')`,data=`json_extract(${object},'$.data')`;
const attachmentFields=`CAST(p.key AS INTEGER),${name},${data}`;
const attachmentFilter=`json_extract(${object},'$.type')='text' AND typeof(${name})='text'
  AND substr(${name},1,10)<>'workspace/' AND typeof(${data})='text' AND ${data}<>''`;

export function registerHistoryFunctions(db:DatabaseSync) {
  db.function('nuvora_match',{deterministic:true},(text,term)=>typeof text==='string'&&typeof term==='string'&&foldHistory(text).includes(term)?1:0);
  db.function('nuvora_snippet',{deterministic:true},(text,term)=>
    typeof text==='string' && typeof term==='string' ? excerpt(text,term) : '');
}

// Other windows share this server connection. Track changes in the same
// transaction as the data without changing conversation dates or the database
// schema. In particular, a rolled-back edit must not invalidate the view.
export function trackHistory(db: DatabaseSync) {
  db.exec('CREATE TEMP TABLE history_changes(project TEXT PRIMARY KEY, revision INTEGER NOT NULL)');
  for (const table of ['sessions','tasks','plans','edits','plugin_calls','agent_controls','agent_inputs','agent_runs']) {
    for (const action of ['INSERT','UPDATE','DELETE']) {
      const row = action === 'DELETE' ? 'OLD' : 'NEW';
      const change = table === 'sessions' ? `SELECT ${row}.project,1 WHERE ${row}.project IS NOT NULL`
        : `SELECT project,1 FROM sessions WHERE id=${row}.session`;
      db.exec(`CREATE TEMP TRIGGER history_${table}_${action} AFTER ${action} ON main.${table} BEGIN
        INSERT INTO history_changes(project,revision) ${change}
          ON CONFLICT(project) DO UPDATE SET revision=revision+1;
      END;`);
    }
  }
  const read = db.prepare('SELECT revision FROM history_changes WHERE project=?');
  return (project: string) => Number(read.get(project)?.revision ?? 0);
}

export function prepareHistorySearch(db:DatabaseSync) {
  const needBackfill=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attachment_search'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS attachment_search (
      message TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      part INTEGER NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(message,part)
    );
    CREATE TRIGGER IF NOT EXISTS store_search_attachments AFTER INSERT ON messages
      WHEN new.role='user' AND new.parts<>'[]' BEGIN
        INSERT INTO attachment_search SELECT new.id,${attachmentFields} FROM ${entries('new.parts')} WHERE ${attachmentFilter};
      END;
    CREATE TRIGGER IF NOT EXISTS update_search_attachments AFTER UPDATE OF parts,role ON messages BEGIN
      DELETE FROM attachment_search WHERE message=new.id;
      INSERT INTO attachment_search SELECT new.id,${attachmentFields} FROM ${entries('new.parts')}
        WHERE new.role='user' AND ${attachmentFilter};
    END;
  `);
  if(needBackfill)db.exec(`INSERT INTO attachment_search
    SELECT m.id,${attachmentFields} FROM messages m CROSS JOIN ${entries('m.parts')}
    WHERE m.role='user' AND m.parts<>'[]' AND ${attachmentFilter}`);
}

type Cursor = { scope:string; titles:number[]|null; body:number[]|null };
type TitleRow = HistoryMatch & { pinned:number; position:number };
type BodyRow = HistoryMatch & { position:number; part:number };

function resumeCursor(cursor:string,scope:string):Cursor {
  const key=(value:unknown,length:number)=>value===null||
    (Array.isArray(value)&&value.length===length&&value.every(Number.isSafeInteger));
  if(cursor.length<=2048&&/^[A-Za-z0-9_-]+$/.test(cursor)){
    try{
      const page=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
      if(page?.scope===scope&&key(page.titles,4)&&key(page.body,3))return page;
    }catch{/* Invalid or incomplete cursor. */}
  }
  throw new Problem(400,'invalid_input');
}

// Use independent seek keys for both lists. Newer records inserted between
// pages must not shift the boundary. Rowid and part break timestamp ties.
export function searchHistory(db:DatabaseSync,project:string,query:string,attachmentsOnly=false,
  session?:string,cursor?:string):HistoryPage {
  const term=foldHistory(query);
  const scope=JSON.stringify([project,session,attachmentsOnly,term]);
  const page=cursor===undefined?undefined:resumeCursor(cursor,scope);
  const next:Cursor={scope,titles:null,body:null};
  const matches:HistoryMatch[]=[];
  if(!session&&!attachmentsOnly&&page?.titles!==null){
    const rows=db.prepare(`SELECT id AS session,title,main,pinned,rowid AS position,NULL AS message,'' AS snippet,updated AS time
      FROM sessions WHERE project=? AND nuvora_match(title,?)
      ${page?.titles?'AND (main,pinned,updated,rowid)<(?,?,?,?)':''}
      ORDER BY main DESC,pinned DESC,updated DESC,rowid DESC LIMIT 13`)
      .all(project,term,...(page?.titles??[])) as unknown as TitleRow[];
    if(rows.length>12){
      const last=rows[11];
      next.titles=[last.main,last.pinned,last.time,last.position];
    }
    for(const {position,pinned,...match} of rows.slice(0,12))matches.push(match);
  }
  if(page?.body!==null){
    const read=(attachments:boolean)=>{
      const field=attachments?'a.text':'m.text',part=attachments?'a.part':'-1';
      return db.prepare(`SELECT s.id AS session,s.title,s.main,m.id AS message,m.rowid AS position,${part} AS part,
          ${attachments?'a.name AS attachment,':''}nuvora_snippet(${field},?) AS snippet,m.created AS time
        FROM sessions s JOIN messages m ON m.session=s.id
        ${attachments?'JOIN attachment_search a ON a.message=m.id':''}
        WHERE s.project=? ${session?'AND s.id=?':''}
        ${page?.body?'AND (m.created,m.rowid,-('+part+'))<(?,?,?)':''} AND nuvora_match(${field},?)
        ORDER BY m.created DESC,m.rowid DESC${attachments?',a.part':''} LIMIT 49`)
        .all(term,project,...(session?[session]:[]),...(page?.body??[]),term) as unknown as BodyRow[];
    };
    const rows=attachmentsOnly?read(true):[...read(false),...read(true)]
      .sort((a,b)=>b.time-a.time||b.position-a.position||a.part-b.part);
    if(rows.length>48){
      const last=rows[47];
      next.body=[last.time,last.position,-last.part];
    }
    for(const {position,part,...match} of rows.slice(0,48))matches.push(part<0?match:{...match,part});
  }
  return next.titles||next.body?{matches,next:Buffer.from(JSON.stringify(next)).toString('base64url')}:{matches};
}
