import type { DatabaseSync } from 'node:sqlite';
import type { HistoryMatch } from '../shared/contracts.js';

const fold=(text:string)=>text.normalize('NFC').toLowerCase();
const lowSurrogate = /[\uDC00-\uDFFF]/;

function excerpt(text: string, term: string) {
  const display = text.normalize('NFC');
  const searchable = display.toLowerCase();
  const position = searchable.indexOf(term);
  let start = Math.max(0, position - 52);
  let end = Math.min(searchable.length, Math.max(position, 0) + term.length + 82);
  if (searchable.length !== display.length) {
    // Lowercasing can expand a character. Map the excerpt back to the display text.
    let offset = 0, from = 0, to = 0;
    for (const character of display) {
      if (offset >= end) break;
      offset += character.toLowerCase().length;
      if (offset <= start) from += character.length;
      to += character.length;
    }
    start = from;
    end = to;
  }
  if (start > 0 && lowSurrogate.test(display.charAt(start))) start--;
  if (lowSurrogate.test(display.charAt(end))) end++;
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
  db.function('nuvora_match',{deterministic:true},(text,term)=>typeof text==='string'&&typeof term==='string'&&fold(text).includes(term)?1:0);
  db.function('nuvora_snippet',{deterministic:true},(text,term)=>
    typeof text==='string' && typeof term==='string' ? excerpt(text,term) : '');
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

export function searchHistory(db:DatabaseSync,project:string,query:string,attachmentsOnly=false):HistoryMatch[] {
  const term=fold(query);
  const attachments=db.prepare(`SELECT s.id AS session,s.title,s.main,m.id AS message,a.name AS attachment,
      nuvora_snippet(a.text,?) AS snippet,m.created AS time
    FROM sessions s JOIN messages m ON m.session=s.id JOIN attachment_search a ON a.message=m.id
    WHERE s.project=? AND nuvora_match(a.text,?)
    ORDER BY m.created DESC,m.rowid DESC,a.part LIMIT 48`).all(term,project,term) as unknown as HistoryMatch[];
  if(attachmentsOnly)return attachments;
  const titles=db.prepare(`SELECT id AS session,title,main,NULL AS message,'' AS snippet,updated AS time
    FROM sessions WHERE project=? AND nuvora_match(title,?)
    ORDER BY main DESC,pinned DESC,updated DESC,rowid DESC LIMIT 12`).all(project,term) as unknown as HistoryMatch[];
  const messages=db.prepare(`SELECT s.id AS session,s.title,s.main,m.id AS message,
    nuvora_snippet(m.text,?) AS snippet,m.created AS time
    FROM sessions s JOIN messages m ON m.session=s.id WHERE s.project=? AND nuvora_match(m.text,?)
    ORDER BY m.created DESC,m.rowid DESC LIMIT 48`).all(term,project,term) as unknown as HistoryMatch[];
  return [...titles,...[...messages,...attachments].sort((a,b)=>b.time-a.time).slice(0,48)];
}
