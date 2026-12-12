import { Problem, nonempty } from '../shared/contracts.js';

export const skillInstructions=[
  'Draft a reusable Skill for Narrow Signal from the user’s brief.',
  'Return exactly one JSON object with the string keys "name" and "body".',
  'The name is a short title on one line. The body is a standalone Markdown instruction for the assistant.',
  'Use the user’s language and keep the draft focused on what the Skill should do.',
].join('\n');

export function validateSkillDraft(name:unknown, body:unknown) {
  const title=nonempty(name,70,'invalid_skill');
  const text=nonempty(body,32768,'invalid_skill');
  if(/[\r\n\0]/.test(title)||text.includes('\0')||Buffer.byteLength(text)>32768)throw new Problem(400,'invalid_skill');
  return {name:title,body:text};
}

export function parseSkillDraft(source:string) {
  const text=source.trim();
  const fenced=/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text);
  let value:unknown;
  try {value=JSON.parse(fenced?.[1]??text);}
  catch {throw new Problem(502,'skill_format');}
  if(!value||typeof value!=='object'||!('name' in value)||!('body' in value))throw new Problem(502,'skill_format');
  return validateSkillDraft(value.name,value.body);
}
