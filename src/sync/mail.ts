import {isIP} from 'node:net';
import {domainToASCII} from 'node:url';
import nodemailer from 'nodemailer';

export type AccountMailer=(message:{to:string;subject:string;text:string})=>Promise<void>;

function mailbox(value:string) {
  const [local,host,...extra]=value.split('@');
  const domain=host&&domainToASCII(host);
  if(extra.length||!domain||local.length>64||!/[.]/.test(domain)||
    !domain.split('.').every(label=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))||
    !/^[a-z\d!#$%&'*+\-/=?^_`{|}~.]+$/i.test(local)||local.startsWith('.')||local.endsWith('.')||local.includes('..')){
    throw new Error('SMTP requires a single valid mailbox address.');
  }
  return local+'@'+domain;
}

export function smtpMailer(env:NodeJS.ProcessEnv):AccountMailer|undefined {
  const host=env.NUVORA_SYNC_SMTP_HOST?.trim();
  const user=env.NUVORA_SYNC_SMTP_USER,pass=env.NUVORA_SYNC_SMTP_PASSWORD;
  const sender=env.NUVORA_SYNC_SMTP_FROM?.trim();
  const mode=env.NUVORA_SYNC_SMTP_MODE||'starttls';
  if(!host&&!sender&&!user&&!pass&&!env.NUVORA_SYNC_SMTP_PORT&&!env.NUVORA_SYNC_SMTP_MODE)return;
  if(!host||!sender||(mode!=='tls'&&mode!=='starttls')||Boolean(user)!==Boolean(pass)){
    throw new Error('Set the SMTP host, sender, TLS mode, and both credentials if authentication is required.');
  }
  const port=Number(env.NUVORA_SYNC_SMTP_PORT||(mode==='tls'?465:587));
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid SMTP port.');
  const from=mailbox(sender);
  const client=nodemailer.createTransport({
    host,port,secure:mode==='tls',requireTLS:mode==='starttls',auth:user&&pass?{user,pass}:undefined,
    tls:{minVersion:'TLSv1.2',rejectUnauthorized:true,servername:isIP(host)?undefined:host},
    connectionTimeout:5_000,greetingTimeout:5_000,socketTimeout:8_000,dnsTimeout:5_000,
    disableFileAccess:true,disableUrlAccess:true,
  });
  return async message=>{
    const to=mailbox(message.to);
    try{
      await client.sendMail({from:{address:from,name:'Narrow Signal'},to:{address:to,name:''},
        envelope:{from,to},subject:message.subject,text:message.text});
    }catch(error){
      console.error('Narrow Signal Sync: SMTP delivery failed.');
      throw error;
    }
  };
}
