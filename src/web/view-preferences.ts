// Only non-sensitive display and navigation preferences use this fallback.
// Grants and credentials keep their own persistence and revocation rules.
const temporary = new Map<string,string>();
let warn: (()=>void) | undefined;

// Keep navigation in the same tab as the draft. Local preferences are
// still the initial choice when opening a new window.
const positions=new Map<string,string>();
export function tabPosition(key:string) {
  if (positions.has(key)) return positions.get(key);
  try { return sessionStorage.getItem(key); }
  catch { return null; }
}
export function rememberPosition(key:string,value:string) {
  positions.set(key,value);
  try { sessionStorage.setItem(key,value); } catch { /* Keep the in-memory position. */ }
  viewPreferences.setItem(key,value);
}

export const viewPreferences = {
  getItem(key:string) {
    if (temporary.has(key)) return temporary.get(key)!;
    try { return localStorage.getItem(key); }
    catch { return null; }
  },
  setItem(key:string,value:string) {
    try {
      localStorage.setItem(key,value);
      temporary.delete(key);
    } catch {
      temporary.set(key,value);
      warn?.();
    }
  },
  keys() {
    try { return [...new Set([...Object.keys(localStorage),...temporary.keys()])]; }
    catch { return [...temporary.keys()]; }
  },
  onTemporary(notify:()=>void) {
    warn=()=>{warn=undefined;notify();};
    if(temporary.size)warn();
    const changed=(event:StorageEvent)=>{
      try { if(event.storageArea!==localStorage)return; }
      catch { return; }
      if(event.key===null)temporary.clear();
      else temporary.delete(event.key);
    };
    window.addEventListener('storage',changed);
    return ()=>{warn=undefined;window.removeEventListener('storage',changed);};
  }
};
