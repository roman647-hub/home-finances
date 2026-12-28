export function UIIcon({name}:{name:'scan'|'operations'|'rules'|'storage'|'settings'}){
 const paths={scan:<><circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/></>,operations:<path d="M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1"/>,rules:<path d="M4 6h16M4 12h16M4 18h16M9 3v6M15 9v6M8 15v6"/>,storage:<><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,settings:<><path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3z"/><circle cx="12" cy="12" r="3"/></>};
 return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
